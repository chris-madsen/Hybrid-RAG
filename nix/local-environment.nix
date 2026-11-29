{ pkgs, goPkgs }:

let
  inherit (pkgs) lib;

  go123 = pkgs.stdenvNoCC.mkDerivation {
    pname = "go";
    version = "1.23.12";
    src = pkgs.fetchurl {
      url = "https://go.dev/dl/go1.23.12.linux-amd64.tar.gz";
      hash = "sha256-04R/74NOnbEb9k4/s025wE2xTgaO6wZPSa90cBBFT5A=";
    };
    sourceRoot = "go";
    dontBuild = true;
    installPhase = ''
      runHook preInstall
      mkdir -p "$out"
      cp -a . "$out/"
      runHook postInstall
    '';
    doInstallCheck = true;
    installCheckPhase = ''
      "$out/bin/go" version | grep -F 'go1.23.12'
    '';
  };

  uv0123 = pkgs.stdenvNoCC.mkDerivation {
    pname = "uv";
    version = "0.12.3";
    src = pkgs.fetchurl {
      url = "https://releases.astral.sh/github/uv/releases/download/0.12.3/uv-x86_64-unknown-linux-gnu.tar.gz";
      hash = "sha256-YAz5p0KsoA0pJnOxa1rP+qe4wmmjZK0MLnlJjcsf4QE=";
    };
    sourceRoot = "uv-x86_64-unknown-linux-gnu";
    dontBuild = true;
    nativeBuildInputs = [ pkgs.autoPatchelfHook ];
    buildInputs = [ pkgs.glibc pkgs.stdenv.cc.cc.lib ];
    installPhase = ''
      runHook preInstall
      install -Dm755 uv "$out/bin/uv"
      install -Dm755 uvx "$out/bin/uvx"
      runHook postInstall
    '';
    doInstallCheck = true;
    installCheckPhase = ''
      "$out/bin/uv" --version | grep -F '0.12.3'
    '';
  };

  helm = pkgs.kubernetes-helm;
  bifrostNode = pkgs.nodejs_26;
  bifrostMuslCompiler = pkgs.pkgsMusl.stdenv.cc;

  podman = pkgs.podman;
  podmanCompose = pkgs.podman-compose;
  shadow = pkgs.shadow;
  podmanRuntime = [
    podman
    podmanCompose
    pkgs.conmon
    pkgs.crun
    pkgs.netavark
    pkgs.aardvark-dns
    pkgs.passt
    pkgs.slirp4netns
    pkgs.fuse-overlayfs
    pkgs.coreutils
    pkgs.iproute2
    pkgs.iptables
    pkgs.util-linux
    shadow
  ];
  podmanRuntimePath = lib.makeBinPath podmanRuntime;
  podmanStorageConfig = pkgs.writeText "ace-local-podman-storage.conf" ''
    [storage]
    driver = "overlay"
    graphroot = "/var/lib/ace-local/podman"
  '';

  podmanService = pkgs.writeShellApplication {
    name = "ace-local-podman-service";
    runtimeInputs = [ pkgs.coreutils ];
    text = ''
      service_home="$(pwd -P)"
      [[ -d "$service_home" && -O "$service_home" ]] || {
        printf '%s\n' 'systemd did not resolve the Podman operator home directory.' >&2
        exit 2
      }
      export HOME="$service_home"
      exec ${podman}/bin/podman "$@"
    '';
  };

  podmanCli = pkgs.writeShellScriptBin "podman" ''
    set -euo pipefail

    [[ "$(id -u)" -ne 0 ]] || {
      printf '%s\n' 'ACE Podman commands must run as the unprivileged operator.' >&2
      exit 2
    }

    managed_endpoint="unix:///run/ace-local-podman/$(id -u)/podman.sock"
    selected_endpoint="''${ACE_LOCAL_PODMAN_ENDPOINT:-$managed_endpoint}"

    for argument in "$@"; do
      case "$argument" in
        --remote|--remote=*|--url|--url=*|--connection|--connection=*)
          printf '%s\n' 'The ACE Podman wrapper owns local endpoint selection; remote connection flags are not accepted.' >&2
          exit 2
          ;;
      esac
    done

    if [[ -n "''${DOCKER_CONTEXT:-}" ]]; then
      printf '%s\n' 'DOCKER_CONTEXT is not accepted by the ACE Podman wrapper.' >&2
      exit 2
    fi

    if [[ -n "''${DOCKER_HOST:-}" && "''${DOCKER_HOST}" != "$selected_endpoint" ]]; then
      printf '%s\n' 'DOCKER_HOST is set to a different endpoint; select the ACE local Podman socket.' >&2
      exit 2
    fi
    if [[ -n "''${CONTAINER_HOST:-}" && "''${CONTAINER_HOST}" != "$selected_endpoint" ]]; then
      printf '%s\n' 'CONTAINER_HOST is set to a different endpoint; select the ACE local Podman socket.' >&2
      exit 2
    fi

    case "$selected_endpoint" in
      unix:///*) socket_path="''${selected_endpoint#unix://}" ;;
      *)
        printf '%s\n' 'ACE_LOCAL_PODMAN_ENDPOINT must be a local unix:///path socket.' >&2
        exit 2
        ;;
    esac

    if [[ "$selected_endpoint" != "$managed_endpoint" ]]; then
      printf '%s\n' 'This local environment uses the ACE rootless Podman socket selected for the current user.' >&2
      exit 2
    fi

    if [[ ! -S "$socket_path" ]]; then
      printf 'ACE Podman API socket is missing, inaccessible, or not a Unix socket: %s\n' "$socket_path" >&2
      exit 2
    fi

    export CONTAINER_HOST="$selected_endpoint"
    export DOCKER_HOST="$selected_endpoint"
    export CONTAINERS_STORAGE_CONF="${podmanStorageConfig}"
    export PATH="/usr/local/libexec/ace-local:${podmanRuntimePath}:$PATH"
    unset DOCKER_CONTEXT
    exec ${podman}/bin/podman "$@"
  '';

  k3sUnit = pkgs.writeText "ace-local-k3s.service" ''
    [Unit]
    Description=ACE local single-node Kubernetes cluster
    Wants=network-online.target
    After=network-online.target

    [Service]
    # Match the pinned upstream k3s install.sh service notification contract.
    Type=notify
    TimeoutStartSec=120s
    Environment=PATH=${lib.makeBinPath [
      pkgs.k3s_1_37
      pkgs.iptables
      pkgs.iproute2
      pkgs.util-linux
      pkgs.kmod
      pkgs.coreutils
      pkgs.ethtool
      pkgs.socat
    ]}
    ExecStart=${pkgs.k3s_1_37}/bin/k3s server --data-dir=/var/lib/rancher/k3s --write-kubeconfig=/var/lib/rancher/k3s/ace-local.yaml --write-kubeconfig-mode=0600
    Restart=always
    RestartSec=5s
    KillMode=process
    Delegate=yes
    LimitNOFILE=1048576
    TasksMax=infinity

    [Install]
    WantedBy=multi-user.target
  '';

  podmanUnit = pkgs.writeText "ace-local-podman-template.service" ''
    [Unit]
    Description=ACE rootless Podman API for UID %i
    After=network.target

    [Service]
    Type=exec
    User=%i
    WorkingDirectory=~
    Environment=XDG_RUNTIME_DIR=/run/ace-local-podman/%i
    Environment=CONTAINERS_STORAGE_CONF=${podmanStorageConfig}
    Environment=PATH=/usr/local/libexec/ace-local:${podmanRuntimePath}
    UMask=0077
    RuntimeDirectory=ace-local-podman/%i
    RuntimeDirectoryMode=0700
    ExecStart=${podmanService}/bin/ace-local-podman-service system service --time=0 unix:///run/ace-local-podman/%i/podman.sock
    Restart=always
    RestartSec=2s

    [Install]
    WantedBy=multi-user.target
  '';

  serviceBundle = pkgs.linkFarm "ace-local-services" [
    { name = "ace-local-k3s.service"; path = k3sUnit; }
    { name = "ace-local-podman@.service"; path = podmanUnit; }
  ];

  manager = pkgs.writeShellApplication {
    name = "ace-local-environment-manager";
    runtimeInputs = [
      pkgs.coreutils
      pkgs.findutils
      pkgs.gawk
      pkgs.gnugrep
      pkgs.gnused
      pkgs.kubectl
      podman
      shadow
      pkgs.util-linux
      pkgs.nix
    ];
    text = ''
      readonly ACE_LOCAL_EXPECTED_K3S_UNIT="${k3sUnit}"
      readonly ACE_LOCAL_EXPECTED_PODMAN_UNIT="${podmanUnit}"
      readonly ACE_LOCAL_EXPECTED_PODMAN_CLI="${podmanCli}/bin/podman"
      readonly ACE_LOCAL_USERMOD="${shadow}/bin/usermod"
      readonly ACE_LOCAL_NEWUIDMAP="${shadow}/bin/newuidmap"
      readonly ACE_LOCAL_NEWGIDMAP="${shadow}/bin/newgidmap"
      readonly ACE_LOCAL_EXPECTED_SERVICE_BUNDLE="${serviceBundle}"
      readonly ACE_LOCAL_EXPECTED_K3S_UNIT_SHA256="${builtins.hashString "sha256" (builtins.readFile k3sUnit)}"
      readonly ACE_LOCAL_EXPECTED_PODMAN_UNIT_SHA256="${builtins.hashString "sha256" (builtins.readFile podmanUnit)}"
      readonly ACE_LOCAL_EXPECTED_K3S_VERSION="v${pkgs.k3s_1_37.version}"
      readonly ACE_LOCAL_EXPECTED_PODMAN_VERSION="${podman.version}"
      ${builtins.readFile ../scripts/local-environment-root.sh}
    '';
  };

  devShell = pkgs.mkShell {
    packages = [
      pkgs.gnumake
      pkgs.git
      pkgs.nodejs_22
      go123
      goPkgs.go_1_27
      pkgs.python313
      pkgs.python314
      uv0123
      pkgs.gcc
      bifrostMuslCompiler
      pkgs.rustc
      pkgs.cargo
      pkgs.rustfmt
      pkgs.clippy
      pkgs.k3s_1_37
      pkgs.kubectl
      helm
      pkgs.shellcheck
      podmanCli
      podmanCompose
      shadow
      manager
      pkgs.jq
      pkgs.curl
      pkgs.gnused
      pkgs.gnugrep
      pkgs.findutils
      pkgs.gettext
    ];

    shellHook = ''
      export LD_LIBRARY_PATH=${pkgs.stdenv.cc.cc.lib}/lib''${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}
      export ACE_BIFROST_CGO_CC=${bifrostMuslCompiler}/bin/cc
      export PATH=${pkgs.python314}/bin:${pkgs.python313}/bin:${goPkgs.go_1_27}/bin:${go123}/bin:$PATH
      printf '%s\n' 'ACE local toolchain (Nix flake):' \
        "  Node: $(node --version)" \
        "  Go: $(go version) / $(PATH=${go123}/bin:${goPkgs.go_1_27}/bin go version)" \
        "  Python: $(python3.13 --version) / $(python3.14 --version)" \
        "  uv: $(uv --version)" \
        "  k3s: ${pkgs.k3s_1_37.version}" \
        "  kubectl: $(kubectl version --client --output=json | jq -r .clientVersion.gitVersion)" \
        "  Podman endpoint: unix:///run/ace-local-podman/$(id -u)/podman.sock (ACE rootless service)"
    '';
  };
in
{
  inherit bifrostMuslCompiler bifrostNode devShell helm k3sUnit manager podmanCli podmanUnit serviceBundle;
}
