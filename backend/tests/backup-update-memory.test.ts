import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Zip, ZipDeflate, ZipPassThrough } from "fflate";

for (const kind of ["wtf", "update-deflated", "update-stored"]) {
  test(`${kind} keeps peak resident growth below 128 MiB`, () => {
    const root = mkdtempSync(join(tmpdir(), "backup-update-memory-"));
    try {
      const path = join(root, "input.zip");
      const fd = openSync(path, "wx");
      const hash = createHash("sha256");
      const zip = new Zip((err, bytes) => {
        if (err) throw err;
        writeSync(fd, bytes);
        hash.update(bytes);
      });
      const chunk = new Uint8Array(1024 * 1024).fill(97);
      const add = (name: string, size: number, stored = false) => {
        const entry = stored ? new ZipPassThrough(name) : new ZipDeflate(name);
        zip.add(entry);
        for (let left = size; left > 0; left -= chunk.length)
          entry.push(chunk.subarray(0, Math.min(left, chunk.length)), left <= chunk.length);
      };
      if (kind === "wtf") add("Config.wtf", 256 * 1024 * 1024);
      else {
        const manifest = new ZipPassThrough("wowdeck/plugin.json");
        zip.add(manifest);
        manifest.push(new TextEncoder().encode('{"name":"WoWDeck","version":"1.0.0"}'), true);
        for (const name of ["package.json", "main.py", "dist/index.js"]) add(`wowdeck/${name}`, 1);
        for (const arch of ["x86_64", "aarch64"])
          add(`wowdeck/bin/wowdeck-${arch}`, 78 * 1024 * 1024, kind === "update-stored");
      }
      zip.end();
      closeSync(fd);
      const destination = join(root, "destination");
      mkdirSync(destination);
      const run = Bun.spawnSync([
        process.execPath,
        join(import.meta.dir, "helpers/backup-update-peak.ts"),
        kind,
        path,
        destination,
        hash.digest("hex"),
      ]);
      expect(run.exitCode, run.stderr.toString()).toBe(0);
      const { grownKiB } = JSON.parse(run.stdout.toString());
      console.log(`${kind}: peak growth ${(grownKiB / 1024).toFixed(1)} MiB`);
      expect(grownKiB / 1024).toBeLessThan(128);
      if (kind === "wtf") {
        expect(statSync(join(destination, "Config.wtf")).size).toBe(256 * 1024 * 1024);
        // Hash without reading the restored file into the child that measured memory.
        expect(
          createHash("sha256")
            .update(readFileSync(join(destination, "Config.wtf")))
            .digest("hex"),
        ).toBe(
          createHash("sha256")
            .update(new Uint8Array(256 * 1024 * 1024).fill(97))
            .digest("hex"),
        );
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);
}
