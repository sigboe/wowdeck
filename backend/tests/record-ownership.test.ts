/**
 * Which records own the scanned folders (recordOwnership.ts), at its
 * interface: scanned folders, records and scan matches in, the record
 * changes out. The wiring (a scan in, the records written) is in
 * scan-reconciliation.test.ts.
 */
import { describe, expect, test } from "bun:test";
import type { AddonRecord } from "../src/wow/addons/AddonRecords";
import { ownershipChanges, type OwnershipInput } from "../src/wow/addons/recordOwnership";
import type { AddonFolder, AddonSearchResultFile } from "../src/wow/models";
import type { ScanMatch } from "../src/wow/providers/addon-provider";
import { WowClientType, type AddonProviderType } from "../src/wow/types";
import { WARNING_FOLDERS_MISSING } from "../src/wow/addons/wire";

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
