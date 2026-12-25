{
  lib,
  rustPlatform,
  buildNpmPackage,
  importNpmLock,
  cmake,
  perl,
  pkg-config,
  makeWrapper,
  ffmpeg,
  xdg-utils,
  go,
  aws-lc,
  sqlite,
}:
let
  shared = import ./lib.nix { inherit lib; };

  inherit (shared) version sourceFilter;

  web = buildNpmPackage {
    pname = "twatch-web";
    inherit version;
    src = lib.cleanSourceWith {
      src = ../web;
      filter = sourceFilter;
    };
    npmDeps = importNpmLock { npmRoot = ../web; };
    npmConfigHook = importNpmLock.npmConfigHook;
    installPhase = ''
      runHook preInstall
      mkdir -p $out
      cp -r dist/. $out/
      runHook postInstall
    '';
  };

in
rustPlatform.buildRustPackage {
  pname = "twatchd";
  inherit version;

  src = lib.cleanSourceWith {
    src = ../.;
    filter = sourceFilter;
  };

  cargoLock.lockFile = ../Cargo.lock;

  nativeBuildInputs = [
    cmake
    perl
    pkg-config
    makeWrapper
    go
  ];

  buildInputs = [
    aws-lc
    sqlite
  ];

  preBuild = ''
    mkdir -p web/dist
    cp -r ${web}/. web/dist/
  '';

  cargoBuildFlags = [
    "-p"
    "twatchd"
    "--features"
    "twatchd/embed-web"
  ];

  doCheck = false;

  postInstall = ''
    wrapProgram $out/bin/twatchd --prefix PATH : ${
      lib.makeBinPath [
        ffmpeg
        xdg-utils
      ]
    }
  '';

  meta = shared.mkMeta {
    description = "twatch daemon with the embedded web console";
    mainProgram = "twatchd";
  };
}
