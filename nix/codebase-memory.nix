{ pkgs }:
pkgs.pkgsStatic.stdenv.mkDerivation {
  pname = "codebase-memory-mcp";
  version = "0.13.0";
  src = pkgs.fetchurl {
    name = "codebase-memory-mcp-source.tar.gz";
    url = "https://codeload.github.com/chris-madsen/codebase-memory-mcp/tar.gz/c04e6bdb9b74ff684d86a5615c28043b2b333dc2";
    hash = "sha256-Uv+01LxRVUUp3SwecLuEOex0o1yw8NHjKGMb0ae6/ys=";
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
