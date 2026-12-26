/**
 * Builds the engine for x86-64 and arm64 with `--trim`, leaving out the parts
 * of the Bun runtime listed in ./trim.ts (#492). `Bun.build` because
 * `compile.trim.remove` has no command-line flag.
 *
 * Inside `nix develop`, two variables from flake.nix apply:
 * - WOWDECK_BUN_X64_RUNTIME: Bun's own x86-64 runtime. An x86-64 build on
 *   x86-64 otherwise copies the bun that runs it, and --trim can't shrink
 *   nixpkgs' patched bun (HeaderRoomExhausted).
 * - WOWDECK_LOCAL_LOADER: the dev shell's ELF loader. The x86-64 engine from
 *   Bun's runtime asks for /lib64's loader, which NixOS lacks, and the
 *   integration tests run it. tools/package.py sets /lib64's back.
 */
import { join } from "node:path";
import { mkdirSync } from "node:fs";
import type { Build } from "bun";
import { TRIM_REMOVE } from "./trim";

const backend = join(import.meta.dir, "..");
const out = join(backend, "out");
mkdirSync(out, { recursive: true });

const targets: { target: Build.CompileTarget; file: string; executablePath?: string }[] = [
  { target: "bun-linux-x64", file: "wowdeck-x86_64", executablePath: process.env.WOWDECK_BUN_X64_RUNTIME || undefined },
  { target: "bun-linux-arm64", file: "wowdeck-aarch64" },
];

for (const { target, file, executablePath } of targets) {
  const outfile = join(out, file);
  const result = await Bun.build({
    entrypoints: [join(backend, "src", "main.ts")],
    compile: { target, outfile, ...(executablePath && { executablePath }), trim: { remove: [...TRIM_REMOVE], log: true } },
  });
  for (const log of result.logs) console.log(`${file}: ${log.message}`);
  if (!result.success) process.exit(1);
  console.log(`${file}: ${(Bun.file(outfile).size / 1e6).toFixed(1)} MB`);
}

const loader = process.env.WOWDECK_LOCAL_LOADER;
if (loader) {
  const patch = Bun.spawnSync(["patchelf", "--set-interpreter", loader, join(out, "wowdeck-x86_64")], { stderr: "inherit" });
  if (patch.exitCode !== 0) process.exit(1);
}
