from __future__ import annotations

import asyncio
import json
import tempfile
import threading
import tempfile
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from scripts.harbor_openbao_oauth import OpenBaoClient, OpenBaoError, validate_auth_store


VALID_AUTH = {"credential_pool": {"openai-codex": [{"auth_type": "oauth", "access_token": "synthetic-access", "refresh_token": "synthetic-refresh"}]}}


class OpenBaoFixture(BaseHTTPRequestHandler):
    requests = []
    conflict = False

    def log_message(self, *_args):
        return

    def _respond(self, status: int, value: dict):
        body = json.dumps(value).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("Content-Length", "0")))
        payload = json.loads(body or b"{}")
        type(self).requests.append(("POST", self.path, self.headers.get("X-Vault-Token"), payload))
        if self.path == "/v1/auth/kubernetes/login":
            self._respond(200, {"auth": {"client_token": "fixture-openbao-token", "lease_duration": 60, "renewable": True}})
        elif self.path == "/v1/kv/data/ace/local/harbor-hermes-oauth":
            if type(self).conflict:
                self._respond(409, {"errors": ["stale CAS synthetic-refresh"]})
            else:
                self._respond(200, {"data": {"version": 8}})
        elif self.path == "/v1/auth/token/revoke-self":
            self.send_response(204)
            self.end_headers()
        else:
            self._respond(404, {"errors": ["not found"]})

    def do_GET(self):
        type(self).requests.append(("GET", self.path, self.headers.get("X-Vault-Token"), None))
        if self.path == "/v1/kv/data/ace/local/harbor-hermes-oauth":
            self._respond(200, {"data": {"data": {"auth_json": json.dumps(VALID_AUTH)}, "metadata": {"version": 7}}})
        elif self.path == "/v1/kv/data/ace/local/hermes-routing":
            self._respond(200, {"data": {"data": {"workspace-routing-key": "ab" * 32}, "metadata": {"version": 4}}})
        else:
            self._respond(404, {"errors": ["not found"]})


class OpenBaoOAuthTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        OpenBaoFixture.requests = []
        OpenBaoFixture.conflict = False
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), OpenBaoFixture)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.address = f"http://127.0.0.1:{cls.server.server_port}"

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=2)

    def setUp(self):
        OpenBaoFixture.requests = []
        OpenBaoFixture.conflict = False
        self.temp = tempfile.TemporaryDirectory()
        self.jwt = Path(self.temp.name) / "service-account.jwt"
        self.jwt.write_text("eyJhbGciOiJub25lIn0.eyJzdWIiOiJzeW50aGV0aWMifQ.c2ln", encoding="utf-8")
        self.client = OpenBaoClient(self.address, "ace-harbor-hermes-oauth", self.jwt, timeout_seconds=2)

    def tearDown(self):
        self.temp.cleanup()

    def test_openbao_origin_is_loopback_only(self):
        for address in (
            "https://attacker.example",
            f"http://user:secret@127.0.0.1:{self.server.server_port}",
            f"http://user@localhost:{self.server.server_port}",
        ):
            with self.subTest(address=address), self.assertRaises(ValueError):
                OpenBaoClient(address, "ace-harbor-hermes-oauth", self.jwt)

    def test_projected_service_account_token_symlink_is_readable(self):
        target = Path(self.temp.name) / "rotated-token"
        target.write_text(self.jwt.read_text(encoding="utf-8"), encoding="utf-8")
        self.jwt.unlink()
        self.jwt.symlink_to(target)
        self.assertEqual(self.client.login().lease_duration, 60)

    def test_workspace_routing_key_reads_only_the_pinned_openbao_property(self):
        login = self.client.login()
        self.assertEqual(self.client.read_workspace_routing_key(login.token), bytes.fromhex("ab" * 32))
        reads = [row for row in OpenBaoFixture.requests
                 if row[0] == "GET" and row[1] == "/v1/kv/data/ace/local/hermes-routing"]
        self.assertEqual(len(reads), 1)
        self.assertEqual(reads[0][2], "fixture-openbao-token")
        self.assertEqual(reads[0][3], None)

    def test_auth_json_validation_accepts_both_upstream_store_shapes(self):
        validate_auth_store(json.dumps(VALID_AUTH).encode())
        legacy = {"providers": {"openai-codex": {"auth_mode": "chatgpt", "tokens": {"access_token": "a", "refresh_token": "r"}}}}
        validate_auth_store(json.dumps(legacy).encode())

    def test_openbao_login_read_cas_write_and_revoke_stay_token_free_in_diagnostics(self):
        login = self.client.login()
        auth, version = self.client.read_auth_store(login.token)
        validate_auth_store(auth)
        updated = json.dumps(VALID_AUTH).encode()
        self.client.write_auth_store(login.token, version, updated)
        self.client.revoke(login.token)
        self.assertEqual(version, 7)
        self.assertEqual(OpenBaoFixture.requests[0][1], "/v1/auth/kubernetes/login")
        self.assertEqual(OpenBaoFixture.requests[0][3], {"role": "ace-harbor-hermes-oauth", "jwt": "eyJhbGciOiJub25lIn0.eyJzdWIiOiJzeW50aGV0aWMifQ.c2ln"})
        writes = [r for r in OpenBaoFixture.requests if r[1] == "/v1/kv/data/ace/local/harbor-hermes-oauth" and r[0] == "POST"]
        self.assertEqual(len(writes), 1)
        self.assertEqual(writes[0][2], "fixture-openbao-token")
        self.assertEqual(writes[0][3]["options"], {"cas": 7})
        self.assertNotIn("fixture-openbao-token", repr(self.client))
        self.assertEqual(OpenBaoFixture.requests[-1][1], "/v1/auth/token/revoke-self")
        with self.assertRaises(ValueError):
            self.client.write_auth_store(login.token, True, updated)

    def test_cas_conflict_fails_closed_without_echoing_openbao_response(self):
        OpenBaoFixture.conflict = True
        login = self.client.login()
        with self.assertRaises(OpenBaoError) as caught:
            self.client.write_auth_store(login.token, 7, json.dumps(VALID_AUTH).encode())
        self.assertNotIn("synthetic-refresh", str(caught.exception))
        self.assertNotIn("fixture-openbao-token", str(caught.exception))

    def test_malformed_auth_store_is_rejected_without_fallback(self):
        malformed = {"credential_pool": {"openai-codex": [{"auth_type": "oauth",
            "access_token": {"not": "a token"}, "refresh_token": "fixture"}]}}
        for value in [b"{}", b"not-json", b"[]", json.dumps(malformed)]:
            with self.subTest(value=value), self.assertRaises(ValueError):
                validate_auth_store(value)



class FakeOAuthLock:
    def __init__(self):
        self.lost = asyncio.Event()
        self.released = False
        self.closed = False
    async def acquire(self): pass
    async def start_heartbeat(self): pass
    def assert_held(self):
        if self.lost.is_set(): raise RuntimeError("lease lost")
    async def release(self): self.released = True
    async def close(self): self.closed = True

class FakeOAuthClient:
    def __init__(self, raw):
        from scripts.harbor_openbao_oauth import OpenBaoLogin
        self.raw, self.writes, self.revoked = raw, [], []
        self.login_result = OpenBaoLogin("fixture-openbao-token", 60, True)
    def login(self): return self.login_result
    def read_auth_store(self, token):
        assert token == "fixture-openbao-token"
        return self.raw, 7
    def write_auth_store(self, token, version, raw):
        self.writes.append((token, version, raw))
        return version + 1
    def renew(self, token): return self.login_result
    def revoke(self, token): self.revoked.append(token)

class OpenBaoOAuthStoreSessionTests(unittest.IsolatedAsyncioTestCase):
    async def test_stages_rotated_auth_only_in_runner_memory_and_cas_writes_then_cleans(self):
        from scripts.harbor_openbao_oauth import OpenBaoOAuthStoreSession
        initial = json.dumps({"providers": {"openai-codex": {
            "auth_mode": "chatgpt", "tokens": {"access_token": "a", "refresh_token": "r"}}}}).encode()
        updated = json.dumps({"providers": {"openai-codex": {
            "auth_mode": "chatgpt", "tokens": {"access_token": "b", "refresh_token": "s"}}}}).encode()
        with tempfile.TemporaryDirectory() as directory:
            auth_path = Path(directory) / "auth.json"
            client, lease = FakeOAuthClient(initial), FakeOAuthLock()
            async with OpenBaoOAuthStoreSession(client, lease, auth_path):
                self.assertEqual(auth_path.read_bytes(), initial)
                self.assertEqual(auth_path.stat().st_mode & 0o777, 0o600)
                auth_path.write_bytes(updated)
            self.assertEqual(client.writes, [("fixture-openbao-token", 7, updated)])
            self.assertEqual(client.revoked, ["fixture-openbao-token"])
            self.assertTrue(lease.released)
            self.assertTrue(lease.closed)
            self.assertFalse(auth_path.exists())

    async def test_lease_loss_fails_closed_and_still_revokes_and_removes_auth(self):
        from scripts.harbor_openbao_oauth import OpenBaoOAuthStoreSession
        initial = json.dumps({"providers": {"openai-codex": {
            "auth_mode": "chatgpt", "tokens": {"access_token": "a", "refresh_token": "r"}}}}).encode()
        with tempfile.TemporaryDirectory() as directory:
            auth_path = Path(directory) / "auth.json"
            client, lease = FakeOAuthClient(initial), FakeOAuthLock()
            with self.assertRaises(OpenBaoError):
                async with OpenBaoOAuthStoreSession(client, lease, auth_path) as session:
                    lease.lost.set()
                    with self.assertRaises(OpenBaoError): session.assert_healthy()
            self.assertEqual(client.writes, [])
            self.assertEqual(client.revoked, ["fixture-openbao-token"])
            self.assertFalse(auth_path.exists())

class ParallelOAuthTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        from harbor_oauth_lease_test import FakeLeaseApi
        self.api = FakeLeaseApi()
        self.row = {"id": "test-subscription", "auth_type": "oauth",
                    "access_token": "fixture-a", "refresh_token": "fixture-r"}
        self.raw = json.dumps({"credential_pool": {"openai-codex": [self.row]}}).encode()
        self.client = FakeOAuthClient(self.raw)
        self.client.version = 7
        def read(token):
            try:
                validate_auth_store(self.client.raw)
            except ValueError:
                raise OpenBaoError("Uncertain refresh is fenced") from None
            return self.client.raw, self.client.version
        def write(token, version, raw):
            if version != self.client.version:
                raise OpenBaoError("CAS conflict")
            self.client.writes.append((token, version, raw))
            self.client.raw = raw
            self.client.version += 1
            return self.client.version
        self.client.read_auth_store = read
        self.client.write_auth_store = write
        def pending(token, version, raw):
            return write(token, version, json.dumps({"ace_harbor_pending_refresh": {
                "previous_auth_json": raw.decode()}}).encode())
        self.client.write_pending_refresh = pending
        self.rotations = 0

    def lock(self):
        from scripts.harbor_oauth_lease import KubernetesLeaseLock
        return KubernetesLeaseLock(self.api, "ace-harbor-trusted", acquire_timeout_seconds=4,
                                  sleep=lambda _: asyncio.sleep(0.005), heartbeat_seconds=15)

    def request(self, **overrides):
        return {**{k: self.row[k] for k in ("id", "access_token", "refresh_token")},
                "timeout_seconds": 20, **overrides}

    def native(self, request):
        row, observed = request["row"], request["observed"]
        if row["refresh_token"] != observed["refresh_token"]:
            return {k: row[k] for k in ("access_token", "refresh_token")}
        self.rotations += 1
        import time
        time.sleep(0.03)
        return {"access_token": "fixture-b", "refresh_token": "fixture-s", "last_refresh": "now"}

    async def test_parallel_sessions_overlap_and_one_refresh_is_committed(self):
        from scripts.harbor_openbao_oauth import OpenBaoOAuthStoreSession, rotate_shared_codex
        with tempfile.TemporaryDirectory() as directory:
            p = Path(directory)
            one = OpenBaoOAuthStoreSession(self.client, self.lock(), p / "one/auth.json")
            two = OpenBaoOAuthStoreSession(self.client, self.lock(), p / "two/auth.json")
            async with one:
                self.assertEqual(await one.enable_parallel(), self.row["id"])
                async with two:
                    self.assertEqual(await two.enable_parallel(), self.row["id"])
                    # Both session contexts remain active without holding the lease.
                    one.assert_healthy()
                    two.assert_healthy()
                    self.assertEqual(self.api.value["spec"]["holderIdentity"], "")
                    results = await asyncio.gather(*(
                        rotate_shared_codex(self.client, self.lock(), self.request(), native_operation=self.native)
                        for _ in range(2)))
                    self.assertEqual(self.rotations, 1)
                    self.assertEqual({r["refresh_token"] for r in results}, {"fixture-s"})
                    self.assertEqual(len(self.client.writes), 2)
                    self.assertEqual(self.api.value["spec"]["holderIdentity"], "")
                one.assert_healthy()
            # Both sessions exited using old local snapshots; neither reverted the chain.
            self.assertEqual(len(self.client.writes), 2)
            self.assertEqual(json.loads(self.client.raw)["credential_pool"]["openai-codex"][0]["refresh_token"], "fixture-s")
            self.assertFalse(one.auth_path.exists())
            self.assertFalse(two.auth_path.exists())

    async def test_stale_identity_rejected_before_provider_operation(self):
        from scripts.harbor_openbao_oauth import rotate_shared_codex
        with self.assertRaises(OpenBaoError):
            await rotate_shared_codex(self.client, self.lock(), self.request(id="wrong"), native_operation=self.native)
        self.assertEqual(self.rotations, 0)
        self.assertEqual(self.client.writes, [])
        self.assertEqual(self.api.value["spec"]["holderIdentity"], "")

    async def test_cas_failure_never_returns_rotated_pair(self):
        from scripts.harbor_openbao_oauth import rotate_shared_codex
        def conflict(*_):
            raise OpenBaoError("CAS conflict")
        self.client.write_auth_store = conflict
        with self.assertRaises(OpenBaoError):
            await rotate_shared_codex(self.client, self.lock(), self.request(), native_operation=self.native)
        self.assertEqual(self.rotations, 1)
        self.assertEqual(self.api.value["spec"]["holderIdentity"], "")
        # An uncertain final CAS leaves a durable unusable active record.
        # Neither a waiting refresh nor a new serial session may replay it.
        with self.assertRaises(OpenBaoError):
            await rotate_shared_codex(self.client, self.lock(), self.request(), native_operation=self.native)
        self.assertEqual(self.rotations, 1)

    async def test_provider_rate_limit_restores_original_without_retry(self):
        from scripts.harbor_openbao_oauth import rotate_shared_codex
        failure = {"error": True, "code": "codex_rate_limited", "retry_after": 15}
        calls = []
        def native(request):
            calls.append(request["operation"])
            return failure
        result = await rotate_shared_codex(self.client, self.lock(), self.request(), native_operation=native)
        self.assertEqual(result, failure)
        self.assertEqual(calls, ["refresh"])
        self.assertEqual(len(self.client.writes), 2)
        self.assertEqual(self.client.raw, self.raw)

    async def test_multi_row_store_preserves_serial_mode(self):
        from scripts.harbor_openbao_oauth import OpenBaoOAuthStoreSession
        store = json.loads(self.raw)
        store["credential_pool"]["openai-codex"].append({**self.row, "id": "other"})
        self.client.raw = json.dumps(store).encode()
        with tempfile.TemporaryDirectory() as directory:
            async with OpenBaoOAuthStoreSession(self.client, self.lock(), Path(directory) / "auth.json") as session:
                self.assertIsNone(await session.enable_parallel())
                self.assertEqual(self.api.value["spec"]["holderIdentity"], session.lease.identity)
            self.assertEqual(self.client.writes, [])


if __name__ == "__main__":
    unittest.main()
