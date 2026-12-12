"""ACE workspace routing for the pinned native Hermes agent.

Only request-local routing headers are added. Hermes still owns delegation,
Git, OAuth, the native Responses loop and compaction. No ACE context tool is exposed; original CBM registration is optional.
The execution seams are deliberately pinned: observer hooks are fail-open and
the main LLM middleware does not cover auxiliary/compression calls.
"""
from __future__ import annotations

from contextlib import closing
import contextvars
import functools
import hashlib
import hmac
import importlib.util
import inspect
import json
import os
from pathlib import Path
import re
import shlex
import sqlite3
import stat
import subprocess
import time
from urllib.parse import urlsplit

PINNED_COMMIT = "5b147ab036d6d19131bff8d20701b5001eab844a"
HARBOR_PINNED_COMMIT = "9527545eb284651cfa73297a1893a90a905c0d7c"
LEGACY_FORK_COMMIT = "7d251d3189d89f1cde193e0409bdc091fdbf876d"
PINNED_BLOBS = {
    "agent/conversation_loop.py": "60666cd156446128ac3626f4299ec5837b7c1995",
    "agent/turn_api_call.py": "ef08530846f19d3c7fe6043418c732d9952a387f",
    "agent/auxiliary_client.py": "88f1fa59b52e374382666b5258c7348a9e32d62e",
    "gateway/session_kanban.py": "6b89dfa3737d29f613b2fa5320bd5ca444e2b005",
    "agent/kanban_turn_recovery.py": "eecea3149168f6f7a1a56b580d5fd05633138a7b",
    "hermes_cli/kanban_db.py": "4279503ff55521f2d7b17579c982f6c5b6b12ab2",
    "hermes_cli/kanban_db_dispatch.py": "e25346e58dd39fd567ad764534a64ad157e46786",
    "hermes_cli/profiles.py": "f81e091e64d11359caf850656e8b4611b21c820e",
    "tools/environments/local.py": "53c83db7009587e68c37f17557f386eea50aa5cd",
    "hermes_cli/auth_codex.py": "257b43145cafa599c853815c9e7c6cf5a737d4ef",
    "agent/turn_facade.py": "3830058dce47b13f1846a6805e994f0a468a02de",
    "tools/environments/ssh.py": "1ece284eb5bac384c10277e9dc540c1a5c693129",
    "agent/shell_hooks.py": "f3ac817de7aa39eeef0e63d66736ed240afbe8ca",
    "tools/delegate_tool_child_run.py": "4ee0b12bc33df95c642759e54efa4e91e8db6c48",
    "tools/subagent_worktree.py": "684f9fbf235b2c996832cc20b6fe4cae648e1987",
    "tools/terminal_tool.py": "f1624611b6b986b989d3971f21c61518255c7b41",
    "tools/terminal_tool_background.py": "dda1a5dd4601e68c2f92e7bc32e00a0b6eb12517",
    "tools/process_registry.py": "af1257ac88cb047155bfda010f8c1ba5bdd4b78b",
    "tools/registry.py": "bc6e1ab7688a17e11d70e1ef992dbf7fb42418c4",
    "tools/mcp_tool.py": "bd29e0f88dda93c35725323d228c1005aeefd89c",
    "tools/mcp_tool_common.py": "8104ee628cc4658d164cd5a39c2a52e6f69e4ddc",
    "tools/mcp_tool_scope.py": "8f8bf395396a1789f877b7263e88d398e6831206",
    "tools/mcp_tool_discovery.py": "3eb3657d9979c84eb4aa261c2e9d8239b8fc8066",
    "tools/mcp_tool_registration.py": "862a6964aa2a3a3b51e0aee58345169719350930",
    "tools/mcp_tool_handlers.py": "b93fb3b03ea54d564cc17a2efb30d34a36c913e3",
    "tools/mcp_tool_server_run.py": "10141145c39a3cc9f0c262e9db0485e71e4106dd",
    "model_tools.py": "011d32dc90c4bb24ac10d722aa98bba897177b17",
    "agent/tool_result_classification.py": "77aac93c8bc768100eb26e74e6564641bfcda4a3",
    "agent/tool_executor.py": "cb58137a2aced3a76da570c0eb9f3a0aab625bf7",
    "tools/thread_context.py": "293a4e916756310b02afa3bb20e209ac7492fd35",
}
# The pinned Hermes fork contains the reviewed native eager MCP recovery
# change (0008). These are exact Git blob IDs
# for its modified execution seams. The exact same fork is supported for
# guarded and unguarded host installs.
HARBOR_BRIDGE_RECOVERY_BLOBS = {
    "model_tools.py": "ab8360d1dafae8f27aca6ba014649c2975eff2f0",
    "toolsets.py": "9586bc5ff5f6892031bb13ccd187dd609a8029ee",
    "agent/tool_executor.py": "a102d00f617a30caffadc11df4a7e23c7de88703",
}
# Native structured read and wire-only duplicate evidence seams (Hermes #2).
# Only the exact pinned fork accepts these bytes.
HARBOR_STRUCTURED_READ_BLOBS = {
    "agent/turn_context.py": "d84a2cf1eec0294b2b89ed65840131029696566f",
    "agent/file_result_replay.py": "f4368a57979452ade2ebe21e047e295d09c9f6da",
    "tools/file_operations.py": "77dcaa7e1fa9fb070fd33c0bc9bdb9a401f4e721",
    "tools/file_tools.py": "05798c3894fe0a76d9570dd23de6e3d6ecca4aee",
    "tools/file_structured_read.py": "6a6d122d118f2f8938d3717e0350c4f8e26acbb7",
    "tools/terminal_tool.py": "bd96161206e523021b7e5d45fba08800caed425d"
}
# Other reviewed fork execution files, already checked by the Runner build.
# Host installs must also reject local modifications to these optimizations.
FORK_RUNTIME_BLOBS = {
    "tools/file_operations_search.py": "1c7e4e2be565998e7761e4b3246078e84d717b6e",
    "agent/context_compressor.py": "15fe628002feea453fcac43a36fa6321263c9793",
    "agent/context_compressor_prune.py": "adee7d7e8bb9f9f04d627c57148ccb540ca2769b",
    "hermes_state_usage.py": "50772b0af261dd0d4c6adbfa8d1aeea612b22787",
    "tools/tool_search.py": "6833212709960bf7ba8debeb51e8ab828b97d228",
    "agent/turn_api_request.py": "203f3e5098b5f5e6760fc0a09f33c229c585815a",
    "agent/oneshot_footprint.py": "e19fb3e3e32e4b2cb9f98e972849f808d64ba281",
}
# The native refresh seam is opt-in and exact; retain the preceding fork
# only for existing host profiles/rollback, not a new trusted Runner.
HARBOR_SHARED_OAUTH_BLOBS = {
    "hermes_cli/auth_codex.py": "546cd56b1c142ae9a2f961d114930d2ffc2df3ab",
    "hermes_cli/harbor_oauth_refresh.py": "cdf861add9989a78498b073a229351f1a94be977",
}
# Exact guarded native integration.
# Each patched blob is derived from the verified upstream bytes and exact patch
# hunks. Updating the guard or its native patch requires refreshing these pins.
GUARDED_BLOBS = {
    "hermes_cli/kanban_db_connect.py": "3e47d3129d869f9df7202ddabeb0b492c094fa9f",
    "hermes_cli/kanban_db.py": "14d69369fdb160401ca13602e8eb96fc4df03cc2",
    "hermes_cli/kanban_db_dispatch.py": "734e4514be4af34c7d0652e74d0d59eab04200ba",
    "gateway/session_kanban.py": "d053f26607725a785acfd5cde07ea5871264494d",
    "tools/kanban_tools.py": "ec16715b2c0b92d3c69305c9977be8f2b42da1c6",
    "hermes_cli/ace_sdlc_runtime/__init__.py": "ea1146a9cd4e799e9692d263b1f78e8f0589a095",
    "hermes_cli/ace_sdlc_runtime/ace_sdlc_binding.py": "fccfbc3c755df9d6587a9ec9fc57472e246218ae",
    "hermes_cli/ace_sdlc_runtime/ace_sdlc_policy.py": "620521d92bd0bcb47c0e2750059f186693fd6885",
    "hermes_cli/ace_sdlc_runtime/ace_sdlc_evidence.py": "ffd7370cb2068f746b5367d188869b77857687cd",
    "hermes_cli/ace_sdlc_guard.py": "ce0db40474074d335838b434fe1ff9af56e6fba5",
}
SELECTOR = re.compile(r"(?:\.worktrees/subagent-[A-Za-z0-9_-]+)(?:/\.worktrees/subagent-[A-Za-z0-9_-]+)*\Z")
HEADERS = {"x-bf-ace-workspace", "x-bf-ace-workspace-proof", "x-bf-session-id",
           "x-ace-workspace-id", "x-workspace-id", "x-bf-workspace-id"}
_SCOPE = contextvars.ContextVar("ace_hermes_workspace_scope", default=None)
_KANBAN_SCOPE = contextvars.ContextVar("ace_hermes_kanban_scope", default=None)
_FRESHNESS_SCOPE = contextvars.ContextVar("ace_native_graph_freshness", default=None)
_NATIVE_CODEX_BASE = "https://chatgpt.com/backend-api/codex"


def git(root, *args):
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    return subprocess.check_output(
        ["git", "--no-optional-locks", "-C", str(root), *args],
        env=env, text=True, timeout=5, stderr=subprocess.DEVNULL,
    )


def verify_source(root, *, require_guard=False, harbor=False):
    root = Path(root).resolve(strict=True)
    guard = root / "hermes_cli/ace_sdlc_guard.py"
    guarded = guard.exists() or guard.is_symlink()
    if require_guard and not guarded:
        raise RuntimeError("ACE_HERMES_KANBAN_GUARD_REQUIRED")
    # Resolve exact provenance first: a fork stamp must never admit a mixture
    # of upstream and fork blobs. The legacy pin remains an explicit rollback
    # path for existing guarded profiles, not the default for new installs.
    if (root / ".git").exists():
        commit = git(root, "rev-parse", "HEAD").strip()
        error = "ACE_HERMES_UNSUPPORTED_SOURCE_COMMIT"
    else:
        stamp = json.loads((root / "install-stamp.json").read_text())
        if stamp.get("dirty") is not False:
            raise RuntimeError("ACE_HERMES_UNSUPPORTED_INSTALL_STAMP")
        commit = stamp.get("commit")
        error = "ACE_HERMES_UNSUPPORTED_INSTALL_STAMP"
    if harbor:
        if commit != HARBOR_PINNED_COMMIT or guarded:
            raise RuntimeError(error)
    elif commit not in (PINNED_COMMIT, LEGACY_FORK_COMMIT, HARBOR_PINNED_COMMIT):
        raise RuntimeError(error)
    pins = dict(PINNED_BLOBS)
    if commit in (LEGACY_FORK_COMMIT, HARBOR_PINNED_COMMIT):
        pins.update(HARBOR_BRIDGE_RECOVERY_BLOBS)
        pins.update(HARBOR_STRUCTURED_READ_BLOBS)
        pins.update(FORK_RUNTIME_BLOBS)
    if commit == HARBOR_PINNED_COMMIT:
        pins.update(HARBOR_SHARED_OAUTH_BLOBS)
    if guarded:
        pins.update(GUARDED_BLOBS)
    else:
        pins["hermes_cli/kanban_db_connect.py"] = "27fcf568db9c4a67a349dd53f17748b55897cf6c"
    for name, expected in pins.items():
        path = root / name
        if path.is_symlink():
            raise RuntimeError("ACE_HERMES_UNSUPPORTED_EXECUTION_SEAM")
        data = path.read_bytes()
        digest = hashlib.sha1(f"blob {len(data)}\0".encode() + data, usedforsecurity=False).hexdigest()
        if digest != expected:
            raise RuntimeError("ACE_HERMES_UNSUPPORTED_EXECUTION_SEAM")
    return root


def read_key(path):
    # The routing capability is not the internal RPC token or provider OAuth.
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    with os.fdopen(fd, "rb") as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o600:
            raise RuntimeError("ACE_HERMES_ROUTING_KEY_PERMISSIONS")
        value = stream.read(65)
    if not re.fullmatch(rb"[0-9a-f]{64}", value):
        raise RuntimeError("ACE_HERMES_ROUTING_KEY_INVALID")
    return bytes.fromhex(value.decode("ascii"))


def workspace_routing_key(key, workspace_id, root):
    """Derive a capability that cannot be replayed against a different host workspace."""
    return workspace_routing_key_for_identity(key, workspace_id, str(Path(root).resolve(strict=True)))


def workspace_routing_key_for_identity(key, workspace_id, root):
    """Derive the same capability for a canonical workspace path unavailable in this process."""
    if not isinstance(workspace_id, str) or not re.fullmatch(r"[A-Za-z0-9._-]{1,128}", workspace_id):
        raise RuntimeError("ACE_HERMES_WORKSPACE_ID_INVALID")
    if (not isinstance(root, str) or not root.startswith("/")
            or str(Path(root)) != root or ".." in Path(root).parts
            or "\n" in root or "\r" in root):
        raise RuntimeError("ACE_HERMES_WORKSPACE_ROOT_INVALID")
    if not isinstance(key, bytes) or len(key) != 32:
        raise RuntimeError("ACE_HERMES_ROUTING_KEY_INVALID")
    message = "\n".join(("ace-hermes-workspace-key-v1", workspace_id, root)).encode("utf-8")
    return hmac.new(key, message, hashlib.sha256).digest()


def workspace_routing_key_for_binding(config):
    """Load a pre-scoped Bifröst capability or derive the installed host binding."""
    if not isinstance(config, dict):
        raise RuntimeError("ACE_HERMES_WORKSPACE_BINDING_INVALID")
    pre_scoped = config.get("routingKeyFile")
    if pre_scoped is not None:
        if not isinstance(pre_scoped, str) or config.get("keyFile") is not None:
            raise RuntimeError("ACE_HERMES_WORKSPACE_BINDING_INVALID")
        return read_key(Path(pre_scoped))
    try:
        return workspace_routing_key(
            read_key(Path(config["keyFile"])), config["workspaceId"], config["root"])
    except (KeyError, TypeError) as exc:
        raise RuntimeError("ACE_HERMES_WORKSPACE_BINDING_INVALID") from exc


def session_workspace_cwd(task_id, child):
    """Resolve the calling session's workspace without using the shared gateway cwd."""
    from tools.terminal_tool import get_session_cwd

    cwd = get_session_cwd(task_id)
    if cwd:
        return cwd
    # In the TUI gateway process, os.getcwd() is the shared Hermes install root.
    # Use the pinned upstream's per-session context for the first turn, before
    # terminal tools have had a chance to record their task-local cwd.
    try:
        from hermes_cli.plugin_session import session_cwd
        cwd = session_cwd()
    except Exception as exc:
        raise RuntimeError("ACE_HERMES_SESSION_CWD_UNAVAILABLE") from exc
    if isinstance(cwd, str) and cwd.strip():
        return cwd
    if child:
        raise RuntimeError("ACE_HERMES_CHILD_CWD_REQUIRED")
    raise RuntimeError("ACE_HERMES_SESSION_CWD_REQUIRED")


def selector_for(root, cwd, child, child_id=None):
    root = Path(root).resolve(strict=True)
    checkout = Path(git(cwd, "rev-parse", "--show-toplevel").strip()).resolve(strict=True)
    if checkout == root:
        if child:
            # Hermes can degrade silently to shared cwd when worktree creation
            # fails. ACE does not treat that downgrade as isolated delegation.
            raise RuntimeError("ACE_HERMES_CHILD_WORKTREE_REQUIRED")
        return "root"
    try:
        relative = checkout.relative_to(root).as_posix()
    except ValueError:
        raise RuntimeError("ACE_HERMES_WORKSPACE_OUTSIDE_ROOT") from None
    if not SELECTOR.fullmatch(relative) or len(relative) > 496:
        raise RuntimeError("ACE_HERMES_WORKTREE_NOT_REGISTERED")
    if child:
        # A failed nested delegation may inherit a *registered* parent
        # worktree. Merely checking that cwd is not the root is insufficient.
        # The pinned native allocator names the leaf from child._subagent_id.
        if not isinstance(child_id, str) or not re.fullmatch(r"[A-Za-z0-9_/-]+", child_id):
            raise RuntimeError("ACE_HERMES_CHILD_ID_REQUIRED")
        if checkout.name != "subagent-" + child_id.replace("/", "-"):
            raise RuntimeError("ACE_HERMES_CHILD_WORKTREE_MISMATCH")
    if (checkout / ".git").is_symlink() or not (checkout / ".git").is_file():
        raise RuntimeError("ACE_HERMES_WORKTREE_NOT_REGISTERED")
    listed = git(root, "worktree", "list", "--porcelain", "-z").split("\0")
    if "worktree " + str(checkout) not in listed:
        raise RuntimeError("ACE_HERMES_WORKTREE_NOT_REGISTERED")
    if git(root, "rev-parse", "--path-format=absolute", "--git-common-dir").strip() != \
            git(checkout, "rev-parse", "--path-format=absolute", "--git-common-dir").strip():
        raise RuntimeError("ACE_HERMES_WORKTREE_NOT_REGISTERED")
    return "hermes-worktree:" + relative


def managed_checkout_selector(root, workspace, branch):
    """Validate the exact native card checkout, not just repository membership.

    Keep the existing signed selector namespace until the gateway contract is
    reconciled. This does not claim that linked worktrees confine file access.
    """
    if not isinstance(workspace, str) or not isinstance(branch, str) or not branch:
        raise RuntimeError("ACE_HERMES_KANBAN_WORKSPACE_REQUIRED")
    try:
        checkout = Path(workspace)
        if not checkout.is_absolute() or checkout.resolve(strict=True) != checkout:
            raise RuntimeError("ACE_HERMES_KANBAN_WORKSPACE_ALIAS")
        if Path(git(checkout, "rev-parse", "--show-toplevel").strip()) != checkout:
            raise RuntimeError("ACE_HERMES_KANBAN_CHECKOUT_MISMATCH")
        selector = selector_for(root, checkout, False)
        if selector == "root":
            raise RuntimeError("ACE_HERMES_KANBAN_WORKTREE_REQUIRED")
        # Managed phases use disjoint, explicitly allocated flat checkouts.
        # Nested delegated paths and native wrong-branch reuse are not admitted.
        if checkout.parent != Path(root).resolve(strict=True) / ".worktrees":
            raise RuntimeError("ACE_HERMES_KANBAN_FLAT_WORKTREE_REQUIRED")
        if git(checkout, "symbolic-ref", "--short", "HEAD").strip() != branch:
            raise RuntimeError("ACE_HERMES_KANBAN_BRANCH_MISMATCH")
        return selector
    except (OSError, ValueError, subprocess.SubprocessError) as exc:
        raise RuntimeError("ACE_HERMES_KANBAN_WORKSPACE_UNAVAILABLE") from exc


def live_managed_selector(root, context, *, claim_is_live, get_task):
    """Re-use the pinned native claim oracle and current native card record.

    Read-only observation, not a second board or scheduler. Board write authority
    and atomic stage-transition admission remain the protected executor's job.
    """
    try:
        if not claim_is_live(context):
            raise RuntimeError("ACE_HERMES_KANBAN_CLAIM_STALE")
        db = Path(context["db"]).resolve(strict=True)
        with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
            conn.row_factory = sqlite3.Row
            card = get_task(conn, context["task_id"])
        if (card is None or card.status != "running"
                or card.current_run_id != context["run_id"]
                or card.claim_lock != context["claim_lock"]
                or card.assignee != context["profile"]
                or card.workspace_kind != "worktree"
                or card.workspace_path != context["workspace"]
                or card.branch_name != context["branch"]
                or bool(getattr(card, "goal_mode", False)) != context.get("goal_mode", False)):
            raise RuntimeError("ACE_HERMES_KANBAN_CARD_BINDING_CHANGED")
        selector = managed_checkout_selector(root, context["workspace"], context["branch"])
        if not claim_is_live(context):
            raise RuntimeError("ACE_HERMES_KANBAN_CLAIM_STALE")
        return selector
    except (KeyError, OSError, ValueError, sqlite3.Error) as exc:
        raise RuntimeError("ACE_HERMES_KANBAN_BINDING_UNAVAILABLE") from exc


def require_managed_board(context):
    """The protected native guard must be installed and the exact board sealed.

    This is a read-only admission prerequisite, not filesystem isolation or a
    substitute for the existing final-send authorization.
    """
    try:
        from hermes_cli import ace_sdlc_guard as guard
        db = Path(context["db"]).resolve(strict=True)
        if str(db) != context["db"]:
            raise RuntimeError("ACE_HERMES_KANBAN_BOARD_ALIAS")
        with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
            guard.attach(conn, db)
            if not guard.is_sealed(conn):
                raise RuntimeError("ACE_HERMES_KANBAN_SEAL_REQUIRED")
            manifest = guard.validate_manifest(guard.protected_json(guard.manifest_path(db)))
            card = manifest["cards"].get(context["task_id"])
            if (manifest["board"] != context["board"] or card is None
                    or context["profile"] not in (card["implementer"], card.get("reviewer"))):
                raise RuntimeError("ACE_HERMES_KANBAN_GUARD_SCOPE_MISMATCH")
            if context.get("goal_mode", False) != card.get("goal_mode", False):
                raise RuntimeError("ACE_HERMES_KANBAN_GOAL_MISMATCH")
            source_sha = card["source_sha"]
        # The protected assignment's source must be in the actual worktree
        # history. HEAD may advance during implementation; exact review-head
        # evidence and authorized writes are still the protected gate's job.
        if not re.fullmatch(r"[a-f0-9]{40}(?:[a-f0-9]{24})?", source_sha):
            raise RuntimeError("ACE_HERMES_KANBAN_SOURCE_INVALID")
        try:
            git(context["workspace"], "merge-base", "--is-ancestor", source_sha, "HEAD")
        except subprocess.CalledProcessError as exc:
            raise RuntimeError("ACE_HERMES_KANBAN_SOURCE_MISMATCH") from exc
        return card
    except (ImportError, KeyError, OSError, ValueError, sqlite3.Error, subprocess.TimeoutExpired) as exc:
        raise RuntimeError("ACE_HERMES_KANBAN_GUARD_UNAVAILABLE") from exc


def configured_auxiliary_endpoint(base, endpoint, model, resolve_native_base):
    """Correct the pinned singleton OAuth default through native route logic.

    Do not substitute a different credential, silently rewrite a foreign
    credential endpoint, or invent an endpoint if the active profile disagrees.
    """
    if (not isinstance(model, dict) or model.get("provider") != "openai-codex"
            or str(model.get("base_url", "")).rstrip("/") != endpoint):
        raise RuntimeError("ACE_HERMES_AUX_PROFILE_ROUTE_MISMATCH")
    selected = str(base).rstrip("/")
    if selected == endpoint:
        return endpoint
    if (selected == _NATIVE_CODEX_BASE
            and str(resolve_native_base(selected)).rstrip("/") == endpoint):
        return endpoint
    raise RuntimeError("ACE_HERMES_AUX_ROUTE_DENIED")


def signed_headers(key, selector, session, now=None):
    if not re.fullmatch(r"[A-Za-z0-9._:@-]{1,256}", session):
        raise RuntimeError("ACE_HERMES_SESSION_REQUIRED")
    expiry = str(int(time.time() if now is None else now) + 120)
    message = "\n".join(("ace-hermes-worktree-v1", selector, session, expiry)).encode()
    proof = hmac.new(key, message, hashlib.sha256).hexdigest()
    return {"x-bf-session-id": session, "x-bf-ace-workspace": selector,
            "x-bf-ace-workspace-proof": "v1:" + expiry + ":" + proof}


def bind_headers(request, key, selector, session):
    headers = {k: v for k, v in (request.get("extra_headers") or {}).items()
               if k.lower() not in HEADERS}
    headers.update(signed_headers(key, selector, session))
    return {**request, "extra_headers": headers}


def validate_endpoint(endpoint, *, harbor=False):
    endpoint = str(endpoint).rstrip("/")
    parts = urlsplit(endpoint)
    local = parts.hostname == "127.0.0.1" and bool(parts.port)
    service = harbor and parts.hostname == "bifrost.ace-local.svc.cluster.local" and parts.port == 8080
    if (parts.scheme != "http" or not (local or service)
            or parts.username or parts.password or parts.query or parts.fragment
            or parts.path != "/chatgpt_passthrough/backend-api/codex"):
        raise RuntimeError("ACE_HERMES_GATEWAY_ENDPOINT_INVALID")
    return endpoint


def docker_worktree_settings(root, terminal):
    """Stock Hermes Docker config with writable linked Git worktrees.

    Mount the repository at /workspace for native terminal/file cwd translation
    and also at its original absolute path for Git's linked .git pointers.
    Hermes owns the image, container lifecycle, worktree allocator and cleanup.
    """
    root = Path(root).resolve(strict=True)
    if ":" in str(root) or root.is_relative_to("/workspace") or root.is_relative_to("/root"):
        raise RuntimeError("ACE_HERMES_DOCKER_WORKSPACE_MOUNT_UNSUPPORTED")
    required = [f"{root}:/workspace", f"{root}:{root}"]
    extra = []
    for value in terminal.get("docker_volumes") or []:
        if value in required:
            continue
        if not isinstance(value, str) or ":" not in value:
            raise RuntimeError("ACE_HERMES_DOCKER_VOLUME_INVALID")
        target = value.split(":")[1]
        if target.rstrip("/") in {"/workspace", str(root)}:
            raise RuntimeError("ACE_HERMES_DOCKER_WORKSPACE_MOUNT_CONFLICT")
        extra.append(value)
    return {
        "backend": "docker", "cwd": str(root),
        "docker_mount_cwd_to_workspace": True,
        "docker_volumes": required + extra,
        "docker_run_as_host_user": True,
        "container_persistent": False,
        "docker_persist_across_processes": False,
    }


def docker_host_cwd(root, cwd):
    candidate = Path(cwd)
    if candidate.is_relative_to("/workspace"):
        return Path(root) / candidate.relative_to("/workspace")
    return candidate


def check_docker_worktrees(root, terminal):
    expected = docker_worktree_settings(root, terminal)
    if any(terminal.get(name) != value for name, value in expected.items()):
        raise RuntimeError("ACE_HERMES_DOCKER_WORKTREE_CONFIG_REQUIRED")


def check_private_planning_mounts(root, terminal):
    """Independent planning profiles must not share writable host mounts."""
    check_docker_worktrees(root, terminal)
    if terminal.get("docker_volumes") != docker_worktree_settings(root, {})["docker_volumes"]:
        raise RuntimeError("ACE_HERMES_PLANNING_SHARED_MOUNT_DENIED")


def bind_docker_session_workspace(root, task):
    """Use Hermes's native per-session mount registration, including CLI tasks.

    Nonpersistent Docker does not infer a mount from the launch process cwd.
    Register the fixed checkout root so child aliases can translate host paths
    into /workspace. Explicit repository mounts survive container cleanup.
    """
    from tools.terminal_tool import (
        get_session_cwd, record_session_cwd, register_task_env_overrides,
        resolve_task_overrides,
    )
    root = str(Path(root).resolve(strict=True))
    current = resolve_task_overrides(task)
    if current.get("cwd") == root and current.get("cwd_source") == "session":
        return
    cwd = get_session_cwd(task)
    register_task_env_overrides(task, {**current, "cwd": root, "cwd_source": "session"})
    if cwd:
        record_session_cwd(task, cwd)


def native_background_command(command, cwd):
    # The pinned registry stores cwd on ProcessSession but omits it from
    # env.execute. Its inner login shell must enter the resolved native
    # command directory before running any user command. No shared chdir.
    if not isinstance(cwd, str) or not cwd.startswith("/") or "\0" in cwd:
        raise RuntimeError("ACE_HERMES_BACKGROUND_CWD_REQUIRED")
    return "cd -- " + shlex.quote(cwd) + " || exit $?;\n" + command


def install_docker_background_cwd():
    """Temporary pinned upstream cwd correction; retain native process lifecycle."""
    from tools.process_registry import process_registry
    from tools.environments.docker import DockerEnvironment
    original = process_registry.spawn_via_env
    if getattr(original, "_ace_docker_background_cwd", False):
        return None
    signature = inspect.signature(original)

    @functools.wraps(original)
    def spawn(*args, **kwargs):
        bound = signature.bind(*args, **kwargs)
        bound.apply_defaults()
        if isinstance(bound.arguments["env"], DockerEnvironment):
            bound.arguments["command"] = native_background_command(
                bound.arguments["command"], bound.arguments["cwd"])
        return original(*bound.args, **bound.kwargs)

    spawn._ace_docker_background_cwd = True
    process_registry.spawn_via_env = spawn
    return original


def install_docker_worktree_binding(root):
    """Bridge the pinned local-only allocation guard, not the allocator.

    The upstream child seeding and finalize/archive code still run unchanged.
    Docker subagents share their parent's native execution container; each
    child uses its own native Git branch/worktree within the mounted repository.
    """
    from tools import delegate_tool_child_run, subagent_worktree
    from hermes_cli.config import load_config_readonly

    original = delegate_tool_child_run._create_isolated_worktree
    if getattr(original, "_ace_docker_worktree_binding", None):
        raise RuntimeError("ACE_HERMES_DOCKER_WORKTREE_BINDING_ALREADY_INSTALLED")

    @functools.wraps(original)
    def allocate(parent_agent, parent_task_id, subagent_id):
        cfg = load_config_readonly()
        terminal = cfg.get("terminal") or {}
        if terminal.get("backend") != "docker":
            return original(parent_agent, parent_task_id, subagent_id)
        check_docker_worktrees(root, terminal)
        from tools.delegate_tool import _get_worktree_isolation, _resolve_workspace_hint
        from tools.terminal_tool import get_session_cwd
        if not _get_worktree_isolation():
            return original(parent_agent, parent_task_id, subagent_id)
        cwd = get_session_cwd(parent_task_id) or _resolve_workspace_hint(parent_agent) or str(root)
        cwd = docker_host_cwd(root, cwd)
        selector_for(root, cwd, False)
        return subagent_worktree.create_subagent_worktree(str(cwd), subagent_id=subagent_id)

    allocate._ace_docker_worktree_binding = str(root)
    delegate_tool_child_run._create_isolated_worktree = allocate
    install_docker_background_cwd()
    return original


def active_terminal_backend(child, root=None):
    try:
        from tools.terminal_tool import _session_scope
        from hermes_cli.config import load_config_readonly
        from agent.terminal_env_registry import get_provider

        terminal = load_config_readonly().get("terminal") or {}
        backend = _session_scope().env_type
        if backend == "local":
            return backend
        if backend == "docker":
            if root is None:
                raise RuntimeError("ACE_HERMES_DOCKER_WORKTREE_CONFIG_REQUIRED")
            check_docker_worktrees(root, terminal)
            return backend
        if child:
            raise RuntimeError("ACE_HERMES_K3S_TASK_SHELL_CHILD_UNSUPPORTED")
        provider = get_provider(backend) if backend in {"k3s-task-shell", "ace_harbor_task"} else None
        if provider is None or provider.name != backend or not provider.is_available():
            code = ("K3S_TASK_SHELL_UNAVAILABLE" if backend == "k3s-task-shell"
                    else "HARBOR_TASK_SHELL_UNAVAILABLE")
            raise RuntimeError("ACE_HERMES_" + code)
        return backend
    except RuntimeError:
        raise
    except Exception as exc:
        raise RuntimeError("ACE_HERMES_TERMINAL_BACKEND_UNAVAILABLE") from exc


def selector_for_backend(root, task, child, child_id, backend):
    if backend == "ace_harbor_task":
        from agent.terminal_env_registry import get_provider

        provider = get_provider(backend)
        binding = provider.workspace_binding
        if not isinstance(binding, dict) or binding.get("hostRoot") != str(root):
            raise RuntimeError("ACE_HERMES_HARBOR_WORKSPACE_BINDING_MISMATCH")
        remote_root = binding.get("remoteRoot")
        cwd = Path(session_workspace_cwd(task, child))
        remote = Path(remote_root) if isinstance(remote_root, str) else None
        if (remote is None or not remote.is_absolute() or str(remote) != remote_root
                or ".." in remote.parts or not cwd.is_absolute() or ".." in cwd.parts
                or not cwd.is_relative_to(remote)):
            raise RuntimeError("ACE_HERMES_HARBOR_WORKSPACE_PATH_MISMATCH")
        if not provider.verify_workspace_binding():
            raise RuntimeError("ACE_HERMES_HARBOR_WORKSPACE_SOURCE_MISMATCH")
        return "root"
    if backend == "k3s-task-shell":
        if child:
            raise RuntimeError("ACE_HERMES_K3S_TASK_SHELL_CHILD_UNSUPPORTED")
        # Remote cwd may name only the configured task workspace; host cwd
        # must independently resolve to the bound primary checkout.
        from agent.terminal_env_registry import get_provider

        provider = get_provider(backend)
        binding = provider.source_binding
        if binding["hostRoot"] != str(root) or git(root, "rev-parse", "HEAD").strip() != binding["sourceCommit"]:
            raise RuntimeError("ACE_HERMES_K3S_TASK_SOURCE_MISMATCH")
        if git(root, "status", "--porcelain", "--untracked-files=all").strip():
            raise RuntimeError("ACE_HERMES_K3S_TASK_SOURCE_DIRTY")
        cwd = Path(session_workspace_cwd(task, False))
        remote = Path(binding["remoteRoot"])
        if cwd.is_absolute() and ".." not in cwd.parts and cwd.is_relative_to(remote):
            return selector_for(root, root, False)
        if selector_for(root, cwd, False) != "root":
            raise RuntimeError("ACE_HERMES_K3S_TASK_SHELL_ROOT_REQUIRED")
        return "root"
    cwd = session_workspace_cwd(task, child)
    if backend == "docker":
        cwd = docker_host_cwd(root, cwd)
    return selector_for(root, cwd, child, child_id)


def load_native_bootstrap():
    spec = importlib.util.spec_from_file_location(
        "ace_native_bootstrap", Path(__file__).with_name("native_bootstrap.py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def install_execution_binding(root, endpoint, key, *, native_binary=None, managed=None, harbor=False):
    from agent import conversation_loop, turn_api_call, auxiliary_client
    from agent.delegation_context import is_delegated_child_context
    from gateway import session_kanban
    from hermes_cli import kanban_db
    from hermes_cli.auth_codex import _codex_pool_route_base_url
    from hermes_cli.config import load_config_readonly
    from hermes_cli.profiles import resolve_profile_env
    from hermes_constants import get_hermes_home

    root = Path(root).resolve(strict=True)
    endpoint = validate_endpoint(endpoint, harbor=harbor)
    native = load_native_bootstrap() if native_binary else None
    if native is not None:
        native_binary = native.verify_binary(native_binary)
    if managed is not None:
        if (native is None or not isinstance(managed, dict)
                or set(managed) != {"workspace", "branch"}):
            raise RuntimeError("ACE_HERMES_KANBAN_DEDICATED_PROFILE_REQUIRED")
        managed = dict(managed)
        managed_checkout_selector(root, managed["workspace"], managed["branch"])
    binding_id = (str(root), endpoint, hashlib.sha256(key).digest(),
                  str(native_binary) if native_binary else None,
                  None if managed is None else (managed["workspace"], managed["branch"]))
    existing = getattr(conversation_loop.run_conversation, "_ace_workspace_binding", None)
    if existing is not None:
        if existing == binding_id:
            return
        raise RuntimeError("ACE_HERMES_BINDING_ALREADY_INSTALLED")
    if conversation_loop.perform_api_call is not turn_api_call.perform_api_call:
        raise RuntimeError("ACE_HERMES_EXECUTION_SEAM_CHANGED")

    def live_selector(context):
        require_managed_board(context)
        return live_managed_selector(root, context,
                                     claim_is_live=session_kanban._bound_claim_is_live,
                                     get_task=kanban_db.get_task)

    def verify_managed_turn(session, selector, child, backend):
        frame_binding = _KANBAN_SCOPE.get()
        if frame_binding is None:
            # Ambient worker markers can deny, but never authorize a turn.
            if managed is not None or os.environ.get("HERMES_KANBAN_TASK"):
                raise RuntimeError("ACE_HERMES_KANBAN_FRAME_REQUIRED")
            return
        expected_session, context = frame_binding
        if session != expected_session or child or backend not in {"local", "docker"}:
            raise RuntimeError("ACE_HERMES_KANBAN_TURN_SCOPE_MISMATCH")
        card = require_managed_board(context)
        if card.get("planning"):
            if backend != "docker":
                raise RuntimeError("ACE_HERMES_PLANNING_DOCKER_REQUIRED")
            check_private_planning_mounts(root, load_config_readonly().get("terminal") or {})
        if live_selector(context) != selector:
            raise RuntimeError("ACE_HERMES_KANBAN_CHECKOUT_MISMATCH")
        native.managed_profile_environment(native_binary, Path(context["workspace"]))

    native_managed_turn = session_kanban._run_task_turns

    @functools.wraps(native_managed_turn)
    def managed_turn(agent, frame, history, context):
        session = str(getattr(agent, "session_id", "") or "")
        if (not session or (frame.get("scope") or {}).get("session_id") != session
                or (frame.get("policy") or {}).get("source") != "kanban"
                or _KANBAN_SCOPE.get() is not None):
            raise RuntimeError("ACE_HERMES_KANBAN_FRAME_INVALID")
        # Freeze only native identity coordinates; never retain raw prompt,
        # credentials, or model output in the routing scope.
        fields = ("db", "board", "task_id", "run_id", "claim_lock", "profile", "workspace", "branch")
        try:
            # Reuse the owner's frozen frame, not worker-controlled ambient
            # identity, including the native Goal mode.
            frozen = json.loads(frame["policy"]["kanban_json"])
            if (not isinstance(frozen, dict) or any(frozen.get(name) != context[name] for name in fields)
                    or type(context.get("goal_mode", False)) is not bool
                    or frozen.get("goal_mode", False) != context.get("goal_mode", False)):
                raise RuntimeError("ACE_HERMES_KANBAN_FRAME_INVALID")
            binding = {name: context[name] for name in fields}
            binding["goal_mode"] = context.get("goal_mode", False)
        except (KeyError, ValueError, TypeError) as exc:
            raise RuntimeError("ACE_HERMES_KANBAN_FRAME_INVALID") from exc
        if (managed is None or managed["workspace"] != binding["workspace"]
                or managed["branch"] != binding["branch"]):
            raise RuntimeError("ACE_HERMES_KANBAN_DEDICATED_PROFILE_REQUIRED")
        try:
            active_home = get_hermes_home().resolve(strict=True)
            if (Path(frame["home"]).resolve(strict=True) != active_home
                    or Path(resolve_profile_env(binding["profile"])).resolve(strict=True) != active_home):
                raise RuntimeError("ACE_HERMES_KANBAN_PROFILE_MISMATCH")
        except (KeyError, OSError, ValueError) as exc:
            raise RuntimeError("ACE_HERMES_KANBAN_PROFILE_UNAVAILABLE") from exc
        live_selector(binding)
        native.managed_profile_environment(native_binary, Path(binding["workspace"]))
        token = _KANBAN_SCOPE.set((session, binding))
        try:
            return native_managed_turn(agent, frame, history, context)
        finally:
            _KANBAN_SCOPE.reset(token)

    def scope_session(agent, initial_session):
        # Hermes may adopt a compression child inside build_turn_context, or
        # rotate during compression. Keep the task/worktree binding, but use
        # the live agent's session for ordinary turns and their hook/relay
        # correlation. Managed Kanban frames retain their frozen identity.
        if _KANBAN_SCOPE.get() is not None:
            return initial_session
        session = str(getattr(agent, "session_id", "") or "")
        if not session:
            raise RuntimeError("ACE_HERMES_SESSION_REQUIRED")
        return session

    def current_scope():
        scope = _SCOPE.get()
        if scope is None:
            raise RuntimeError("ACE_HERMES_WORKSPACE_SCOPE_REQUIRED")
        task, agent, initial_session, selector, child, child_id, backend = scope
        session = scope_session(agent, initial_session)
        if active_terminal_backend(child, root) != backend:
            raise RuntimeError("ACE_HERMES_TERMINAL_BACKEND_CHANGED_DURING_TURN")
        if selector_for_backend(root, task, child, child_id, backend) != selector:
            raise RuntimeError("ACE_HERMES_WORKSPACE_CHANGED_DURING_TURN")
        verify_managed_turn(session, selector, child, backend)
        return selector, session

    def request_for(request, actual_endpoint):
        if str(actual_endpoint).rstrip("/") != endpoint:
            raise RuntimeError("ACE_HERMES_DIRECT_PROVIDER_ROUTE_DENIED")
        selector, session = current_scope()
        return bind_headers(request, key, selector, session)

    def bound_checkout(kwargs):
        scope = _SCOPE.get()
        if scope is None:
            return None
        task, agent, initial_session, selector, child, child_id, backend = scope
        session = scope_session(agent, initial_session)
        if kwargs.get("task_id") != task or kwargs.get("session_id") != session:
            return None
        if selector_for_backend(root, task, child, child_id, backend) != selector:
            raise RuntimeError("ACE_HERMES_WORKSPACE_CHANGED_DURING_TURN")
        verify_managed_turn(session, selector, child, backend)
        return root if selector == "root" else root / selector.removeprefix("hermes-worktree:")

    def current_freshness(kwargs):
        scope = _SCOPE.get()
        state = _FRESHNESS_SCOPE.get()
        if scope is None or state is None:
            return None
        task, agent, initial_session, _, _, _, _ = scope
        if kwargs.get("task_id") != task:
            return None
        session = kwargs.get("session_id")
        if session and session != scope_session(agent, initial_session):
            return None
        return state

    native_turn = conversation_loop.run_conversation
    signature = inspect.signature(native_turn)

    @functools.wraps(native_turn)
    def turn(*args, **kwargs):
        bound = signature.bind(*args, **kwargs)
        agent = bound.arguments["agent"]
        task = bound.arguments.get("task_id")
        session = str(getattr(agent, "session_id", "") or "")
        child = bool(getattr(agent, "is_subagent", False) or is_delegated_child_context())
        if not task or not session:
            raise RuntimeError("ACE_HERMES_TASK_BINDING_REQUIRED")
        backend = active_terminal_backend(child, root)
        child_id = getattr(agent, "_subagent_id", None) if child else None
        selector = selector_for_backend(root, task, child, child_id, backend)
        if child and task != child_id:
            raise RuntimeError("ACE_HERMES_CHILD_TASK_MISMATCH")
        verify_managed_turn(session, selector, child, backend)
        if backend == "docker" and not child:
            bind_docker_session_workspace(root, task)
        token = _SCOPE.set((task, agent, session, selector, child, child_id, backend))
        freshness_token = _FRESHNESS_SCOPE.set(None)
        freshness = None
        try:
            if native is not None:
                def refresh_bound():
                    current_scope()
                    live_session = scope_session(agent, session)
                    checkout = bound_checkout({"task_id": task, "session_id": live_session})
                    if _KANBAN_SCOPE.get() is not None:
                        environment = native.managed_profile_environment(native_binary, checkout)
                        return native.refresh_workspace(native_binary, checkout, checkout, environment=environment)
                    return native.refresh_workspace(native_binary, root, checkout,
                        connected_dispatch=original_registry_dispatch, task_id=task,
                        session_id=live_session)

                # The task-owned registry (already pinned for workspace
                # routing) survives individual turns. Observe before refresh
                # so completion during that operation cannot clear dirty.
                from tools.process_registry import process_registry

                def background_active():
                    return process_registry.has_active_processes(task)

                try:
                    pending_before_refresh = background_active()
                except Exception:
                    pending_before_refresh = True
                project = refresh_bound()
                checkout = bound_checkout({"task_id": task, "session_id": scope_session(agent, session)})
                freshness = native.NativeTurnFreshness(
                    project, refresh_bound, checkout=checkout, background_active=background_active,
                    initially_dirty=pending_before_refresh, refresh_clean_reads=True)
                _FRESHNESS_SCOPE.set(freshness)
            return native_turn(*args, **kwargs)
        finally:
            if freshness is not None:
                freshness.closed.set()
            _FRESHNESS_SCOPE.reset(freshness_token)
            _SCOPE.reset(token)

    turn._ace_workspace_binding = binding_id
    native_call = turn_api_call.perform_api_call

    @functools.wraps(native_call)
    def call(agent, *, api_kwargs, **kwargs):
        if agent.api_mode != "codex_responses":
            raise RuntimeError("ACE_HERMES_NATIVE_RESPONSES_REQUIRED")
        return native_call(agent, api_kwargs=request_for(api_kwargs, agent.base_url), **kwargs)

    native_aux_resolve = auxiliary_client._resolve_codex_credential_and_base

    @functools.wraps(native_aux_resolve)
    def resolve_auxiliary():
        credential, base = native_aux_resolve()
        if not credential:
            return credential, base
        return credential, configured_auxiliary_endpoint(
            base, endpoint, load_config_readonly().get("model"),
            _codex_pool_route_base_url)

    def auxiliary_request(client, kwargs):
        if not isinstance(client, (auxiliary_client.CodexAuxiliaryClient,
                                   auxiliary_client.AsyncCodexAuxiliaryClient)):
            raise RuntimeError("ACE_HERMES_AUX_NATIVE_RESPONSES_REQUIRED")
        if str(client._real_client.base_url).rstrip("/") != endpoint:
            raise RuntimeError("ACE_HERMES_AUX_ROUTE_DENIED")
        if _SCOPE.get() is None and _KANBAN_SCOPE.get() is not None:
            session, context = _KANBAN_SCOPE.get()
            if not context["goal_mode"] or str(client.base_url).rstrip("/") != endpoint:
                raise RuntimeError("ACE_HERMES_GOAL_AUX_SCOPE_REQUIRED")
            selector = live_selector(context)
            native.managed_profile_environment(native_binary, Path(context["workspace"]))
            return bind_headers(kwargs, key, selector, session)
        return request_for(kwargs, client.base_url)

    def sync_wrapper(native):
        @functools.wraps(native)
        def wrapped(client, kwargs, *args, **options):
            return native(client, auxiliary_request(client, kwargs), *args, **options)
        return wrapped

    def async_wrapper(native):
        @functools.wraps(native)
        async def wrapped(client, kwargs, *args, **options):
            return await native(client, auxiliary_request(client, kwargs), *args, **options)
        return wrapped

    # These are the native relay attempt funnels, including retries, fallback
    # rungs and auxiliary compression. The original implementation is retained.
    replacements = {
        "_relay_sync_completion": sync_wrapper(auxiliary_client._relay_sync_completion),
        "_relay_async_completion": async_wrapper(auxiliary_client._relay_async_completion),
        "_relay_sync_stream": sync_wrapper(auxiliary_client._relay_sync_stream),
    }
    install_docker_worktree_binding(root)
    if native is not None:
        native.bind_task_hook_cwd(bound_checkout)
        original_registry_dispatch = native.bind_native_freshness_dispatch(current_freshness)
    conversation_loop.run_conversation = turn
    conversation_loop.perform_api_call = call
    turn_api_call.perform_api_call = call
    session_kanban._run_task_turns = managed_turn
    auxiliary_client._resolve_codex_credential_and_base = resolve_auxiliary
    for name, replacement in replacements.items():
        setattr(auxiliary_client, name, replacement)


def register(ctx):
    # Native Hermes plugin entrypoint. Failures cannot select the parent
    # implicitly: Bifröst worktree mode rejects all unsigned generation.
    import agent.conversation_loop
    source = Path(agent.conversation_loop.__file__).resolve().parents[1]
    config = json.loads((Path(__file__).parent / "binding.json").read_text())
    verify_source(source, require_guard=config.get("managed") is not None,
                  harbor=config.get("routingKeyFile") is not None)
    install_execution_binding(config["root"], config["endpoint"], workspace_routing_key_for_binding(config),
                              native_binary=config.get("nativeCbmBinary"), managed=config.get("managed"),
                              harbor=config.get("routingKeyFile") is not None)
