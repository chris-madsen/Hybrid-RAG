# Hermes and native CBM D1 integration smoke — R30

R29 stopped before model generation because Hermes reported a persisted OAuth quota cooldown. PR #760 adds a bounded retry hint without changing admission. This owner-requested diagnostic run uses the published Runner containing that fix and the first upstream D1 question under the separately frozen medium-reasoning protocol (#761). The frozen task archive and agent settings are unchanged from R29.

- Queue base: d7feeeb89dc7c22399d781b197818d47094dedad
- Runner source: ad56db6b5ef182ff98af9d2032a5dfcbb9a779bb
- Runner publication and provenance: https://github.com/chris-madsen/Hybrid-RAG/actions/runs/48445495813
- Runner image: ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:cecf5c7fdcb4014c294b32ac4c2fabbee97b5e497073faace15baa292c2d6441
- Task image: ghcr.io/chris-madsen/hybrid-rag-cbm-trpc-task@sha256:df8fce16cab8fa5bcdcc2e89b2a2b718e72e98c90a8b704e59fcc1e0819485c8
- Task archive: 6ff672e02a7f2cda52545ce3acda0585d2f4a4ab2016e4c8b3de1ba7443c95e0
- Task manifest: ccf78f7f35f48db5e45aed7206492312482f652325948e40b7b1e1dc86e9108c
- Output claim: ace-harbor-output-3ca6dc4c2dd787b2
- Reader: artifact-reader-r31, read-only

One provisional CBM-first integration smoke. Stop on quota or route failure; do not retry or launch the baseline on failure. Preserve previous evidence and output claims. If this succeeds, qualify matched baseline execution before materializing the full D1-D5 cohort. No confirmatory token-savings claim follows from this smoke.
