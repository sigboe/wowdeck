import { expect, test } from "bun:test";
import { zipSync } from "fflate";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readZipEntries } from "../src/wow/archives/ZipFile";
import { consumeZipEntry } from "../src/wow/archives/ZipEntryStream";

for (const stored of [false, true]) {
  for (const damage of [
    "none",
    "larger",
    "smaller",
    "crc",
    "local-path",
    "truncated-deflate",
    "method",
    "encrypted",
  ]) {
    test(`bounded entry reader: ${stored ? "stored" : "deflated"}, ${damage}`, async () => {
      const root = mkdtempSync(join(tmpdir(), "entry-stream-"));
      try {
        const content = new Uint8Array(1024 * 1024).fill(42);
        const zip = Buffer.from(zipSync({ "data.lua": [content, { level: stored ? 0 : 6 }] }));
        const cd = zip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
        if (damage === "larger") zip.writeUInt32LE(content.length - 1, cd + 24);
        if (damage === "smaller") zip.writeUInt32LE(content.length + 1, cd + 24);
        if (damage === "crc") zip.writeUInt32LE(123, cd + 16);
        if (damage === "local-path") zip.write("../x.lua", 30);
        if (damage === "truncated-deflate")
          zip.writeUInt32LE(zip.readUInt32LE(cd + 20) - 10, cd + 20);
        if (damage === "method") zip.writeUInt16LE(12, cd + 10);
        if (damage === "encrypted") zip.writeUInt16LE(1, cd + 8);
        const path = join(root, "input.zip");
        writeFileSync(path, zip);
        const fh = await open(path, "r");
        try {
          const [entry] = await readZipEntries(fh);
          let size = 0;
          const result = consumeZipEntry(fh, entry!, (chunk) => {
            expect(chunk.length).toBeLessThanOrEqual(128 * 1024);
            size += chunk.length;
          });
          if (damage === "none") {
            await result;
            expect(size).toBe(content.length);
          } else await expect(result).rejects.toThrow();
        } finally {
          await fh.close();
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  }
}

test("backup size mismatch keeps the verify_failed error", async () => {
  const { extractBackupZip } = await import("../src/wow/wtf/ZipExtractor");
  const root = mkdtempSync(join(tmpdir(), "backup-entry-size-"));
  try {
    const zip = Buffer.from(zipSync({ "Config.wtf": new Uint8Array(100) }));
    const cd = zip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    zip.writeUInt32LE(101, cd + 24);
    const path = join(root, "input.zip");
    writeFileSync(path, zip);
    await expect(extractBackupZip({ zipPath: path, stageDir: join(root, "stage"), totalBytes: 101,
      expected: new Map([["/Config.wtf", { path: "/Config.wtf", isDirectory: false, size: 101 }]])
    })).rejects.toMatchObject({ code: "verify_failed" });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
