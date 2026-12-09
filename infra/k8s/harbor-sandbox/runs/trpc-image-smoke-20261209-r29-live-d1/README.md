# Hermes and native CBM D1 integration smoke — R29

R28 recorded native CBM activation but failed before generation with an
unclassified native Bifrost profile error. PR #757 classifies native failures
without exposing credentials or disabling route guards. Retry the frozen D1
with owner-requested gpt-6-luna and medium reasoning, through a newly published
Runner. This is diagnostic, not proof of the R28 cause.

- Queue base: 92db560379f38e000c3f5cfa2f3e1e548029eff1
- Runner source: e6536209b9918a97bcebfa8437129d579a240483
- Runner publication and provenance: https://github.com/chris-madsen/Hybrid-RAG/actions/runs/48433238605
- Runner image: ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:cf60bd91e85b8e83f33f8589ddaabef140e29fa52dcd08da73002b258edef5bc
- Task image: ghcr.io/chris-madsen/hybrid-rag-cbm-trpc-task@sha256:df8fce16cab8fa5bcdcc2e89b2a2b718e72e98c90a8b704e59fcc1e0819485c8
- Task archive: 6ff672e02a7f2cda52545ce3acda0585d2f4a4ab2016e4c8b3de1ba7443c95e0
- Task manifest: 4bb46d158acaf53104852f26d918e825b93253c33531ad1320c346e059648c39
- Output claim: ace-harbor-output-05c23c16dc785507
- Reader: artifact-reader-r30, read-only

One provisional CBM-first integration smoke; no paired benchmark or token-savings
claim. Retain all earlier PVCs. Inspect task reward, activation and native
call/result visibility independently of physical provider usage and delivery.
