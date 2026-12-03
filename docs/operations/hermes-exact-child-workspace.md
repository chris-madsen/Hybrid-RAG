# Exact native Hermes child workspace binding

The native child runner in pinned Hermes v0.22.3 uses its stable `_subagent_id` as `child_task_id` and passes it to `create_subagent_worktree`. The latter names the registered checkout leaf `subagent-<id>` (slash replaced with dash). The previous ACE adapter rejected a child using the main checkout but could admit a nested child inheriting its parent's registered checkout when the native allocator failed.

ACE now verifies the native child ID against the registered worktree leaf and the task ID before entering the native turn, and rechecks the leaf at every request-local projection. Neither a sibling's checkout nor a parent's checkout is an authorized substitute. The native Git registry and common Git directory remain required. This is separate from the optional CoW provider. The local operator must reinstall/restart the plugin after deployment; this patch does not change a running profile.

Source: [Hermes child runner](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/tools/delegate_tool_child_run.py#L749-L770), [native allocator](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/tools/subagent_worktree.py#L77-L106).
