{ pkgs, lib, config, inputs, ... }:

{
  env.CODEX_HOME = ".codex";

  packages = with pkgs; [ git ];

  languages.javascript = {
    enable = true;
    pnpm.enable = true;
    pnpm.install.enable = true;
  };

  languages.typescript.enable = true;

  git-hooks.hooks.biome.enable = true;

  scripts.hello.exec = ''
  if [ ! -f ".codex/auth.json" ]; then
    ln -sfn ~/.codex/auth.json .codex/auth.json
  fi
  '';

  enterShell = ''
  '';

}
