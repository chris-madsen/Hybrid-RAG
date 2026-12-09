# Hermes and native CBM D1 integration smoke — R28

R27 recorded an activation receipt but failed before model generation because
the native route guard incorrectly required a legacy override that it prohibited.
PR #745 corrects the native guard and tests the actual pinned Hermes profile
inside the Runner build. Retry exactly the frozen R27 task through the new
published Runner.

- Queue base: cc599ed1f57d61a1561d686a226a91842a1d148f
- Runner source: 1062d503283a9d1810ae6ea0de14e6b955bf88b1
- Runner publication and provenance: https://github.com/chris-madsen/Hybrid-RAG/actions/runs/48408563751
- Runner image: ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:4e3ba62c40af429016e870b984035be0305d592f02db973e6f6fe001ee7605a8
- Task image: ghcr.io/chris-madsen/hybrid-rag-cbm-trpc-task@sha256:df8fce16cab8fa5bcdcc2e89b2a2b718e72e98c90a8b704e59fcc1e0819485c8
- Task archive: 6ff672e02a7f2cda52545ce3acda0585d2f4a4ab2016e4c8b3de1ba7443c95e0
- Task manifest: 4bb46d158acaf53104852f26d918e825b93253c33531ad1320c346e059648c39
- Output claim: ace-harbor-output-2600b03086674305
- Reader: artifact-reader-r29, read-only

One provisional CBM-first integration smoke; no paired benchmark or token-savings
claim. Retain all earlier PVCs. Inspect task reward, activation and native
call/result visibility independently of physical provider usage and delivery.
