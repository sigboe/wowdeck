/**
 * Regression coverage for the "managed/unmanaged addon state
 * corruption" matrix — duplicate scan, re-scan, and the same addon
 * being claimable by more than one provider, through the check My
 * Addons' refresh runs (AddonUpdates). AddonService.scanInstallation
 * runs providers in its SCAN_ORDER and hands each one only the folders no
 * earlier provider matched, so the first provider to claim a folder wins
 * whatever order providers were registered in. ownershipChanges then
 * finds the record by `providerName:externalId`, so re-running a scan must
 * never create a second record for the same match. Which record owns which
 * folder is tested at ownershipChanges' interface (record-ownership.test.ts);
 * this file keeps the wiring: a scan in, the records written.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { addonService } from "./helpers/addon-service";
import { AddonUpdates } from "../src/wow/addons/AddonUpdates";
import type { AddonRecord } from "../src/wow/addons/AddonRecords";
import { needsUpdate } from "../src/wow/addons/addonStatus";
import { AddonProvider, type ScanMatch, type ScanRecord } from "../src/wow/providers/addon-provider";
import { readPrevious, rollbackDir } from "../src/wow/addons/RollbackCache";
import { ProviderRegistry } from "../src/wow/providers/provider-registry";
import { createStateStore, type StateStore } from "../src/wow/storage/StateStore";
import { NetworkClient } from "../src/wow/net/network";
import { DownloadService } from "../src/wow/downloads/DownloadService";
import type { AddonFolder, WowInstallation } from "../src/wow/models";
import { WowClientType } from "../src/wow/types";

const ROOT = "/tmp/opencode/wowdeck-tests/scan-reconciliation";

/** Matches every folder it is given whose TOC title is in `claims`, by exact name. */
class ClaimingProvider extends AddonProvider {
  constructor(
    public override name: "WowUpHub" | "TukUI",
    private claims: Record<string, string>, // title -> externalId
  ) {
    super();
    this.enabled = true;
  }

  override async scan(_installation: WowInstallation, folders: AddonFolder[]): Promise<Map<string, ScanMatch>> {
    const matches = new Map<string, ScanMatch>();
    for (const folder of folders) {
      const title = folder.tocs[0]?.title;
      const externalId = title ? this.claims[title] : undefined;
      if (!externalId) {
        continue;
      }
      const file = {
        externalId,
        channelType: 0,
        version: folder.tocs[0]!.version ?? "",
        folders: [folder.name],
        gameVersion: "",
        downloadUrl: "",
        releaseDate: "",
      };
      matches.set(folder.name, {
        addon: { name: title!, author: "", externalId, externalUrl: "", providerName: this.name, files: [file] },
        latestFile: file,
        installedFile: file,
      });
    }
    return matches;
  }
}

let installation: WowInstallation;
let addonsPath: string;

function writeFolder(name: string, title: string, version: string): void {
  const dir = join(addonsPath, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${name}.toc`), `## Title: ${title}\n## Version: ${version}\n## Interface: 110005\n`);
}

/** A service, and the check My Addons' refresh runs (AddonUpdates), answering the installation's records after it. */
function stackOf(store: StateStore, registry: ProviderRegistry, downloads: string) {
  const service = addonService(store, registry, new DownloadService(new NetworkClient(), join(ROOT, downloads)), {
    addonsChanged: () => {},
    operationResult: () => {},
  });
  const updates = new AddonUpdates(service, registry, store);
  const check = async (install: WowInstallation): Promise<AddonRecord[]> => {
    await updates.refresh(install);
    return service.addonsFor(install.id);
  };
  return { service, check };
}

function makeService(claimOrder: Array<["WowUpHub" | "TukUI", Record<string, string>]>) {
  const registry = new ProviderRegistry();
  for (const [name, claims] of claimOrder) {
    registry.register(new ClaimingProvider(name, claims));
  }
  const store = createStateStore(join(ROOT, "data"));
  store.setInstallations([installation]);
  return stackOf(store, registry, "dl");
}

beforeAll(() => {
  rmSync(ROOT, { recursive: true, force: true });
  const installRoot = join(ROOT, "_retail_");
  addonsPath = join(installRoot, "Interface", "AddOns");
  mkdirSync(addonsPath, { recursive: true });
  installation = {
    id: "inst1",
    clientType: WowClientType.Retail,
    location: installRoot,
    label: "_retail_",
    displayName: "Retail",
    selected: false,
    defaultAddonChannelType: 0,
    source: "detected",
  };
});

afterAll(() => {
  rmSync(ROOT, { recursive: true, force: true });
});

describe("scan reconciliation", () => {
  test("re-scanning is idempotent: no duplicate records", async () => {
    writeFolder("SoloAddon", "SoloAddon", "1.0.0");
    const { check } = makeService([["WowUpHub", { SoloAddon: "solo-1" }]]);

    const first = await check(installation);
    expect(first).toHaveLength(1);
    const firstId = first[0]!.id;

    const second = await check(installation);
    expect(second).toHaveLength(1);
    expect(second[0]!.id).toBe(firstId); // same record, not a duplicate
  });

  test.each([
    ["Hub registered first", ["WowUpHub", "TukUI"]],
    ["TukUI registered first", ["TukUI", "WowUpHub"]],
  ] as const)("a folder claimable by two providers is matched by the first in scan order (%s)", async (_label, order) => {
    const contentionRoot = join(ROOT, `_retail_contention_${order[0]}`);
    rmSync(contentionRoot, { recursive: true, force: true });
    const contentionAddons = join(contentionRoot, "Interface", "AddOns");
    mkdirSync(join(contentionAddons, "SharedName"), { recursive: true });
    writeFileSync(
      join(contentionAddons, "SharedName", "SharedName.toc"),
      "## Title: SharedName\n## Version: 1.0.0\n## Interface: 110005\n",
    );
    const contentionInstall: WowInstallation = { ...installation, id: `inst-contention-${order[0]}`, location: contentionRoot };

    const claims = { WowUpHub: { SharedName: "hub-wins" }, TukUI: { SharedName: "tukui-loses" } };
    const registry = new ProviderRegistry();
    for (const name of order) {
      registry.register(new ClaimingProvider(name, claims[name]));
    }
    const store = createStateStore(join(ROOT, `data-contention-${order[0]}`));
    store.setInstallations([contentionInstall]);
    const { check } = stackOf(store, registry, "dl-contention");

    const addons = await check(contentionInstall);
    expect(addons).toHaveLength(1);
    expect(addons[0]!.providerName).toBe("WowUpHub");
    expect(addons[0]!.externalId).toBe("hub-wins");
  });

  describe("Raider.IO's own client (upstream raiderio-provider)", () => {
    const CLIENT_TOC = "## X-Website: https://raider.io\n## X-AddonProvider: raiderio-client\n";
    const claimAll = { "Raider.IO Mythic Plus and Raiding": "rio", "Raider.IO DB EU": "rio-db", Details: "details" };

    function raiderIoInstall(id: string, client: boolean): WowInstallation {
      const root = join(ROOT, `_retail_${id}`);
      rmSync(root, { recursive: true, force: true });
      const addons = join(root, "Interface", "AddOns");
      const folder = (name: string, toc: string) => {
        mkdirSync(join(addons, name), { recursive: true });
        writeFileSync(join(addons, name, `${name}.toc`), `${toc}## Version: 1.0.0\n## Interface: 110005\n`);
      };
      folder("RaiderIO", `## Title: Raider.IO Mythic Plus and Raiding\n${client ? CLIENT_TOC : ""}`);
      folder("RaiderIO_DB_EU_M", "## Title: Raider.IO DB EU\n## Dependencies: RaiderIO\n");
      folder("Details", "## Title: Details\n");
      return { ...installation, id, location: root };
    }

    function serviceFor(install: WowInstallation) {
      const registry = new ProviderRegistry();
      registry.register(new ClaimingProvider("WowUpHub", claimAll));
      const store = createStateStore(join(ROOT, `data-${install.id}`));
      store.setInstallations([install]);
      return stackOf(store, registry, "dl-rio");
    }

    test("its folders are never matched, and are listed as ignored with the reason", async () => {
      const install = raiderIoInstall("rio-client", true);
      const { service, check } = serviceFor(install);
      const records = await check(install);
      expect(records.map((r) => r.externalId)).toEqual(["details"]);
      const listed = await service.listAddons(install);
      const rio = listed.filter((a) => a.ignoreReason === "raiderio_client").map((a) => a.folderName).sort();
      expect(rio).toEqual(["RaiderIO", "RaiderIO_DB_EU_M"]);
      expect(listed.filter((a) => a.ignoreReason === "raiderio_client").every((a) => a.ignored && a.providerId === null)).toBe(
        true,
      );
    });

    test("a RaiderIO from an addon site (no client TOC fields) is matched like any addon", async () => {
      const install = raiderIoInstall("rio-site", false);
      const records = await serviceFor(install).check(install);
      expect(records.map((r) => r.externalId).sort()).toEqual(["details", "rio", "rio-db"]);
    });
  });

  test("unmanaged folders stay unmanaged across a re-scan (no silent promotion without evidence)", async () => {
    writeFolder("NoEvidenceAddon", "NoEvidenceAddon", "1.0.0");
    const { service, check } = makeService([["WowUpHub", {}]]); // claims nothing

    await check(installation);
    const addons = await service.listAddons(installation);
    const unmanaged = addons.find((a) => a.name === "NoEvidenceAddon");
    expect(unmanaged?.providerId).toBeNull();

    await check(installation);
    const again = await service.listAddons(installation);
    expect(again.find((a) => a.name === "NoEvidenceAddon")?.providerId).toBeNull();
  });
});

/**
 * Tells the release on disk from the folder, as a fingerprint does (each
 * TOC version is its own release, `rel-<version>`). Its newest release is
 * rel-2.0.0.
 */
class IdentifyingProvider extends AddonProvider {
  constructor() {
    super();
    this.name = "WowUpHub";
    this.enabled = true;
  }

  override async scan(_installation: WowInstallation, folders: AddonFolder[]): Promise<Map<string, ScanMatch>> {
    const release = (version: string) => ({
      externalId: `rel-${version}`, channelType: 0, version, folders: ["OtherTool"], gameVersion: "", downloadUrl: "", releaseDate: "",
    });
    const folder = folders.find((f) => f.name === "OtherTool");
    const latestFile = release("2.0.0");
    const addon = { name: "OtherTool", author: "", externalId: "other", externalUrl: "", providerName: this.name, files: [latestFile] };
    return new Map(folder ? [[folder.name, {
      addon, latestFile, installedFile: release(folder.tocs[0]!.version ?? ""),
    }]] : []);
  }
}

describe("the release on disk", () => {
  const otherToolInstall = (): WowInstallation => {
    const root = join(ROOT, "_retail_other_tool");
    rmSync(root, { recursive: true, force: true });
    mkdirSync(join(root, "Interface", "AddOns"), { recursive: true });
    return { ...installation, id: "inst-other-tool", location: root };
  };
  const writeOtherTool = (install: WowInstallation, version: string) => {
    const dir = join(install.location, "Interface", "AddOns", "OtherTool");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "OtherTool.toc"), `## Title: OtherTool\n## Version: ${version}\n## Interface: 110005\n`);
  };
  const stackFor = (install: WowInstallation, provider: AddonProvider) => {
    const registry = new ProviderRegistry();
    registry.register(provider);
    const store = createStateStore(join(ROOT, `data-${install.id}`));
    store.setInstallations([install]);
    return stackOf(store, registry, "dl-other-tool");
  };

  test("a scan that identifies it replaces the record's, as after another tool's update (#497)", async () => {
    const install = otherToolInstall();
    writeOtherTool(install, "1.0.0");
    const { check } = stackFor(install, new IdentifyingProvider());
    const [before] = await check(install);
    expect(before).toMatchObject({ installedExternalReleaseId: "rel-1.0.0", installedVersion: "1.0.0" });
    expect(needsUpdate(before!)).toBe(true);

    writeOtherTool(install, "2.0.0");
    const [after] = await check(install);
    expect(after).toMatchObject({ id: before!.id, installedExternalReleaseId: "rel-2.0.0", installedVersion: "2.0.0" });
    expect(needsUpdate(after!)).toBe(false);
  });

  test("an addon the player ignores keeps its record, whatever its files say", async () => {
    const install = otherToolInstall();
    writeOtherTool(install, "1.0.0");
    const registry = new ProviderRegistry();
    registry.register(new IdentifyingProvider());
    const store = createStateStore(join(ROOT, `data-${install.id}-ignored`));
    store.setInstallations([install]);
    const { service, check } = stackOf(store, registry, "dl-other-tool");
    const [before] = await check(install);
    await service.setIgnored(before!.id, true);

    writeOtherTool(install, "2.0.0");
    const [after] = await check(install);
    expect(after).toMatchObject({ id: before!.id, isIgnored: true, installedExternalReleaseId: "rel-1.0.0", installedVersion: "1.0.0" });
  });
});

describe("folder fingerprints", () => {
  /** Records which fingerprints its folders carried when it scanned. */
  class RecordingProvider extends AddonProvider {
    seen: string[][] = [];

    constructor(public override name: "WowUpHub" | "Curse", public override readonly scanFingerprint?: "curseforge", public configured = true) {
      super();
      this.enabled = true;
    }

    override isConfigured(): boolean {
      return this.configured;
    }

    override async scan(_installation: WowInstallation, folders: AddonFolder[]): Promise<Map<string, ScanMatch>> {
      this.seen.push(folders.flatMap((f) => Object.keys(f.scanResults ?? {})));
      return new Map();
    }
  }

  test("are computed for the kind a usable provider matches by, and only then", async () => {
    const root = join(ROOT, "_retail_fingerprints");
    rmSync(root, { recursive: true, force: true });
    mkdirSync(join(root, "Interface", "AddOns", "Hashed"), { recursive: true });
    writeFileSync(join(root, "Interface", "AddOns", "Hashed", "Hashed.toc"), "## Interface: 110005\nHashed.lua\n");
    writeFileSync(join(root, "Interface", "AddOns", "Hashed", "Hashed.lua"), "local a = 1\n");
    const install: WowInstallation = { ...installation, id: "inst-fingerprints", location: root };
    const curse = new RecordingProvider("Curse", "curseforge");
    const other = new RecordingProvider("WowUpHub");
    const registry = new ProviderRegistry();
    registry.register(curse);
    registry.register(other);
    const store = createStateStore(join(ROOT, "data-fingerprints"));
    store.setInstallations([install]);
    const { service } = stackOf(store, registry, "dl-fingerprints");

    await service.scanInstallation(install);
    curse.configured = false;
    await service.scanInstallation(install);
    // Without its key CurseForge can't scan, so nothing is hashed for it.
    expect(other.seen).toEqual([["curseforge"], []]);
  });
});

describe("the releases on disk decide which records own a folder (#500)", () => {
  /**
   * Fingerprints by WowUp's kind. Each folder holds another addon's release
   * than its record's (`onDisk`: folder -> addon); the provider reports the
   * records' addons it is given too, their releases with other files.
   */
  class ReleasesProvider extends AddonProvider {
    override readonly scanFingerprint = "wowup";
    constructor(private onDisk: Record<string, string>) {
      super();
      this.name = "WowUpHub";
      this.enabled = true;
    }

    override async scan(_i: WowInstallation, folders: AddonFolder[], records: readonly ScanRecord[] = []): Promise<Map<string, ScanMatch>> {
      const release = (id: string, folder: string, fingerprint: string) => ({
        externalId: `${id}-rel`, channelType: 0, version: "1.0", folders: [folder], folderFingerprints: { [folder]: fingerprint },
        gameVersion: "", downloadUrl: "", releaseDate: "",
      });
      const match = (id: string, file: ReturnType<typeof release>, installed: boolean): ScanMatch => ({
        addon: { name: id, author: "", externalId: id, externalUrl: "", providerName: this.name, files: [file] },
        latestFile: file,
        ...(installed ? { installedFile: file } : {}),
      });
      return new Map(folders.flatMap((folder): [string, ScanMatch][] => {
        const id = this.onDisk[folder.name];
        if (!id) {
          return [];
        }
        const candidates = records.filter((r) => r.folders.includes(folder.name) && r.externalId !== id)
          .map((r) => match(r.externalId, release(r.externalId, folder.name, "other files"), false));
        return [[folder.name, { ...match(id, release(id, folder.name, folder.scanResults!.wowup!.fingerprint), true), candidates }]];
      }));
    }
  }

  test("a scan moves a record to the addon on disk and deletes one whose folders another record owns, dropping their kept copies", async () => {
    const root = join(ROOT, "_retail_moves");
    rmSync(root, { recursive: true, force: true });
    const install: WowInstallation = { ...installation, id: "inst-moves", location: root };
    for (const name of ["Replaced", "Taken"]) {
      mkdirSync(join(root, "Interface", "AddOns", name), { recursive: true });
      writeFileSync(join(root, "Interface", "AddOns", name, `${name}.toc`), `## Interface: 110005\n## Version: 1.0\n${name}.lua\n`);
      writeFileSync(join(root, "Interface", "AddOns", name, `${name}.lua`), `-- ${name}\n`);
    }
    const registry = new ProviderRegistry();
    registry.register(new ReleasesProvider({ Replaced: "B", Taken: "D" }));
    const store = createStateStore(join(ROOT, "data-moves"));
    store.setInstallations([install]);
    const base = { installationId: install.id, channelType: 0, isIgnored: false, isLoadOnDemand: false, providerName: "WowUpHub" };
    store.addons.createMany([
      { ...base, id: "moves", name: "A", externalId: "A", installedFolderList: ["Replaced"], installedFolders: "Replaced", rollbackVersion: "0.9" },
      { ...base, id: "goes", name: "C", externalId: "C", installedFolderList: ["Taken"], installedFolders: "Taken", rollbackVersion: "0.9" },
      { ...base, id: "owner", name: "D", externalId: "D", installedFolderList: ["Taken"], installedFolders: "Taken" },
    ]);
    for (const id of ["moves", "goes"]) {
      mkdirSync(join(rollbackDir(install, id), "Kept"), { recursive: true });
      writeFileSync(join(rollbackDir(install, id), "meta.json"), JSON.stringify({ version: "0.9", releaseId: null, folders: ["Kept"], savedAt: 0 }));
    }
    const { service } = stackOf(store, registry, "dl-moves");

    await service.scanInstallation(install);

    const records = service.addonsFor(install.id);
    expect(records.map((r) => [r.id, r.externalId, r.installedExternalReleaseId, r.rollbackVersion])).toEqual([
      ["moves", "B", "B-rel", undefined],
      ["owner", "D", "D-rel", undefined],
    ]);
    expect(await readPrevious(install, "moves")).toBeNull();
    expect(await readPrevious(install, "goes")).toBeNull();
  });
});
