{ pkgs, goPkgs, riftri-src }:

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

  codebaseMemoryCli = pkgs.stdenvNoCC.mkDerivation {
    pname = "codebase-memory-mcp";
    version = "0.12.1";
    src = pkgs.fetchurl {
      url = "https://github.com/DeusData/codebase-memory-mcp/releases/download/v0.12.1/codebase-memory-mcp-linux-amd64-portable.tar.gz";
      hash = "sha256-jD0DQQZDAeeOzITPc0jU4sZWKg9XRIJD6lYKqjTeNsE=";
    };
    nativeBuildInputs = [ pkgs.gnutar ];
    dontUnpack = true;
    dontBuild = true;
    installPhase = ''
      runHook preInstall
      install -dm755 "$out/bin"
      mkdir source
      tar --extract --gzip --file="$src" --directory=source codebase-memory-mcp
      install -m 0555 source/codebase-memory-mcp "$out/bin/codebase-memory-mcp"
      runHook postInstall
    '';
    doInstallCheck = true;
    installCheckPhase = ''
      "$out/bin/codebase-memory-mcp" --version | grep -F "0.12.1"
    '';
  };

  pnpm = import ./pnpm.nix { inherit pkgs; };
  bifrostBuild = import ./bifrost-build.nix { inherit pkgs goPkgs go123; };

  helm = pkgs.kubernetes-helm;
  flux = pkgs.fluxcd;
  openbao = pkgs.openbao;
  bifrostNode = bifrostBuild.node;
  bifrostMuslCompiler = bifrostBuild.muslCompiler;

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
    ExecStart=${pkgs.k3s_1_37}/bin/k3s server --data-dir=/var/lib/rancher/k3s --write-kubeconfig=/var/lib/rancher/k3s/ace-local.yaml --write-kubeconfig-mode=0600 --kubelet-arg=pod-max-pids=256
    Restart=always
    RestartSec=5s
    KillMode=process
    Delegate=yes
    LimitNOFILE=1048576
    TasksMax=infinity

    [Install]
    WantedBy=multi-user.target
  '';

  serviceBundle = pkgs.linkFarm "ace-local-services" [
    { name = "ace-local-k3s.service"; path = k3sUnit; }
  ];

  openbaoConfig = pkgs.writeText "ace-openbao.hcl" ''
    ui = false
    api_addr = "http://127.0.0.1:8200"
    cluster_addr = "https://127.0.0.1:8201"

    storage "raft" {
      path = "/var/lib/ace-openbao/data"
      node_id = "ace-openbao-local"
    }

    listener "tcp" {
      address = "127.0.0.1:8200"
      cluster_address = "127.0.0.1:8201"
      tls_disable = true
      # Root-token recovery is enabled only on this loopback listener; the recovery share is root-only on the host.
      disable_unauthed_generate_root_endpoints = false
    }

    seal "static" {
      current_key_id = "ace-host-static-v1"
      current_key = "file:///run/credentials/ace-openbao.service/seal-key"
    }
  '';

  openbaoUnit = pkgs.writeText "ace-openbao.service" ''
    [Unit]
    Description=ACE host OpenBao service
    Wants=network-online.target
    After=network-online.target
    Before=ace-local-k3s.service

    [Service]
    Type=notify
    DynamicUser=yes
    StateDirectory=ace-openbao
    StateDirectoryMode=0700
    RuntimeDirectory=ace-openbao
    RuntimeDirectoryMode=0700
    LoadCredentialEncrypted=seal-key:/etc/ace/openbao/seal-key.cred
    ExecStartPre=${pkgs.coreutils}/bin/mkdir -p /var/lib/ace-openbao/data
    ExecStart=${openbao}/bin/bao server -config=${openbaoConfig}
    Restart=on-failure
    RestartSec=5s
    UMask=0077
    AmbientCapabilities=CAP_IPC_LOCK
    CapabilityBoundingSet=CAP_IPC_LOCK
    LimitMEMLOCK=infinity
    NoNewPrivileges=true
    ProtectSystem=strict
    ProtectHome=true
    PrivateTmp=true
    ProtectKernelTunables=true
    ProtectKernelModules=true
    ProtectControlGroups=true
    RestrictSUIDSGID=true
    LockPersonality=true
    MemoryDenyWriteExecute=true
    RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6

    [Install]
    WantedBy=multi-user.target
  '';

  openbaoAgentUnit = pkgs.writeText "ace-openbao-agent@.service" ''
    [Unit]
    Description=ACE OpenBao host credential agent for %i
    Requires=ace-openbao.service
    After=ace-openbao.service

    [Service]
    Type=simple
    User=%i
    Environment=HOME=/home/%i
    RuntimeDirectory=ace-openbao-agent-%i
    RuntimeDirectoryMode=0700
    LoadCredentialEncrypted=role-id:/etc/ace/openbao/agent-role-id.cred
    LoadCredentialEncrypted=secret-id:/etc/ace/openbao/agent-secret-id.cred
    ExecStart=${openbao}/bin/bao agent -config=/etc/ace/openbao/agent-%i.hcl
    Restart=always
    RestartSec=5s
    UMask=0077
    NoNewPrivileges=true
    ProtectSystem=strict
    ProtectHome=read-only
    ReadWritePaths=/home/%i/.config/ace /run/ace-openbao-agent-%i
    PrivateTmp=true
    ProtectKernelTunables=true
    ProtectKernelModules=true
    ProtectControlGroups=true
    RestrictSUIDSGID=true
    LockPersonality=true
    MemoryDenyWriteExecute=true
    RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6
    IPAddressDeny=any
    IPAddressAllow=localhost

    [Install]
    WantedBy=multi-user.target
  '';

  openbaoWorkspaceTemplate = pkgs.writeText "ace-openbao-workspace-key.ctmpl" ''
    {{- with secret "kv/data/ace/local/hermes-routing" -}}
    {{ index .Data.data "workspace-routing-key" }}
    {{- end -}}
  '';

  openbaoReleaseAppTemplate = pkgs.writeText "ace-openbao-release-app-key.ctmpl" ''
    {{- with secret "kv/data/ace/local/release-github-app" -}}
    {{- index .Data.data "private-key" -}}
    {{- end -}}
  '';

  openbaoServiceBundle = pkgs.linkFarm "ace-openbao-service" [
    { name = "ace-openbao.service"; path = openbaoUnit; }
    { name = "ace-openbao-agent@.service"; path = openbaoAgentUnit; }
    { name = "ace-openbao-workspace-key.ctmpl"; path = openbaoWorkspaceTemplate; }
    { name = "ace-openbao-release-app-key.ctmpl"; path = openbaoReleaseAppTemplate; }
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
      pkgs.util-linux
      pkgs.nix
    ];
    text = ''
      readonly ACE_LOCAL_EXPECTED_K3S_UNIT="${k3sUnit}"
      readonly ACE_LOCAL_EXPECTED_SERVICE_BUNDLE="${serviceBundle}"
      readonly ACE_LOCAL_EXPECTED_K3S_UNIT_SHA256="${builtins.hashString "sha256" (builtins.readFile k3sUnit)}"
      readonly ACE_LOCAL_EXPECTED_K3S_VERSION="v${pkgs.k3s_1_37.version}"
      ${builtins.readFile ../scripts/local-environment-root.sh}
    '';
  };

  openbaoHostManager = pkgs.writeShellApplication {
    name = "ace-openbao-host-manager";
    runtimeInputs = [ pkgs.coreutils pkgs.findutils pkgs.gnugrep pkgs.util-linux pkgs.nix ];
    text = ''
      readonly ACE_OPENBAO_EXPECTED_BUNDLE="${openbaoServiceBundle}"
      readonly ACE_OPENBAO_EXPECTED_UNIT="${openbaoUnit}"
      readonly ACE_OPENBAO_EXPECTED_AGENT_UNIT="${openbaoAgentUnit}"
      readonly ACE_OPENBAO_EXPECTED_WORKSPACE_TEMPLATE="${openbaoWorkspaceTemplate}"
      readonly ACE_OPENBAO_EXPECTED_RELEASE_APP_TEMPLATE="${openbaoReleaseAppTemplate}"
      ${builtins.readFile ../scripts/openbao-host-manager.sh}
    '';
  };

  devShell = pkgs.mkShell {
    packages = [
      pkgs.gnumake
      pkgs.git
      pkgs.nodejs_22
      pnpm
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
      flux
      openbao
      openbaoHostManager
      pkgs.shellcheck
      pkgs.buildkit
      pkgs.nix
      manager
      pkgs.jq
      pkgs.yq-go
      pkgs.curl
      pkgs.gnused
      pkgs.gnugrep
      pkgs.findutils
      pkgs.gettext
      codebaseMemoryCli
      (import ./riftri-source.nix { inherit pkgs riftri-src; })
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
        "  kubectl: $(kubectl version --client --output=json | jq -r .clientVersion.gitVersion)"
    '';
  };
in
{
  inherit bifrostBuild bifrostMuslCompiler bifrostNode codebaseMemoryCli devShell flux helm k3sUnit manager openbaoAgentUnit openbaoHostManager openbaoReleaseAppTemplate openbaoServiceBundle openbaoUnit openbaoWorkspaceTemplate serviceBundle pnpm;
}
