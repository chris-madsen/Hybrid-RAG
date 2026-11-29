# ACE local provider dependencies

Native code retrieval uses the pinned Codebase Memory executable in the ACE runtime image, with no separate vector database service. This directory documents local provider boundaries; it is not evidence that production ACE context delivery or a real-agent workflow has passed acceptance.

## Native code retrieval

Use the native image and a local, registered workspace accessible to ACE. The previous remote host-helper code retrieval topology is not accepted by this runtime. Do not create a public source mount or relax the loopback RPC boundary. Use a dedicated service identity for ACE; do not share mutable CBM indexes with unrelated code retrieval clients. Upstream CBM owns its cache coordination. Cross-runtime/remote workspace acceptance remains a separate requirement.

## Graphiti and FalkorDB

The make install-local target installs pinned Graphiti Core 0.31.2 and deploys FalkorDB from infra/helm/falkordb. The Helm chart exposes only a cluster-internal ClusterIP service and retains its persistent volume claim when the release is removed. Its data volume is mounted at FalkorDB's /var/lib/falkordb/data path.

Graphiti Core and FalkorDB availability do not mean ACE extraction or recall is implemented. The ACE-native Graphiti provider, extraction/embedding model configuration, and real memory end-to-end checks remain a separate implementation stage. Do not enable ACE_ENABLE_GRAPHITI or claim memory retrieval based on installation alone. The legacy Graphiti tool-server adapter is not part of this architecture; MCP is not installed.

## Gateway-only deployment requirement

The only agent-facing ACE route is **Bifr\u00f6st \u2192 ACE context extension Projection HTTP**. The projection service listens on **loopback only** (127.0.0.1:8765 by default), so a Bifr\u00f6st+ACE deployment must share a network namespace (for example, containers in one Kubernetes Pod) or use an explicitly reviewed secure transport.

Do not open the ACE context extension on an external IP or invent a service/CIDR. A local installation is not a production certification: real signed container provenance, startup behavior, host-helper egress policy and final-provider wire evidence remain separate acceptance requirements.
