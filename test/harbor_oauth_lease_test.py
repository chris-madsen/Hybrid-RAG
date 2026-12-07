from __future__ import annotations

import asyncio
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from scripts.harbor_oauth_lease import KubernetesLeaseLock, LeaseLostError


class ApiError(Exception):
    def __init__(self, status):
        self.status = status


@dataclass
class Metadata:
    name: str
    namespace: str
    resource_version: str = "1"


@dataclass
class Spec:
    holder_identity: str
    lease_duration_seconds: int
    acquire_time: datetime
    renew_time: datetime
    lease_transitions: int = 0


@dataclass
class Lease:
    metadata: Metadata
    spec: Spec


class FakeApiClient:
    def __init__(self):
        self.closed = False

    def close(self):
        self.closed = True


class FakeLeaseApi:
    def __init__(self):
        self.value = None
        self.fail_replace = False

    def read_namespaced_lease(self, name, namespace):
        if self.value is None:
            raise ApiError(404)
        return self.value

    def create_namespaced_lease(self, namespace, body):
        if self.value is not None:
            raise ApiError(409)
        self.value = body
        return body

    def replace_namespaced_lease(self, name, namespace, body):
        if self.fail_replace:
            raise ApiError(409)
        if isinstance(body, dict):
            metadata = body["metadata"]
            current_metadata = self.value["metadata"]
            if metadata.get("resourceVersion") != current_metadata.get("resourceVersion"):
                raise ApiError(409)
            metadata["resourceVersion"] = str(int(current_metadata.get("resourceVersion", "1")) + 1)
        else:
            if self.value is None or body.metadata.resource_version != self.value.metadata.resource_version:
                raise ApiError(409)
            body.metadata.resource_version = str(int(self.value.metadata.resource_version) + 1)
        self.value = body
        return body


class HarborOAuthLeaseTests(unittest.IsolatedAsyncioTestCase):
    async def test_acquires_and_releases_without_deleting_the_lease(self):
        now = datetime.now(timezone.utc)
        api = FakeLeaseApi()
        lock = KubernetesLeaseLock(api, "ace-harbor-trusted", now=lambda: now, heartbeat_seconds=15)
        async with lock:
            self.assertEqual(api.value["spec"]["holderIdentity"], lock.identity)
            self.assertEqual(api.value["metadata"]["name"], "ace-harbor-oauth-refresh")
        self.assertEqual(api.value["spec"]["holderIdentity"], "")
        self.assertIsNotNone(api.value)

    async def test_closes_its_owned_api_client_after_release(self):
        api = FakeLeaseApi()
        api.api_client = FakeApiClient()
        lock = KubernetesLeaseLock(api, "ace-harbor-trusted")
        await lock.close()
        self.assertTrue(api.api_client.closed)

    async def test_waits_until_an_existing_lease_expires(self):
        now = [datetime.now(timezone.utc)]
        api = FakeLeaseApi()
        api.value = Lease(
            Metadata("ace-harbor-oauth-refresh", "ace-harbor-trusted"),
            Spec("another-runner", 2, now[0], now[0], 0),
        )

        async def advance(_seconds):
            now[0] += timedelta(seconds=1)

        lock = KubernetesLeaseLock(api, "ace-harbor-trusted", now=lambda: now[0],
                                   sleep=advance, heartbeat_seconds=15, acquire_timeout_seconds=5)
        async with lock:
            self.assertEqual(api.value.spec.holder_identity, lock.identity)
            self.assertEqual(api.value.spec.lease_transitions, 1)

    async def test_heartbeat_conflict_marks_lock_lost_and_fails_closed(self):
        api = FakeLeaseApi()
        lock = KubernetesLeaseLock(
            api, "ace-harbor-trusted", heartbeat_seconds=0.01,
            sleep=lambda _: asyncio.sleep(0),
        )
        await lock.acquire()
        await lock.start_heartbeat()
        api.fail_replace = True
        await asyncio.wait_for(lock.lost.wait(), 1)
        with self.assertRaises(LeaseLostError):
            lock.assert_held()
        api.fail_replace = False
        await lock.release()


if __name__ == "__main__":
    unittest.main()
