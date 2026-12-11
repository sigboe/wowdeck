/**
 * Records what install.clientSize reads from Blizzard's public patch data
 * for every installable client, into cassette.json beside this file. Needs
 * the network, so it is never part of `make test`:
 *
 *   cd backend && bun tests/fixtures/install/client-size/record.ts
 *
 * Per patch product, three answers, as the engine asks for them:
 * 1. the versions table (`us.version.battle.net/v2/products/<p>/versions`),
 *    verbatim;
 * 2. the build config of its `us` row (`us.cdn.blizzard.com/tpr/wow/config/…`),
 *    verbatim;
 * 3. the size manifest the build config names (`size = <ckey> <ekey>`,
 *    `us.cdn.blizzard.com/tpr/wow/data/…`), compacted: Retail's is 41 MB.
 *    Entries with the same tags are merged into one entry holding their
 *    summed size (split where a sum passes 4 bytes), with made-up keys. The
 *    tags, their order and their types are kept, so every total over any
 *    choice of tags is the recorded one, to the byte. It is stored as a BLTE
 *    file with one zlib chunk, base64 in `response`.
 *
 * This parses the manifest on its own, apart from the engine's reader, so
 * the totals it prints are an independent check of the engine's figure.
 */

import { deflateSync, inflateSync } from "node:zlib";
import { join } from "node:path";
import { NetworkClient } from "../../../../src/wow/net/network";
import type { Cassette, Interaction } from "../../../providers/cassette";

const PRODUCTS = ["wow", "wow_classic", "wow_classic_era", "wow_anniversary", "wowf"];
const VERSIONS = (product: string) => `https://us.version.battle.net/v2/products/${product}/versions`;
const CDN = "https://us.cdn.blizzard.com/tpr/wow";
const at = (kind: string, hash: string) => `${CDN}/${kind}/${hash.slice(0, 2)}/${hash.slice(2, 4)}/${hash}`;

interface Tag {
  name: string;
  type: number;
  mask: Uint8Array;
}

/** A BLTE file's bytes, decoded (plain or zlib chunks only). */
function unblte(data: Uint8Array): Uint8Array {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const headerSize = view.getUint32(4);
  const chunks: { stored: number }[] = [];
  if (headerSize === 0) chunks.push({ stored: data.length - 8 });
  else for (let i = 0, n = view.getUint32(8) & 0xffffff; i < n; i++) chunks.push({ stored: view.getUint32(12 + i * 24) });
  let start = headerSize === 0 ? 8 : headerSize;
  const parts: Uint8Array[] = [];
  for (const { stored } of chunks) {
    const chunk = data.subarray(start, start + stored);
    start += stored;
    const mode = String.fromCharCode(chunk[0]!);
    if (mode === "N") parts.push(chunk.subarray(1));
    else if (mode === "Z") parts.push(new Uint8Array(inflateSync(chunk.subarray(1))));
    else throw new Error(`BLTE chunk mode ${mode}`);
  }
  return Buffer.concat(parts);
}

/** One zlib chunk in a BLTE file with a chunk table. */
function blte(content: Uint8Array): Uint8Array {
  const stored = Buffer.concat([Buffer.from("Z"), deflateSync(content)]);
  const header = Buffer.alloc(12 + 24);
  header.write("BLTE", 0, "latin1");
  header.writeUInt32BE(header.length, 4);
  header.writeUInt32BE(0x0f000001, 8);
  header.writeUInt32BE(stored.length, 12);
  header.writeUInt32BE(content.length, 16);
  return Buffer.concat([header, stored]);
}

/** A size manifest ("DS", version 1): its tags and every entry's size. */
function readSizeManifest(bytes: Uint8Array): { tags: Tag[]; sizes: number[] } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes[0] !== 0x44 || bytes[1] !== 0x53 || bytes[2] !== 1) throw new Error("not a version 1 size manifest");
  const keySize = bytes[3]!;
  const count = view.getUint32(4);
  const tagCount = view.getUint16(8);
  const maskBytes = Math.ceil(count / 8);
  let p = 15;
  const tags: Tag[] = [];
  for (let i = 0; i < tagCount; i++) {
    const end = bytes.indexOf(0, p);
    tags.push({
      name: new TextDecoder().decode(bytes.subarray(p, end)),
      type: view.getUint16(end + 1),
      mask: bytes.subarray(end + 3, end + 3 + maskBytes),
    });
    p = end + 3 + maskBytes;
  }
  const sizes: number[] = [];
  for (let i = 0; i < count; i++) sizes.push(view.getUint32(p + i * (keySize + 4) + keySize));
  return { tags, sizes };
}

const has = (mask: Uint8Array, i: number) => ((mask[i >> 3]! >> (7 - (i & 7))) & 1) === 1;

/** The manifest with same-tag entries merged; every tag total stays the same. */
function compact({ tags, sizes }: { tags: Tag[]; sizes: number[] }): Uint8Array {
  const groups = new Map<string, number>();
  for (let i = 0; i < sizes.length; i++) {
    const signature = tags.map((tag) => (has(tag.mask, i) ? "1" : "0")).join("");
    groups.set(signature, (groups.get(signature) ?? 0) + sizes[i]!);
  }
  const entries: { signature: string; size: number }[] = [];
  for (const [signature, total] of groups) {
    for (let left = total; left > 0; left -= 0xffffffff) entries.push({ signature, size: Math.min(left, 0xffffffff) });
  }
  const keySize = 9;
  const maskBytes = Math.ceil(entries.length / 8);
  const head = Buffer.alloc(15);
  head.write("DS", 0, "latin1");
  head[2] = 1;
  head[3] = keySize;
  head.writeUInt32BE(entries.length, 4);
  head.writeUInt16BE(tags.length, 8);
  head.writeUIntBE(sizes.reduce((a, b) => a + b, 0), 10, 5);
  const parts: Buffer[] = [head];
  tags.forEach((tag, t) => {
    const mask = Buffer.alloc(maskBytes);
    entries.forEach((entry, i) => {
      if (entry.signature[t] === "1") mask[i >> 3]! |= 0x80 >> (i & 7);
    });
    const type = Buffer.alloc(2);
    type.writeUInt16BE(tag.type);
    parts.push(Buffer.from(`${tag.name}\0`, "latin1"), type, mask);
  });
  entries.forEach((entry, i) => {
    const row = Buffer.alloc(keySize + 4);
    row.writeUInt32BE(i + 1, keySize - 4);
    row.writeUInt32BE(entry.size, keySize);
    parts.push(row);
  });
  return Buffer.concat(parts);
}

/** Windows, x86_64, no HighRes: the total for each language, for the log. */
function totals({ tags, sizes }: { tags: Tag[]; sizes: number[] }): Record<string, number> {
  const tag = (name: string) => tags.find((t) => t.name === name)!.mask;
  const [windows, x64, highRes] = [tag("Windows"), tag("x86_64"), tag("HighRes")];
  const out: Record<string, number> = {};
  for (const locale of tags.filter((t) => t.type === 3)) {
    let sum = 0;
    for (let i = 0; i < sizes.length; i++) {
      if (has(windows, i) && has(x64, i) && !has(highRes, i) && has(locale.mask, i)) sum += sizes[i]!;
    }
    out[locale.name] = sum;
  }
  return out;
}

const network = new NetworkClient();
const interactions: Interaction[] = [];
for (const product of PRODUCTS) {
  const versions = await network.getText(VERSIONS(product));
  interactions.push({ method: "GET", url: VERSIONS(product), status: 200, response: versions });
  const header = versions.split("\n")[0]!.split("|").map((column) => column.split("!")[0]);
  const us = versions.split("\n").find((line) => line.startsWith("us|"))!.split("|");
  const buildConfig = us[header.indexOf("BuildConfig")]!;
  const config = await network.getText(at("config", buildConfig));
  interactions.push({ method: "GET", url: at("config", buildConfig), status: 200, response: config });
  const sizeEKey = /^size = \S+ (\S+)$/m.exec(config)![1]!;
  const manifest = readSizeManifest(unblte(await network.getBytes(at("data", sizeEKey), { timeoutMs: 600_000 })));
  const compacted = blte(compact(manifest));
  interactions.push({ method: "GET", url: at("data", sizeEKey), status: 200, response: Buffer.from(compacted).toString("base64") });
  console.error(JSON.stringify({ product, version: us[header.indexOf("VersionsName")], entries: manifest.sizes.length, totals: totals(manifest) }));
}

const cassette: Cassette = { recordedAt: new Date().toISOString().slice(0, 10), interactions };
await Bun.write(join(import.meta.dir, "cassette.json"), `${JSON.stringify(cassette, null, 2)}\n`);
