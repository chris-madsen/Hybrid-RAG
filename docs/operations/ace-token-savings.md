# ACE token savings: measurement, not an admission gate

**Owner decision (2026-11-14):** Token-savings accounting is observational. Lack of a model-exact counter **MUST NOT introduce a new context-delivery block or authorization failure**. An obsolete proposal to block Gateway on an unverified model token counter is rejected (PR #239). Existing independent safety/identity checks are unaffected.

## Historical request-level diagnostic

The retired additive-projection integration wrote JSONL receipts when `ACE_CONTEXT_RECEIPT_FILE` was configured. Those historical receipts contain `originalEstimatedTokens`, `projectedEstimatedTokens` and `estimatedAddedTokens`. Later historical receipts also carried `estimatedTokensSaved` and `tokenSavingsMeasurement=message_content_char_heuristic_v1`. These fields are historical reporting data, not current admission inputs. The current native CBM route uses unchanged-body policy admission; its receipts are not code-retrieval receipts and cannot establish native discovery savings. The following utility remains available for historical data only.

Run:

```sh
python3 scripts/report-ace-token-savings.py path/to/receipts.jsonl
python3 scripts/report-ace-token-savings.py path/to/receipts.jsonl --json
```

The report sums distinct request receipts (deduplicated on session/request identity). It excludes blocked, malformed and unsupported rows and handles older receipts without the added fields. No-op projections contribute zero savings. It reports the **net difference between pre- and post-projection content-only heuristic estimates**; it does not store text or print credentials.

## Provider-measured savings for a completed agent task

The heuristic is approximately message-content characters / 4. It excludes provider-added wrappers, tool schemas, actual model tokenization, cached tokens and generated output. It is **not** an actual GPT model token count, a monetary cost saving or proof of the project's 5× hypothesis.

To measure actual token efficiency, compare complete matched baseline and ACE task cohorts, including unsuccessful attempts, retries and continuations. Report task success separately and calculate accepted-task economics without silently discarding failure costs. Compare treatments only after proving their actual runtime distinction; use provider or Harbor `n_input_tokens`, `n_output_tokens`, cached input and costs. The existing `scripts/render-harbor-paired-report.ts` already produces a baseline-vs-ACE token and cost delta. A single post-request `usage` record is actual usage for that request, **not** the counterfactual number of tokens saved relative to an unsent request.

Missing estimates are represented as missing/not measured; do not fabricate model-exact counts. Telemetry must not alter authorization, model requests or retry behavior.
