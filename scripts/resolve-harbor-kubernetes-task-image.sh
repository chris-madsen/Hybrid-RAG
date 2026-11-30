#!/usr/bin/env bash
set -euo pipefail

# Use Docker Official Images' public ECR mirror to avoid anonymous Docker Hub pull quotas.
# Resolve the mutable release tag once, then pass the digest reference to every Harbor runtime.
digest="$(skopeo inspect --format '{{.Digest}}' docker://public.ecr.aws/docker/library/ubuntu:24.04)"
[[ "$digest" =~ ^sha256:[a-f0-9]{64}$ ]]
printf 'public.ecr.aws/docker/library/ubuntu@%s\n' "$digest"
