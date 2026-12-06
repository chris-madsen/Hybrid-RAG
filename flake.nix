{
  description = "Pinned ACE local development toolchain and Ubuntu service declarations";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/2786a2a72088ecf32aea5b3ec52099e6a7cff78f";
    riftri-src = {
      url = "github:assistant-ui/riftri/e9530ec24dbc513d6c617af4935a6f8195d98213";
      flake = false;
    };

    # Keep the Go release used by the CI workflows even when the primary
    # toolchain pin has not caught up to that patch release yet.
    nixpkgs-go = {
      url = "github:NixOS/nixpkgs/2578a3f6178e116798c9294895df1dba62eac78b";
      flake = false;
    };
  };

  outputs = { nixpkgs, nixpkgs-go, riftri-src, ... }:
    let
      system = "x86_64-linux";
      pkgs = import nixpkgs { inherit system; };
      goPkgs = import nixpkgs-go { inherit system; };
      localEnvironment = import ./nix/local-environment.nix {
        inherit pkgs goPkgs riftri-src;
      };
    in
    {
      devShells.${system} = {
        default = localEnvironment.devShell;
        bifrost-build = localEnvironment.bifrostBuild.devShell;
        # Isolated acceptance candidate: does not replace the supported local Python environment.
        harbor-kubernetes = pkgs.mkShell {
          packages = [ pkgs.nodejs_22 pkgs.python313 pkgs.uv pkgs.git pkgs.k3s_1_37 pkgs.kubectl pkgs.kubernetes-helm pkgs.jq pkgs.coreutils pkgs.curl pkgs.buildkit pkgs.nix pkgs.runc pkgs.skopeo ];
          LD_LIBRARY_PATH = "${pkgs.stdenv.cc.cc.lib}/lib";
        };
      };

      packages = nixpkgs.lib.genAttrs [ "x86_64-linux" "aarch64-linux" "x86_64-darwin" "aarch64-darwin" ] (target: {
        ace-riftri = import ./nix/riftri-source.nix {
          pkgs = import nixpkgs { system = target; };
          inherit riftri-src;
        };
        ace-riftri-upstream = import ./nix/riftri.nix { pkgs = import nixpkgs { system = target; }; };
      } // nixpkgs.lib.optionalAttrs (target == system) {
        ace-bifrost-nodejs = localEnvironment.bifrostNode;
        ace-bifrost-musl-cc = localEnvironment.bifrostMuslCompiler;
        ace-codebase-memory-cli = localEnvironment.codebaseMemoryCli;
        ace-pnpm = localEnvironment.pnpm;
        ace-flux-cli = localEnvironment.flux;
        ace-local-environment-manager = localEnvironment.manager;
        ace-local-k3s-unit = localEnvironment.k3sUnit;
        ace-local-service-bundle = localEnvironment.serviceBundle;
        ace-local-helm-cli = localEnvironment.helm;
        ace-openbao-unit = localEnvironment.openbaoUnit;
        ace-openbao-agent-unit = localEnvironment.openbaoAgentUnit;
        ace-openbao-workspace-template = localEnvironment.openbaoWorkspaceTemplate;
        ace-openbao-service-bundle = localEnvironment.openbaoServiceBundle;
        ace-openbao-host-manager = localEnvironment.openbaoHostManager;
      });
    };
}
