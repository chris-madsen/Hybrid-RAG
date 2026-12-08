# Harbor tRPC task-image pull smoke, retry 8

R8 passed through Flux at main@7068c4e9290fa7cba70c14894b5757fcddc66f67. Harbor completed one Oracle trial with reward 1.0 and zero exceptions. The Oracle confirmed the full pinned tRPC commit 05ad118fd697c28a596690cb6b071b6d5cb6dbd5.

Runner Job UID: be41ff95-93b8-41eb-bcf9-5ab88571d7f0; Runner Pod UID: 6a2de43f-e2c9-453c-8497-399b09ae946a; observed Runner imageID: ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:19de4224071d450c3aa3a45abf1c6772067becbc1a773a93041489e695715e47. Retained output PVC UID d931d9a5-9a09-491c-a379-6f0cbf2825e1 is Bound to PV pvc-d931d9a5-9a09-491c-a379-6f0cbf2825e1.

No model request ran; this confirms only the pinned task image and Harbor/k3s task path. It is not CBM token-savings evidence. R7's retained output PVC remains preserved.
