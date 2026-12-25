{
  lib,
  stdenv,
  makeWrapper,
  makeDesktopItem,
  electron,
  twatchd,
}:
let
  shared = import ./lib.nix { inherit lib; };
  desktopItem = makeDesktopItem {
    name = "twatch";
    desktopName = "twatch";
    comment = "Desktop torrent streaming client";
    exec = "twatch-electron";
    icon = "twatch";
    terminal = false;
    categories = [
      "Network"
      "FileTransfer"
    ];
    startupNotify = true;
  };
in
stdenv.mkDerivation {
  pname = "twatch-electron";
  inherit (shared) version;
  src = lib.cleanSourceWith {
    src = ../electron;
    filter = shared.electronSourceFilter;
  };

  nativeBuildInputs = [ makeWrapper ];

  dontBuild = true;

  installPhase = ''
    runHook preInstall
    install -d $out/bin $out/share/twatch-electron
    cp -r . $out/share/twatch-electron/
    makeWrapper ${electron}/bin/electron $out/bin/twatch-electron \
      --add-flags "--no-sandbox" \
      --add-flags "$out/share/twatch-electron/main.js" \
      --set TWATCHD_BIN ${twatchd}/bin/twatchd \
      --set TWATCH_DISABLE_UPDATER 1 \
      --set TWATCH_UPDATE_MANAGED_BY NixOS
    install -Dm644 ${../electron/build/icons/512x512.png} $out/share/icons/hicolor/512x512/apps/twatch.png
    install -Dm644 ${desktopItem}/share/applications/twatch.desktop $out/share/applications/twatch.desktop
    runHook postInstall
  '';

  meta = shared.mkMeta {
    description = "Electron desktop application for twatch";
    mainProgram = "twatch-electron";
  };
}
