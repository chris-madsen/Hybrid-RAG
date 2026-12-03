{ pkgs }:
# Reuse the locked nixpkgs package recipe, with a security-fixed version.
# Official registry tarball verified against its SHA-512 SRI in qualification
# job 144217535283; SHA-256 calculated from those same bytes.
(pkgs.pnpm_11.override {
  version = "11.29.0";
  hash = "sha256-KRC2QNZQT2gqEbSzvKlmj/gS1B3XojzRWWlExEIU23E=";
}).overrideAttrs (_: {
  doInstallCheck = true;
  installCheckPhase = ''
    test "$("$out/bin/pnpm" --version)" = "11.29.0"
  '';
})
