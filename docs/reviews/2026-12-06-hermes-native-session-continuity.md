# Native Hermes session continuity review — 2026-12-06

Baseline: ACE `a6b9e66f84ee0c96fa7d4e9b39b2d644f44e31bf`; Hermes `5b147ab036d6d19131bff8d20701b5001eab844a`.

## Confirmed integration mismatch

The pinned [turn prologue](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/agent/turn_context.py#L1062-L1066) calls native compression recovery before collecting pre-LLM hook context. Hermes's [adoption](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/agent/conversation_compression.py#L1600-L1608) and [rotation](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/agent/conversation_compression.py#L3315-L3322) assign a new session ID to the same live agent. ACE previously froze the old ID before entering the native loop. Subsequent requests retained the old session attribution; the original hook's actual session ID no longer matched the ACE cwd binding, allowing the hook to fall back to process cwd.

Retain the existing task, checkout, backend and delegation identity. For ordinary turns, use the session ID of the exact bound live agent for the existing header signer and hook correlation. Do not change request bodies, OAuth, compaction, CBM retrieval, or the frozen managed Kanban frame contract. No new cache or startup gate.

The existing native CBM runtime probe now models the upstream session transition inside concurrent root and child turns, then exercises the real hook and existing synthetic relay. It checks project guidance, workspace identity and both pre/post-transition session headers. This is not a real compaction or provider run. Managed Kanban rotation requires separate qualification against its frozen-frame contract.

## Remaining research

- Measure actual matched A/B provider cache usage and all physical attempts (including auxiliaries) locally; PR #496's optional counters are not proof of cache hits.
- Investigate Harbor resume: the adapter currently writes a new config and invokes frozen clean-checkout CBM activation on every run, including resume after edits. Preserve initial source provenance without requiring a clean edited worktree.
- Native Hermes's public turn facade supplies the effective task ID before entering the conversation loop; the optional lower-level argument alone is not evidence of a current defect.
- Native CBM v0.12.1 documentation lists `auto_index=false` by default; do not assume an unseen project auto-indexes. Keep the native explicit refresh until measured evidence establishes an equivalent cheaper behavior.
