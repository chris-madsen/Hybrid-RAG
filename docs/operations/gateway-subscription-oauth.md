# Hermes + Bifröst + ACE: native ChatGPT subscription route

**Authority:** [ADR-021](../references/ADR-021-bifrost-single-gateway-ace-context-service.md), [OpenSpec 013](../../openspec/changes/013-gateway-g11-production-acceptance/), and the [current runtime architecture](current-architecture.md).

Hermes owns its ChatGPT/Codex subscription OAuth and native Responses loop. Bifröst is the only model-generation route and forwards that bearer on its supported subscription passthrough. ACE supplies policy-only admission of the original request and fresh authorization for every physical provider send. The body is unchanged: ACE does not run code retrieval or add CBM output. Code discovery uses the original upstream CBM tools, skill and hooks inside Hermes.

## Route and ownership

```text
Hermes native Responses client
  -> Bifröst /chatgpt_passthrough/backend-api/codex/responses
  -> ACE Go connector and authenticated loopback context v3 policy admission
  -> Bifröst per-physical-send guard
  -> https://chatgpt.com/backend-api/codex/responses
```

The Hermes SDK base URL is the Bifröst prefix `/chatgpt_passthrough/backend-api/codex`; the Responses client appends `/responses`. Do not point Hermes to ACE's loopback RPC or directly to ChatGPT/OpenAI. No Chat Completions conversion, second provider route, API-key billing fallback or ACE proxy is supported.

The internal `/internal/ace-context/v3/project` route retains a legacy name. It admits the original native request without code retrieval or body mutation and returns a policy-only receipt. That receipt does not prove a CBM result, source-path isolation or provider delivery. `PREPARED` is not a send permit. Bifröst must obtain a fresh single-use ACE decision against the exact final body, configured provider/model/destination, source/data policy and attempt identity for each physical send and retry.

Hermes is the only owner of its subscription OAuth state. ACE must not inspect, refresh or replace the bearer. The connector uses a separate process-to-process secret for loopback RPC; keep it outside logs and repository files.

## Configuration and policy

Use the current [ACE configuration/readiness matrix](ace-configuration-and-readiness-matrix.md) and local deployment values for the exact Bifröst and ACE settings. Configure Hermes with the supported Bifröst endpoint and its own OAuth store. Configure the Bifröst ACE plugin and local ACE RPC with the same high-entropy connector secret. Keep provider, model, destination, source/data-class, secret and `store:false` checks enabled at transmission time.

Owner decision (2026-12-06): the trusted local R&D agent may run functional C03-C08 trials on the existing configured subscription route and permitted data, including serial paired Harbor jobs with its dedicated Hermes OAuth store. Use the actual provider/model/data and per-send checks above; do not make incomplete production credential isolation, optional telemetry or unmeasured savings a local startup gate. Production C06-C08 acceptance still requires its own observed evidence. This does not authorize a direct provider route, another agent's credentials or private-source transmission outside the configured policy.

A workspace selector, request/session header or trusted-workspace approval is not proof of filesystem path isolation. The current native source boundary remains unqualified; do not treat CBM tool availability or an ACE policy receipt as an isolation certificate.

## Verification boundaries

- Source inspection, TypeScript/Go contracts, plugin builds and mock HTTPS tests establish only local behavior at their tested revisions.
- Native CBM lifecycle probes do not prove that the configured Hermes profile loaded the upstream tools or that the model selected them during a real task.
- Policy-only admission tests do not prove provider egress. Real provider acknowledgement must correlate to the exact final request and attempt through the deployed Hermes + Bifröst + ACE path.
- Streaming, cancellation, multi-turn tool/reasoning continuity, independent task quality and paired usage economics remain separate acceptance evidence.

See the [Hermes task-runtime probe](hermes-task-runtime-probe.md), [integrated native-CBM review](../reviews/2026-12-04-ncbm-integrated-review.md), and the [G11 tracker](../../openspec/changes/013-gateway-g11-production-acceptance/tasks.md). These documents report evidence as observed; no live user subscription or paid trial is implied by configuration examples.
### Stored native cooldown diagnostics

The Harbor adapter does not schedule provider cooldowns, compute a retry
deadline or interpret a native exception as a fresh HTTP 429. Its read-only
preflight reports a persisted Hermes quota stop as
oauth-native-cooldown-unverified. It leaves the original auth-store state
unchanged. Current account availability must be established through the
supported native Hermes recovery path; stored status is not a new provider
response. Do not clear the persisted state in ACE, adopt another login, or
reroute generation to bypass it. Historical numeric retry hints remain
retained as historical diagnostics, not current quota evidence.

### Native cooldown recovery

The trusted Harbor profile disables external login adoption. After verifying the effective generation, auxiliary and workspace bindings, the Lease-owned trial may invoke the pinned Hermes resolver for a single dedicated OAuth pool entry when its read-only check reports a cooldown. The native resolver owns the account-usage probe and may clear persisted cooldown metadata only after a positive upstream result; refusal, an unavailable usage endpoint and multiple exhausted credentials remain blocked. The usage URL is derived from the exact pinned Bifröst base (`/chatgpt_passthrough/backend-api/wham/usage`), not a direct generation endpoint. Offline tests stub only the native quota probe. The corresponding guarded Bifröst metadata route and real provider response must be verified before claiming live recovery.
