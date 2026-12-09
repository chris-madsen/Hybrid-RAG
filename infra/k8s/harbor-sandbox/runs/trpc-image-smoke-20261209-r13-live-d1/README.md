# Hermes/CBM D1 live integration smoke - R13

R13 replaces the failed R12 queue entry. R12 stopped before model egress with a Harbor task Pod identity mismatch and produced no token usage. The Runner now reports failed identity predicates without logging field values and handles malformed image fields as a contract failure.

This is one provisional D1 ACE arm through Hermes, native CBM, and Bifröst. It is not a paired benchmark or token-savings result. The public tRPC task archive and D1 oracle remain pinned to the same upstream source and digest as R12.

- Source commit: f6099d7682defcc8bc42e8fd696015ad4c117d01
- Runner image: ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:2e9c4b5100d5cb3b8ebadbe2a1a150f841e91adba79164ed38541298c57cc430
- Task namespace: ace-harbor-cbm-d1-r13-20261209
- Output PVC: ace-harbor-output-8410ea1e74e45379
- Provider route: Bifröst only

A short-lived, read-only artifact-reader Pod is included for collecting redacted run diagnostics from the retained output PVC. It has no environment variables, no writable mount, and no service-account token.
