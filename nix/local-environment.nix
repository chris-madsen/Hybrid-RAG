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

  # Published release archive, pinned to the GitHub release asset SHA-256.
  simgit = pkgs.stdenvNoCC.mkDerivation {
    pname = "simgit";
    version = "0.5.0";
    src = pkgs.fetchurl {
      url = "https://github.com/abendrothj/simgit/releases/download/v0.5.0/sg-x86_64-unknown-linux-gnu.tar.gz";
      sha256 = "a50874409fc2b35c2f70792a521ed2248f63eb9d56142d16ca97e9a527339a12";
    };
    sourceRoot = "sg-x86_64-unknown-linux-gnu";
    nativeBuildInputs = [ pkgs.autoPatchelfHook pkgs.makeWrapper ];
    buildInputs = [ pkgs.glibc pkgs.stdenv.cc.cc.lib ];
    dontBuild = true;
    installPhase = ''
      runHook preInstall
      install -Dm755 simgit "$out/bin/simgit"
      install -Dm644 LICENSE "$out/share/licenses/simgit/LICENSE"
      wrapProgram "$out/bin/simgit" --set SIMGIT_NO_UPDATE_CHECK 1 --prefix PATH : ${lib.makeBinPath [ pkgs.git pkgs.fuse-overlayfs ]}
      runHook postInstall
    '';
    doInstallCheck = true;
    installCheckPhase = ''
      test "$("$out/bin/simgit" --version)" = "simgit 0.5.0"
      "$out/bin/simgit" doctor --json | ${pkgs.jq}/bin/jq -e '.identity == "simgit" and .version == "0.5.0"'
    '';
  };

  helm = pkgs.kubernetes-helm;
  bifrostNode = pkgs.nodejs_26;
  bifrostMuslCompiler = pkgs.pkgsMusl.stdenv.cc;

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
      pkgs.buildkit
      manager
      pkgs.jq
      pkgs.curl
      pkgs.gnused
      pkgs.gnugrep
      pkgs.findutils
      pkgs.gettext
      codebaseMemoryCli
      simgit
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
  inherit bifrostMuslCompiler bifrostNode codebaseMemoryCli devShell helm k3sUnit manager serviceBundle simgit;
}
