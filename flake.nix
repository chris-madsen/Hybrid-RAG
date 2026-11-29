{
  description = "Pinned ACE local development toolchain and Ubuntu service declarations";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/2786a2a72088ecf32aea5b3ec52099e6a7cff78f";

    # Keep the Go release used by the CI workflows even when the primary
    # toolchain pin has not caught up to that patch release yet.
    nixpkgs-go = {
      url = "github:NixOS/nixpkgs/2578a3f6178e116798c9294895df1dba62eac78b";
      flake = false;
    };
  };

  outputs = { nixpkgs, nixpkgs-go, ... }:
    let
      system = "x86_64-linux";
      pkgs = import nixpkgs { inherit system; };
      goPkgs = import nixpkgs-go { inherit system; };
      localEnvironment = import ./nix/local-environment.nix {
        inherit pkgs goPkgs;
      };
    in
    {
      devShells.${system}.default = localEnvironment.devShell;

      packages.${system} = {
        ace-bifrost-nodejs = localEnvironment.bifrostNode;
        ace-bifrost-musl-cc = localEnvironment.bifrostMuslCompiler;
        ace-podman-cli = localEnvironment.podmanCli;
        ace-local-environment-manager = localEnvironment.manager;
        ace-local-podman-unit = localEnvironment.podmanUnit;
        ace-local-k3s-unit = localEnvironment.k3sUnit;
        ace-local-service-bundle = localEnvironment.serviceBundle;
        ace-local-helm-cli = localEnvironment.helm;
      };
    };
}
