"""Bounded Unix socket transport for trusted Hermes task execution."""
from __future__ import annotations
import asyncio, json, os, socket, stat, posixpath
from pathlib import Path
from typing import Any, Awaitable, Callable

MAX_REQUEST_BYTES = 1_048_576
MAX_OUTPUT_BYTES = 4_194_304
MAX_TIMEOUT_SECONDS = 300

def validate_request(value: Any, workspace_root: str = "/workspace"):
    if not isinstance(value, dict) or set(value) != {"version","command","cwd","timeoutSec","stdinData"}: raise ValueError("invalid request schema")
    if type(value["version"]) is not int or value["version"] != 1: raise ValueError("unsupported protocol")
    command, cwd, timeout, stdin = value["command"], value["cwd"], value["timeoutSec"], value["stdinData"]
    if not isinstance(command,str) or not command or "\x00" in command or len(command.encode()) > 65536: raise ValueError("invalid command")
    if (not isinstance(workspace_root,str) or "\x00" in workspace_root or not workspace_root.startswith("/")
            or posixpath.normpath(workspace_root) != workspace_root
            or any(part in {"", ".", ".."} for part in workspace_root.split("/")[1:])):
        raise ValueError("invalid task workspace root")
    if not isinstance(cwd,str) or "\x00" in cwd or not cwd.startswith("/") or posixpath.normpath(cwd) != cwd:
        raise ValueError("invalid task working directory")
    if cwd != workspace_root and not cwd.startswith(workspace_root.rstrip("/") + "/"):
        raise ValueError("working directory is outside task workspace")
    if isinstance(timeout,bool) or not isinstance(timeout,(int,float)) or not 0 < timeout <= MAX_TIMEOUT_SECONDS: raise ValueError("invalid timeout")
    if stdin is not None and (not isinstance(stdin,str) or len(stdin.encode()) > 524288): raise ValueError("invalid stdin")
    return command,cwd,float(timeout),stdin.encode() if stdin is not None else None


def validate_result(value: Any):
    if not isinstance(value,dict): raise ValueError("invalid Harbor result")
    out,err,code=value.get("stdout",""),value.get("stderr",""),value.get("return_code")
    if not isinstance(out,str) or not isinstance(err,str) or type(code) is not int: raise ValueError("invalid Harbor result")
    if (len(out) > MAX_OUTPUT_BYTES or len(err) > MAX_OUTPUT_BYTES
            or len(out.encode()) > MAX_OUTPUT_BYTES or len(err.encode()) > MAX_OUTPUT_BYTES):
        return {"version": 1, "stdout": "", "stderr": "task output exceeds limit", "returnCode": 125}
    return {"version":1,"stdout":out,"stderr":err,"returnCode":code}

class HarborTaskExecBroker:
    def __init__(self, socket_path: str|Path, execute: Callable[[str,str,float,bytes|None],Awaitable[dict[str,Any]]], workspace_root: str = "/workspace"):
        self.socket_path=Path(socket_path); self.execute=execute; self.workspace_root=workspace_root; self.server=None; self.identity=None; self._active=set()
    async def start(self):
        if self.server is not None or self.socket_path.exists() or self.socket_path.is_symlink(): raise RuntimeError("broker socket path already in use")
        self.socket_path.parent.mkdir(mode=0o700,parents=True,exist_ok=True)
        self.server=await asyncio.start_unix_server(self._handle,path=str(self.socket_path),limit=MAX_REQUEST_BYTES+1)
        os.chmod(self.socket_path,0o600); info=self.socket_path.lstat()
        if not stat.S_ISSOCK(info.st_mode): await self.close(); raise RuntimeError("broker did not create Unix socket")
        self.identity=(info.st_dev,info.st_ino)
    @property
    def active_requests(self) -> int:
        return len(self._active)
    async def close(self):
        server = self.server
        if server is not None: server.close(); self.server=None
        # wait_closed can itself await accepted connections on Python 3.13.
        # Cancel and drain request handlers before awaiting server shutdown.
        # Closing the listening socket does not cancel requests already accepted.
        # Do not let an in-flight task continue after the trusted Runner closes.
        current = asyncio.current_task()
        pending = [task for task in self._active if task is not current]
        for task in pending: task.cancel()
        if pending: await asyncio.gather(*pending, return_exceptions=True)
        if server is not None: await server.wait_closed()
        try: info=self.socket_path.lstat()
        except FileNotFoundError: return
        if stat.S_ISSOCK(info.st_mode) and self.identity==(info.st_dev,info.st_ino): self.socket_path.unlink()
        self.identity=None
    async def _handle(self, reader, writer):
        task = asyncio.current_task()
        if task is not None: self._active.add(task)
        try:
            await self._serve_request(reader, writer)
        finally:
            writer.close()
            try: await writer.wait_closed()
            except (ConnectionError, OSError): pass
            if task is not None: self._active.discard(task)
    async def _serve_request(self, reader, writer):
        try:
            raw=await reader.readline()
            if not raw or len(raw)>MAX_REQUEST_BYTES or not raw.endswith(b"\n"): raise ValueError()
            command,cwd,timeout,stdin=validate_request(json.loads(raw), self.workspace_root)
            try: result=await asyncio.wait_for(self.execute(command,cwd,timeout,stdin),timeout)
            except TimeoutError: result={"stdout":"","stderr":"task command timed out","return_code":124}
            response=validate_result(result)
        except (ValueError,TypeError,json.JSONDecodeError,asyncio.LimitOverrunError):
            response={"version":1,"stdout":"","stderr":"invalid task request","returnCode":2}
        except Exception: response={"version":1,"stdout":"","stderr":"task execution failed","returnCode":1}
        try:
            wire = json.dumps(response, separators=(",", ":")).encode() + b"\n"
            # JSON escaping can exceed the raw stdout/stderr limit.
            if len(wire) > MAX_OUTPUT_BYTES * 2 + 1024:
                wire = b'{"version":1,"stdout":"","stderr":"task output exceeds limit","returnCode":125}\n'
            writer.write(wire)
            await writer.drain()
        except (ConnectionError,OSError): pass

def request_once(socket_path: str|Path, value: dict[str,Any], timeout_seconds: float, workspace_root: str = "/workspace"):
    command,cwd,timeout,stdin=validate_request(value, workspace_root)
    payload=json.dumps({"version":1,"command":command,"cwd":cwd,"timeoutSec":timeout,"stdinData":stdin.decode() if stdin is not None else None},separators=(",",":")).encode()+b"\n"
    if len(payload)>MAX_REQUEST_BYTES: raise ValueError("request exceeds limit")
    with socket.socket(socket.AF_UNIX,socket.SOCK_STREAM) as conn:
        conn.settimeout(timeout_seconds); conn.connect(str(socket_path)); conn.sendall(payload); conn.shutdown(socket.SHUT_WR)
        chunks=bytearray(); maximum=MAX_OUTPUT_BYTES*2+1024
        while True:
            part=conn.recv(min(65536,maximum+1-len(chunks)))
            if not part: break
            chunks.extend(part)
            if len(chunks)>maximum: raise ValueError("response exceeds limit")
    if not chunks.endswith(b"\n"): raise ConnectionError("incomplete broker response")
    response=json.loads(chunks[:-1])
    if not isinstance(response,dict) or set(response)!={"version","stdout","stderr","returnCode"} or response["version"]!=1 or not isinstance(response["stdout"],str) or not isinstance(response["stderr"],str) or type(response["returnCode"]) is not int: raise ValueError("invalid broker response")
    return response


def dispatch_main(argv: list[str]) -> int:
    """Upstream Dispatch program: attach to the bound pod; Harbor owns lifecycle."""
    import re, shlex, sys
    if len(argv) < 2 or not re.fullmatch(r"hermes-[a-f0-9]{16}", argv[1]):
        return 2
    operation, _sandbox, *command = argv
    if operation in {"pause", "delete"} and not command:
        return 0
    if operation == "spawn" and not command:
        command = ["true"]
    elif operation != "exec" or not command:
        return 2
    root = os.environ["ACE_HARBOR_TASK_WORKSPACE_ROOT"]
    raw = sys.stdin.buffer.read(524289)
    if len(raw) > 524288:
        raise ValueError("dispatch stdin exceeds transport capacity")
    # Do not forward Dispatch passthrough values or synchronize host credentials.
    result = request_once(os.environ["ACE_HARBOR_TASK_SOCKET"], {
        "version": 1, "command": shlex.join(command), "cwd": root,
        "timeoutSec": MAX_TIMEOUT_SECONDS, "stdinData": raw.decode("utf-8") if raw else None,
    }, MAX_TIMEOUT_SECONDS + 10, workspace_root=root)
    sys.stdout.write(result["stdout"])
    sys.stderr.write(result["stderr"])
    return result["returnCode"]


if __name__ == "__main__":
    import sys
    raise SystemExit(dispatch_main(sys.argv[1:]))
