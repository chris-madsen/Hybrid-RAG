#!/usr/bin/env bash
# Execute real Harbor only as a Helm-managed Kubernetes Runner Job.
# Only use a fresh, disposable local cluster / separately approved sandbox.
set -euo pipefail
umask 077
if [[ "$#" != 4 ]]; then
  printf '%s\n' 'Usage: harbor-kubernetes-acceptance.sh ADMIN_KUBECONFIG TASK_IMAGE_DIGEST NEW_OUTPUT_DIR RUNNER_IMAGE_DIGEST' >&2
  exit 2
fi
readonly admin_config_source="$1" image="$2" output="$3" runner_image="$4"
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
readonly root
app_template_chart="$(cat -- "$root/infra/k8s/app-template.oci-ref")"
readonly app_template_chart
[[ "$app_template_chart" =~ ^oci://ghcr\.io/bjw-s-labs/helm/app-template@sha256:[a-f0-9]{64}$ ]]
[[ -f "$admin_config_source" && "$output" == /* && ! -e "$output" && ! -L "$output" ]]
[[ "$image" =~ ^[a-zA-Z0-9./:_-]+@sha256:[0-9a-f]{64}$ ]]
[[ "$runner_image" =~ ^ghcr\.io/chris-madsen/hybrid-rag-harbor-runner@sha256:[a-f0-9]{64}$ ]]
command -v helm >/dev/null
# Keep Helm pointed at the same explicitly selected cluster as kubectl.
# Reuse the local installer boundary; environment overrides must not
# redirect install/uninstall to a different API server, context or identity.
unset HELM_KUBEAPISERVER HELM_KUBECAFILE HELM_KUBECONTEXT HELM_KUBEINSECURE_SKIP_TLS_VERIFY
unset HELM_KUBETLS_SERVER_NAME HELM_KUBETOKEN HELM_KUBEASUSER HELM_KUBEASGROUPS
mkdir -- "$output"
namespace="ace-harbor-$(python3 -c 'import secrets; print(secrets.token_hex(8))')"
readonly namespace runner_namespace=ace-harbor-trusted
run_suffix="$(printf '%s' "$namespace" | sed 's/^ace-harbor-//')"
readonly run_suffix
input_name="ace-harbor-input-$run_suffix"
output_claim="ace-harbor-output-$run_suffix"
runner_release_installed=0
input_created=0
admin() { kubectl --kubeconfig "$admin_config" --request-timeout=30s "$@"; }
ns_uid=''
harbor_pid=''
credential_directory="$(mktemp -d)"
readonly admin_config="$credential_directory/admin-config.json"
cleanup() {
  local status=$?
  trap - EXIT
  if [[ -n "$harbor_pid" ]]; then
    kill -TERM "$harbor_pid" 2>/dev/null || true
    wait "$harbor_pid" 2>/dev/null || true
  fi
  if [[ "$runner_release_installed" == 1 ]]; then
    helm --kubeconfig "$admin_config" --namespace "$runner_namespace" uninstall harbor-runner --wait --timeout 90s >/dev/null || status=1
    runner_release_installed=0
  fi
  if [[ "$input_created" == 1 ]]; then
    admin -n "$runner_namespace" delete configmap "$input_name" --ignore-not-found >/dev/null 2>&1 || status=1
  fi
  if [[ -n "$ns_uid" ]]; then
    # UID precondition prevents removal of an unrelated replacement namespace.
    if ! jq -n --arg uid "$ns_uid" '{apiVersion:"v1",kind:"DeleteOptions",preconditions:{uid:$uid}}' \
        | admin delete --raw "/api/v1/namespaces/$namespace" -f - >/dev/null; then
      printf 'Namespace cleanup failed; inspect %s (UID %s).\n' "$namespace" "$ns_uid" >&2
      status=1
    elif ! admin wait --for=delete "namespace/$namespace" --timeout=120s; then
      status=1
    fi
  fi
  # The private kubeconfig is needed until cluster cleanup has finished.
  rm -rf -- "$credential_directory"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
# The operator must install the reviewed cluster-scoped policy first. Do not
# overwrite or delete any pre-existing policy from this acceptance script.
# Freeze one private, flattened kubeconfig before validation. Subsequent
# kubectl, Helm and cleanup must not read a replaced input file or a
# changed relative credential path. Never put this snapshot in artifacts.
kubectl --kubeconfig "$admin_config_source" config view --raw --flatten --minify -o json > "$admin_config"
if ! jq -e '
  (.clusters | length == 1) and (.contexts | length == 1) and (.users | length == 1) and
  (.clusters[0].cluster |
    (.server | test("^https://(127\\.0\\.0\\.1|localhost):[0-9]+$")) and
    (."proxy-url" // "" | . == "") and
    (."insecure-skip-tls-verify" // false | . == false) and
    (."certificate-authority-data" | type == "string" and length > 0)) and
  (.users[0].user | (has("exec") or has("auth-provider") or has("tokenFile")) | not)
' "$admin_config" >/dev/null; then
  printf '%s\n' 'Harbor requires a local TLS-verified kubeconfig without proxy or dynamic credential overrides.' >&2
  exit 1
fi
# Check the effective kubelet PID limit on every node before creating
# the namespace: a task may be scheduled on any of them.
nodes="$(admin get nodes -o json | jq -er '.items | if length > 0 then .[].metadata.name else error("no Kubernetes nodes") end')"
while IFS= read -r node; do
  if ! admin get --raw "/api/v1/nodes/$node/proxy/configz" | jq -e '.kubeletconfig.podPidsLimit == 256' >/dev/null; then
    printf 'Harbor requires effective podPidsLimit=256 on node %s.\n' "$node" >&2
    exit 1
  fi
done <<< "$nodes"
admin get namespace "$runner_namespace" -o json | jq -e '.metadata.labels["ace-harbor-sandbox"]=="trusted"' >/dev/null
admin get clusterrole ace-harbor-tokenreview >/dev/null
admin get clusterrolebinding ace-harbor-tokenreview >/dev/null
admin get validatingadmissionpolicy ace-harbor-candidate-pods >/dev/null
admin get validatingadmissionpolicybinding ace-harbor-candidate-pods >/dev/null
admin get validatingadmissionpolicy ace-harbor-trusted-runner >/dev/null
admin get validatingadmissionpolicybinding ace-harbor-trusted-runner >/dev/null
expected_candidate_match="request.userInfo.username == 'system:serviceaccount:ace-harbor-trusted:ace-harbor-controller'"
admin get validatingadmissionpolicy ace-harbor-candidate-pods -o json | jq -e \
  --arg expected "$expected_candidate_match" \
  --arg delete_message 'Harbor may delete only pods labeled for its own run namespace.' \
  --arg identity_message 'Candidate tasks require the run namespace label, task service account, and no host namespaces.' \
  --arg token_message 'Candidate tasks require API-token automount disabled and exactly the ace-harbor-pull image secret.' \
  --arg shape_message 'Candidate tasks require one container with no init containers or volumes.' \
  --arg image_message 'Candidate tasks require one digest-pinned container with Never or IfNotPresent pull policy.' \
  --arg resources_message 'Candidate task containers require CPU, memory, and ephemeral-storage limits.' \
  '.spec.failurePolicy == "Fail" and
   .spec.matchConstraints.namespaceSelector.matchLabels["ace-harbor-sandbox"] == "candidate" and
   (.spec.matchConstraints.resourceRules | any((.resources | index("pods")) != null and
     (.operations | index("CREATE")) != null and (.operations | index("DELETE")) != null)) and
   (.spec.matchConditions | any(.name == "harbor-controller" and .expression == $expected)) and
   (.spec.validations | any(.message == $delete_message and (.expression | contains("oldObject.metadata.labels")))) and
   (.spec.validations | any(.message == $identity_message and (.expression | contains("hostNetwork") and contains("hostPID") and contains("hostIPC")))) and
   (.spec.validations | any(.message == $token_message and (.expression | contains("automountServiceAccountToken") and contains("imagePullSecrets")))) and
   (.spec.validations | any(.message == $shape_message and (.expression | contains("initContainers") and contains("volumes")))) and
   (.spec.validations | any(.message == $image_message and (.expression | contains("sha256") and contains("imagePullPolicy")))) and
   (.spec.validations | any(.message == $resources_message and (.expression | contains("cpu") and contains("memory") and contains("ephemeral-storage"))))' >/dev/null \
  || { printf '%s\n' 'Harbor candidate admission policy is stale or does not bind the trusted controller identity; reconcile the reviewed policy first.' >&2; exit 1; }
admin get validatingadmissionpolicybinding ace-harbor-candidate-pods -o json | jq -e \
  '.spec.policyName == "ace-harbor-candidate-pods" and .spec.validationActions == ["Deny"]' >/dev/null \
  || { printf '%s\n' 'Harbor candidate admission binding is not enforcing Deny.' >&2; exit 1; }
ns_uid="$(admin create namespace "$namespace" -o json | jq -er .metadata.uid)"
printf '%s %s\n' "$namespace" "$ns_uid" > "$output/namespace-identity.txt"
admin label namespace "$namespace" ace-harbor-sandbox=candidate pod-security.kubernetes.io/enforce=baseline pod-security.kubernetes.io/enforce-version=v1.37
admin create -n "$namespace" -f "$root/infra/k8s/harbor-sandbox/candidate-namespace-resources.yaml"
# Cross-actor guard (F11): only activate after the platform PR declares
# and installs the second candidate isolation policy. The legacy policy is
# controller-specific; testing as its controller would miss the bypass.
if grep -Fq 'name: ace-harbor-candidate-isolation' \
  "$root/infra/k8s/flux/platform/local-k3s/harbor-candidate-isolation.yaml"; then
  admin get validatingadmissionpolicy ace-harbor-candidate-isolation >/dev/null
  admin get validatingadmissionpolicybinding ace-harbor-candidate-isolation -o json \
    | jq -e '.spec.policyName == "ace-harbor-candidate-isolation" and .spec.validationActions == ["Deny"]' >/dev/null
  # The admin actor is NOT the Harbor controller. This invalid Pod would
  # otherwise bypass the old controller-only policy and can mount an API token.
  cross_actor_pod="$(jq -n --arg image "$image" '{
    apiVersion:"v1",kind:"Pod",metadata:{name:"cross-actor-token-check"},
    spec:{serviceAccountName:"ace-harbor-task",automountServiceAccountToken:false,
      restartPolicy:"Never",containers:[{name:"task",image:$image,imagePullPolicy:"Never",
        command:["sleep","1"],
        resources:{requests:{cpu:"100m",memory:"64Mi"},limits:{cpu:"100m",memory:"64Mi"}}}]}
  }')"
  # A newly installed VAP/binding is not immediately enforced by the API
  # server. Poll only dry-run requests, require the intended denial, and
  # fail closed on unrelated errors or expiry of the propagation deadline.
  enforced=false
  for _ in $(seq 1 30); do
    if jq '.spec.automountServiceAccountToken = true' <<< "$cross_actor_pod" \
      | admin -n "$namespace" create --dry-run=server -f - > "$output/cross-actor-token-deny.log" 2>&1; then
      sleep 1
    elif grep -Fq 'Candidate Pods from every actor must disable host namespaces' \
      "$output/cross-actor-token-deny.log"; then
      enforced=true
      break
    else
      cat "$output/cross-actor-token-deny.log" >&2
      exit 1
    fi
  done
  if [[ "$enforced" != true ]]; then
    printf '%s\n' 'Cross-actor admission did not enforce the reviewed policy within the deadline.' >&2
    exit 1
  fi
  if jq '.spec.containers[0].image = "ubuntu:latest"' <<< "$cross_actor_pod" \
    | admin -n "$namespace" create --dry-run=server -f - > "$output/cross-actor-image-deny.log" 2>&1; then
    printf '%s\n' 'Cross-actor Pod with mutable image tag escaped candidate admission.' >&2
    exit 1
  fi
  grep -Fq 'Candidate Pods from every actor require a single digest-pinned' \
    "$output/cross-actor-image-deny.log"
  # Verify that unrelated creators cannot bypass admission using allowed
  # PodSecurity-baseline features. emptyDir and NET_BIND_SERVICE are not
  # forbidden by baseline Pod Security but our candidate VAP denies both.
  if jq '.spec.volumes = [{name:"tmp",emptyDir:{}}]' <<< "$cross_actor_pod" \
    | admin -n "$namespace" create --dry-run=server -f - > "$output/cross-actor-volume-deny.log" 2>&1; then
    printf '%s\n' 'Cross-actor Pod with unexpected volume escaped candidate admission.' >&2
    exit 1
  fi
  grep -Fq 'Candidate Pods from every actor require a single digest-pinned' \
    "$output/cross-actor-volume-deny.log"
  if jq '.spec.containers[0].securityContext.capabilities.add = ["NET_BIND_SERVICE"]' <<< "$cross_actor_pod" \
    | admin -n "$namespace" create --dry-run=server -f - > "$output/cross-actor-capability-deny.log" 2>&1; then
    printf '%s\n' 'Cross-actor Pod with added capability escaped candidate admission.' >&2
    exit 1
  fi
  grep -Fq 'Candidate Pods from every actor require a single digest-pinned' \
    "$output/cross-actor-capability-deny.log"
  if jq '.spec.serviceAccountName = "default"' <<< "$cross_actor_pod" \
    | admin -n "$namespace" create --dry-run=server -f - > "$output/cross-actor-serviceaccount-deny.log" 2>&1; then
    printf '%s\n' 'Cross-actor Pod with foreign service account escaped candidate admission.' >&2
    exit 1
  fi
  grep -Fq 'Candidate Pods from every actor must disable host namespaces' \
    "$output/cross-actor-serviceaccount-deny.log"
  # A valid, non-controller Pod is allowed by the universal sandbox baseline.
  jq -e '.spec.automountServiceAccountToken == false' <<< "$cross_actor_pod" >/dev/null
  printf '%s\n' "$cross_actor_pod" \
    | admin -n "$namespace" create --dry-run=server -f - >/dev/null
else
  printf '%s\n' '[harbor] Cross-actor isolation policy not yet committed; F11 negative tests NOT_RUN.'
fi
# The Runner identity is projected in its trusted namespace; tasks receive no API token.
readonly restricted="$credential_directory/config.json"
admin config view --raw --flatten --minify -o json | jq --arg ns "$namespace" '
  {apiVersion:"v1",kind:"Config",clusters:[{name:"ace-harbor",cluster:(.clusters[0].cluster|{server, "certificate-authority-data"})}],contexts:[{name:"ace-harbor",context:{cluster:"ace-harbor",user:"controller",namespace:$ns}}],"current-context":"ace-harbor",users:[{name:"controller",user:{}}]}' > "$restricted"
admin -n "$runner_namespace" create token ace-harbor-controller --duration=20m \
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
if [[ -f "$root/infra/k8s/flux/platform/local-k3s/harbor-candidate-isolation.yaml" ]]; then
  # Update is a separate admission path from CREATE, including the ephemeral
  # containers subresource. A valid ordinary metadata update must still work.
  admin -n "$namespace" annotate pod foreign-sentinel ace.local/acceptance-probe=true --dry-run=server >/dev/null
  if admin -n "$namespace" set image pod/foreign-sentinel sentinel=ubuntu:latest --dry-run=server > "$output/cross-actor-image-update-deny.log" 2>&1; then
    printf '%s\n' 'Cross-actor mutable image UPDATE escaped candidate admission.' >&2
    exit 1
  fi
  grep -Fq 'Candidate Pods from every actor require a single digest-pinned' "$output/cross-actor-image-update-deny.log"
  ephemeral_patch="$(jq -nc --arg image "$image" '{spec:{ephemeralContainers:[{name:"debug-probe",image:$image,imagePullPolicy:"Never",command:["true"],targetContainerName:"sentinel"}]}}')"
  if admin -n "$namespace" patch pod foreign-sentinel --subresource=ephemeralcontainers --type=merge -p "$ephemeral_patch" --dry-run=server > "$output/cross-actor-ephemeral-deny.log" 2>&1; then
    printf '%s\n' 'Ephemeral container UPDATE escaped candidate admission.' >&2
    exit 1
  fi
  grep -Fq 'Candidate Pods from every actor require a single digest-pinned' "$output/cross-actor-ephemeral-deny.log"
fi
admin -n "$namespace" delete pod foreign-sentinel --wait=true --timeout=60s
# Prove the CREATE policy too; a digest-pinned but unlabelled task pod is not
# permitted even when its resource requests satisfy the namespace quota.
if jq -n --arg image "$image" '{apiVersion:"v1",kind:"Pod",metadata:{name:"unowned-create"},spec:{serviceAccountName:"ace-harbor-task",restartPolicy:"Never",automountServiceAccountToken:false,containers:[{name:"main",image:$image,imagePullPolicy:"Never",command:["sleep","60"],resources:{requests:{cpu:"100m",memory:"64Mi"},limits:{cpu:"100m",memory:"64Mi"}}}]}}' \
  | scoped create -n "$namespace" -f - > "$output/create-policy-check.log" 2>&1; then
  printf '%s\n' 'Unsafe controller pod creation was admitted.' >&2
  exit 1
fi
grep -Fq 'Candidate tasks require the run namespace label' "$output/create-policy-check.log"
# Materialize a new synthetic task; do not modify any frozen benchmark.
cp -R -- "$root/test/fixtures/harbor-kubernetes" "$output/task"
cat > "$output/task/task.toml" <<EOF
schema_version = "1.4"
artifacts = [{source = "/tmp/harbor-binary.dat", destination = "harbor-binary.dat"}]
[task]
name = "ace/harbor-kubernetes-acceptance"
version = "1.0.0"
description = "Synthetic Kubernetes infrastructure, no model"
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
storage_mb = 2048
build_timeout_sec = 120.0
EOF
# The provider does not advertise deny-all for direct prebuilt pods. The
# namespace NetworkPolicy is authoritative; no in-pod firewall/NET_ADMIN.
jq -n --arg task "$output/task" --arg jobs "$output/jobs" --arg namespace "$namespace" '
  {job_name:"kubernetes",jobs_dir:$jobs,tasks:[{path:$task}],agents:[{name:"oracle"}],n_attempts:1,n_concurrent_trials:1,
   environment:{type:"kubernetes",force_build:false,delete:true,cpu_enforcement_policy:"guarantee",memory_enforcement_policy:"guarantee",
    kwargs:{namespace:$namespace,image_mode:"prebuilt",image_builder:"none",image_pull_policy:"Never",compose_strategy:"pods",service_account:"ace-harbor-task",automount_service_account_token:false,pod_labels:{"ace-harbor-run":$namespace}}}}' > "$output/kubernetes-job.json"
# Harbor and task execution stay inside the Kubernetes Runner Job. The host
# does not pass container-runtime sockets, kubeconfig or provider credentials.
# Observe the admitted real Pod independently of Harbor's own result. The
# fixture remains alive briefly so the admin can capture the runtime identity.
# Do not inherit host provider credentials or discover the ACE checkout's .env.
jq '.tasks[0].path="/work/task" | .jobs_dir="/output/jobs" | del(.environment.kwargs.context)' \
  "$output/kubernetes-job.json" > "$output/runner-job.json"
tar -C "$output" -cf "$output/task.tar" task
admin -n "$runner_namespace" create configmap "$input_name" --from-file=task.tar="$output/task.tar" --from-file=job.json="$output/runner-job.json"
input_created=1
# Helm owns the Job/PVC; no local Harbor process is used in this arm.
helm --kubeconfig "$admin_config" --namespace "$runner_namespace" template harbor-runner "$app_template_chart" \
  -f "$root/infra/k8s/harbor-sandbox/runner-values.yaml" \
  --set-string "controllers.runner.containers.main.image.digest=${runner_image##*@}" \
  --set-string "persistence.input.name=$input_name" \
  --set-string "persistence.output.forceRename=$output_claim" > "$output/runner-rendered.yaml"
admin -n "$runner_namespace" create --dry-run=server -f "$output/runner-rendered.yaml" >/dev/null
helm --kubeconfig "$admin_config" --namespace "$runner_namespace" install harbor-runner "$app_template_chart" \
  -f "$root/infra/k8s/harbor-sandbox/runner-values.yaml" \
  --set-string "controllers.runner.containers.main.image.digest=${runner_image##*@}" \
  --set-string "persistence.input.name=$input_name" \
  --set-string "persistence.output.forceRename=$output_claim" --timeout 5m
runner_release_installed=1
(admin -n "$runner_namespace" wait --for=condition=complete job/ace-harbor-runner --timeout=250s) &
harbor_pid=$!
pod_observed=0
for ((attempt=0; attempt<90; attempt++)); do
  if ! kill -0 "$harbor_pid" 2>/dev/null; then break; fi
  if admin -n "$namespace" get pods -l "ace-harbor-run=$namespace" -o json \
      | jq -e --arg image "$image" '.items[] | select(.spec.containers[0].image == $image and (.status.containerStatuses[0].imageID // "") != "") | {uid:.metadata.uid,namespace:.metadata.namespace,image:.spec.containers[0].image,imagePullPolicy:.spec.containers[0].imagePullPolicy,imageID:.status.containerStatuses[0].imageID,node:.spec.nodeName,resources:.spec.containers[0].resources,serviceAccount:.spec.serviceAccountName,tokenMounted:.spec.automountServiceAccountToken,hostNetwork:(.spec.hostNetwork // false),volumes:(.spec.volumes // []),volumeMounts:(.spec.containers[0].volumeMounts // []),envNames:([.spec.containers[0].env[]?.name] // [])}' > "$output/pod-identity.json"; then
    pod_observed=1
    break
  fi
  sleep 1
done
harbor_status=0
wait "$harbor_pid" || harbor_status=$?
harbor_pid=''
# Logs are synthetic here; the actual evidence is independently read from
# the completed Job's PVC by a credential-free, read-only collector pod.
admin -n "$runner_namespace" logs job/ace-harbor-runner > "$output/runner.log" || true
if [[ "$harbor_status" != 0 ]]; then
  admin -n "$namespace" get pods -o wide >&2
  cat "$output/runner.log" >&2
  exit 1
fi
admin -n "$runner_namespace" get pods -l job-name=ace-harbor-runner -o json | jq -e --arg image "$runner_image" '
  .items | select(length==1) | .[0] |
  select(.status.phase=="Succeeded" and .spec.containers[0].image==$image and .spec.serviceAccountName=="ace-harbor-controller" and .spec.automountServiceAccountToken==true and (.status.containerStatuses[0].imageID|length)>0) |
  {uid:.metadata.uid,image:.spec.containers[0].image,imageID:.status.containerStatuses[0].imageID,serviceAccount:.spec.serviceAccountName}' > "$output/runner-identity.json"
admin -n "$runner_namespace" get pvc "$output_claim" -o json | jq -e '.status.phase=="Bound"' >/dev/null
jq -n --arg image "$runner_image" --arg claim "$output_claim" '
  {apiVersion:"v1",kind:"Pod",metadata:{name:"artifact-reader",labels:{"ace-harbor-artifact-reader":"true"}},spec:{serviceAccountName:"ace-harbor-controller",hostNetwork:false,dnsPolicy:"ClusterFirst",restartPolicy:"Never",automountServiceAccountToken:false,
    securityContext:{runAsNonRoot:true,runAsUser:10001,runAsGroup:10001,fsGroup:10001,seccompProfile:{type:"RuntimeDefault"}},
    containers:[{name:"reader",image:$image,imagePullPolicy:"IfNotPresent",command:["sleep","120"],securityContext:{allowPrivilegeEscalation:false,readOnlyRootFilesystem:true,capabilities:{drop:["ALL"]}},
      resources:{requests:{cpu:"100m",memory:"64Mi"},limits:{cpu:"100m",memory:"64Mi"}},
      volumeMounts:[{name:"output",mountPath:"/output",readOnly:true}]}],
    volumes:[{name:"output",persistentVolumeClaim:{claimName:$claim,readOnly:true}}]}}' > "$output/artifact-reader.json"
# The verified output collector must never gain write access to the completed run.
if jq '.spec.volumes[0].persistentVolumeClaim.readOnly = false' "$output/artifact-reader.json" |
    admin create -n "$runner_namespace" -f - > "$output/artifact-reader-policy-check.log" 2>&1; then
  printf '%s\n' 'Writable artifact reader bypassed the trusted namespace admission policy.' >&2
  exit 1
fi
if ! grep -Fq 'network-isolated read-only artifact reader' "$output/artifact-reader-policy-check.log"; then
  cat "$output/artifact-reader-policy-check.log" >&2
  printf '%s\n' 'The rejected writable artifact reader did not fail the expected admission policy.' >&2
  exit 1
fi
admin create -n "$runner_namespace" -f "$output/artifact-reader.json"
admin -n "$runner_namespace" wait --for=condition=Ready pod/artifact-reader --timeout=90s
admin -n "$runner_namespace" cp artifact-reader:/output/jobs "$output/jobs" -c reader
admin -n "$runner_namespace" delete pod artifact-reader --wait=true --timeout=60s
test "$harbor_status" = 0
test "$pod_observed" = 1
# Harbor's pinned Kubernetes adapter requests storage_mb Mi; LimitRange
# supplies the storage limit. The API canonicalizes 2048Mi to 2Gi.
jq -e '
  .serviceAccount == "ace-harbor-task" and .tokenMounted == false and
  .hostNetwork == false and .imagePullPolicy == "Never" and
  (.volumes | length == 0) and (.volumeMounts | length == 0) and
  ([.envNames[] | select(test("(?i)(HERMES_AUTH|BAO_TOKEN|VAULT_TOKEN|OPENAI_API_KEY|KUBECONFIG|ACE_HARBOR_TASK_SOCKET)"))] | length == 0)
' "$output/pod-identity.json" >/dev/null
admin -n "$namespace" get networkpolicy deny-all -o json | jq -e '.spec.policyTypes | sort == ["Egress","Ingress"]' >/dev/null
jq -e '.resources.requests["ephemeral-storage"] == "2Gi" and .resources.limits["ephemeral-storage"] == "2Gi"' \
  "$output/pod-identity.json" >/dev/null
python3 - "$output/jobs" <<'PY'
import json
import sys
from pathlib import Path
root = Path(sys.argv[1])
trials = [p for p in (root / "kubernetes").glob("*/result.json") if p.is_file()]
assert len(trials) == 1, trials
trial = trials[0]
result = json.loads(trial.read_text())
assert result["exception_info"] is None, result.get("exception_info")
assert result["verifier_result"]["rewards"]["reward"] == 1.0, result.get("verifier_result")
binary = (trial.parent / "artifacts/harbor-binary.dat").read_bytes()
assert binary == bytes([0, 255, 128, 10])
log = (trial.parent / "agent/oracle.txt").read_text()
assert "oracle completed" in log
assert "cluster API TCP blocked" in log
print("PASS: real Harbor Kubernetes Oracle, verifier and exact binary artifact")
PY
test "$(admin -n "$namespace" get pods -l "ace-harbor-run=$namespace" -o json | jq '.items | length')" = 0
# Only the synthetic run's owned namespace is deleted by the EXIT trap.
helm --kubeconfig "$admin_config" --namespace "$runner_namespace" uninstall harbor-runner --wait --timeout 90s
runner_release_installed=0
admin -n "$runner_namespace" get pvc "$output_claim" -o json | jq -e '.status.phase=="Bound"' >/dev/null
printf '%s\n' 'PASS: Helm Job ran Harbor in k3s; artifact PVC retained across Helm uninstall'
