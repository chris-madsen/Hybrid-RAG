#!/usr/bin/env bash
set -euo pipefail

repository_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
manager="$repository_root/scripts/openbao-host-manager.sh"
[[ -f "$manager" ]] || { printf '%s\n' 'OpenBao host manager is missing.' >&2; exit 1; }
[[ "$(id -u)" -ne 0 ]] || { printf '%s\n' 'This harness must run as an unprivileged user.' >&2; exit 1; }

test_root="$(mktemp -d /tmp/ace-openbao-host-test.XXXXXX)"
chmod 700 "$test_root"
trap 'rm -rf -- "$test_root"' EXIT
mkdir -p "$test_root/bin" "$test_root/nix/store/openbao-test"
printf '%s\n' 'test unit' >"$test_root/nix/store/openbao-test-unit"
printf '%s\n' 'test agent unit' >"$test_root/nix/store/openbao-agent-test-unit"
printf '%s\n' '{{ template }}' >"$test_root/nix/store/openbao-workspace-template"
printf '%s\n' '{{ release app key template }}' >"$test_root/nix/store/openbao-release-app-template"
ln -s -- "$test_root/nix/store/openbao-test-unit" "$test_root/nix/store/openbao-test/ace-openbao.service"
ln -s -- "$test_root/nix/store/openbao-agent-test-unit" "$test_root/nix/store/openbao-test/ace-openbao-agent@.service"
ln -s -- "$test_root/nix/store/openbao-workspace-template" "$test_root/nix/store/openbao-test/ace-openbao-workspace-key.ctmpl"
ln -s -- "$test_root/nix/store/openbao-release-app-template" "$test_root/nix/store/openbao-test/ace-openbao-release-app-key.ctmpl"

cat >"$test_root/bin/systemctl" <<'SYSTEMCTL'
#!/usr/bin/env bash
set -euo pipefail
root="$ACE_OPENBAO_TEST_ROOT"
printf '%s\n' "$*" >>"$root/systemctl.log"
case "$*" in
  *'show --property=Version --value'*) printf '%s\n' "${ACE_OPENBAO_TEST_SYSTEMD_VERSION:-259.5-0ubuntu3.4}" ;;
  *'is-enabled --quiet ace-openbao.service'*) [[ -f "$root/enabled" ]] ;;
  *'is-active --quiet ace-openbao.service'*) [[ -f "$root/active" ]] ;;
  *'is-enabled --quiet ace-openbao-agent@'* ) [[ -f "$root/agent-enabled" ]] ;;
  *'is-active --quiet ace-openbao-agent@'* ) [[ -f "$root/agent-active" ]] ;;
  *'enable --now ace-openbao.service'*) : >"$root/enabled"; : >"$root/active" ;;
  *'disable --now ace-openbao.service'*) rm -f -- "$root/enabled" "$root/active" ;;
  *'disable --now ace-openbao-agent@'* ) rm -f -- "$root/agent-enabled" "$root/agent-active" ;;
  *'stop ace-openbao-agent@'* ) rm -f -- "$root/agent-active" ;;
  *'start ace-openbao.service'*) : >"$root/active" ;;
  *'restart ace-openbao.service'*) : >"$root/active" ;;
  *'stop ace-openbao.service'*) rm -f -- "$root/active" ;;
  *'daemon-reload'*) ;;
  *) printf 'unexpected systemctl call: %s\n' "$*" >&2; exit 2 ;;
esac
SYSTEMCTL

cat >"$test_root/bin/systemd-creds" <<'CREDS'
#!/usr/bin/env bash
set -euo pipefail
root="$ACE_OPENBAO_TEST_ROOT"
printf '%s\n' "$*" >>"$root/systemd-creds.log"
case "$1" in
  --version) printf '%s\n' 'systemd 259' ;;
  encrypt)
    output="${@: -1}"
    [[ "$*" == *'--with-key=host'* && "$*" == *'--name=seal-key'* ]]
    printf 'encrypted:' >"$output"
    sha256sum | cut -d ' ' -f1 >>"$output"
    ;;
  decrypt)
    input="${@: -2:1}"
    output="${@: -1}"
    grep -q '^encrypted:' "$input"
    printf 'credential' >"$output"
    ;;
  *) printf 'unexpected systemd-creds call: %s\n' "$*" >&2; exit 2 ;;
esac
CREDS

cat >"$test_root/bin/nix-env" <<'NIXENV'
#!/usr/bin/env bash
set -euo pipefail
[[ "$1" == '--profile' ]]
if [[ "$3" == '--set' ]]; then
  profile="$2"
  bundle="$4"
  mkdir -p "$(dirname -- "$profile")"
  ln -sfn -- "$bundle" "$profile"
elif [[ "$3" == '--delete-generations' && "$4" == old ]]; then
  exit 0
else
  exit 2
fi
NIXENV

chmod 700 "$test_root/bin/systemctl" "$test_root/bin/systemd-creds" "$test_root/bin/nix-env"
export ACE_OPENBAO_TEST_MODE=1 ACE_OPENBAO_TEST_ROOT="$test_root"
export ACE_OPENBAO_TEST_BUNDLE="$test_root/nix/store/openbao-test"
export ACE_OPENBAO_TEST_UNIT="$test_root/nix/store/openbao-test-unit"
export ACE_OPENBAO_TEST_AGENT_UNIT="$test_root/nix/store/openbao-agent-test-unit"
export ACE_OPENBAO_TEST_WORKSPACE_TEMPLATE="$test_root/nix/store/openbao-workspace-template"
export ACE_OPENBAO_TEST_RELEASE_APP_TEMPLATE="$test_root/nix/store/openbao-release-app-template"
export ACE_OPENBAO_TEST_SYSTEMCTL="$test_root/bin/systemctl"
export ACE_OPENBAO_TEST_CREDS="$test_root/bin/systemd-creds"
export ACE_OPENBAO_TEST_NIX_ENV="$test_root/bin/nix-env"
export ACE_OPENBAO_TEST_OPERATOR=rdpadminuser
export ACE_OPENBAO_TEST_OPERATOR_HOME="$test_root/srv/operator-home"
mkdir -p "$ACE_OPENBAO_TEST_OPERATOR_HOME"

bash "$manager" install
if ACE_OPENBAO_TEST_SYSTEMD_VERSION=249.5-0ubuntu3.4 bash "$manager" install >"$test_root/old-systemd.stdout" 2>"$test_root/old-systemd.stderr"; then
  printf '%s\n' 'OpenBao accepted a systemd version below the encrypted-credential minimum.' >&2
  exit 1
fi
grep -Fq 'systemd 250 or newer' "$test_root/old-systemd.stderr"
for version in 250 255-1ubuntu8 256~rc1 259.5-0ubuntu3.4; do
  ACE_OPENBAO_TEST_SYSTEMD_VERSION="$version" bash "$manager" install
done
for version in 249-1ubuntu8 259invalid 0259 999999999999999999999; do
  if ACE_OPENBAO_TEST_SYSTEMD_VERSION="$version" bash "$manager" install; then
    printf 'Unexpected acceptance of systemd version %s\n' "$version" >&2
    exit 1
  fi
done
home_dropin="$test_root/etc/systemd/system/ace-openbao-agent@rdpadminuser.service.d/90-ace-home.conf"
grep -Fxq "Environment=HOME=$ACE_OPENBAO_TEST_OPERATOR_HOME" "$home_dropin"
grep -Fxq "ReadWritePaths=-$ACE_OPENBAO_TEST_OPERATOR_HOME/.config/ace" "$home_dropin"
[[ "$(stat -c '%a' "$home_dropin")" == 644 ]]
saved_home_dropin="$(cat -- "$home_dropin")"
printf '%s\n' 'foreign drop-in' >"$home_dropin"
for operation in install uninstall; do
  if bash "$manager" "$operation"; then
    printf 'Unexpected acceptance of foreign agent drop-in during %s\n' "$operation" >&2
    exit 1
  fi
  [[ "$(cat -- "$home_dropin")" == 'foreign drop-in' ]]
done
printf '%s\n' "$saved_home_dropin" >"$home_dropin"
unit_link="$test_root/etc/systemd/system/ace-openbao.service"
agent_unit_link="$test_root/etc/systemd/system/ace-openbao-agent@.service"
profile="$test_root/nix/var/nix/profiles/ace-openbao"
service_profile="$profile/services"
credential="$test_root/etc/ace/openbao/seal-key.cred"
[[ -L "$unit_link" && "$(realpath -e -- "$unit_link")" == "$ACE_OPENBAO_TEST_UNIT" ]]
[[ -L "$agent_unit_link" && "$(realpath -e -- "$agent_unit_link")" == "$ACE_OPENBAO_TEST_AGENT_UNIT" ]]
[[ -L "$service_profile" && "$(realpath -e -- "$service_profile")" == "$ACE_OPENBAO_TEST_BUNDLE" ]]
[[ -f "$credential" && "$(stat -c '%a' "$credential")" == '600' ]]
if grep -q 'credential' "$credential"; then
  printf '%s\n' 'The static seal credential must not be stored in the Nix store.' >&2
  exit 1
fi
grep -q -- '--with-key=host --name=seal-key' "$test_root/systemd-creds.log"

bash "$manager" install
[[ "$(grep -c '^encrypt ' "$test_root/systemd-creds.log")" == '1' ]]

# A foreign regular unit must never be replaced or removed, even with an
# existing ownership manifest. Exercise both install and uninstall.
for link in "$unit_link" "$agent_unit_link"; do
  original="$(readlink -- "$link")"
  rm -- "$link"
  printf '%s\n' 'foreign unit' >"$link"
  for operation in install uninstall; do
    if bash "$manager" "$operation"; then
      printf 'Unexpected acceptance of foreign unit during %s\n' "$operation" >&2
      exit 1
    fi
    [[ ! -L "$link" && "$(cat -- "$link")" == 'foreign unit' ]]
    [[ -f "$test_root/active" ]]
  done
  rm -- "$link"
  ln -s -- "$original" "$link"
done

mkdir -p "$test_root/var/lib/ace-openbao"
printf '%s\n' 'persistent data' >"$test_root/var/lib/ace-openbao/data.marker"
bash "$manager" uninstall
[[ ! -e "$unit_link" && ! -L "$unit_link" && ! -e "$agent_unit_link" && ! -L "$agent_unit_link" ]]
[[ -f "$credential" && -f "$test_root/var/lib/ace-openbao/data.marker" ]]
[[ ! -e "$home_dropin" ]]
[[ ! -e "$service_profile" && ! -L "$service_profile" && ! -e "$profile" ]]
printf '%s\n' 'OpenBao host install is idempotent, non-interactive, and preserves seal/data on uninstall.'
