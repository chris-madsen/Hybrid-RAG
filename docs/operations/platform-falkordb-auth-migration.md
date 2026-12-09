# FalkorDB Redis authentication — opt-in migration overlay (A-01 / F01)

**Do not activate this directory on the owner cluster as a standalone fix.**
This is a credential-delivery schema and an **unreferenced** Helm values
overlay for the **second stage** after FalkorDB ingress NetworkPolicy PR #701.
The cluster's `infra/k8s/ace-local/kustomization.yaml` does **not** import
the migration directory; neither Flux nor the Helm chart use these files yet.

## Contract

- Owner provisions a high-entropy Redis password at OpenBao KV v2 path
  `kv/ace/local/falkordb` with property `password`. Use a hidden operator
  prompt or credential manager; **never** place the value in Git, CLI flags,
  command history, kubectl logs, a ConfigMap or this document.
- The opt-in ExternalSecret derives a Kubernetes Opaque Secret named
  `ace-falkordb-auth` containing server `REDIS_ARGS`, probe
  `REDISCLI_AUTH`, and client `FALKORDB_PASSWORD`. All values remain Secret
  data; no value is interpolated into Flux ConfigMaps.
- Only after ESO reports `Ready=True` and the real Secret exists may an
  operator include the secret overlay in Helm `valuesFrom` **and** update
  every authorized Graphiti/ACE client with
  `FALKORDB_PASSWORD` via `valueFrom.secretKeyRef`.
- The pinned FalkorDB image supports Redis `REDIS_ARGS --requirepass`; when
  `REDISCLI_AUTH` is set in the container, existing `redis-cli PING` probes
  authenticate without passing a password in argv.
- Verify client authentication with the exact installed pinned Graphiti
  driver and sidecar runtime. Current Graphiti is not a proven active
  production adapter; enabling server auth without client migration can
  break future memory operations.

## Owner-only, explicitly reviewed adoption sequence

1. Confirm backup/isolated restore of the retained `falkordb-data` PVC; record
   source digest and image ID. Establish rollback of both credentials and Helm
   values. Do not copy production keys into a disposable CI cluster.
2. Run Helm template with `falkordb-values.yaml` and `falkordb-values.auth.yaml`
   against the pinned chart **in a disposable cluster**. Confirm expected
   env.valueFrom and probe. Run ESO with fake credentials there.
3. Stage OpenBao path/policy for ESO, then reconcile the opt-in ExternalSecret.
   Check only `status.conditions` and Secret metadata, never its raw data.
4. Configure all Graphiti/ACE clients with SecretKeyRef; run authenticated
   read/write, then enable Redis server auth in one controlled migration
   window, and verify an unauthenticated PING receives NOAUTH. Validate
   ingress DENY from foreign Pod and allowed legitimate client.
5. Restart the StatefulSet in disposable k3s and verify persistent graph
   membership, PVC UIDs and both success/denial paths. Repeat a network
   negative test from a *hostNetwork* actor; NetworkPolicy alone does not
   prove node isolation.
6. Only after owner-host evidence and rollback proof modify the **active**
   Flux Kustomization/HelmRelease in a second PR. Never backfill secret values
   into a Git-tracked ConfigMap.

**Status:** code scaffold present, live activation **BLOCKED**. F01 remains
open until both auth and policy checks are proven against the actual stack.
**Runtime impact:** NO_RUNTIME_EFFECT while unreferenced.
