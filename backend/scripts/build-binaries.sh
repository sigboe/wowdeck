#!/bin/sh
# Builds the engine for both targets with Bun's --trim, which leaves out the
# Bun and Node APIs the engine never calls (#492).
#
# Inside `nix develop`, two variables from flake.nix apply:
# - WOWDECK_BUN_X64_RUNTIME: Bun's own x86-64 runtime. An x86-64 build on
#   x86-64 otherwise copies the bun that runs it, and --trim can't shrink
#   nixpkgs' patched bun (HeaderRoomExhausted).
# - WOWDECK_LOCAL_LOADER: the dev shell's ELF loader. The x86-64 engine from
#   Bun's runtime asks for /lib64's loader, which NixOS lacks, and the
#   integration tests run it. tools/package.py sets /lib64's back.
set -eu
cd "$(dirname "$0")/.."
mkdir -p out
bun build --compile --trim --target=bun-linux-x64 \
  ${WOWDECK_BUN_X64_RUNTIME:+--compile-executable-path="$WOWDECK_BUN_X64_RUNTIME"} \
  src/main.ts --outfile out/wowdeck-x86_64
bun build --compile --trim --target=bun-linux-arm64 src/main.ts --outfile out/wowdeck-aarch64
if [ -n "${WOWDECK_LOCAL_LOADER:-}" ]; then
  patchelf --set-interpreter "$WOWDECK_LOCAL_LOADER" out/wowdeck-x86_64
fi
