{ lib }:
let
  version = "0.4.10";

  sourceFilterFor =
    ignored:
    path: type:
    let
      base = baseNameOf (toString path);
    in
    !(builtins.elem base ignored);

  mkMeta =
    { description, mainProgram }:
    {
      inherit description;
      homepage = "https://github.com/0Risotto/twatch";
      license = lib.licenses.asl20;
      inherit mainProgram;
      platforms = lib.platforms.linux;
    };
in
{
  inherit version;
  inherit mkMeta;

  sourceFilter = sourceFilterFor [
    ".git"
    ".playwright-mcp"
    ".vite"
    "coverage"
    "dist"
    "node_modules"
    "target"
    "web-dist"
  ];

  electronSourceFilter = sourceFilterFor [
    "node_modules"
    "dist"
    "resources"
  ];
}
