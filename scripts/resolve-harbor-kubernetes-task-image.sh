#!/usr/bin/env bash
set -euo pipefail

# Pin the Linux amd64 platform manifest so k3s pulls do not repeatedly resolve a multi-platform index.
image_index="$(skopeo inspect --raw docker://public.ecr.aws/docker/library/ubuntu:24.04)"
digest="$(
  jq -er '
    [.manifests[]? |
      select(.platform.os == "linux" and .platform.architecture == "amd64" and ((.platform.variant // "") == "")) |
      .digest]
    | if length == 1 then .[0] else error("expected exactly one Linux amd64 image manifest") end
  ' <<<"$image_index"
)"
[[ "$digest" =~ ^sha256:[a-f0-9]{64}$ ]]
printf 'public.ecr.aws/docker/library/ubuntu@%s\n' "$digest"
