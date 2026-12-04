# Hermes task-runtime probe (C07 diagnostic)

The pinned task-runtime probe validates the installed Hermes executable, native Responses SDK route, endpoint identity, model and reasoning effort without loading OAuth credentials, private source or making a provider request. Its output is diagnostic only; it does not prove that the profile loaded native CBM tools, that the model selected a CBM operation, a real agent loop, provider-wire acceptance, task success or token savings.

## Local readiness

`preflight:feedback-loop` checks local Hermes OAuth configuration, the exact Bifröst route, ACE/Bifröst runtime readiness and loopback health. `preflight:paired-harbor` checks frozen Harbor job, task/dataset, OCI image and experiment inputs. A `READY` result is local configuration readiness, not C07 or C08 acceptance. Keep raw Hermes session exports and private source outside the repository; retain redacted evidence and hashes only.

Hermes must target Bifröst's `/chatgpt_passthrough/backend-api/codex` SDK base endpoint. The direct ChatGPT/OpenAI URL and ACE's local policy RPC are not agent endpoints. The subscription bearer stays in Hermes and is forwarded by the supported Bifröst route; ACE uses a separate connector secret.

## Native CBM behavior

The supported code-discovery path is the original Codebase Memory native tool server, skill and hooks configured for Hermes. Hermes chooses and issues the operations; CBM returns native tool results into Hermes' Responses loop. ACE does not query CBM for every request and does not inject a code evidence item. A local probe must separately establish that the real pinned profile loaded the expected CBM server/skill and that actual calls/results are bound to the task workspace. Tool availability or an installer manifest alone is not activation evidence.

The current source-boundary and child-worktree isolation are not certified by a matching project name, `CBM_ALLOWED_ROOT`, signed workspace selector, or successful hook. Record unknown and denied outcomes explicitly. Do not infer native execution success from model-call or provider traces alone.

## Local no-egress chain

The integrated review records a host-CI pass for the native CBM lifecycle and byte-bound policy-admission probe at the tested revisions. That fixture uses a deliberately invalid bearer and empty destination allowlist; it proves local routing/admission denial and native lifecycle behavior only. The exact tested SHA, job result and remaining failures are in [the integrated review](../reviews/2026-12-04-ncbm-integrated-review.md). Recheck exact-head hosted checks before citing them for another revision.

A successful local probe should establish the unchanged body digest across Bifröst ingress and ACE admission, the policy-only receipt binding, a distinct final-attempt authorization/denial, and the CBM lifecycle facts asserted by that probe. It must not claim a retrieval receipt, additive delivery, successful provider response, Hermes model-selected operation, accepted coding task or C05/C07 certification.

## Live acceptance remains separate

C03-C05 source/data policy and final-wire acceptance, C06 streaming/cancellation, C07 live Hermes task behavior and C08 distinct-treatment Harbor quality/economics require their own retained evidence. The integrated review marks the Harbor treatment gate blocked because existing jobs do not yet prove distinct baseline/native-CBM treatments. No live subscription request, paid benchmark or release approval follows from this diagnostic.

Use [current architecture](current-architecture.md), the [subscription route runbook](gateway-subscription-oauth.md), the [native CBM integration guide](codebase-memory-provider.md), and the [G11 tracker](../../openspec/changes/013-gateway-g11-production-acceptance/tasks.md) for current scope and gates.