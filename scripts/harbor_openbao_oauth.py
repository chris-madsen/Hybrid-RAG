"""OpenBao KVv2 access for the trusted Harbor Hermes Runner only."""
from __future__ import annotations

from dataclasses import dataclass, field
import json
import re
import stat
from pathlib import Path
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener
from urllib.parse import urlsplit


class _RejectRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class OpenBaoError(RuntimeError):
    """A fixed, secret-free OpenBao operation failure."""


@dataclass(frozen=True)
class OpenBaoLogin:
    token: str = field(repr=False)
    lease_duration: int = 0
    renewable: bool = False

    def __repr__(self) -> str:
        return f"OpenBaoLogin(lease_duration={self.lease_duration}, renewable={self.renewable})"


def validate_auth_store(raw: bytes | str) -> None:
    """Accept only the two pinned Hermes openai-codex OAuth store layouts."""
    try:
        value = json.loads(raw)
        if not isinstance(value, dict):
            raise ValueError
        providers = value.get("providers")
        legacy = providers.get("openai-codex") if isinstance(providers, dict) else None
        tokens = legacy.get("tokens") if isinstance(legacy, dict) else None
        pool = value.get("credential_pool")
        entries = pool.get("openai-codex") if isinstance(pool, dict) else None
        current = entries[0] if isinstance(entries, list) and entries and isinstance(entries[0], dict) else None
        legacy_valid = (isinstance(legacy, dict) and legacy.get("auth_mode") == "chatgpt"
                        and isinstance(tokens, dict) and all(
                            isinstance(tokens.get(key), str) and tokens[key].strip()
                            for key in ("access_token", "refresh_token")))
        current_valid = (isinstance(current, dict) and current.get("auth_type") == "oauth"
                         and all(isinstance(current.get(key), str) and current[key].strip()
                                 for key in ("access_token", "refresh_token")))
        if not (legacy_valid or current_valid):
            raise ValueError
    except (ValueError, TypeError, UnicodeError):
        raise ValueError("Hermes OAuth store is malformed") from None


class OpenBaoClient:
    """Minimal KVv2 client; never includes request/response secrets in exceptions."""

    def __init__(self, address: str, role: str, service_account_jwt_path: str | Path, *, timeout_seconds: float = 10.0, kv_path: str = "ace/local/harbor-hermes-oauth") -> None:
        normalized = address.rstrip("/")
        origin = urlsplit(normalized)
        if (origin.hostname not in {"127.0.0.1", "localhost"}
                or origin.username is not None or origin.password is not None):
            raise ValueError("OpenBao address must use the trusted host loopback without URL credentials")
        if not re.fullmatch(r"https?://[^/?#\s]+", normalized):
            raise ValueError("OpenBao address must be an explicit HTTP(S) origin")
        if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}", role):
            raise ValueError("OpenBao Kubernetes role name is invalid")
        if not re.fullmatch(r"[a-z0-9][a-z0-9/-]{0,199}", kv_path):
            raise ValueError("OpenBao KV path is invalid")
        if timeout_seconds <= 0 or timeout_seconds > 60:
            raise ValueError("OpenBao timeout is outside the allowed bound")
        self.address = normalized
        self.role = role
        self.service_account_jwt_path = Path(service_account_jwt_path)
        self.timeout_seconds = timeout_seconds
        self.kv_path = kv_path

    def _request(self, method: str, path: str, *, payload: dict[str, Any] | None = None, token: str | None = None) -> dict[str, Any]:
        body = json.dumps(payload, separators=(",", ":")).encode("utf-8") if payload is not None else None
        headers = {"Accept": "application/json"}
        if body is not None:
            headers["Content-Type"] = "application/json"
        if token is not None:
            headers["X-Vault-Token"] = token
        request = Request(self.address + "/v1/" + path.lstrip("/"), data=body, headers=headers, method=method)
        try:
            with build_opener(ProxyHandler({}), _RejectRedirects()).open(request, timeout=self.timeout_seconds) as response:
                # The documented revoke-self success may have no body (HTTP 204).
                if path == "auth/token/revoke-self" and response.status == 204:
                    return {}
                decoded = json.loads(response.read())
        except HTTPError as exc:
            raise OpenBaoError(f"OpenBao request failed with HTTP {exc.code}") from None
        except (URLError, TimeoutError, OSError, json.JSONDecodeError) as exc:
            raise OpenBaoError(f"OpenBao request failed ({type(exc).__name__})") from None
        if not isinstance(decoded, dict):
            raise OpenBaoError("OpenBao returned a malformed response")
        return decoded

    def login(self) -> OpenBaoLogin:
        path = self.service_account_jwt_path
        try:
            info = path.stat()
            if not stat.S_ISREG(info.st_mode) or info.st_size < 32 or info.st_size > 65536:
                raise ValueError
            jwt = path.read_text(encoding="utf-8").strip()
        except (OSError, ValueError, UnicodeError):
            raise OpenBaoError("Trusted Runner Kubernetes identity is unavailable") from None
        if not re.fullmatch(r"[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+", jwt):
            raise OpenBaoError("Trusted Runner Kubernetes identity is malformed")
        result = self._request("POST", "auth/kubernetes/login", payload={"role": self.role, "jwt": jwt})
        auth = result.get("auth")
        token = auth.get("client_token") if isinstance(auth, dict) else None
        lease = auth.get("lease_duration", 0) if isinstance(auth, dict) else 0
        renewable = auth.get("renewable", False) if isinstance(auth, dict) else False
        if not isinstance(token, str) or not token or type(lease) is not int or lease <= 0 or not isinstance(renewable, bool):
            raise OpenBaoError("OpenBao Kubernetes login returned an invalid lease")
        return OpenBaoLogin(token=token, lease_duration=lease, renewable=renewable)

    def read_workspace_routing_key(self, token: str) -> bytes:
        response = self._request("GET", "kv/data/ace/local/hermes-routing", token=token)
        data = response.get("data")
        data = data.get("data") if isinstance(data, dict) else None
        value = data.get("workspace-routing-key") if isinstance(data, dict) else None
        if not isinstance(value, str) or not re.fullmatch(r"[a-f0-9]{64}", value):
            raise OpenBaoError("OpenBao workspace routing key is malformed")
        return bytes.fromhex(value)

    def read_auth_store(self, token: str) -> tuple[bytes, int]:
        response = self._request("GET", f"kv/data/{self.kv_path}", token=token)
        data = response.get("data")
        data = data.get("data") if isinstance(data, dict) else None
        metadata = response.get("data")
        metadata = metadata.get("metadata") if isinstance(metadata, dict) else None
        raw = data.get("auth_json") if isinstance(data, dict) else None
        version = metadata.get("version") if isinstance(metadata, dict) else None
        if not isinstance(raw, str) or type(version) is not int or version < 1:
            raise OpenBaoError("OpenBao Hermes OAuth record is incomplete")
        try:
            encoded = raw.encode("utf-8")
            validate_auth_store(encoded)
        except (UnicodeError, ValueError):
            raise OpenBaoError("OpenBao Hermes OAuth record is malformed") from None
        return encoded, version

    def _cas_auth_record(self, token: str, expected_version: int, raw: bytes) -> int:
        if type(expected_version) is not int or expected_version < 1:
            raise ValueError("OpenBao CAS version must be positive")
        response = self._request("POST", f"kv/data/{self.kv_path}", token=token,
            payload={"data": {"auth_json": raw.decode("utf-8")}, "options": {"cas": expected_version}})
        data = response.get("data")
        version = data.get("version") if isinstance(data, dict) else None
        if type(version) is not int or version != expected_version + 1:
            raise OpenBaoError("OpenBao did not confirm the OAuth CAS update")
        return version

    def write_auth_store(self, token: str, expected_version: int, raw: bytes) -> int:
        validate_auth_store(raw)
        return self._cas_auth_record(token, expected_version, raw)

    def write_pending_refresh(self, token: str, expected_version: int, raw: bytes) -> int:
        # Fence an uncertain rotation durably BEFORE the native POST. The
        # previous grant remains encrypted in this same KV record for operator
        # recovery, but is no longer an active native auth store. Even a legacy
        # serial Runner rejects this shape instead of replaying a spent token.
        row = single_codex_row(raw)
        if row is None:
            raise OpenBaoError("Shared OAuth refresh requires one bound credential")
        pending = _encode({"ace_harbor_pending_refresh": {
            "id": row["id"], "previous_version": expected_version,
            "previous_auth_json": raw.decode("utf-8")}})
        return self._cas_auth_record(token, expected_version, pending)

    def renew(self, token: str) -> OpenBaoLogin:
        response = self._request("POST", "auth/token/renew-self", token=token, payload={})
        auth = response.get("auth")
        lease = auth.get("lease_duration", 0) if isinstance(auth, dict) else 0
        renewable = auth.get("renewable", False) if isinstance(auth, dict) else False
        if type(lease) is not int or lease <= 0 or not isinstance(renewable, bool):
            raise OpenBaoError("OpenBao token renewal returned an invalid lease")
        return OpenBaoLogin(token=token, lease_duration=lease, renewable=renewable)

    def revoke(self, token: str) -> None:
        self._request("POST", "auth/token/revoke-self", token=token, payload={})

# Only the trusted single-subscription Runner shares a pool row. Multi-account
# stores retain the original serialized path until per-row routing is qualified.
def single_codex_row(raw: bytes) -> dict[str, Any] | None:
    validate_auth_store(raw)
    store = json.loads(raw)
    rows = (store.get("credential_pool") or {}).get("openai-codex")
    if not isinstance(rows, list) or len(rows) != 1:
        return None
    row = rows[0]
    if (not isinstance(row, dict) or row.get("auth_type") != "oauth"
            or not isinstance(row.get("id"), str)
            or not re.fullmatch(r"[a-zA-Z0-9_-]{1,128}", row["id"])
            or any(not isinstance(row.get(k), str) or not row[k] for k in ("access_token", "refresh_token"))
            or (store.get("providers") or {}).get("openai-codex")):
        return None
    return row


def _pair(row: dict[str, Any]) -> tuple[str, str]:
    return row["access_token"], row["refresh_token"]


def _encode(store: dict[str, Any]) -> bytes:
    return (json.dumps(store, separators=(",", ":"), sort_keys=True) + chr(10)).encode("utf-8")


# Execute the actual pinned Hermes native implementation, not a second OAuth
# client. The private pipe carries credentials; argv, env, and logs do not.
_NATIVE_AUTH_OPERATION = """
import json, sys
from hermes_cli.auth import refresh_codex_oauth_pure, _merge_pool_row_generation
from agent.credential_pool import _codex_principal_identity
from hermes_cli.auth_constants import AuthError
request = json.load(sys.stdin)
try:
    if request["operation"] == "refresh":
        row, observed = request["row"], request["observed"]
        if (row["access_token"], row["refresh_token"]) != (observed["access_token"], observed["refresh_token"]):
            principal = _codex_principal_identity(row["access_token"])
            if principal is None or principal != _codex_principal_identity(observed["access_token"]):
                raise AuthError("Shared credential principal changed", provider="openai-codex", code="harbor_principal_changed", retryable=False)
            result = {k: row[k] for k in ("access_token", "refresh_token", "last_refresh") if k in row}
        else:
            result = refresh_codex_oauth_pure(row["access_token"], row["refresh_token"],
                                             timeout_seconds=observed["timeout_seconds"])
    else:
        row, local = request["row"], request["local"]
        result = _merge_pool_row_generation(local, row, "openai-codex",
                    base_pair=(local["access_token"], local["refresh_token"]))
    print(json.dumps(result, separators=(",", ":")))
except AuthError as error:
    print(json.dumps({"error": True, "code": error.code, "relogin_required": error.relogin_required,
                      "retry_after": error.retry_after, "retryable": error.retryable}))
"""


def native_auth_operation(request: dict[str, Any]) -> dict[str, Any]:
    import os
    import subprocess
    env = dict(os.environ)
    env.pop("ACE_HARBOR_SHARED_OAUTH_ID", None)
    try:
        process = subprocess.run(
            ["/opt/hermes/bin/python", "-I", "-c", _NATIVE_AUTH_OPERATION],
            input=json.dumps(request), text=True, stdout=subprocess.PIPE,
            stderr=subprocess.PIPE, env=env, timeout=75, check=False)
        result = json.loads(process.stdout)
        if process.returncode or not isinstance(result, dict):
            raise ValueError
        return result
    except (OSError, ValueError, subprocess.SubprocessError):
        raise OpenBaoError("Native Hermes OAuth operation failed") from None


async def rotate_shared_codex(client, lease, request, *, native_operation=native_auth_operation):
    """Short read/refresh/CAS transaction, with stale-observer adoption.

    Refresh is serialized with the existing serial Runner and all other
    refreshers. Never return a rotated pair until the authoritative CAS
    commits. Never retry a token POST after an uncertain rotation.
    """
    import asyncio
    if (not isinstance(request, dict)
            or set(request) != {"id", "access_token", "refresh_token", "timeout_seconds"}
            or any(not isinstance(request.get(k), str) or not request[k] or len(request[k]) > 65536
                   for k in ("id", "access_token", "refresh_token"))
            or type(request["timeout_seconds"]) not in (int, float)
            or not 0 < request["timeout_seconds"] <= 60):
        raise OpenBaoError("Invalid shared Codex refresh request")
    token = ""
    try:
        async with lease:
            login = await asyncio.to_thread(client.login)
            token = login.token
            raw, version = await asyncio.to_thread(client.read_auth_store, token)
            row = single_codex_row(raw)
            if row is None or row["id"] != request["id"]:
                raise OpenBaoError("Shared Codex credential identity changed")
            lease.assert_held()
            rotating = _pair(row) == _pair(request)
            if rotating:
                version = await asyncio.to_thread(client.write_pending_refresh, token, version, raw)
                lease.assert_held()
            result = await asyncio.to_thread(native_operation, {"operation": "refresh", "row": row, "observed": request})
            if result.get("error"):
                # The native 429 classification explicitly guarantees no
                # rotation. Other failures can be ambiguous: retain the
                # durable fence, never replay the old refresh token.
                if rotating and result.get("code") == "codex_rate_limited":
                    lease.assert_held()
                    await asyncio.to_thread(client.write_auth_store, token, version, raw)
                return result
            if any(not isinstance(result.get(k), str) or not result[k]
                   for k in ("access_token", "refresh_token")):
                raise OpenBaoError("Native refresh returned invalid credentials")
            lease.assert_held()
            if rotating:
                store = json.loads(raw)
                updated = single_codex_row(raw)
                updated.update({k: result[k] for k in ("access_token", "refresh_token", "last_refresh") if k in result})
                for k in ("last_status", "last_status_at", "last_error_code", "last_error_reason",
                          "last_error_message", "last_error_reset_at", "failure_reason", "status_cleared_at"):
                    updated.pop(k, None)
                store["credential_pool"]["openai-codex"] = [updated]
                await asyncio.to_thread(client.write_auth_store, token, version, _encode(store))
                lease.assert_held()
            elif _pair(result) != _pair(row):
                raise OpenBaoError("Native refresh unexpectedly rotated a stale observer")
            return result
    finally:
        try:
            if token:
                await asyncio.to_thread(client.revoke, token)
        finally:
            await lease.close()


@dataclass
class OpenBaoOAuthStoreSession:
    """Hold one cluster-wide refresh Lease and stage Hermes OAuth in memory only."""

    client: OpenBaoClient
    lease: Any
    auth_path: Path
    token: str = field(default="", repr=False)
    initial_auth: bytes = field(default=b"", repr=False)
    version: int = 0
    lease_duration: int = 0
    _stop: Any = field(default=None, repr=False)
    _renewal_task: Any = field(default=None, repr=False)
    _renewal_error: BaseException | None = field(default=None, repr=False)
    _entered: bool = False
    _authoritative_auth: bytes = field(default=b"", repr=False)
    _parallel_identity: str | None = None

    async def __aenter__(self) -> "OpenBaoOAuthStoreSession":
        import asyncio
        import os
        import uuid

        await self.lease.acquire()
        try:
            await self.lease.start_heartbeat()
            login = await asyncio.to_thread(self.client.login)
            if not login.renewable:
                raise OpenBaoError("OpenBao Runner token is not renewable")
            self.token = login.token
            self.lease_duration = login.lease_duration
            self.initial_auth, self.version = await asyncio.to_thread(self.client.read_auth_store, self.token)
            validate_auth_store(self.initial_auth)
            self._authoritative_auth = self.initial_auth
            parent = self.auth_path.parent
            parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            info = parent.lstat()
            if not stat.S_ISDIR(info.st_mode):
                raise OpenBaoError("Hermes memory profile is not a private directory")
            os.chmod(parent, 0o700)
            temporary = parent / (".auth-" + uuid.uuid4().hex + ".tmp")
            flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0)
            descriptor = os.open(temporary, flags, 0o600)
            try:
                os.write(descriptor, self.initial_auth)
                os.fsync(descriptor)
            finally:
                os.close(descriptor)
            os.replace(temporary, self.auth_path)
            os.chmod(self.auth_path, 0o600)
            self._stop = asyncio.Event()
            self._renewal_task = asyncio.create_task(self._renew_token())
            self._entered = True
            return self
        except BaseException:
            await self._cleanup(release=True, writeback=False)
            raise

    async def enable_parallel(self) -> str | None:
        """Commit the native staged pool once, then release the refresh Lease.

        The exact reviewed native refresh seam is enabled by the trusted
        launcher only after this returns. Legacy multi-row sessions stay serial.
        """
        import asyncio
        self.assert_healthy()
        current = self.auth_path.read_bytes()
        row = single_codex_row(current)
        if row is None:
            return None
        if current != self._authoritative_auth:
            self.version = await asyncio.to_thread(
                self.client.write_auth_store, self.token, self.version, current)
        self.initial_auth = current
        await self.lease.release()
        self._parallel_identity = row["id"]
        return row["id"]

    async def _write_parallel_status(self) -> None:
        """Merge native cooldown metadata, never write back a stale grant."""
        import asyncio
        current = self.auth_path.read_bytes()
        local = single_codex_row(current)
        initial = single_codex_row(self.initial_auth)
        if local is None or initial is None or local["id"] != self._parallel_identity:
            raise OpenBaoError("Shared Codex local credential identity changed")
        fields = ("last_status", "last_status_at", "last_error_code", "last_error_reason",
                  "last_error_message", "last_error_reset_at", "status_cleared_at",
                  "failure_reason", "model_cooldowns")
        if all(local.get(k) == initial.get(k) for k in fields):
            return
        async with self.lease:
            raw, version = await asyncio.to_thread(self.client.read_auth_store, self.token)
            disk = single_codex_row(raw)
            if disk is None or disk["id"] != self._parallel_identity:
                raise OpenBaoError("Shared Codex authoritative credential identity changed")
            merged = await asyncio.to_thread(native_auth_operation,
                {"operation": "merge", "row": disk, "local": local})
            if merged.get("error") or _pair(merged) != _pair(disk):
                raise OpenBaoError("Native cooldown merge attempted to change credential generation")
            updated = dict(disk)
            for k in fields:
                if k in merged:
                    updated[k] = merged[k]
                else:
                    updated.pop(k, None)
            if updated != disk:
                store = json.loads(raw)
                store["credential_pool"]["openai-codex"] = [updated]
                self.lease.assert_held()
                await asyncio.to_thread(self.client.write_auth_store, self.token, version, _encode(store))

    async def _renew_token(self) -> None:
        import asyncio
        while not self._stop.is_set():
            delay = max(1.0, self.lease_duration / 2)
            try:
                await asyncio.wait_for(self._stop.wait(), timeout=delay)
                return
            except TimeoutError:
                pass
            try:
                renewed = await asyncio.to_thread(self.client.renew, self.token)
                if not renewed.renewable:
                    raise OpenBaoError("OpenBao Runner token renewal was rejected")
                self.lease_duration = renewed.lease_duration
            except asyncio.CancelledError:
                raise
            except BaseException as error:
                self._renewal_error = error
                self.lease.lost.set()
                return

    def assert_healthy(self) -> None:
        if not self._entered:
            raise OpenBaoError("OpenBao Hermes OAuth transaction is not active")
        if self._renewal_error is not None:
            raise OpenBaoError("OpenBao Runner token renewal failed") from None
        try:
            if self._parallel_identity is None:
                self.lease.assert_held()
            elif self.lease.lost.is_set():
                raise RuntimeError("Parallel session lost its credential transaction")
        except Exception:
            raise OpenBaoError("Harbor OAuth refresh Lease was lost") from None

    async def _cleanup(self, *, release: bool, writeback: bool) -> None:
        import asyncio
        import os

        errors: list[BaseException] = []
        if writeback and self.token and self.auth_path.is_file() and not self.auth_path.is_symlink():
            try:
                self.assert_healthy()
                if self._parallel_identity is not None:
                    await self._write_parallel_status()
                else:
                    current = self.auth_path.read_bytes()
                    validate_auth_store(current)
                    if current != self.initial_auth:
                        await asyncio.to_thread(self.client.write_auth_store, self.token, self.version, current)
            except BaseException as error:
                errors.append(error)
        if self._stop is not None:
            self._stop.set()
        if self._renewal_task is not None:
            self._renewal_task.cancel()
            try:
                await self._renewal_task
            except asyncio.CancelledError:
                pass
            except BaseException as error:
                errors.append(error)
            self._renewal_task = None
        if self.token:
            try:
                await asyncio.to_thread(self.client.revoke, self.token)
            except BaseException as error:
                errors.append(error)
            self.token = ""
        try:
            info = self.auth_path.lstat()
            if stat.S_ISREG(info.st_mode):
                self.auth_path.unlink()
        except FileNotFoundError:
            pass
        except BaseException as error:
            errors.append(error)
        if release and self._parallel_identity is None:
            try:
                await self.lease.release()
            except BaseException as error:
                errors.append(error)
        close_lease_client = getattr(self.lease, "close", None)
        if close_lease_client is not None:
            try:
                await close_lease_client()
            except BaseException as error:
                errors.append(error)
        self._entered = False
        if errors:
            raise OpenBaoError("OpenBao Hermes OAuth transaction cleanup failed") from None

    async def __aexit__(self, exc_type, exc, traceback) -> bool:
        await self._cleanup(release=True, writeback=True)
        return False


async def _refresh_main(request: dict[str, Any]) -> dict[str, Any]:
    import os
    import sys
    # -I excludes PYTHONPATH; import only the immutable Runner source.
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    from kubernetes import client as kube_client, config as kube_config
    from scripts.harbor_oauth_lease import KubernetesLeaseLock
    if request.get("id") != os.environ.get("ACE_HARBOR_SHARED_OAUTH_ID"):
        raise OpenBaoError("Shared refresh is not bound to the active Runner")
    configuration = kube_client.Configuration()
    kube_config.load_incluster_config(client_configuration=configuration)
    api = kube_client.CoordinationV1Api(api_client=kube_client.ApiClient(configuration=configuration))
    lock = KubernetesLeaseLock(api, os.environ["ACE_HARBOR_TRUSTED_NAMESPACE"],
                              lease_seconds=120, acquire_timeout_seconds=60)
    client = OpenBaoClient(os.environ["ACE_HARBOR_OPENBAO_ADDR"],
                           os.environ["ACE_HARBOR_OPENBAO_ROLE"],
                           os.environ.get("ACE_HARBOR_SERVICE_ACCOUNT_JWT",
                                          "/var/run/secrets/kubernetes.io/serviceaccount/token"),
                           kv_path=os.environ.get("ACE_HARBOR_OPENBAO_KV_PATH", "ace/local/harbor-hermes-oauth"))
    return await rotate_shared_codex(client, lock, request)


if __name__ == "__main__":
    import asyncio
    import sys
    try:
        if sys.argv[1:] != ["refresh"]:
            raise OpenBaoError("Invalid shared OAuth operation")
        request = json.loads(sys.stdin.read(196608))
        if not isinstance(request, dict):
            raise OpenBaoError("Invalid shared OAuth request")
        result = asyncio.run(_refresh_main(request))
        print(json.dumps(result, separators=(",", ":")))
    except BaseException:
        # Never include exceptions, provider responses or request data.
        print('{"error":true,"code":"harbor_refresh_failed","retryable":false}')
