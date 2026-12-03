{ pkgs, riftri-src }:
# Source identity and NAR digest are locked in flake.lock, observed from
# nix flake prefetch in job 144264764194. The same patches are exercised by
# the mandatory native source and filesystem gates.
pkgs.rustPlatform.buildRustPackage {
  pname = "riftri-ace";
  version = "0.7.1";
  src = riftri-src;
  cargoLock.lockFile = "${riftri-src}/Cargo.lock";
  patches = [
    ../patches/riftri/0001-agent-git-compat.patch
    ../patches/riftri/0002-recursive-gitlink-regression.patch
  ];
  cargoBuildFlags = [ "-p" "riftri-cli" ];
  # The Nix sandbox does not provide the disposable real APFS/Btrfs/ext4
  # mount fixtures. Upstream tests run separately and the native Linux
  # integration matrix uses this installed binary, not a substitute.
  doCheck = false;
  doInstallCheck = true;
  installCheckPhase = ''
    test "$("$out/bin/riftri" --version)" = "riftri 0.7.1"
  '';
  postInstall = ''
    mkdir -p "$out/share/ace-riftri"
    printf '%s\n' e9530ec24dbc513d6c617af4935a6f8195d98213 > "$out/share/ace-riftri/upstream-commit"
  '';
  meta = {
    homepage = "https://github.com/assistant-ui/riftri";
    license = pkgs.lib.licenses.mit;
    platforms = [ "x86_64-linux" "aarch64-linux" "x86_64-darwin" "aarch64-darwin" ];
    mainProgram = "riftri";
  };
}
