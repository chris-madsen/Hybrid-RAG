{ pkgs }:
# Use the fixed upstream release without moving the entire nixpkgs input.
# GHSA-vhr2-359g-qgjm, GHSA-8phr-vrxr-cgqc and GHSA-w8f5-6m3h-r453
# affect earlier 11.x versions. The release asset is SHA-256 pinned.
pkgs.stdenvNoCC.mkDerivation {
  pname = "pnpm";
  version = "11.29.0";
  src = pkgs.fetchurl {
    url = "https://github.com/pnpm/pnpm/releases/download/v11.29.0/pnpm-linux-x64.tar.gz";
    sha256 = "e12858b72d12a92aa1a221dc5e698bcace14cbad6e04853e8e561fc382f1ad7e";
  };
  dontUnpack = true;
  dontBuild = true;
  nativeBuildInputs = [ pkgs.gnutar pkgs.gzip pkgs.autoPatchelfHook ];
  buildInputs = [ pkgs.glibc pkgs.stdenv.cc.cc.lib pkgs.zlib ];
  installPhase = ''
    runHook preInstall
    mkdir -p "$out/libexec/pnpm" "$out/bin"
    tar -xzf "$src" -C "$out/libexec/pnpm"
    ln -s "$out/libexec/pnpm/pnpm" "$out/bin/pnpm"
    runHook postInstall
  '';
  doInstallCheck = true;
  installCheckPhase = ''
    test "$("$out/bin/pnpm" --version)" = "11.29.0"
  '';
  meta = {
    homepage = "https://github.com/pnpm/pnpm";
    license = pkgs.lib.licenses.mit;
    platforms = [ "x86_64-linux" ];
    mainProgram = "pnpm";
  };
}
