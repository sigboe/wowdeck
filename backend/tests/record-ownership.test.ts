/**
 * Which records own the scanned folders (recordOwnership.ts), at its
 * interface: scanned folders, records and scan matches in, the record
 * changes out. The wiring (a scan in, the records written) is in
 * scan-reconciliation.test.ts.
 */
import { describe, expect, test } from "bun:test";
import type { AddonRecord } from "../src/wow/addons/AddonRecords";
import { ownershipChanges, type OwnershipInput } from "../src/wow/addons/recordOwnership";
import type { AddonFolder, AddonSearchResultFile, WowInstallation } from "../src/wow/models";
import type { ScanMatch } from "../src/wow/providers/addon-provider";
import { AddonChannelType, WowClientType, type AddonProviderType } from "../src/wow/types";
import { WARNING_FOLDERS_MISSING } from "../src/wow/addons/wire";
import { needsUpdate } from "../src/wow/addons/addonStatus";
import type { NetworkClient } from "../src/wow/net/network";
import { CurseForgeProvider } from "../src/wow/providers/curseforge/CurseForgeProvider";
import { WowUpHubProvider } from "../src/wow/providers/wowup-hub/WowUpHubProvider";
import { loadCassette, ReplayNetwork, type Cassette } from "./providers/cassette";
import { recordedCurseForge, recordedMatch, shippedFolder, shippedRelease } from "./helpers/recorded-curseforge";

const installation = { id: "inst", clientType: WowClientType.Retail };

function folder(name: string, extra: Partial<AddonFolder> & { version?: string } = {}): AddonFolder {
  const { version = "1.0.0", ...rest } = extra;
  return {
    name,
    path: `/AddOns/${name}`,
    status: "",
    tocs: [{ fileName: `${name}.toc`, filePath: `/AddOns/${name}/${name}.toc`, interface: ["110005"], title: name, version, dependencyList: [], optionalDependencyList: [] }],
    ...rest,
  };
}

function release(id: string, folders: string[]): AddonSearchResultFile {
  return { externalId: id, channelType: 0, version: "9.9", folders, gameVersion: "", downloadUrl: `https://cdn.invalid/${id}.zip`, releaseDate: "" };
}

/** A match of `source`'s addon `id`, whose release lists `folders`; `installed` names the release the files identify. */
function match(source: AddonProviderType, id: string, folders: string[], installed?: string): ScanMatch {
  const latestFile = release(`${id}-latest`, folders);
  return {
    addon: { name: id, author: "", externalId: id, externalUrl: "", providerName: source, files: [latestFile] },
    latestFile,
    ...(installed ? { installedFile: release(installed, folders) } : {}),
  };
}

function record(id: string, source: string, externalId: string, folders: string[], extra: Partial<AddonRecord> = {}): AddonRecord {
  return {
    id, installationId: installation.id, name: externalId, channelType: 0, isIgnored: false, isLoadOnDemand: false,
    providerName: source, externalId, installedFolderList: folders, installedFolders: folders.join(", "), ...extra,
  };
}

const sources = [
  { name: "WowUpHub", ownedFolders: [] },
  { name: "TukUI", ownedFolders: [] },
  { name: "File", ownedFolders: [] },
  { name: "TradeSkillMaster", ownedFolders: ["TradeSkillMaster", "TradeSkillMaster_AppHelper"] },
];

function changesAfterScan(input: Omit<OwnershipInput, "installation" | "sources">) {
  return ownershipChanges({ installation, sources, ...input });
}

interface Case {
  folders: AddonFolder[];
  records?: AddonRecord[];
  matches?: [string, ScanMatch][];
  /** Each changed record's patch, as a subset. */
  patches?: Record<string, Partial<AddonRecord>>;
  /** Fields a record's patch leaves out. */
  omits?: Record<string, string[]>;
  /** The records created, in order, as subsets. */
  create?: Partial<AddonRecord>[];
}

const TSM = "TradeSkillMaster";
const HELPER = "TradeSkillMaster_AppHelper";

const cases: [string, Case][] = [
  ["a record found by its source and id gets the matched folders", {
    folders: [folder("Solo", { version: "2.0.0" })],
    records: [record("r1", "WowUpHub", "solo", ["Solo"])],
    matches: [["Solo", match("WowUpHub", "solo", ["Solo"])]],
    patches: { r1: { installedFolderList: ["Solo"], installedFolders: "Solo", installedVersion: "2.0.0" } },
    omits: { r1: ["providerName", "externalId"] },
  }],
  ["a record found by folder overlap keeps its source", {
    folders: [folder("Lib")],
    records: [record("r1", "File", "/tmp/lib.zip", ["Lib"])],
    matches: [["Lib", match("WowUpHub", "lib", ["Lib"])]],
    patches: { r1: { installedFolderList: ["Lib"], name: "lib" } },
    omits: { r1: ["providerName", "externalId"] },
  }],
  ["a match no record fits creates one", {
    folders: [folder("Fresh", { version: "3.1" })],
    matches: [["Fresh", match("WowUpHub", "fresh", ["Fresh"], "fresh-rel")]],
    create: [{ installationId: "inst", providerName: "WowUpHub", externalId: "fresh", installedFolderList: ["Fresh"],
      installedVersion: "3.1", installedExternalReleaseId: "fresh-rel", externalLatestReleaseId: "fresh-latest" }],
  }],
  ["a release claims the other folders it lists that are on disk, matched by no one, owned by no record and not ignored", {
    folders: [folder("Main"), folder("Main_DB"), folder("Main_Git", { ignoreReason: "git_repo" }), folder("Other"), folder("Taken")],
    records: [record("r-taken", "WowUpHub", "taken", ["Taken"])],
    matches: [
      ["Main", match("WowUpHub", "main", ["Main", "Main_DB", "Main_Git", "Main_Missing", "Other", "Taken"])],
      ["Other", match("WowUpHub", "other", ["Other"])],
    ],
    create: [
      { externalId: "main", installedFolderList: ["Main", "Main_DB"] },
      { externalId: "other", installedFolderList: ["Other"] },
    ],
  }],
  ["a record keeps its folders the match doesn't list", {
    folders: [folder("Suite"), folder("Suite_Extra")],
    records: [record("r1", "WowUpHub", "suite", ["Suite", "Suite_Extra"])],
    matches: [["Suite", match("WowUpHub", "suite", ["Suite"])]],
    patches: { r1: { installedFolderList: ["Suite", "Suite_Extra"] } },
  }],
  ["TradeSkillMaster takes another source's record over, keeps its unmatched folder and leaves its other id's folder to a record of its own", {
    folders: [folder(TSM), folder(HELPER), folder("Unrelated")],
    records: [record("r-file", "File", "/tmp/bundle.zip", [TSM, HELPER, "Unrelated"], { installedArchiveHash: "hash", installedExternalReleaseId: "file-rel" })],
    matches: [[TSM, match("TradeSkillMaster", TSM, [TSM])], [HELPER, match("TradeSkillMaster", HELPER, [HELPER])]],
    patches: { "r-file": { providerName: "TradeSkillMaster", externalId: TSM, installedFolderList: [TSM, "Unrelated"],
      installedArchiveHash: undefined, installedExternalReleaseId: undefined,
      externalLatestReleaseId: `${TSM}-latest`, latestVersion: "9.9", downloadUrl: `https://cdn.invalid/${TSM}-latest.zip` } },
    create: [{ providerName: "TradeSkillMaster", externalId: HELPER, installedFolderList: [HELPER] }],
  }],
  ["a takeover writes the release the files identify", {
    folders: [folder(TSM)],
    records: [record("r-file", "File", "/tmp/tsm.zip", [TSM], { installedExternalReleaseId: "file-rel" })],
    matches: [[TSM, match("TradeSkillMaster", TSM, [TSM], "v4.15")]],
    patches: { "r-file": { providerName: "TradeSkillMaster", installedExternalReleaseId: "v4.15" } },
  }],
  ["the record's own source's release on disk replaces the record's", {
    folders: [folder("OtherTool", { version: "2.0.0" })],
    records: [record("r1", "WowUpHub", "other", ["OtherTool"], { installedExternalReleaseId: "rel-1" })],
    matches: [["OtherTool", match("WowUpHub", "other", ["OtherTool"], "rel-2")]],
    patches: { r1: { installedExternalReleaseId: "rel-2", installedVersion: "2.0.0" } },
  }],
  ["another source's release on disk never replaces the record's", {
    folders: [folder("OtherTool")],
    records: [record("r1", "TukUI", "tuk-other", ["OtherTool"], { installedExternalReleaseId: "tuk-other" })],
    matches: [["OtherTool", match("WowUpHub", "other", ["OtherTool"], "rel-2")]],
    patches: { r1: { installedFolderList: ["OtherTool"] } },
    omits: { r1: ["installedExternalReleaseId", "providerName", "externalId"] },
  }],
  ["a match that only knows the addon keeps the release the record knew", {
    folders: [folder("OtherTool", { version: "1.5.0" })],
    records: [record("r1", "WowUpHub", "other", ["OtherTool"], { installedExternalReleaseId: "rel-1" })],
    matches: [["OtherTool", match("WowUpHub", "other", ["OtherTool"])]],
    patches: { r1: { installedVersion: "1.5.0" } },
    omits: { r1: ["installedExternalReleaseId"] },
  }],
  ["a record with a folder gone gets the folders-missing warning, and loses it when they are back", {
    folders: [folder("Back"), folder("Fine")],
    records: [
      record("r-gone", "WowUpHub", "gone", ["Gone"]),
      record("r-back", "WowUpHub", "back", ["Back"], { warningType: WARNING_FOLDERS_MISSING }),
      record("r-fine", "WowUpHub", "fine", ["Fine"]),
    ],
    patches: { "r-gone": { warningType: WARNING_FOLDERS_MISSING }, "r-back": { warningType: undefined } },
  }],
];

describe("a scan's record changes", () => {
  test.each(cases)("%s", (_name, c) => {
    const { create, patches } = changesAfterScan({ folders: c.folders, records: c.records ?? [], matches: new Map(c.matches ?? []) });
    const byId = Object.fromEntries(patches.map(({ id, patch }) => [id, patch]));
    expect(Object.keys(byId).sort()).toEqual(Object.keys(c.patches ?? {}).sort());
    for (const [id, patch] of Object.entries(c.patches ?? {})) {
      expect(byId[id]).toMatchObject(patch);
      for (const [key, value] of Object.entries(patch)) {
        if (value === undefined) expect(byId[id]).toHaveProperty(key);
      }
    }
    for (const [id, keys] of Object.entries(c.omits ?? {})) {
      for (const key of keys) expect(byId[id]).not.toHaveProperty(key);
    }
    expect(create).toMatchObject(c.create ?? []);
  });
});

/*
 * The releases on disk decide which records own a folder (#500), against
 * CurseForge's recorded answers (helpers/recorded-curseforge.ts).
 */
const cassettes: Record<string, Cassette> = {
  "wowup-hub": await loadCassette("wowup-hub"),
  "wowup-hub-forever": await loadCassette("wowup-hub-forever"),
};
const forever = { id: "inst", clientType: WowClientType.Forever } as WowInstallation;
const era = { id: "inst", clientType: WowClientType.ClassicEra } as WowInstallation;

const UKRAINIAN = "1734020";
const NARRATION = "1736067";
const LANG = "LoreForever_Lang_ukUA";
const VOICE = "LoreForever_Voice_Default_ukUA";
const ZBARTENDER = "1803991";
const ZBARTENDER_FOREVER = "1804000";
const WGS_ATLASLOOT = "1644885";
const FOREVER_ATLAS = "1706497";

async function scanned(
  inst: WowInstallation,
  folders: AddonFolder[],
  records: AddonRecord[] = [],
  over: Parameters<typeof recordedCurseForge>[0] = {},
) {
  const { provider } = recordedCurseForge(over);
  const own = records.map((r) => ({ externalId: r.externalId!, installedExternalReleaseId: r.installedExternalReleaseId, folders: r.installedFolderList ?? [] }));
  const matches = await provider.scan(inst, folders, own);
  const changes = ownershipChanges({ installation: inst, folders, records, matches, sources: [provider] });
  return { ...changes, byId: Object.fromEntries(changes.patches.map(({ id, patch }) => [id, patch])) };
}

describe("the releases on disk decide which records own a folder", () => {
  test("a single-folder record whose folder another addon's release replaced moves to that addon", async () => {
    const changes = await scanned(forever, [shippedFolder(9960866, "ZBartender")], [
      record("z", "Curse", ZBARTENDER, ["ZBartender"], {
        installedExternalReleaseId: "9935216", rollbackVersion: "2.7.0", channelType: AddonChannelType.Beta, autoUpdatePaused: true,
      }),
    ]);
    expect(changes.byId.z).toMatchObject({
      externalId: ZBARTENDER_FOREVER, installedExternalReleaseId: "9960866", externalLatestReleaseId: "9960866",
      installedVersion: "2.9.4-forever.1", installedFolderList: ["ZBartender"],
    });
    expect(changes.byId.z).toHaveProperty("rollbackVersion", undefined);
    expect(needsUpdate({ ...record("z", "Curse", ZBARTENDER, ["ZBartender"]), ...changes.byId.z } as AddonRecord)).toBe(false);
    expect(changes.byId.z).not.toHaveProperty("channelType");
    expect(changes.byId.z).not.toHaveProperty("autoUpdatePaused");
    expect(changes.dropPrevious).toEqual(["z"]);
    expect(changes.create).toEqual([]);
    expect(changes.remove).toEqual([]);
  });

  test("a record whose folder another addon's release replaced goes when that addon has a record", async () => {
    const changes = await scanned(forever, [shippedFolder(9960866, "ZBartender")], [
      record("z", "Curse", ZBARTENDER, ["ZBartender"], { installedExternalReleaseId: "9935216" }),
      record("zf", "Curse", ZBARTENDER_FOREVER, ["ZBartender"], { installedExternalReleaseId: "9960500" }),
    ]);
    expect(changes.remove).toEqual(["z"]);
    expect(changes.dropPrevious).toEqual(["z"]);
    expect(changes.byId.zf).toMatchObject({ installedExternalReleaseId: "9960866", installedFolderList: ["ZBartender"] });
    expect(changes.create).toEqual([]);
  });

  test("a multi-folder record keeps its release when another addon's release replaced one folder, and that addon gets its own record", async () => {
    const folders = shippedRelease(8618485).map((f) => (f.name === "AtlasLootClassic_PvP" ? shippedFolder(9014455, f.name) : f));
    const changes = await scanned(era, folders, [
      record("a", "Curse", WGS_ATLASLOOT, shippedRelease(8618485).map((f) => f.name), {
        installedExternalReleaseId: "8618485", externalLatestReleaseId: "8618485", latestVersion: "v3.2.0-wgs2",
      }),
    ]);
    expect(needsUpdate({ ...record("a", "Curse", WGS_ATLASLOOT, [], { externalLatestReleaseId: "8618485", latestVersion: "v3.2.0-wgs2" }), ...changes.byId.a } as AddonRecord)).toBe(false);
    expect(changes.byId.a).toMatchObject({
      installedExternalReleaseId: "8618485",
      installedFolderList: folders.map((f) => f.name).filter((name) => name !== "AtlasLootClassic_PvP"),
      installedVersion: "v3.2.0-wgs2",
    });
    expect(changes.byId.a).not.toHaveProperty("externalId");
    expect(changes.create).toMatchObject([
      { externalId: FOREVER_ATLAS, installedFolderList: ["AtlasLootClassic_PvP"], installedExternalReleaseId: "9014455" },
    ]);
    expect(changes.remove).toEqual([]);
  });

  test("another tool's update of a record's addon: the installed release follows the files", async () => {
    const changes = await scanned(forever, [shippedFolder(10585649, LANG)], [
      record("u", "Curse", UKRAINIAN, [LANG], { installedExternalReleaseId: "10536021" }),
    ]);
    expect(changes.byId.u).toMatchObject({ installedExternalReleaseId: "10585649", installedVersion: "1.43.0.1" });
    expect(changes.create).toEqual([]);
  });

  test("a record whose files the user edited, its TOC naming its addon, stays with its release unknown", async () => {
    const changes = await scanned(forever, [shippedFolder(10536021, LANG, 2819136912)], [
      record("u", "Curse", UKRAINIAN, [LANG], { installedExternalReleaseId: "10536021" }),
    ]);
    expect(changes.byId.u).toMatchObject({ installedFolderList: [LANG], installedVersion: "1.42.0.1" });
    expect(changes.byId.u).toHaveProperty("installedExternalReleaseId", undefined);
    expect(changes.create).toEqual([]);
    expect(changes.remove).toEqual([]);
  });

  describe("Lore Forever - Ukrainian and its Narration ship the same language folder", () => {
    test("the answer lists only Narration and Ukrainian's release is in its latest files: both have records, at their own versions", async () => {
      const changes = await scanned(forever, shippedRelease(10586383));
      expect(changes.create).toEqual([
        expect.objectContaining({ externalId: NARRATION, installedFolderList: [LANG, VOICE], installedExternalReleaseId: "10586383",
          externalLatestReleaseId: "10586383", installedVersion: "1.43.0.2" }),
        expect.objectContaining({ externalId: UKRAINIAN, installedFolderList: [LANG], installedExternalReleaseId: "10585649",
          externalLatestReleaseId: "10585649", installedVersion: "1.43.0.1" }),
      ]);
      expect(changes.create.map((r) => needsUpdate(r))).toEqual([false, false]);
    });

    test("the answer lists only Narration: Ukrainian's record keeps the release it stores, at 1.42.0.1", async () => {
      const changes = await scanned(forever, shippedRelease(10547324), [
        record("u", "Curse", UKRAINIAN, [LANG], { installedExternalReleaseId: "10536021" }),
      ]);
      expect(changes.byId.u).toMatchObject({ installedExternalReleaseId: "10536021", installedVersion: "1.42.0.1", installedFolderList: [LANG] });
      expect(changes.create).toMatchObject([{ externalId: NARRATION, installedFolderList: [LANG, VOICE], installedVersion: "1.42.0.2" }]);
      expect(changes.remove).toEqual([]);
    });

    test("the answer lists only Narration and no release of Ukrainian is known: its TOC keeps its record, the release unknown", async () => {
      const changes = await scanned(forever, shippedRelease(10547324), [record("u", "Curse", UKRAINIAN, [LANG])]);
      expect(changes.byId.u).toMatchObject({ installedFolderList: [LANG], installedVersion: "1.42.0.1" });
      expect(changes.byId.u).toHaveProperty("installedExternalReleaseId", undefined);
      expect(changes.byId.u).not.toHaveProperty("externalId");
      expect(changes.create).toMatchObject([{ externalId: NARRATION, installedExternalReleaseId: "10547324" }]);
      expect(changes.remove).toEqual([]);
      expect(changes.dropPrevious).toEqual([]);
    });

    test.each([
      ["Narration first", [recordedMatch(1736067, 10547324), recordedMatch(1734020, 10536021)]],
      ["Ukrainian first", [recordedMatch(1734020, 10536021), recordedMatch(1736067, 10547324)]],
    ])("the answer lists both projects (%s): both have records", async (_order, exactMatches) => {
      const changes = await scanned(forever, shippedRelease(10547324), [], { fingerprints: { isCacheBuilt: true, exactMatches } });
      const byExternalId = Object.fromEntries(changes.create.map((r) => [r.externalId, r]));
      expect(Object.keys(byExternalId).sort()).toEqual([UKRAINIAN, NARRATION]);
      expect(byExternalId[UKRAINIAN]).toMatchObject({ installedFolderList: [LANG], installedExternalReleaseId: "10536021", installedVersion: "1.42.0.1" });
      expect(byExternalId[NARRATION]).toMatchObject({ installedFolderList: [LANG, VOICE], installedExternalReleaseId: "10547324", installedVersion: "1.42.0.2" });
    });
  });

  test("a Hub release is graded the same way: a Hub record whose folders hold another Hub addon's release moves to it", async () => {
    const hub = (fixture: string) => new WowUpHubProvider("https://hub.wowup.io", "https://hub.wowup.io", new ReplayNetwork(cassettes[fixture]!));
    const [questie] = (await hub("wowup-hub-forever").getAll(forever, ["47671", "999999999"])).searchResults;
    const [merathilis] = (await hub("wowup-hub").getAll({ ...forever, clientType: WowClientType.Retail }, ["2797823", "999999999"])).searchResults;
    const release = questie!.files![0]!;
    const folders = Object.entries(release.folderFingerprints!).map(([name, fingerprint]) =>
      folder(name, { scanResults: { wowup: { source: "wowup", fileCount: 1, fingerprint, fingerprintNum: 0, folderName: name } } }));
    const other: ScanMatch = { addon: merathilis!, latestFile: merathilis!.files![0]! };
    const matches = new Map(folders.map((f): [string, ScanMatch] => [f.name, { addon: questie!, latestFile: release, installedFile: release, candidates: [other] }]));
    const records = [record("m", "WowUpHub", "2797823", ["Questie", "QuestieDB"], { installedExternalReleaseId: merathilis!.files![0]!.externalId })];

    const changes = ownershipChanges({ installation: forever, folders, records, matches, sources: [hub("wowup-hub")] });
    expect(changes.patches).toMatchObject([{ id: "m", patch: { externalId: "47671", installedExternalReleaseId: release.externalId, installedFolderList: ["Questie", "QuestieDB"] } }]);
    expect(changes.dropPrevious).toEqual(["m"]);
    expect(changes.create).toEqual([]);
  });
});


describe("a scan while CurseForge is still processing a release (#557)", () => {
  const RETAIL = 517;
  const CLASSIC = 67408;
  /** A release of Kept and its folders' fingerprints; null while CurseForge is still processing it. */
  const file = (id: number, typeId: number, fingerprints: Record<string, number> | null) => ({
    id, modId: 5, displayName: String(id), downloadUrl: null, fileDate: `2026-06-${id - 40}T00:00:00Z`, releaseType: 1,
    gameVersions: ["1"], sortableGameVersions: [{ gameVersionTypeId: typeId, name: "" }],
    modules: fingerprints && Object.entries(fingerprints).map(([name, fingerprint]) => ({ name, foldername: name, fingerprint })),
  });
  const onDisk = (name: string, fingerprint: number) => folder(name, {
    version: "3.0",
    scanResults: { curseforge: { source: "curseforge", fileCount: 1, fingerprint: String(fingerprint), fingerprintNum: fingerprint, folderName: name } },
  });
  const scan = async (folders: AddonFolder[], records: AddonRecord[], short: object[], list: object[], partialMatches: object[] = []) => {
    const net = {
      getJson: async () => ({ data: list }),
      postJson: async (url: string) =>
        url.endsWith("/mods") ? { data: [{ id: 5, name: "Kept", authors: [], latestFiles: short }] }
          : url.endsWith("/mods/files") ? { data: [] }
            : { data: { isCacheBuilt: true, exactMatches: [], partialMatches } },
    } as unknown as NetworkClient;
    const provider = new CurseForgeProvider(net, () => "key");
    const own = records.map((r) => ({ externalId: r.externalId!, installedExternalReleaseId: r.installedExternalReleaseId, folders: r.installedFolderList ?? [] }));
    const matches = await provider.scan(installation as WowInstallation, folders, own);
    return ownershipChanges({ installation, folders, records, matches, sources: [provider] });
  };

  test.each([
    ["shares a folder with", 1],
    ["shares nothing with", 3],
  ])("a record of that release keeps it and its folders, when the release %s one for another game version", async (_name, kept) => {
    const short = [file(53, RETAIL, null), file(52, CLASSIC, { Kept: kept, Kept_Options: 2 })];
    const changes = await scan(
      [onDisk("Kept", 1), onDisk("Kept_Options", 20)],
      [record("r", "Curse", "5", ["Kept", "Kept_Options"], { installedExternalReleaseId: "53", installedVersion: "3.0" })],
      short, [short[0]!], kept === 1 ? [{ id: 5, file: short[1] }] : [],
    );
    expect(changes).toMatchObject({ create: [], remove: [], dropPrevious: [] });
    expect(changes.patches).toMatchObject([{ id: "r", patch: { installedFolderList: ["Kept", "Kept_Options"], installedVersion: "3.0" } }]);
    expect(changes.patches[0]!.patch).not.toHaveProperty("installedExternalReleaseId");
  });

  test("a new record is offered the newest finished release, also when only the file list has it", async () => {
    const kept = onDisk("Kept", 1);
    kept.tocs[0]!.curseProjectId = "5";
    const [processing, finished, old] = [file(53, RETAIL, null), file(52, RETAIL, { Kept: 2 }), file(51, RETAIL, { Kept: 1 })];
    const changes = await scan([kept], [], [processing, old], [processing, finished, old]);
    expect(changes.create).toMatchObject([{ installedFolderList: ["Kept"], installedExternalReleaseId: "51", externalLatestReleaseId: "52" }]);
  });
});

describe("graded releases stay within the source the scan chose", () => {
  /** A folder with both kinds of fingerprint. */
  const fingerprinted = (name: string, wowup: string, curseforge: string) => folder(name, {
    scanResults: {
      wowup: { source: "wowup", fileCount: 1, fingerprint: wowup, fingerprintNum: 0, folderName: name },
      curseforge: { source: "curseforge", fileCount: 1, fingerprint: curseforge, fingerprintNum: 0, folderName: name },
    },
  });
  const graded = (source: AddonProviderType, id: string, fingerprints: Record<string, string>, extra: Partial<ScanMatch> = {}): ScanMatch => {
    const file = { ...release(`${id}-rel`, Object.keys(fingerprints)), folderFingerprints: fingerprints };
    return { addon: { name: id, author: "", externalId: id, externalUrl: "", providerName: source, files: [file] }, latestFile: file, installedFile: file, ...extra };
  };
  const gradingSources = [
    { name: "WowUpHub", ownedFolders: [], scanFingerprint: "wowup" as const },
    { name: "Curse", ownedFolders: [], scanFingerprint: "curseforge" as const },
  ];

  test("a folder the Hub matched stays on a CurseForge record whose release has the record's other folder", () => {
    const folders = [fingerprinted("Main", "hub-main", "cf-main"), fingerprinted("Extra", "hub-extra", "cf-extra")];
    const records = [record("cf", "Curse", "addon", ["Main", "Extra"], { installedExternalReleaseId: "addon-rel" })];
    const matches = new Map<string, ScanMatch>([
      ["Main", graded("WowUpHub", "hub", { Main: "hub-main" })],
      ["Extra", graded("Curse", "addon", { Main: "cf-main", Extra: "cf-extra" })],
    ]);

    const changes = ownershipChanges({ installation, folders, records, matches, sources: gradingSources });
    expect(changes.create).toEqual([]);
    expect(changes.remove).toEqual([]);
    expect(changes.patches.map((p) => p.id)).toEqual(["cf"]);
    expect([...changes.patches[0]!.patch.installedFolderList!].sort()).toEqual(["Extra", "Main"]);
    expect(changes.patches[0]!.patch).not.toHaveProperty("providerName");
  });

  test("a partly present release whose folder another present release has gets no record of its own", () => {
    const folders = [fingerprinted("!BugGrabber", "", "grabber")];
    const matches = new Map<string, ScanMatch>([
      ["!BugGrabber", graded("Curse", "buggrabber", { "!BugGrabber": "grabber" }, {
        candidates: [graded("Curse", "bugsack", { BugSack: "sack", "!BugGrabber": "grabber" })],
      })],
    ]);

    const changes = ownershipChanges({ installation, folders, records: [], matches, sources: gradingSources });
    expect(changes.create).toMatchObject([{ externalId: "buggrabber", installedFolderList: ["!BugGrabber"] }]);
  });

  test("a release on disk takes its folders no source matched, but never an ignored one", () => {
    const folders = [
      fingerprinted("Main", "", "cf-main"), fingerprinted("Main_DB", "", "cf-db"),
      { ...fingerprinted("Main_Git", "", "cf-git"), ignoreReason: "git_repo" as const },
    ];
    const matches = new Map<string, ScanMatch>([["Main", graded("Curse", "main", { Main: "cf-main", Main_DB: "cf-db", Main_Git: "cf-git" })]]);

    const changes = ownershipChanges({ installation, folders, records: [], matches, sources: gradingSources });
    expect(changes.create).toMatchObject([{ externalId: "main", installedFolderList: ["Main", "Main_DB"], installedExternalReleaseId: "main-rel" }]);
  });
});
