from __future__ import annotations

import json
import tempfile
import threading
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


if __name__ == "__main__":
    unittest.main()
