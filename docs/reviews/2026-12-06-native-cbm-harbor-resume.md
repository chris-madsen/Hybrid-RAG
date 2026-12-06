# Native CBM Harbor resume review — 2026-12-06

Baseline: ACE `a6b9e66f84ee0c96fa7d4e9b39b2d644f44e31bf`; Harbor `33e3a17b639bdb9b34a07f6418a9fe3d68fe7887`.

[Harbor's native resume lifecycle](https://github.com/tenstorrent/harbor/blob/33e3a17b639bdb9b34a07f6418a9fe3d68fe7887/src/harbor/agents/installed/base.py#L1267-L1280) calls the same run method with a transient resume flag. ACE unconditionally replaced the existing config and re-ran the initial frozen CBM activation. A successful coding turn can leave dirty files, a new HEAD or remove the representative symbol. The original clean-checkout and pinned-symbol conditions are valid before the first turn but necessarily reject valid continuations after edits.

Keep the existing native profile in both arms on resume. In the CBM arm, reuse the staged helper and original receipt, and call the existing native incremental refresh with the same cache, runtime, root and expected project. Do not reinstall the skill/hook, force a full index, revalidate the initial symbol against edited code, reset Git state, or overwrite initial source evidence. The first run retains the existing clean frozen-source contract.

The initial receipt is historical initial activation evidence, not proof of the resumed graph's source SHA. The resume operation itself checks successful native incremental indexing and expected project identity. This is a functional fix, not production isolation or a measured cache/latency result. No new startup qualification gate or model route.

The existing adapter regression now exercises fresh/resume lifecycle for both arms, plus a real Git checkout with changed HEAD and dirty code at the native CLI seam. Actual native CBM resume and provider calls still require local E2E.
