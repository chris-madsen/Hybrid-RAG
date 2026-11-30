#!/usr/bin/env bash
# Execute real Harbor, never substitute a homegrown task orchestrator.
# Only use a fresh, disposable local cluster / separately approved sandbox.
set -euo pipefail
umask 077
if [[ "$#" != 4 && "$#" != 5 ]]; then
  printf '%s\n' 'Usage: harbor-kubernetes-acceptance.sh CANDIDATE_DIR_OR_DASH ADMIN_KUBECONFIG TASK_IMAGE_DIGEST NEW_OUTPUT_DIR [RUNNER_IMAGE_DIGEST]' >&2
  exit 2
fi
readonly candidate="$1" admin_config="$2" image="$3" output="$4" runner_image="${5:-}"
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
readonly root
app_template_chart="$(cat -- "$root/infra/k8s/app-template.oci-ref")"
readonly app_template_chart
[[ "$app_template_chart" =~ ^oci://ghcr\.io/bjw-s-labs/helm/app-template@sha256:[a-f0-9]{64}$ ]]
readonly harbor="$candidate/.venv/bin/harbor"
[[ -f "$admin_config" && "$output" == /* && ! -e "$output" && ! -L "$output" ]]
[[ "$image" =~ ^[a-zA-Z0-9./:_-]+@sha256:[0-9a-f]{64}$ ]]
if [[ -n "$runner_image" ]]; then
  [[ "$candidate" == '-' && "${ACE_HARBOR_DOCKER_REFERENCE:-0}" == 0 ]]
  [[ "$runner_image" =~ ^docker\.io/library/ace-harbor-runner@sha256:[a-f0-9]{64}$ ]]
  command -v helm >/dev/null
else
  [[ -x "$harbor" ]]
  [[ "$(git -C "$candidate" rev-parse HEAD)" == '33e3a17b639bdb9b34a07f6418a9fe3d68fe7887' ]]
  git -C "$candidate" diff --quiet HEAD --
fi
mkdir -- "$output"
namespace="ace-harbor-$(python3 -c 'import secrets; print(secrets.token_hex(8))')"
readonly namespace
admin() { kubectl --kubeconfig "$admin_config" --request-timeout=30s "$@"; }
ns_uid=''
harbor_pid=''
credential_directory="$(mktemp -d)"
mkdir -- "$credential_directory/home"
cleanup() {
  local status=$?
  trap - EXIT
  if [[ -n "$harbor_pid" ]]; then
    kill -TERM "$harbor_pid" 2>/dev/null || true
    wait "$harbor_pid" 2>/dev/null || true
  fi
  rm -rf -- "$credential_directory"
  if [[ -n "$ns_uid" ]]; then
    # UID precondition prevents removal of an unrelated replacement namespace.
    if ! jq -n --arg uid "$ns_uid" '{apiVersion:"v1",kind:"DeleteOptions",preconditions:{uid:$uid}}' \
        | admin delete --raw "/api/v1/namespaces/$namespace" -f - >/dev/null; then
      printf 'Namespace cleanup failed; inspect %s (UID %s).\n' "$namespace" "$ns_uid" >&2
      exit 1
    fi
    if ! admin wait --for=delete "namespace/$namespace" --timeout=120s; then exit 1; fi
  fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
# The operator must install the reviewed cluster-scoped policy first. Do not
# overwrite or delete any pre-existing policy from this acceptance script.
# Do not target a remote cluster accidentally.
admin config view --minify -o json | jq -e '.clusters[0].cluster.server | test("^https://(127\\.0\\.0\\.1|localhost):[0-9]+$")' >/dev/null
admin get validatingadmissionpolicy ace-harbor-candidate-pods >/dev/null
admin get validatingadmissionpolicybinding ace-harbor-candidate-pods >/dev/null
ns_uid="$(admin create namespace "$namespace" -o json | jq -er .metadata.uid)"
printf '%s\n' "$namespace $ns_uid" > "$output/namespace-identity.txt"
admin label namespace "$namespace" ace-harbor-sandbox=candidate pod-security.kubernetes.io/enforce=baseline pod-security.kubernetes.io/enforce-version=v1.37
admin create -n "$namespace" -f "$root/infra/k8s/harbor-sandbox/candidate-namespace-resources.yaml"
if [[ -n "$runner_image" ]]; then
  # Only the trusted Runner has a PVC; task pods cannot create or mount it.
  admin -n "$namespace" patch resourcequota ace-harbor-budget --type=merge -p '{"spec":{"hard":{"persistentvolumeclaims":"1"}}}'
  # Kubernetes NetworkPolicy has no portable service selector for an API
  # Service outside the pod network. Permit only the actual API ClusterIP
  # and endpoint addresses/ports, for the trusted Runner label alone.
  admin -n default get service kubernetes -o json > "$credential_directory/api-service.json"
  admin -n default get endpointslices -l kubernetes.io/service-name=kubernetes -o json > "$credential_directory/api-endpoints.json"
  jq -n --slurpfile svc "$credential_directory/api-service.json" --slurpfile eps "$credential_directory/api-endpoints.json" '
    def peer($ip): {ipBlock:{cidr:($ip + (if ($ip|contains(":")) then "/128" else "/32" end))}};
    ($svc[0].spec.clusterIP) as $ip |
    ([ $eps[0].items[] | .endpoints[] | .addresses[] ] | unique) as $endpoints |
    ([ $eps[0].items[] | .ports[] | select(.protocol=="TCP") | .port ] | unique) as $ports |
    if ($endpoints|length)==0 or ($ports|length)==0 or $ip=="None" then error("missing API endpoint evidence") else
      {apiVersion:"networking.k8s.io/v1",kind:"NetworkPolicy",metadata:{name:"runner-api-only"},
       spec:{podSelector:{matchLabels:{"ace-harbor-runner":"true"}},policyTypes:["Egress"],egress:[
         {to:[peer($ip)],ports:[{protocol:"TCP",port:443}]},
         {to:[$endpoints[]|peer(.)],ports:[$ports[]|{protocol:"TCP",port:.}]}
       ]}}
    end' | admin create -n "$namespace" -f -
fi
# Use native Kubernetes token issuance and a kubeconfig containing only the
# namespace-scoped service-account token, server and CA, not admin credentials.
readonly restricted="$credential_directory/config.json"
admin config view --raw --flatten --minify -o json | jq --arg ns "$namespace" '
  {apiVersion:"v1",kind:"Config",clusters:[{name:"ace-harbor",cluster:(.clusters[0].cluster|{server, "certificate-authority-data"})}],contexts:[{name:"ace-harbor",context:{cluster:"ace-harbor",user:"controller",namespace:$ns}}],"current-context":"ace-harbor",users:[{name:"controller",user:{}}]}' > "$restricted"
# Read token from stdin, never as a process argument or in output artifacts.
admin -n "$namespace" create token ace-harbor-controller --duration=20m \
  | jq -R --slurpfile config "$restricted" '. as $token | $config[0] | .users[0].user.token = $token' > "$credential_directory/scoped.json"
mv -- "$credential_directory/scoped.json" "$restricted"
scoped() { kubectl --kubeconfig "$restricted" --context ace-harbor --request-timeout=30s "$@"; }
test "$(scoped auth can-i create pods -n "$namespace")" = yes
test "$(scoped auth can-i get secrets -n "$namespace")" = no
test "$(scoped auth can-i delete pods -n default)" = no
# Exercise the exact collision boundary before starting a trial. A controller
# deletion of a foreign pod in the namespace must be denied by native admission.
jq -n --arg image "$image" '{apiVersion:"v1",kind:"Pod",metadata:{name:"foreign-sentinel"},spec:{serviceAccountName:"ace-harbor-task",restartPolicy:"Never",automountServiceAccountToken:false,containers:[{name:"sentinel",image:$image,imagePullPolicy:"Never",command:["sleep","60"],resources:{requests:{cpu:"100m",memory:"64Mi"},limits:{cpu:"100m",memory:"64Mi"}}}]}}' \
  | admin create -n "$namespace" -f -
if scoped -n "$namespace" delete pod foreign-sentinel --wait=false > "$output/collision-check.log" 2>&1; then
  printf '%s\n' 'Unsafe controller deletion was admitted.' >&2
  exit 1
fi
grep -Fq 'Harbor may delete only pods labeled for its own run namespace' "$output/collision-check.log"
admin -n "$namespace" get pod foreign-sentinel >/dev/null
admin -n "$namespace" delete pod foreign-sentinel --wait=true --timeout=60s
# Prove the CREATE policy too; a digest-pinned but unlabelled task pod is not
# permitted even when its resource requests satisfy the namespace quota.
if jq -n --arg image "$image" '{apiVersion:"v1",kind:"Pod",metadata:{name:"unowned-create"},spec:{restartPolicy:"Never",automountServiceAccountToken:false,containers:[{name:"main",image:$image,imagePullPolicy:"Never",command:["sleep","60"],resources:{requests:{cpu:"100m",memory:"64Mi"},limits:{cpu:"100m",memory:"64Mi"}}}]}}' \
  | scoped create -n "$namespace" -f - > "$output/create-policy-check.log" 2>&1; then
  printf '%s\n' 'Unsafe controller pod creation was admitted.' >&2
  exit 1
fi
grep -Fq 'Candidate tasks require one locally preloaded digest-pinned container' "$output/create-policy-check.log"
# Materialize a new synthetic task; do not modify any frozen benchmark.
cp -R -- "$root/test/fixtures/harbor-kubernetes" "$output/task"
cat > "$output/task/task.toml" <<EOF
schema_version = "1.4"
artifacts = [{source = "/tmp/harbor-binary.dat", destination = "harbor-binary.dat"}]
[task]
name = "ace/harbor-kubernetes-acceptance"
version = "1.0.0"
description = "Synthetic infrastructure parity, no model"
[agent]
timeout_sec = 45.0
[verifier]
timeout_sec = 45.0
[environment]
docker_image = "$image"
workdir = "/tmp"
network_mode = "public"
cpus = 1
memory_mb = 512
storage_mb = 1024
build_timeout_sec = 120.0
EOF
# The provider does not advertise deny-all for direct prebuilt pods. The
# namespace NetworkPolicy is authoritative; no in-pod firewall/NET_ADMIN.
jq -n --arg task "$output/task" --arg jobs "$output/jobs" --arg namespace "$namespace" '
  {job_name:"kubernetes",jobs_dir:$jobs,tasks:[{path:$task}],agents:[{name:"oracle"}],n_attempts:1,n_concurrent_trials:1,
   environment:{type:"kubernetes",force_build:false,delete:true,cpu_enforcement_policy:"guarantee",memory_enforcement_policy:"guarantee",
    kwargs:{namespace:$namespace,context:"ace-harbor",image_mode:"prebuilt",image_builder:"none",image_pull_policy:"Never",compose_strategy:"pods",service_account:"ace-harbor-task",automount_service_account_token:false,pod_labels:{"ace-harbor-run":$namespace}}}}' > "$output/kubernetes-job.json"
# The Docker reference arm is a separate, optional prerequisite on this host.
# It is executed only when explicitly requested, before the Kubernetes arm.
if [[ "${ACE_HARBOR_DOCKER_REFERENCE:-0}" == 1 ]]; then
  # Docker supports hard limits, not Kubernetes scheduler resource requests.
  jq '.job_name="docker" | .environment={type:"docker",force_build:false,delete:true,cpu_enforcement_policy:"limit",memory_enforcement_policy:"limit"}' \
    "$output/kubernetes-job.json" > "$output/docker-job.json"
  (cd "$output" && env -i HOME="$credential_directory/home" PATH="$PATH" LD_LIBRARY_PATH="${LD_LIBRARY_PATH:-}" DOCKER_HOST=unix:///run/docker.sock timeout --kill-after=10s 240s "$harbor" run --config "$output/docker-job.json")
fi
# Native Harbor must not require a Docker daemon to execute the candidate.
# The CI caller stops the reference daemon before invoking the Kubernetes-only
# mode; local callers may independently choose to leave their daemon running.
# Observe the admitted real Pod independently of Harbor's own result. The
# fixture remains alive briefly so the admin can capture the runtime identity.
# Do not inherit host provider credentials or discover the ACE checkout's .env.
if [[ -n "$runner_image" ]]; then
  jq '.tasks[0].path="/work/task" | .jobs_dir="/output/jobs" | del(.environment.kwargs.context)' \
    "$output/kubernetes-job.json" > "$output/runner-job.json"
  tar -C "$output" -cf "$output/task.tar" task
  admin -n "$namespace" create configmap ace-harbor-input --from-file=task.tar="$output/task.tar" --from-file=job.json="$output/runner-job.json"
  # Helm owns the Job/PVC; no local Harbor process is used in this arm.
  helm --kubeconfig "$admin_config" --namespace "$namespace" template harbor-runner "$app_template_chart" \
    -f "$root/infra/k8s/harbor-sandbox/runner-values.yaml" \
    --set-string "controllers.runner.containers.main.image.digest=${runner_image##*@}" > "$output/runner-rendered.yaml"
  admin -n "$namespace" create --dry-run=server -f "$output/runner-rendered.yaml" >/dev/null
  helm --kubeconfig "$admin_config" --namespace "$namespace" install harbor-runner "$app_template_chart" \
    -f "$root/infra/k8s/harbor-sandbox/runner-values.yaml" \
    --set-string "controllers.runner.containers.main.image.digest=${runner_image##*@}" --timeout 5m
  (admin -n "$namespace" wait --for=condition=complete job/ace-harbor-runner --timeout=250s) &
  harbor_pid=$!
else
  (cd "$output" && exec env -i HOME="$credential_directory/home" PATH="$PATH" LD_LIBRARY_PATH="${LD_LIBRARY_PATH:-}" KUBECONFIG="$restricted" timeout --kill-after=10s 240s "$harbor" run --config "$output/kubernetes-job.json") &
  harbor_pid=$!
fi
pod_observed=0
for ((attempt=0; attempt<90; attempt++)); do
  if ! kill -0 "$harbor_pid" 2>/dev/null; then break; fi
  if admin -n "$namespace" get pods -l "ace-harbor-run=$namespace" -o json \
      | jq -e --arg image "$image" '.items[] | select(.spec.containers[0].image == $image and (.status.containerStatuses[0].imageID // "") != "") | {uid:.metadata.uid, image:.spec.containers[0].image, imageID:.status.containerStatuses[0].imageID,node:.spec.nodeName,resources:.spec.containers[0].resources,serviceAccount:.spec.serviceAccountName,tokenMounted:.spec.automountServiceAccountToken}' > "$output/pod-identity.json"; then
    pod_observed=1
    break
  fi
  sleep 1
done
harbor_status=0
wait "$harbor_pid" || harbor_status=$?
harbor_pid=''
if [[ -n "$runner_image" ]]; then
  # Logs are synthetic here; the actual evidence is independently read from
  # the completed Job's PVC by a credential-free, read-only collector pod.
  admin -n "$namespace" logs job/ace-harbor-runner > "$output/runner.log" || true
  if [[ "$harbor_status" != 0 ]]; then
    admin -n "$namespace" get pods -o wide >&2
    cat "$output/runner.log" >&2
    exit 1
  fi
  admin -n "$namespace" get pods -l job-name=ace-harbor-runner -o json | jq -e --arg image "$runner_image" '
    .items | select(length==1) | .[0] |
    select(.status.phase=="Succeeded" and .spec.containers[0].image==$image and .spec.serviceAccountName=="ace-harbor-controller" and .spec.automountServiceAccountToken==true and (.status.containerStatuses[0].imageID|length)>0) |
    {uid:.metadata.uid,image:.spec.containers[0].image,imageID:.status.containerStatuses[0].imageID,serviceAccount:.spec.serviceAccountName}' > "$output/runner-identity.json"
  admin -n "$namespace" get pvc ace-harbor-output -o json | jq -e '.status.phase=="Bound"' >/dev/null
  jq -n --arg image "$runner_image" '
    {apiVersion:"v1",kind:"Pod",metadata:{name:"artifact-reader"},spec:{restartPolicy:"Never",automountServiceAccountToken:false,
      securityContext:{runAsNonRoot:true,runAsUser:10001,runAsGroup:10001,fsGroup:10001,seccompProfile:{type:"RuntimeDefault"}},
      containers:[{name:"reader",image:$image,imagePullPolicy:"Never",command:["sleep","120"],securityContext:{allowPrivilegeEscalation:false,readOnlyRootFilesystem:true,capabilities:{drop:["ALL"]}},
        resources:{requests:{cpu:"100m",memory:"64Mi"},limits:{cpu:"100m",memory:"64Mi"}},
        volumeMounts:[{name:"output",mountPath:"/output",readOnly:true}]}],
      volumes:[{name:"output",persistentVolumeClaim:{claimName:"ace-harbor-output",readOnly:true}}]}}' | admin create -n "$namespace" -f -
  admin -n "$namespace" wait --for=condition=Ready pod/artifact-reader --timeout=90s
  admin -n "$namespace" cp artifact-reader:/output/jobs "$output/jobs" -c reader
  admin -n "$namespace" delete pod artifact-reader --wait=true --timeout=60s
fi
test "$harbor_status" = 0
test "$pod_observed" = 1
python3 - "$output/jobs" "${ACE_HARBOR_DOCKER_REFERENCE:-0}" <<'PY'
import json
import sys
from pathlib import Path
root = Path(sys.argv[1])
providers = ["docker", "kubernetes"] if sys.argv[2] == "1" else ["kubernetes"]
receipts = []
for provider in providers:
    trials = [p for p in (root / provider).glob("*/result.json") if p.is_file()]
    assert len(trials) == 1, trials
    trial = trials[0]
    result = json.loads(trial.read_text())
    assert result["exception_info"] is None, result.get("exception_info")
    assert result["verifier_result"]["rewards"]["reward"] == 1.0, result.get("verifier_result")
    binary = (trial.parent / "artifacts/harbor-binary.dat").read_bytes()
    assert binary == bytes([0, 255, 128, 10])
    log = (trial.parent / "agent/oracle.txt").read_text()
    assert "oracle completed" in log
    if provider == "kubernetes":
        assert "cluster API TCP blocked" in log
    receipts.append((result["task_checksum"], binary))
    print(f"PASS: real Harbor {provider} Oracle, verifier and exact binary artifact")
assert len(set(receipts)) == 1, "same source task and artifact must be used by both providers"
PY
test "$(admin -n "$namespace" get pods -l "ace-harbor-run=$namespace" -o json | jq '.items | length')" = 0
if [[ -n "$runner_image" ]]; then
  # Only the synthetic run's owned namespace is deleted by the EXIT trap.
  helm --kubeconfig "$admin_config" --namespace "$namespace" uninstall harbor-runner --wait --timeout 90s
  admin -n "$namespace" get pvc ace-harbor-output -o json | jq -e '.status.phase=="Bound"' >/dev/null
  printf '%s\n' 'PASS: Helm Job ran Harbor in k3s; artifact PVC retained across Helm uninstall'
fi
