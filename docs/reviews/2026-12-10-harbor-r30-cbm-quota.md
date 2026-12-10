# R30 native CBM medium smoke: OAuth cooldown

## Observed outcome

The single provisional D1 CBM-first smoke from [PR #762](https://github.com/chris-madsen/Hybrid-RAG/pull/762) reached a real Harbor task on the owner k3s cluster. It did not reach model generation. The trial ended on 2026-12-10 at 01:41:37 UTC with `oauth-rate-limited; retry-after-seconds=21440`. This was a native Hermes pre-generation profile rejection, not a newly observed provider HTTP request. The indicated retry time was approximately 07:38:57 UTC, not a guarantee of later quota availability. The bounded retry diagnostic introduced by [#760](https://github.com/chris-madsen/Hybrid-RAG/pull/760) worked. No further provider attempt was made.

- Source and applied Flux revision: `4994c63d332c35995f0dda4ec20685294e870c0f`.
- Reviewed inputs: [R30 run manifest](../../infra/k8s/harbor-sandbox/runs/trpc-image-smoke-20261210-r30-live-d1/run-manifest.json).
- Runner source: `ad56db6b5ef182ff98af9d2032a5dfcbb9a779bb`; actual image digest `sha256:cecf5c7fdcb4014c294b32ac4c2fabbee97b5e497073faace15baa292c2d6441`; Runner Pod UID `9547b96c-f28f-42d4-bc3d-c8e1147560e8`, exit 1.
- Task Pod UID `edaa2a05-3dfb-44c5-acd9-d019c8d622e2`; actual task image digest `sha256:df8fce16cab8fa5bcdcc2e89b2a2b718e72e98c90a8b704e59fcc1e0819485c8`. Observed no mounted volumes, no secretKeyRef environment entries and automountServiceAccountToken=false. Namespace deny-all policy is defined in reviewed inputs; no independent live network-denial or model-driven broker test was observed.
- Native activation receipt: READY, CBM v0.12.1, pinned tRPC source, representative query PASS, index ready. Existing `inspect-harbor-smoke-evidence.mjs` returned FAILED / taskQuality FAILED / nativeActivation RECEIPT_MATCHED / nativeToolVisibility NOT_RUN / providerDelivery UNKNOWN / physicalProviderUsage UNKNOWN / fiveXClaimAllowed false.
- Harbor trial `D1__ke2wCEp`: verifier reward 0, exception retained, input/cache/output token fields null. Do not interpret null as zero or include this provisional trial as a confirmatory pair.
- OAuth refresh Lease was free after completion. All 39 pre-existing PVCs retained their recorded UIDs and volumes; R30 output claim `ace-harbor-output-3ca6dc4c2dd787b2` was Bound, UID `cd3dd4a0-b08a-4d0f-a6af-07f621b642de`, with helm.sh/resource-policy=keep.

## Evidence retention and next gate

Retain the complete R30 output PVC. Private local copies of the trial result and activation receipt were also captured before retiring the queue. Their raw SHA-256 values are respectively:

- `a6617e74f02630dbb5b7f7bdea8b0b783192d3a0134334318ba6212437d56b8a` (result.json)
- `a71e4d00ab2375795ed1c488069ef32f42eb75458cb54ff3a8231d9807473de0` (cbm-native-activation.json)

Only redacted outcome and identities are published. Retire the completed failed release from the active GitOps queue without removing its frozen source inputs or output claim. Do not retry during the indicated cooldown or switch accounts/routes to bypass it. OpenSpec 017 tasks 3.2 and 3.4 remain open. R4 is blocked by native quota; R5, the full 15-pair medium cohort, has not run. No token-savings factor is measured. The next viable provider trial requires the existing reviewed GitOps queue and the same authorized route, with actual quota availability established; the full paired launcher, source/runtime bindings and independent grading remain outstanding.
