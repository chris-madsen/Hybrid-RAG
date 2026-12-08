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

    def write_auth_store(self, token: str, expected_version: int, raw: bytes) -> int:
        if type(expected_version) is not int or expected_version < 1:
            raise ValueError("OpenBao CAS version must be positive")
        validate_auth_store(raw)
        response = self._request("POST", f"kv/data/{self.kv_path}", token=token, payload={"data": {"auth_json": raw.decode("utf-8")}, "options": {"cas": expected_version}})
        data = response.get("data")
        version = data.get("version") if isinstance(data, dict) else None
        if type(version) is not int or version != expected_version + 1:
            raise OpenBaoError("OpenBao did not confirm the OAuth CAS update")
        return version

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
            self.lease.assert_held()
        except Exception:
            raise OpenBaoError("Harbor OAuth refresh Lease was lost") from None

    async def _cleanup(self, *, release: bool, writeback: bool) -> None:
        import asyncio
        import os

        errors: list[BaseException] = []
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
        if writeback and self.token and self.auth_path.is_file() and not self.auth_path.is_symlink():
            try:
                self.assert_healthy()
                current = self.auth_path.read_bytes()
                validate_auth_store(current)
                if current != self.initial_auth:
                    await asyncio.to_thread(self.client.write_auth_store, self.token, self.version, current)
            except BaseException as error:
                errors.append(error)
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
        if release:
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
