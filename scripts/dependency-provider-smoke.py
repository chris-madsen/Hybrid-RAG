#!/usr/bin/env python3
"""Offline dependency smoke tests; no remote model, workspace or credentials."""
from importlib import metadata
from pathlib import Path
import sys
import tomllib


def provider():
    import certifi
    import httpcore2
    import httpx
    import httpx2
    import ssl
    from graphiti_core.driver.falkordb_driver import FalkorDriver

    root = Path(__file__).resolve().parents[1]
    with (root / "pyproject.toml").open("rb") as manifest:
        pins = set(tomllib.load(manifest)["project"]["dependencies"])
    # The reference Harbor CLI is intentionally absent from the provider mirror.
    expected = {pin for pin in pins if not pin.startswith("harbor==")}
    mirror = {
        line.strip()
        for line in (root / "requirements-provider.txt").read_text().splitlines()
        if line.strip() and not line.lstrip().startswith("#")
    }
    if mirror != expected:
        raise SystemExit("requirements-provider.txt does not match the host provider pins")
    for pin in expected:
        name, separator, version = pin.partition("==")
        if not separator or metadata.version(name.split("[", 1)[0]) != version:
            raise SystemExit(f"Installed provider dependency does not match {pin}")
    context = ssl.create_default_context(cafile=certifi.where())
    assert context.get_ca_certs()
    assert callable(FalkorDriver)
    assert httpcore2 and httpx2
    # Exercise HTTPX request/response semantics without opening any socket.
    def handler(request):
        assert request.method == "POST"
        assert request.url.path == "/fixture"
        assert request.read() == b'{"value":7}'
        return httpx.Response(200, json={"accepted": True})
    with httpx.Client(transport=httpx.MockTransport(handler), verify=context, trust_env=False) as client:
        response = client.post("https://example.invalid/fixture", json={"value": 7})
        response.raise_for_status()
        assert response.json() == {"accepted": True}


if __name__ == "__main__":
    if sys.argv[1:] != ["provider"]:
        raise SystemExit("Usage: dependency-provider-smoke.py provider")
    provider()
    print("Dependency environment smoke PASS:", sys.argv[1])
