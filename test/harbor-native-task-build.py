"""Real build-only conformance for the pinned upstream Kubernetes provider.

Reuse its direct and Compose build paths, not a local Harbor backend. This
does not claim that a mutable tag can be admitted to the task namespace.
Run only with the disposable loopback registry and explicit BuildKit socket.
"""
import asyncio
import os
import re
import sys
from pathlib import Path

from harbor.environments.kubernetes import KubernetesEnvironment
from harbor.environments.kubernetes_compose_spec import (
    ComposeBuild, ComposeService, ComposeSpec,
)
from harbor.models.task.config import EnvironmentConfig
from harbor.models.trial.paths import TrialPaths


async def main() -> None:
    output = Path(sys.argv[1])
    base = sys.argv[2]
    assert re.fullmatch(r"(?:docker\.io/library/ubuntu|public\.ecr\.aws/docker/library/ubuntu)@sha256:[0-9a-f]{64}", base)
    address = os.environ["BUILDKIT_HOST"]
    registry = os.environ["HARBOR_TEST_REGISTRY"]
    assert address.startswith("unix:///") and registry == "127.0.0.1:5000/ace-ci"
    output.mkdir()
    direct = output / "direct"
    direct.mkdir()
    # Build an actual runnable derivative of the independently frozen image.
    (direct / "Dockerfile").write_text(
        f"FROM {base}\nLABEL org.opencontainers.image.title=ace-harbor-native-task\n"
    )

    def environment(path: Path, name: str) -> KubernetesEnvironment:
        trial = TrialPaths(trial_dir=output / f"trial-{name}")
        trial.mkdir()
        return KubernetesEnvironment(
            environment_dir=path,
            environment_name=name,
            session_id="ace-native-build",
            trial_paths=trial,
            task_env_config=EnvironmentConfig(cpus=1, memory_mb=128),
            image_registry=registry,
            image_builder="buildkit",
            buildkit_address=address,
            build_platform="linux/amd64",
            registry_insecure=True,
            compose_strategy="pods",
        )

    env = environment(direct, "direct")
    image = await env._resolve_image(force_build=True)
    assert image.startswith(registry + "/") and await env._manifest_exists(image)
    assert await env._resolve_image(force_build=False) == image
    (output / "direct-reference.txt").write_text(image + "\n")

    compose = output / "compose"
    compose.mkdir()
    (compose / "docker-compose.yaml").write_text("services: {}\n")
    services = {}
    for service in ("main", "sidecar"):
        context = compose / service
        context.mkdir()
        (context / "Dockerfile.custom").write_text(
            f"FROM scratch\nARG SERVICE\nLABEL harbor.service=\x22$SERVICE\x22\n"
        )
        services[service] = ComposeService(
            name=service,
            build=ComposeBuild(
                context=str(context), dockerfile="Dockerfile.custom",
                args={"SERVICE": service},
            ),
        )
    env = environment(compose, "compose")
    images = await env._compose_helper._build_images(
        ComposeSpec(services=services), force_build=True,
    )
    assert set(images) == {"main", "sidecar"}
    assert len(set(images.values())) == 2
    for image in images.values():
        assert image.startswith(registry + "/")
        assert await env._manifest_exists(image)
    print("PASS: real upstream direct and native Compose image builds and registry manifests")


if __name__ == "__main__":
    asyncio.run(main())
