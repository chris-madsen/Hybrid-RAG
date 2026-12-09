# Hermes/CBM D1 remote-workspace smoke ? R16

R16 retries the provisional D1 native-CBM smoke with a task image that includes the Nix-pinned Codebase Memory 0.12.1 executable at /usr/local/bin/codebase-memory-mcp. R15 reached repository indexing but failed because that executable was absent from its task Pod.

The task source revision, task instructions, question, oracle, and D1 verifier are unchanged from the frozen R15 task. Only the task image reference and run-specific identities changed. This is a single integration smoke, not a paired benchmark or token-savings result.

- Queue base commit: 08c606a6c1d3586315e6c8e851616b8ef7424c3d
- Runner source commit: 08c606a6c1d3586315e6c8e851616b8ef7424c3d
- Runner image: ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:538c39423b4731d480f5d22edfdd5a3f991a95d58e4fc6354e29102df7e6f4aa
- Runner publication: https://github.com/chris-madsen/Hybrid-RAG/actions/runs/48282815602 (SBOM and registry provenance succeeded)
- Task image: ghcr.io/chris-madsen/hybrid-rag-cbm-trpc-task@sha256:00afe7b6444f6df5b555771329294facdefbc0cd33043d316f5dfe0331210307
- Task image SBOM and registry provenance: https://github.com/chris-madsen/Hybrid-RAG/actions/runs/48282815602
- Task source revision: 05ad118fd697c28a596690cb6b071b6d5cb6dbd5
- Task archive SHA-256: 4952146298c890458524a486d1c0eb7043d79d17808266ebbdbb489721ca8eea
- Task manifest SHA-256: 831b3ef2107b8054c0f0ce205d2f3cb1d671987463c971b174b429ec653dfa27
- Task namespace: ace-harbor-cbm-d1-r16-20261209
- Output PVC: ace-harbor-output-cab6ff70634b22d8
- Provider route: Bifr?st only

Flux owns this run. Verify exact runtime image IDs, native-CBM activation/search evidence, Bifr?st final Responses egress, result reward, usage, and Lease cleanup before starting the paired D1-D5 cohort.
