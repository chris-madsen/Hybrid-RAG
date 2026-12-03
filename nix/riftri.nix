{ pkgs }:
let
  version = "0.7.1";
  releases = {
    x86_64-linux = { target = "linux-x64-gnu"; sha256 = "10d17f7ae17115f5d7337372744b1a813e6597ae3bc07ab742e9f27a3c899880"; };
    aarch64-linux = { target = "linux-arm64-gnu"; sha256 = "3e87aa033aeb0f6295fdc6a5eecc05a6e55191d42a81f4d8b72d38eaff3a8509"; };
    x86_64-darwin = { target = "darwin-x64"; sha256 = "3f02951b6f14ffa77054249b3e21153642ab01b3b61179eade02e53d5bcb19cf"; };
    aarch64-darwin = { target = "darwin-arm64"; sha256 = "8d47795d48eda6189e16bd5ea157764468e35d00e3f3f559d2e071e8c9289814"; };
  };
  release = releases.${pkgs.stdenv.hostPlatform.system};
in pkgs.stdenvNoCC.mkDerivation {
  pname = "riftri";
  inherit version;
  src = pkgs.fetchurl {
    url = "https://github.com/assistant-ui/riftri/releases/download/v${version}/riftri-${release.target}-v${version}.tar.gz";
    inherit (release) sha256;
  };
  dontUnpack = true;
  dontBuild = true;
  nativeBuildInputs = [ pkgs.gnutar pkgs.gzip ] ++ pkgs.lib.optionals pkgs.stdenv.isLinux [ pkgs.autoPatchelfHook ];
  buildInputs = pkgs.lib.optionals pkgs.stdenv.isLinux [ pkgs.glibc pkgs.stdenv.cc.cc.lib ];
  installPhase = ''
    runHook preInstall
    tar -xzf "$src" riftri
    install -Dm755 riftri "$out/bin/riftri"
    runHook postInstall
  '';
  doInstallCheck = true;
  installCheckPhase = ''
    test "$("$out/bin/riftri" --version)" = "riftri ${version}"
  '';
  meta = {
    homepage = "https://github.com/assistant-ui/riftri";
    license = pkgs.lib.licenses.mit;
    platforms = builtins.attrNames releases;
    mainProgram = "riftri";
  };
}
