# Platform host readiness and recovery evidence (A-00 / A-02 / A-07)

This procedure is **read-only** and does not change host units, Kubernetes manifests,
OpenBao keys, PVCs or workloads. It is not a production health certificate.

Run under the pinned Nix developer shell with the ACE-owned Kubernetes config:

```bash
bash scripts/platform-host-readiness.sh | tee platform-observation.tsv
```

The observation has a UTC timestamp and fixed metrics: `k3s`, `openbao`,
`openbao_unsealed`, `node_ready`, `flux_ready`, `eso_ready`,
`ace_pvcs_bound`, `cni_network_isolation`, `hostnetwork_provider_egress`,
`offhost_restore`. It never prints raw Secret objects or the OpenBao status JSON.
`PASS` means only the **specific read-only check** passed, not overall readiness.

All three last metrics deliberately remain `UNKNOWN` until **independent**
network and restore evidence is obtained. Existing `hostNetwork: true` Harbor
Runner and host OpenBao listening on `127.0.0.1:8200` mean normal Pod
NetworkPolicy is insufficient to certify physical provider egress isolation.

## Operator-only acceptance matrix (NOT executed by this repo PR)

| Case | Expected observation | Evidence / rollback |
|---|---|---|
| Cold boot | k3s active, OpenBao initialized/unsealed, Flux Ready, ESO Ready, state PVC Bound | Unit timestamps, resource UIDs, current source SHA, no credential values |
| OpenBao service stopped/sealed in disposable VM | k3s remains separately diagnosable; ESO dependent resources fail closed | Prove no unauthorized secret fallback; restore original VM snapshot |
| OpenBao restored | ESO/Flux eventually return Ready after credential refresh | Condition transitions and exact namespace/resource identity |
| k3s/Flux restart in disposable VM | PVC data intact; no orphan admission policies; no stale immutable Job replay | Snapshot+restore and observed controller revisions |
| Direct provider network from trusted host-network task | **DENY** (explicit host-level boundary), Bifröst route ALLOW | Actual source/destination and firewall/CNI attribution with sanitized traces |
| FalkorDB foreign Pod (TCP 6379) | DENY; authorized ACE peer ALLOW | Disposable CNI-enabled test and exact policy/pod labels |
| Encrypted off-host backup | Encryption at rest; separate-key custody; RPO/RTO measured | Off-host bundle identity and restore on isolated machine |
| OpenBao Raft restore | Restore only into isolated disposable OpenBao, never overwrite live Raft directory | Encrypted snapshot hash, unseal/status, no recovery key in logs |
| FalkorDB/SQLite restore | Consistent snapshot; graph and relational identity checks | Backup application quiescence, readonly verification, original PVC untouched |
| Native CBM | Reindex from source or verified cache, no stale-current attribution | Exact source revision and index checksum |

A retained `local-path` claim or archived ACE memory bundle is **not** an off-host
backup of Raft, FalkorDB or SQLite. Stop and obtain owner approval before any
service restart, unseal, snapshot, copying secret state, firewall edit or Pod deletion.

### Current evidence status

- Static script classification: testable with `bash test/platform-host-readiness.sh`.
- Actual owner-host read-only observation: **BLOCKED** until host access.
- Host-level egress DENY, isolated restore, cold reboot matrix: **NOT_RUN**.
- Nix/systemd unit activation and real OpenBao status: **NOT_RUN**.

Do not convert any `UNKNOWN` into `PASS` based on GitHub Actions alone.

## Evidence attribution

Store only fixed-field status output alongside the observed Git HEAD and Nix flake.lock digest. A successful local stub is not evidence that the owner's systemd, OpenBao, CNI or restored backups are healthy.

The GitHub PR deployment-impact classifier treats additions to executable scripts as `business-logic`, although this observer has no runtime deployment effect.

## Stale Flux Ready=True cannot satisfy a new generation

The read-only observer accepts a Flux Kustomization only when
`status.observedGeneration >= metadata.generation` as well as an up-to-date
`Ready=True` condition. When the metadata is present but the reconciliation
is still from an older spec, report `flux_ready=FAIL`, not PASS. Absent
metadata or observedGeneration must also fail closed. The offline fixture in
`test/platform-host-readiness.sh` exercises the generation-lag denial.
No cluster deployment or rollout occurs in the observer.
