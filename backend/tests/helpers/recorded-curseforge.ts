/**
 * CurseForge's recorded answers (fixtures/providers/curseforge-ownership,
 * recorded 2026-12-25) replayed through the real provider: addon folders as
 * the release's zip ships them, and the scan matches CurseForge answers for
 * them. A request the recordings don't answer throws.
 *
 * - Lore Forever - Ukrainian (1734020) and its Narration (1736067) ship the
 *   same LoreForever_Lang_ukUA folder (#499).
 * - Zbartender (1803991, Retail) and Zbartender Forever (1804000) ship a
 *   ZBartender folder with different files.
 * - wowgearsets atlasloot (1644885) and Forever Atlas (1706497) ship the
 *   same eight AtlasLootClassic* folders with different files.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CurseForgeProvider } from "../../src/wow/providers/curseforge/CurseForgeProvider";
import type { CfAddon, CfFile, CfFingerprintMatch } from "../../src/wow/providers/curseforge/curseforge-models";
import { NetworkError, type NetworkClient } from "../../src/wow/net/network";
import type { AddonFolder, WowInstallation } from "../../src/wow/models";
import type { ScanMatch, ScanRecord } from "../../src/wow/providers/addon-provider";

const DIR = join(import.meta.dir, "../fixtures/providers/curseforge-ownership");

interface Recording<T> {
  request: { url: string; body: Record<string, number[]> };
  response: { data: T };
}

const read = <T>(name: string): T => JSON.parse(readFileSync(join(DIR, name), "utf-8")) as T;

type FingerprintAnswer = { exactMatches: CfFingerprintMatch[]; partialMatches?: CfFingerprintMatch[]; isCacheBuilt: boolean };
const fingerprintAnswers = readdirSync(DIR)
  .filter((name) => name.startsWith("fingerprints-"))
  .map((name) => read<Recording<FingerprintAnswer>>(name));
const mods = read<Recording<CfAddon[]>>("mods.json").response.data;
const files = read<Recording<CfFile[]>>("files.json").response.data;
const tocs = read<{ releases: Record<string, Record<string, { interface: string; version: string; loadOnDemand?: string; curseProjectId?: string }>> }>("tocs.json").releases;

/** Every recorded file, by id: the mods' latest files, the files asked by id, the fingerprint answers'. */
function recordedFile(fileId: number): CfFile {
  const all = [
    ...mods.flatMap((m) => m.latestFiles),
    ...files,
    ...fingerprintAnswers.flatMap((a) => [...a.response.data.exactMatches, ...(a.response.data.partialMatches ?? [])].map((m) => m.file)),
  ];
  const file = all.find((f) => f.id === fileId);
  if (!file) {
    throw new Error(`no recorded file ${fileId}`);
  }
  return file;
}

/**
 * The folder `name` as release `fileId` ships it: its TOC, and its
 * fingerprint in that release (or `fingerprint`, for edited files).
 */
export function shippedFolder(fileId: number, name: string, fingerprint?: number): AddonFolder {
  const toc = tocs[String(fileId)]?.[name];
  const module = recordedFile(fileId).modules?.find((m) => m.name === name);
  if (!toc || module?.fingerprint === undefined) {
    throw new Error(`release ${fileId} ships no recorded folder ${name}`);
  }
  const fp = fingerprint ?? module.fingerprint;
  return {
    name,
    path: `/AddOns/${name}`,
    status: "",
    tocs: [{
      fileName: `${name}.toc`, filePath: `/AddOns/${name}/${name}.toc`, interface: toc.interface.split(", "),
      title: name, version: toc.version, curseProjectId: toc.curseProjectId, loadOnDemand: toc.loadOnDemand,
      dependencyList: [], optionalDependencyList: [],
    }],
    scanResults: { curseforge: { source: "curseforge", fileCount: 1, fingerprint: String(fp), fingerprintNum: fp, folderName: name } },
  } as unknown as AddonFolder;
}

/**
 * Every folder release `fileId` ships, by name: Lore Forever's shared
 * LoreForever_Lang_ukUA comes before Narration's own folder, as a directory
 * listing may give it.
 */
export function shippedRelease(fileId: number): AddonFolder[] {
  return Object.keys(tocs[String(fileId)] ?? {}).sort().map((name) => shippedFolder(fileId, name));
}

export interface RecordedCurseForge {
  provider: CurseForgeProvider;
  /** The requests the provider made, in order. */
  posts: { url: string; body: unknown }[];
}

/**
 * The provider against the recordings. `fingerprints` replaces the
 * fingerprint answer (built from recorded matches), for an answer
 * CurseForge didn't give on the day.
 */
export function recordedCurseForge(over: { fingerprints?: FingerprintAnswer } = {}): RecordedCurseForge {
  const posts: { url: string; body: unknown }[] = [];
  const net = {
    getJson: (url: string) => Promise.reject(new Error(`unexpected GET ${url}`)),
    postJson: <T>(url: string | URL, opts?: { body?: Record<string, number[]> }): Promise<T> => {
      const body = opts?.body ?? {};
      posts.push({ url: String(url), body });
      // As CurseForge answers: 404 when it knows none of the ids asked for.
      const batch = (known: unknown[]) =>
        known.length ? Promise.resolve({ data: known } as T) : Promise.reject(new NetworkError("HTTP 404", 404, String(url)));
      const asked = (key: string) => [...(body[key] ?? [])].sort((a, b) => a - b);
      if (String(url).endsWith("/fingerprints/1")) {
        if (over.fingerprints) {
          return Promise.resolve({ data: over.fingerprints } as T);
        }
        const recorded = fingerprintAnswers.find((a) => JSON.stringify(asked("fingerprints")) ===
          JSON.stringify([...a.request.body.fingerprints!].sort((x, y) => x - y)));
        return recorded ? Promise.resolve(recorded.response as T) : Promise.reject(new Error(`no recorded answer for ${JSON.stringify(body)}`));
      }
      if (String(url).endsWith("/mods")) {
        return batch(mods.filter((m) => asked("modIds").includes(m.id)));
      }
      if (String(url).endsWith("/mods/files")) {
        return batch(files.filter((f) => asked("fileIds").includes(f.id)));
      }
      return Promise.reject(new Error(`unexpected POST ${url}`));
    },
  } as unknown as NetworkClient;
  return { provider: new CurseForgeProvider(net, () => "recorded"), posts };
}

/** The recorded fingerprint answer's match for this mod and file, to build an answer with. */
export function recordedMatch(modId: number, fileId: number): CfFingerprintMatch {
  return { id: modId, file: recordedFile(fileId) };
}

/** A CurseForge scan of the folders against the recordings. */
export function recordedScan(
  installation: WowInstallation,
  folders: AddonFolder[],
  records: readonly ScanRecord[] = [],
  over: { fingerprints?: FingerprintAnswer } = {},
): Promise<Map<string, ScanMatch>> {
  return recordedCurseForge(over).provider.scan(installation, folders, records);
}
