# Harbor native launcher and auxiliary usage — 2026-12-06

Baseline ACE `e8629c9184301b7795a114782bf38c3a45c7e7dd`; Hermes `5b147ab036d6d19131bff8d20701b5001eab844a`; Harbor `33e3a17b639bdb9b34a07f6418a9fe3d68fe7887`.

## Native runtime launch defect

The pinned [POSIX launcher](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/hermes_cli/_launchers.py#L485-L503) is a shell wrapper with a /bin/sh shebang. ACE's activation adapter treated that shebang as Python. It could invoke the activation Python file as a shell script. This affects the treatment before its first model turn and resume.

Use the upstream [machine-facing runtime command](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/hermes_cli/_launchers.py#L38-L83) to select the installed interpreter and its exact native bootstrap. The CLI exposes the module entry; the external helper adapts only the terminal entry expression of the pinned generated command to run the external Python file. No guessed venv, second installer, custom dependency resolution or source patch. The existing activation helper and arguments are retained. The test executes the resolved argv with an external file containing spaces and literal shell metacharacters, plus existing fresh/resume adapter fixtures. It does not substitute for a real installed native probe.

## Auxiliary accounting

Native [auxiliary_usage_by_task](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/hermes_state_usage.py#L415-L442) traverses the compression lineage; Hermes's [oneshot ledger](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/hermes_cli/oneshot.py#L46-L73) uses this same API. Collect a cumulative snapshot through the existing installed runtime, opening SessionDB read-only after the exact quiet session export. No new usage ledger, no switch of CLI mode. Missing telemetry cannot mask successful execution or change the resume identity. The collector binds the snapshot to the session hash, strips unrelated fields, retains explicit zero versus absent counters, and keeps raw artifacts private.

This is host-reported cumulative compression-lineage telemetry, not a per-turn delta, complete subagent ledger, or proof of physical provider coverage. Do not add these counters to the existing Harbor total: overlap/semantics must be established locally. Actual native launcher, provider, watcher and auxiliary recording still require native/local runs.
