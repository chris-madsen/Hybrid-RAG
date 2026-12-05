{ pkgs, goPkgs, go123 }:

let
  node = pkgs.nodejs_26;
  muslCompiler = pkgs.pkgsMusl.stdenv.cc;
in
{
  inherit node muslCompiler;

  devShell = pkgs.mkShell {
    packages = [
      pkgs.git
      pkgs.nodejs_22
      goPkgs.go_1_27
      go123
      pkgs.gcc
      muslCompiler
      pkgs.gawk
      pkgs.gnugrep
      pkgs.coreutils
      pkgs.findutils
      pkgs.jq
    ];

    LD_LIBRARY_PATH = "${pkgs.stdenv.cc.cc.lib}/lib";

    shellHook = ''
      export ACE_BIFROST_CGO_CC=${muslCompiler}/bin/cc
      export PATH=${goPkgs.go_1_27}/bin:${go123}/bin:$PATH
    '';
  };
}
