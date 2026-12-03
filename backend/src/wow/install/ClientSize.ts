/**
 * How much room a WoW client needs, from Blizzard's public patch data
 * (install.clientSize; ClientSize in contracts.ts has the figure's rule and
 * how it compares with kaptan). Install WoW asks before Battle.net exists,
 * so nothing here needs an account or the Agent.
 *
 * Three reads, recorded on 2026-12-03 (backend/tests/fixtures/install/client-size):
 * 1. the patch product's versions table (PatchVersions): the `us` row's
 *    BuildConfig hash;
 * 2. that build config on the CDN, a text of `key = value` lines; its
 *    `size = <content key> <encoded key>` names the size manifest;
 * 3. the size manifest, BLTE-encoded: magic "DS", version 1, key size (u8),
 *    entry count (u32), tag count (u16), total (u40), then each tag (name,
 *    NUL, type u16, one bit per entry), then each entry (key, size u32).
 *    Tag types: 1 platform, 2 architecture, 3 language, 4 region, 5
 *    content, 0x4000 option (Alternate, HighRes, Talebound). Every entry
 *    carries a tag of each of the first five types. The sizes summed over
 *    one language's tags match what lands on disk: Classic Era enUS in the
 *    EU region is 4,809,023,131 bytes, and the E-24 run's client took
 *    4.81 GB.
 *
 * The CDN is the host and path the patch service's `cdns` answer names
 * for the `us` region (`us.cdn.blizzard.com`, `tpr/wow`), fixed here so the
 * engine fetches only from Blizzard's own hosts (ADR 0020). What it reads is
 * data, parsed with every length checked, never run.
 */

import { EngineError } from "../../bridge/jsonl";
import type { ClientSize, PlayOwner } from "../../api/contracts";
import { BlteFile } from "../casc/Blte";
import { NetworkError, ResponseTooLargeError, type NetworkClient } from "../net/network";
import { installableClient, log, refuseOnDroidDeck } from "./InstallCommon";
import { PATCH_VERSIONS_URL, parseVersionsTable } from "./PatchVersions";

const CDN = "https://us.cdn.blizzard.com/tpr/wow";
const cdnUrl = (kind: "config" | "data", hash: string) => `${CDN}/${kind}/${hash.slice(0, 2)}/${hash.slice(2, 4)}/${hash}`;

/** A versions answer is about 1.2 KB; Retail's build config 88 KB; its size manifest 41 MB (2026-12). */
const VERSIONS_MAX_BYTES = 256 * 1024;
const CONFIG_MAX_BYTES = 4 * 1024 * 1024;
const MANIFEST_MAX_BYTES = 256 * 1024 * 1024;
/** The whole read gives up after this, under the Python bridge's 120 s per request. */
const DEADLINE_MS = 100_000;
/** What the figure adds to the largest language's total, so it errs high (ClientSize). */
const SPARE_PERCENT = 105;

const HEX32 = /^[0-9a-f]{32}$/;
const TAG_LANGUAGE = 3;

/** The patch data wasn't read: no answer, or one of the wrong shape. */
class Unreadable extends Error {
  constructor(
    readonly code: "patch_unreachable" | "patch_unexpected",
    why: string,
  ) {
    super(why);
  }
}

/** The size manifest named by a build config's text; null without one. */
export function sizeManifestKey(buildConfig: string): string | null {
  const match = /^size = ([0-9a-f]{32}) ([0-9a-f]{32})\s*$/m.exec(buildConfig);
  return match ? match[2]! : null;
}

/**
 * The room a size manifest's client needs (ClientSize): the largest
 * language's total over entries tagged Windows and x86_64 and not HighRes,
 * plus 5 %, rounded up. Null when the bytes aren't a version 1 size
 * manifest with those tags.
 */
export function needsUpTo(manifest: Uint8Array): number | null {
  if (manifest.length < 15 || manifest[0] !== 0x44 || manifest[1] !== 0x53 || manifest[2] !== 1) return null;
  const view = new DataView(manifest.buffer, manifest.byteOffset, manifest.byteLength);
  const keySize = manifest[3]!;
  const count = view.getUint32(4);
  const tagCount = view.getUint16(8);
  const maskBytes = Math.ceil(count / 8);
  const tags: { name: string; type: number; mask: Uint8Array }[] = [];
  let at = 15;
  for (let i = 0; i < tagCount; i++) {
    const end = manifest.indexOf(0, at);
    if (end < 0 || end + 3 + maskBytes > manifest.length) return null;
    tags.push({
      name: new TextDecoder().decode(manifest.subarray(at, end)),
      type: view.getUint16(end + 1),
      mask: manifest.subarray(end + 3, end + 3 + maskBytes),
    });
    at = end + 3 + maskBytes;
  }
  const entrySize = keySize + 4;
  if (keySize === 0 || manifest.length - at !== count * entrySize) return null;
  const tag = (name: string) => tags.find((t) => t.name === name)?.mask;
  const windows = tag("Windows");
  const x64 = tag("x86_64");
  const highRes = tag("HighRes");
  const languages = tags.filter((t) => t.type === TAG_LANGUAGE);
  if (!windows || !x64 || languages.length === 0) return null;
  const has = (mask: Uint8Array, i: number) => (mask[i >> 3]! & (0x80 >> (i & 7))) !== 0;
  const totals = languages.map(() => 0);
  for (let i = 0; i < count; i++) {
    if (!has(windows, i) || !has(x64, i) || (highRes && has(highRes, i))) continue;
    const size = view.getUint32(at + i * entrySize + keySize);
    languages.forEach((language, l) => {
      if (has(language.mask, i)) totals[l]! += size;
    });
  }
  const largest = Math.max(...totals);
  return largest > 0 ? Math.ceil((largest * SPARE_PERCENT) / 100) : null;
}

export interface ClientSizesDeps {
  network: NetworkClient;
  playOwner: PlayOwner;
}

export class ClientSizes {
  /** Each build's figure, by its size manifest's key: a new build reads again. */
  readonly #byManifest = new Map<string, number>();
  /** Reads under way, by patch product: a second ask joins the first. */
  readonly #reading = new Map<string, Promise<number>>();

  constructor(private deps: ClientSizesDeps) {}

  /** install.clientSize (contracts.ts). Throws an EngineError naming the failure. */
  async forClient(versionUid: string): Promise<{ size: ClientSize }> {
    refuseOnDroidDeck(this.deps.playOwner, "DroidDeck sets up its WoW clients itself");
    const client = installableClient(versionUid);
    let reading = this.#reading.get(client.patchProduct);
    if (!reading) {
      reading = this.#read(client.patchProduct).finally(() => this.#reading.delete(client.patchProduct));
      this.#reading.set(client.patchProduct, reading);
    }
    try {
      return { size: { versionUid: client.versionUid, needsUpTo: await reading } };
    } catch (err) {
      if (!(err instanceof Unreadable)) throw err;
      log({ check: "clientSize", product: client.patchProduct, outcome: err.code, why: err.message });
      throw new EngineError(
        err.code,
        err.code === "patch_unreachable"
          ? "Couldn't reach Blizzard to read how much room the client needs"
          : "Blizzard's patch data wasn't what WoWDeck expects",
      );
    }
  }

  async #read(product: string): Promise<number> {
    const signal = AbortSignal.timeout(DEADLINE_MS);
    const versions = parseVersionsTable(
      await this.#fetch(() => this.deps.network.getText(PATCH_VERSIONS_URL(product), { signal, maxBytes: VERSIONS_MAX_BYTES })),
    );
    const buildConfig = versions?.find((row) => row.region === "us")?.buildConfig ?? "";
    if (!HEX32.test(buildConfig)) throw new Unreadable("patch_unexpected", "no us build in the versions table");
    const manifestKey = sizeManifestKey(
      await this.#fetch(() => this.deps.network.getText(cdnUrl("config", buildConfig), { signal, maxBytes: CONFIG_MAX_BYTES })),
    );
    if (!manifestKey) throw new Unreadable("patch_unexpected", "no size manifest in the build config");
    const known = this.#byManifest.get(manifestKey);
    if (known !== undefined) return known;
    const encoded = await this.#fetch(() =>
      this.deps.network.getBytes(cdnUrl("data", manifestKey), { signal, maxBytes: MANIFEST_MAX_BYTES, timeoutMs: DEADLINE_MS }),
    );
    const manifest = BlteFile.parse(encoded)?.all();
    const figure = manifest ? needsUpTo(manifest) : null;
    if (figure === null) throw new Unreadable("patch_unexpected", "the size manifest isn't one");
    this.#byManifest.set(manifestKey, figure);
    log({ check: "clientSize", product, needsUpTo: figure });
    return figure;
  }

  async #fetch<T>(request: () => Promise<T>): Promise<T> {
    try {
      return await request();
    } catch (err) {
      if (!(err instanceof NetworkError)) throw err;
      const refused = err instanceof ResponseTooLargeError || (err.status !== undefined && err.status < 500 && err.status !== 429);
      throw new Unreadable(
        refused ? "patch_unexpected" : "patch_unreachable",
        err instanceof ResponseTooLargeError ? "too large" : err.status !== undefined ? `HTTP ${err.status}` : "no connection",
      );
    }
  }
}
