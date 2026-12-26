{
  description = "WoWDeck Addon Manager for Decky (wowdeck): development shell";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs =
    { nixpkgs, ... }:
    let
      systems = [
        "x86_64-linux"
        "aarch64-linux"
      ];
      forAllSystems = f: nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});
      # The engine needs Bun 1.5 for `bun build --compile --trim`, which
      # nixpkgs doesn't carry yet. Same zips as nixpkgs' bun package, newer
      # version. Drop this once nixpkgs' bun reaches 1.5.0
      # (docs/development.md, "Updating dependencies").
      bunFor =
        pkgs:
        pkgs.bun.overrideAttrs (
          finalAttrs: old: {
            version = "1.5.0";
            __intentionallyOverridingVersion = true;
            passthru = old.passthru // {
              sources = {
                "x86_64-linux" = pkgs.fetchurl {
                  url = "https://github.com/oven-sh/bun/releases/download/bun-v${finalAttrs.version}/bun-linux-x64-baseline.zip";
                  hash = "sha256-leV+7L4V1FcLA1O60Onu4zZWyKTlM67oZ3ga2+LacB0=";
                };
                "aarch64-linux" = pkgs.fetchurl {
                  url = "https://github.com/oven-sh/bun/releases/download/bun-v${finalAttrs.version}/bun-linux-aarch64.zip";
                  hash = "sha256-JPAjC8twdHz0iSAZeiK6TgV9Z2NjgaOnZLanf3Bi8Vk=";
                };
              };
            };
          }
        );
      # `--trim` can't shrink a runtime that autoPatchelf has rewritten
      # (HeaderRoomExhausted), and an x86-64 build on x86-64 copies the bun
      # that runs it. So the x86-64 engine is built from Bun's own, unpatched
      # x86-64 runtime: the build CI's setup-bun installs, which releases ship.
      # Only read by `bun build`, never run here.
      bunRuntimeX64 =
        pkgs:
        pkgs.runCommand "bun-runtime-linux-x64-1.5.0"
          {
            nativeBuildInputs = [ pkgs.unzip ];
            src = pkgs.fetchurl {
              url = "https://github.com/oven-sh/bun/releases/download/bun-v1.5.0/bun-linux-x64.zip";
              hash = "sha256-qIJw1DASw90L9B8Zd691OFHDg7F5yImuHbqCLENTO44=";
            };
          }
          ''
            unzip -q $src
            install -Dm 644 bun-linux-x64/bun $out/bun
          '';
    in
    {
      # `nix develop` (or `make`, which uses it when nix is on PATH).
      # Not using Nix? Install these from your distro instead.

      devShells = forAllSystems (pkgs: {
        default = pkgs.mkShell (
          {
            packages = with pkgs; [
              bash # Makefile recipe shell
              gnumake # `make setup build test lint package`
              nodejs_22 # frontend build (rollup, tsc, eslint, prettier); runs tools/deck-ui scripts
              pnpm # frontend package manager (pnpm-lock.yaml)
              (bunFor pkgs) # engine: `bun build --compile --trim` binary, engine and frontend tests
              python3 # tools/package.py, packaging and main.py bridge tests
              patchelf # package.py sets the engine's ELF loader to SteamOS's /lib64 path
              _7zz # engine 7z extraction tests (RAR tests skip without unfree unrar)
              git # tools/tidy.ts: merge-tree --write-tree needs git 2.38+
              gh # tools/tidy.ts: open PRs protect their branches
              iproute2 # deck-test tunnel diagnostics: ss identifies busy local ports
              procps # deck-test tunnel diagnostics: ps names the holder and its remote host
              wakeonlan # deck-test skill: wakes the sleeping Steam Deck over its USB Ethernet adapter
            ];
            # Read by backend/scripts/build-binaries.sh.
            WOWDECK_BUN_X64_RUNTIME = "${bunRuntimeX64 pkgs}/bun";
          }
          // pkgs.lib.optionalAttrs pkgs.stdenv.hostPlatform.isx86_64 {
            WOWDECK_LOCAL_LOADER = pkgs.stdenv.cc.bintools.dynamicLinker;
          }
        );
      });
    };
}
