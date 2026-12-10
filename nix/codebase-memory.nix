{ pkgs }:
pkgs.pkgsStatic.stdenv.mkDerivation {
  pname = "codebase-memory-mcp";
  version = "0.13.0";
  src = pkgs.fetchurl {
    name = "codebase-memory-mcp-source.tar.gz";
    url = "https://codeload.github.com/chris-madsen/codebase-memory-mcp/tar.gz/e1ea64750abbcfe3bffb13ab744f140ae9017652";
    hash = "sha256-yuXQdxlfEkUnQDgZHEmubDvNWuhuWh5sP4gCzNhlOPA=";
  };
  nativeBuildInputs = [ pkgs.gnumake ];
  buildInputs = [ pkgs.pkgsStatic.zlib ];
  enableParallelBuilding = true;
  buildPhase = ''
    runHook preBuild
    make -j"$NIX_BUILD_CORES" -f Makefile.cbm cbm STATIC=1 'CFLAGS_EXTRA=-DCBM_VERSION=\"0.13.0\"'
    runHook postBuild
  '';
  installPhase = ''
    runHook preInstall
    install -Dm0555 build/c/codebase-memory-mcp "$out/bin/codebase-memory-mcp"
    runHook postInstall
  '';
  doInstallCheck = true;
  installCheckPhase = ''
    "$out/bin/codebase-memory-mcp" --version | grep -Fx 'codebase-memory-mcp 0.13.0'
  '';
}
