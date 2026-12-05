# Exact native Hermes child workspace binding

The native child runner in pinned Hermes v0.22.3 uses its stable `_subagent_id` as `child_task_id` and passes it to `create_subagent_worktree`. The latter names the registered checkout leaf `subagent-<id>` (slash replaced with dash). The previous ACE adapter rejected a child using the main checkout but could admit a nested child inheriting its parent's registered checkout when the native allocator failed.

ACE now verifies the native child ID against the registered worktree leaf and the task ID before entering the native turn, and rechecks the leaf at every request-local projection. Neither a sibling's checkout nor a parent's checkout is an authorized substitute. The native Git registry and common Git directory remain required. This is separate from the optional CoW provider. The local operator must reinstall/restart the plugin after deployment; this patch does not change a running profile.

Source: [Hermes child runner](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/tools/delegate_tool_child_run.py#L749-L770), [native allocator](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/tools/subagent_worktree.py#L77-L106).

## Managed Kanban worker binding (H06 implementation candidate)

The native owner launches a private execution from a frozen policy and a live card/run/claim. A dispatcher receipt client is not the executing interpreter. The workspace routing plugin binds the native managed frame to its session and expected checkout, checks the current native card and native live-claim oracle, validates the registered Git checkout and branch, and repeats these checks at the request-local routing boundary. It does not own dispatch, leases or stage completion.

The current signed Gateway selector grammar is unchanged. For the initial managed profile integration, allocate a unique flat, registered checkout under `<repository>/.worktrees/subagent-<safe-token>` with the exact branch recorded on the native card. The prefix is the existing routing namespace, not a claim that the card is a delegated subagent. Native default `.worktrees/t_<id>` paths, root/sibling substitution, nested delegation and K3s task-shell execution are not admitted by this candidate. See the [H06 allocation](../plans/hermes-sdlc-four-agent-execution-plan.md).

An operator can explicitly prepare a dedicated existing named Hermes profile for one phase checkout, using the existing installer and pinned original CBM binary. The exact Agent C guard and all of its native source patches must already be installed; stock or partially patched Hermes is refused before managed profile configuration. The profile must be selected by the native Hermes profile environment, outside the repository, and must not be the default profile or a profile already bound to another checkout. Example (substitute actual operator-approved paths):

```bash
HERMES_HOME=/absolute/path/to/.hermes/profiles/phase-01 \
  python scripts/install-hermes-worktree-routing.py \
    --source /absolute/path/to/pinned-hermes \
    --native-cbm /absolute/path/to/codebase-memory-mcp \
    --managed-worktree /absolute/path/to/repo/.worktrees/subagent-phase-01 \
    --terminal-backend local
```

This is configuration, not rollout authorization. The native installer does not create profiles or copy OAuth credentials. The existing primary workspace/root and routing key configuration still apply; authenticate the selected profile through the native supported mechanism separately. Restart the selected profile to load its effective configuration before any qualification. Allocate separate profiles for simultaneously assigned phases; a later assignment must not repurpose a live profile or index.

Managed profiles use original CBM registration, the original hook and skill, exact checkout scope, read operations, and private cache/runtime directories under the selected profile. The native incremental index subprocess uses the same storage. A mismatch between effective native tool registration and hook environment is denied. The shared profile continues to support its existing ordinary/delegated behavior but is not a managed-worker profile. Owner-private configuration directories are not an OS-level isolation proof: common UID, Git object store, terminal/filesystem access, actual concurrent native daemon behavior, and network boundaries still require qualification.

The pinned auxiliary singleton OAuth route may otherwise select the canonical ChatGPT endpoint instead of the configured Gateway. The candidate uses the native Codex route helper only to reconcile that canonical base with the exact configured `openai-codex` Gateway endpoint; explicit foreign routes are denied. Relay admission also requires the native Codex Responses facade and the exact underlying client endpoint. Managed turns require the actual protected guard and a sealed board whose identity and card bind the executing profile and source commit. The frozen native frame, live run/claim and actual checkout must agree; the protected source must be an ancestor of the working HEAD (not a substitute for exact-head review evidence). Goal-mode and nested delegation are refused for managed runs until their separate acceptance contracts are implemented. The original CBM hook command and storage are checked against the effective profile. The source verifier admits either the exact ordinary upstream blobs or the complete exact guarded patch and guard blobs; a partial or modified guard is rejected. The guarded source pins include the integrated guard and board-budget admission patch; refresh exact pins and qualify the combined head whenever guarded source changes. The upstream internal chat-shaped facade is not the retired generation protocol. Existing Bifröst final-send admission and unchanged-body policy remain authoritative. Unsupported auxiliary calls or calls outside the verified turn remain denied; no Judge compatibility, real provider response, retry parity or live acceptance is claimed.

The integrated managed route explicitly denies generation with `ACE_HERMES_MANAGED_PHYSICAL_SEND_NOT_QUALIFIED` until the actual final-send accounting and owner isolation are implemented and qualified. Regression scenarios are authored in the existing Hermes tests. Local execution is intentionally deferred by the owner; managed-worker startup, concurrent mutable source isolation, all-role native wire parity, protected transitions, and integrated H07/H08/H11 acceptance remain NOT_RUN/NOT_CERTIFIED. Do not enable managed autonomous rollout solely from this code.

Follow the [local E2E handoff](hermes-managed-sdlc-local-e2e.md) after merge.
