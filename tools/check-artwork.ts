/**
 * make check-artwork (#412): whether every image Install WoW's artwork
 * catalogue pins (backend/src/wow/install/ArtworkCatalogue.ts) is still on
 * SteamGridDB as pinned. Uses the network, so it is never part of
 * `make test`; tools/check-artwork.test.ts replays recorded answers.
 *
 *   bun tools/check-artwork.ts [--markdown FILE] [--record FILE]
 *
 * Per entry it fetches the pinned file and checks it starts as the PNG or
 * JPEG its URL names and is no larger than the engine downloads
 * (ARTWORK_MAX_BYTES), and reads SteamGridDB's own asset endpoint
 * (`/api/public/asset/<type>/<id>`, no key, not documented). An entry is
 * listed when either fails, the asset is gone or deleted, or its URL or size
 * differs from the pin. Each file and id is asked once, however many sets
 * share it.
 *
 * Prints one line per listed entry and exits 1, or a single "resolves" line
 * and exits 0. `--markdown` also writes the weekly issue's body
 * (.github/workflows/check-artwork.yml) when anything is listed. `--record`
 * saves every answer as tools/check-artwork.test.ts replays it.
 */

import type { ArtworkSetId, BrandingId } from "../backend/src/api/contracts";
import {
  ARTWORK_CATALOGUE,
  ARTWORK_MAX_BYTES,
  type ArtworkSlot,
  gridSlotFor,
  looksLike,
  type PinnedArtwork,
  pinnedFormat,
} from "../backend/src/wow/install/ArtworkCatalogue";

/** What is asked: a pinned file (only its first bytes matter) or an asset lookup. */
export type AskKind = "image" | "asset";

export interface HttpAnswer {
  status: number;
  body: Uint8Array;
  /** A pinned file's size in bytes, when known: its Content-Length, or the bytes read. */
  size?: number;
}

/** The network the check reads through. `get` throws when no answer came at all. */
export interface ArtworkHttp {
  get(url: string, kind: AskKind): Promise<HttpAnswer>;
}

/**
 * One recorded answer: an image's first bytes as base64 (`head`) and its
 * `size`, an asset lookup's JSON (`json`, or `text` when it wasn't JSON),
 * or the error when no answer came.
 */
export type Answer =
  | { status: number; head?: string; size?: number; json?: unknown; text?: string }
  | { error: string };

export interface Recording {
  recordedAt: string;
  answers: Record<string, Answer>;
}

/** An entry that vanished or changed. */
export interface Finding {
  branding: BrandingId;
  set: ArtworkSetId;
  slot: ArtworkSlot;
  id: number;
  assetType: PinnedArtwork["assetType"];
  reasons: string[];
}

/** The first bytes kept of a pinned file: enough for its magic bytes. */
const HEAD_BYTES = 16;
const TIMEOUT_MS = 30_000;
const ASSET_API = "https://www.steamgriddb.com/api/public/asset";
/** A file and an id that were never on SteamGridDB; `--record` records their answers too. */
export const MADE_UP_FILE = "https://cdn2.steamgriddb.com/grid/00000000000000000000000000000000.png";
export const MADE_UP_ASSET = `${ASSET_API}/grid/999999999`;
/** The issue the weekly workflow keeps open; it finds the issue by this line. */
export const ISSUE_MARKER = "<!-- check-artwork -->";

function assetUrl(pin: PinnedArtwork): string {
  return `${ASSET_API}/${pin.assetType}/${pin.id}`;
}

function describeFailure(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function imageProblem(http: ArtworkHttp, url: string): Promise<string | null> {
  const format = pinnedFormat(url);
  if (!format) return "the pinned file is neither PNG nor JPEG";
  let answer: HttpAnswer;
  try {
    answer = await http.get(url, "image");
  } catch (err) {
    return `the pinned file didn't answer (${describeFailure(err)})`;
  }
  if (answer.status !== 200) return `the pinned file answers HTTP ${answer.status}`;
  if (!looksLike(answer.body, format)) return `the pinned file is not a ${format === "png" ? "PNG" : "JPEG"} image`;
  if (answer.size !== undefined && answer.size > ARTWORK_MAX_BYTES) {
    return `the pinned file is ${answer.size} bytes, over the ${ARTWORK_MAX_BYTES} Install WoW downloads`;
  }
  return null;
}

interface Asset {
  url?: unknown;
  width?: unknown;
  height?: unknown;
  is_deleted?: unknown;
  /** An icon's PNG renditions, by bit depth and then by size: `{"32": {"256": url}}`. */
  extra_data?: unknown;
}

type AssetLookup = { problem: string } | { asset: Asset | null };

async function lookUp(http: ArtworkHttp, url: string): Promise<AssetLookup> {
  let answer: HttpAnswer;
  try {
    answer = await http.get(url, "asset");
  } catch (err) {
    return { problem: `SteamGridDB's asset lookup didn't answer (${describeFailure(err)})` };
  }
  if (answer.status !== 200) return { problem: `SteamGridDB's asset lookup answers HTTP ${answer.status}` };
  let parsed: { success?: unknown; data?: { asset?: unknown } };
  try {
    parsed = JSON.parse(new TextDecoder().decode(answer.body));
  } catch {
    parsed = {};
  }
  if (parsed?.success !== true || typeof parsed.data !== "object" || parsed.data === null) {
    return { problem: "SteamGridDB's asset lookup answered something unexpected" };
  }
  const asset = parsed.data.asset;
  return { asset: typeof asset === "object" && asset !== null ? (asset as Asset) : null };
}

/** The size of the rendition at `url` among an icon's PNG renditions; null when it isn't one. */
function renditionSize(asset: Asset, url: string): number | null {
  if (typeof asset.extra_data !== "object" || asset.extra_data === null) return null;
  for (const sizes of Object.values(asset.extra_data)) {
    if (typeof sizes !== "object" || sizes === null) continue;
    for (const [size, rendition] of Object.entries(sizes)) {
      if (rendition === url && /^\d+$/.test(size)) return Number(size);
    }
  }
  return null;
}

function slotName(slot: "grid" | "wideGrid" | null): string {
  return slot === "grid" ? "the grid slot" : slot === "wideGrid" ? "the wide grid slot" : "neither grid slot";
}

function assetProblems(pin: PinnedArtwork, slot: ArtworkSlot, lookup: AssetLookup): string[] {
  if ("problem" in lookup) return [lookup.problem];
  const { asset } = lookup;
  if (!asset) return ["SteamGridDB no longer has this id"];
  const problems: string[] = [];
  if (asset.is_deleted !== false) problems.push("deleted on SteamGridDB");
  // An icon SteamGridDB stores as .ico is pinned by one of its PNG renditions.
  const rendition = asset.url === pin.url ? null : renditionSize(asset, pin.url);
  if (asset.url !== pin.url && rendition === null) {
    problems.push(`its URL is now ${String(asset.url)}`);
    return problems;
  }
  const width = rendition ?? asset.width;
  const height = rendition ?? asset.height;
  if (width !== pin.width || height !== pin.height) {
    let change = `its size is now ${String(width)}×${String(height)}, pinned ${pin.width}×${pin.height}`;
    if (pin.assetType === "grid" && typeof width === "number" && typeof height === "number") {
      const fits = gridSlotFor(width, height);
      if (fits !== slot) change += `, which fits ${slotName(fits)}`;
    }
    problems.push(change);
  }
  return problems;
}

/** Every catalogue entry that vanished or changed, in catalogue order. */
export async function checkArtwork(http: ArtworkHttp): Promise<Finding[]> {
  const images = new Map<string, string | null>();
  const lookups = new Map<string, AssetLookup>();
  const findings: Finding[] = [];
  for (const [branding, sets] of Object.entries(ARTWORK_CATALOGUE) as [BrandingId, (typeof ARTWORK_CATALOGUE)[BrandingId]][]) {
    for (const [set, slots] of Object.entries(sets) as [ArtworkSetId, Record<ArtworkSlot, PinnedArtwork>][]) {
      for (const [slot, pin] of Object.entries(slots) as [ArtworkSlot, PinnedArtwork][]) {
        // One ask at a time, so the site sees no burst.
        if (!images.has(pin.url)) images.set(pin.url, await imageProblem(http, pin.url));
        const imageIssue = images.get(pin.url);
        const url = assetUrl(pin);
        if (!lookups.has(url)) lookups.set(url, await lookUp(http, url));
        const reasons = [...(imageIssue ? [imageIssue] : []), ...assetProblems(pin, slot, lookups.get(url)!)];
        if (reasons.length > 0) findings.push({ branding, set, slot, id: pin.id, assetType: pin.assetType, reasons });
      }
    }
  }
  return findings;
}

/** The terminal report: one line per entry, branding, set, slot and id first. */
export function textReport(findings: Finding[]): string {
  if (findings.length === 0) return "Every pinned image resolves.\n";
  const lines = findings.map((f) => `${f.branding} ${f.set} ${f.slot} ${f.id}: ${f.reasons.join("; ")}`);
  const count = findings.length === 1 ? "1 pinned image" : `${findings.length} pinned images`;
  return `${count} vanished or changed:\n${lines.join("\n")}\n`;
}

/** The weekly issue's body: the entries as a table, then what to do. */
export function issueBody(findings: Finding[]): string {
  const rows = findings.map(
    (f) =>
      `| ${f.branding} | ${f.set} | ${f.slot} | [${f.id}](https://www.steamgriddb.com/${f.assetType}/${f.id}) | ${f.reasons.join("; ")} |`,
  );
  return [
    ISSUE_MARKER,
    "`make check-artwork` found pinned SteamGridDB images that vanished or changed. Until they are replaced, a player who picks these sets gets Steam's default image in those slots.",
    "",
    "| Branding | Set | Slot | Id | Reason |",
    "| --- | --- | --- | --- | --- |",
    ...rows,
    "",
    "Pick a replacement for each entry and pin it in `backend/src/wow/install/ArtworkCatalogue.ts` (see `docs/development.md`, \"Pinned artwork\"). The weekly check rewrites this list on every run that still finds something.",
    "",
  ].join("\n");
}

/** Runs the check through `http` and writes the terminal report; exit code 1 when anything is listed. */
export async function run(http: ArtworkHttp, write: (text: string) => void): Promise<{ code: number; findings: Finding[] }> {
  const findings = await checkArtwork(http);
  write(textReport(findings));
  return { code: findings.length === 0 ? 0 : 1, findings };
}

/** Answers from a recording; a URL it has no answer for fails the run. */
export function replaying(recording: Recording): ArtworkHttp {
  return {
    async get(url) {
      const answer = recording.answers[url];
      if (!answer) throw new Error(`no recorded answer for ${url}`);
      if ("error" in answer) throw new Error(answer.error);
      const body =
        answer.head !== undefined
          ? new Uint8Array(Buffer.from(answer.head, "base64"))
          : new TextEncoder().encode(answer.json !== undefined ? JSON.stringify(answer.json) : (answer.text ?? ""));
      return { status: answer.status, body, ...(answer.size !== undefined ? { size: answer.size } : {}) };
    },
  };
}

/** The live network: plain GETs, retried twice on no answer, a 5xx or a 429. */
export const liveHttp: ArtworkHttp = {
  async get(url, kind) {
    let failure = "no connection";
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, 2000 * attempt));
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
        const transient = res.status >= 500 || res.status === 429;
        if (!transient || attempt === 2) {
          return kind === "image" ? await imageAnswer(res) : { status: res.status, body: new Uint8Array(await res.arrayBuffer()) };
        }
        await res.body?.cancel();
      } catch (err) {
        failure = err instanceof Error && err.name === "TimeoutError" ? "timed out" : "no connection";
      }
    }
    throw new Error(failure);
  },
};

/**
 * A pinned file's answer: its first HEAD_BYTES, and its size. The size is
 * the Content-Length, and then nothing more is read; without one, the body
 * is read until it ends or passes ARTWORK_MAX_BYTES.
 */
export async function imageAnswer(res: Response): Promise<HttpAnswer> {
  const declared = Number(res.headers.get("content-length") ?? Number.NaN);
  const known = Number.isInteger(declared) && declared >= 0;
  const reader = res.body?.getReader();
  if (!reader) return { status: res.status, body: new Uint8Array(), size: known ? declared : 0 };
  const chunks: Uint8Array[] = [];
  let length = 0;
  let read = 0;
  while (known ? length < HEAD_BYTES : read <= ARTWORK_MAX_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    read += value.length;
    if (length < HEAD_BYTES) {
      chunks.push(value.subarray(0, HEAD_BYTES - length));
      length += Math.min(value.length, HEAD_BYTES - length);
    }
  }
  await reader.cancel();
  return { status: res.status, body: Buffer.concat(chunks).subarray(0, HEAD_BYTES), size: known ? declared : read };
}

/** `http`, saving every answer into `recording` as `replaying` reads it. */
function recordingInto(http: ArtworkHttp, recording: Recording): ArtworkHttp {
  return {
    async get(url, kind) {
      try {
        const answer = await http.get(url, kind);
        if (kind === "image") {
          recording.answers[url] = {
            status: answer.status,
            head: Buffer.from(answer.body).toString("base64"),
            ...(answer.size !== undefined ? { size: answer.size } : {}),
          };
        } else {
          const text = new TextDecoder().decode(answer.body);
          try {
            recording.answers[url] = { status: answer.status, json: JSON.parse(text) };
          } catch {
            recording.answers[url] = { status: answer.status, text };
          }
        }
        return answer;
      } catch (err) {
        recording.answers[url] = { error: describeFailure(err) };
        throw err;
      }
    },
  };
}

async function main(argv: string[]): Promise<number> {
  const option = (name: string) => {
    const at = argv.indexOf(name);
    return at === -1 ? undefined : argv[at + 1];
  };
  const markdown = option("--markdown");
  const record = option("--record");
  const recording: Recording = { recordedAt: new Date().toISOString().slice(0, 10), answers: {} };
  const http = record ? recordingInto(liveHttp, recording) : liveHttp;
  const { code, findings } = await run(http, (text) => process.stdout.write(text));
  if (markdown && findings.length > 0) await Bun.write(markdown, issueBody(findings));
  if (record) {
    // What a vanished file and a vanished id look like, for the tests.
    await http.get(MADE_UP_FILE, "image").catch(() => {});
    await http.get(MADE_UP_ASSET, "asset").catch(() => {});
    await Bun.write(record, `${JSON.stringify(recording, null, 2)}\n`);
  }
  return code;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
