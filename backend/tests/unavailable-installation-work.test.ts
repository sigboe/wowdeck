/**
 * Unavailable installation (GLOSSARY, #376): while an installation's folder
 * can't be reached, such as on an SD card that's out, WoWDeck pauses all of
 * its addon work. Changes are refused with InstallationUnavailableError,
 * background work skips it, and nothing about it is dropped or changed;
 * when the folder returns, the work resumes. Seen through the addon-service
 * boundary with two real temporary installations, A on the "card", and a
 * fake provider.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { zipSync } from "fflate";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { AddonService } from "../src/wow/addons/AddonService";
import { addonService } from "./helpers/addon-service";
import { AddonUpdates } from "../src/wow/addons/AddonUpdates";
import { FaultInjectingFs } from "../src/wow/fs/StageFs";
import { createStateStore } from "../src/wow/storage/StateStore";
import { AddonProvider } from "../src/wow/providers/addon-provider";
import { ProviderRegistry } from "../src/wow/providers/provider-registry";
import { NetworkClient } from "../src/wow/net/network";
import { DownloadService } from "../src/wow/downloads/DownloadService";
import type { AddonSearchResult, WowInstallation } from "../src/wow/models";
import { WowClientType, type AddonProviderType } from "../src/wow/types";
import { InstallationUnavailableError } from "../src/wow/errors";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

const FOLDERS = ["Suite", "SuiteLib"];

/** One addon (id 700) whose current release a test changes. */
class OneAddonProvider extends AddonProvider {
  name: AddonProviderType = "WowUpHub";
  enabled = true;
  release = { version: "1.0", releaseId: "r1" };

  override async getById(id: string): Promise<AddonSearchResult | undefined> {
    return id === "700" ? this.result() : undefined;
  }

  override async getAll(_i: WowInstallation, ids: string[]) {
    return { searchResults: ids.includes("700") ? [this.result()] : [], errors: [] };
  }

  override isValidAddonId(id: string): boolean {
    return /^\d+$/.test(id);
  }

  private result(): AddonSearchResult {
    const { version, releaseId } = this.release;
    return {
      author: "Dev",
      externalId: "700",
      externalUrl: "https://fake/700",
      name: "Suite",
      providerName: this.name,
      downloadCount: 1,
      files: [
        {
          channelType: 0,
          folders: FOLDERS,
          gameVersion: "11.0.2",
          downloadUrl: `https://fake/dl/700.zip?v=${version}`,
          version,
          releaseDate: "2026-06-01T00:00:00.000Z",
          externalId: releaseId,
        },
      ],
    };
  }
}

function zipOf(version: string): Uint8Array {
  const files: Record<string, Uint8Array> = {};
  for (const folder of FOLDERS) {
    files[`${folder}/${folder}.toc`] = new TextEncoder().encode(`## Title: ${folder}\n## Version: ${version}\n## Interface: 110005\n`);
    files[`${folder}/core.lua`] = new TextEncoder().encode(`-- ${folder} ${version}\n`);
  }
  return zipSync(files);
}

function installationAt(root: string, name: string): WowInstallation {
  const location = join(root, name, "_retail_");
  mkdirSync(join(location, "Interface", "AddOns"), { recursive: true });
  return {
    id: `inst-${name}`,
    clientType: WowClientType.Retail,
    location,
    label: "_retail_",
    displayName: name,
    selected: false,
    defaultAddonChannelType: 0,
    source: "detected",
    version: "11.0.2",
  };
}

/** Every file and folder under `dir` with its contents ("<dir>" for a folder). */
function tree(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (at: string) => {
    for (const name of readdirSync(at).sort()) {
      const path = join(at, name);
      if (lstatSync(path).isDirectory()) {
        out[relative(dir, path)] = "<dir>";
        walk(path);
      } else {
        out[relative(dir, path)] = readFileSync(path, "utf-8");
      }
    }
  };
  walk(dir);
  return out;
}

/**
 * A and B with Suite 1.0 installed in each, then 2.0 published and
 * checked, Roll back on: both have an update waiting.
 */
async function fixture(name: string) {
  const root = mkdtempSync(join(tmpdir(), `wowdeck-unavailable-${name}-`));
  roots.push(root);
  const a = installationAt(root, "A");
  const b = installationAt(root, "B");
  const provider = new OneAddonProvider();
  const network = {
    downloadToFile: async (_url: string, dest: string) => {
      const bytes = zipOf(provider.release.version);
      writeFileSync(dest, Buffer.from(bytes));
      return bytes.length;
    },
  } as unknown as NetworkClient;
  const fs = new FaultInjectingFs();
  const registry = new ProviderRegistry();
  registry.register(provider);
  const store = createStateStore(join(root, "data"), fs);
  const service = addonService(store, registry, new DownloadService(network, join(root, "dl")), {
    addonsChanged: () => {},
    operationResult: () => {},
  });
  store.setInstallations([a, b]);
  store.updateSettings({ keepPreviousVersions: true });
  const updates = new AddonUpdates(service, registry, store);
  const install = (installation: WowInstallation) =>
    service.install({ intent: "install", providerId: "WowUpHub", externalId: "700", installation });
  const { addon: inA } = await install(a);
  const { addon: inB } = await install(b);
  provider.release = { version: "2.0", releaseId: "r2" };
  await updates.refresh(a);
  await updates.refresh(b);
  const away = `${a.location}.out`;
  return {
    store,
    service,
    updates,
    fs,
    provider,
    a,
    b,
    idA: inA.id,
    idB: inB.id,
    install,
    /** Take A's "card" out: its version folder can't be reached. */
    takeOut: () => renameSync(a.location, away),
    /** Put it back. */
    putBack: () => renameSync(away, a.location),
    /** A's state no refused call or skipped job may change: its files, records and markers. */
    snapshot: () => ({
      files: tree(away),
      records: store.addons.forInstallation(a.id),
      markers: store.addons.markers(),
    }),
  };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;

/**
 * Every mutating addon entry point, called on A. Keyed by the AddonService
 * method it calls, so the completeness test finds one in neither this
 * table nor ALLOWED.
 */
function mutatingEntryPoints(f: Fixture): Record<string, () => Promise<unknown>> {
  const id = f.idA;
  return {
    listAddons: () => f.service.listAddons(f.a),
    scanInstallation: () => f.service.scanInstallation(f.a),
    refreshMetadata: () => f.service.refreshMetadata(f.a),
    install: () => f.install(f.a),
    updateAddon: () => f.service.updateAddon(id),
    reinstall: () => f.service.reinstall(id),
    setChannel: () => f.service.setChannel(id, 1),
    changeSource: () => f.service.changeSource(id, "WowUpHub", "701"),
    rollback: () => f.service.rollback(id),
    removeAddon: () => f.service.removeAddon(id),
    removeUnmanagedFolder: () => f.service.removeUnmanagedFolder(f.a, "Loose"),
    removeEach: () => f.service.removeEach(f.a, () => true, () => {}),
    adopt: () => f.service.adopt(f.a, "Loose", "WowUpHub", "700"),
    setIgnored: () => f.service.setIgnored(id, true),
    setAutoUpdatePaused: () => f.service.setAutoUpdatePaused(id, true),
    importAddonList: async () => f.service.importAddonList((await f.service.portability.export(f.b)).payload, f.a),
  };
}

/** The entry points left alone for an unavailable installation, and why. */
const ALLOWED: Record<string, string> = {
  addonList: "answers the stored records (its own test)",
  clearRollback: "skips the installation (its own test)",
  updateIfStill: "a refusal is a failed result; Update all skips the installation first (its own test)",
  removeInstallation: "removing an unavailable installation touches only records (its own test)",
  retryRecovery: "refuses with a result while the game folder is out (TransactionRecovery)",
  verifyRecovery: "refuses with a result while the game folder is out (TransactionRecovery)",
  recoveryStatuses: "reads the recovery status (its own test)",
  addonsFor: "reads records",
  addonFolders: "reads folders",
  addonsPathFor: "a path",
  inspectArchive: "reads an archive outside the installation",
  sourceRequestForAddon: "reads folders",
  sourceRequestForFolder: "reads folders",
  lookup: "asks a provider",
  canChangeChannel: "reads a record",
  canReinstall: "reads a record",
  rollbackStatus: "sizes the Roll back cache",
};

describe("the guard in an unavailable installation", () => {
  test("refuses every mutating addon entry point, changing nothing", async () => {
    const f = await fixture("refusals");
    f.takeOut();
    const before = f.snapshot();

    for (const [what, call] of Object.entries(mutatingEntryPoints(f))) {
      await expect(call(), what).rejects.toThrow(InstallationUnavailableError);
    }
    expect(f.store.installations.map((i) => i.id)).toEqual([f.a.id, f.b.id]);
    expect(f.snapshot()).toEqual(before);
  });

  test("the refusal names the card under /run/media, and the folder anywhere else", async () => {
    const f = await fixture("wording");
    f.takeOut();
    // One sentence with no final period: it is a toast's body (docs/ui/feedback.md C03).
    await expect(f.service.updateAddon(f.idA)).rejects.toThrow(new RegExp(`^Can't reach the folder of A at ${f.a.location}$`));
    const card = { id: "x", displayName: "Retail", location: "/run/media/deck/SD/World of Warcraft/_retail_" };
    expect(new InstallationUnavailableError(card, "notInserted").message).toBe("Insert the card that holds Retail first");
  });

  test("every addon entry point is either refused above or allowed for a stated reason", async () => {
    const f = await fixture("entry-points");
    const methods = Object.getOwnPropertyNames(AddonService.prototype).filter((name) => name !== "constructor");
    const classified = new Set([...Object.keys(mutatingEntryPoints(f)), ...Object.keys(ALLOWED)]);

    expect(methods.filter((name) => !classified.has(name))).toEqual([]);
  });
});

describe("what stays allowed", () => {
  test("the addon list answers the stored records, unverified, without touching anything", async () => {
    const f = await fixture("list");
    f.takeOut();
    const before = f.snapshot();

    const { addons, unverified } = await f.service.addonList(f.a);

    expect(unverified).toBe(true);
    expect(addons).toEqual([expect.objectContaining({ id: f.idA, name: "Suite", version: "1.0", availableVersion: "2.0" })]);
    expect(f.snapshot()).toEqual(before);
  });

  test("removing it succeeds and drops only its records, the folder untouched", async () => {
    const f = await fixture("remove");
    f.takeOut();
    const files = f.snapshot().files;

    await f.service.installations.remove(f.a.id);

    expect(f.store.installations.map((i) => i.id)).toEqual([f.b.id]);
    expect(f.store.addons.forInstallation(f.a.id)).toEqual([]);
    expect(f.store.addons.forInstallation(f.b.id)).toHaveLength(1);
    expect(f.snapshot().files).toEqual(files);
  });

  test("once the folder is back, its work resumes", async () => {
    const f = await fixture("resume");
    f.takeOut();
    await expect(f.service.updateAddon(f.idA)).rejects.toThrow(InstallationUnavailableError);
    f.putBack();

    expect((await f.service.updateAddon(f.idA)).operation.status).toBe("updated");
    expect(readFileSync(join(f.a.location, "Interface", "AddOns", "Suite", "core.lua"), "utf-8")).toBe("-- Suite 2.0\n");
  });
});

/** What the engine logs while `fn` runs. */
async function logged(fn: () => Promise<unknown>): Promise<string[]> {
  const lines: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => lines.push(args.map(String).join(" "));
  try {
    await fn();
  } finally {
    console.error = original;
  }
  return lines;
}

describe("background work skips an unavailable installation", () => {
  test("update checks leave it as it was, check the other one, and log it once, not per check", async () => {
    const f = await fixture("check");
    f.takeOut();
    const before = f.snapshot();
    f.provider.release = { version: "3.0", releaseId: "r3" };

    const lines = await logged(async () => {
      await f.updates.checkAll({ autoUpdate: false });
      await f.updates.checkAll({ autoUpdate: false, manual: true });
      await f.updates.checkAll({ autoUpdate: false });
    });

    expect(f.snapshot()).toEqual(before);
    expect(f.store.addons.forInstallation(f.b.id)[0]?.latestVersion).toBe("3.0");
    expect(lines.filter((l) => l.includes("inst-A"))).toEqual([
      "[installations] A (inst-A) is unavailable (unavailable): its addon work is paused",
    ]);
    // Skipped, not failed: no check line for A (B's are its own, #398).
    expect(lines.filter((l) => l.startsWith("[check] A:") || l.includes("update check failed"))).toEqual([]);

    f.putBack();
    const back = await logged(() => f.updates.checkAll({ autoUpdate: false }));
    expect(back).toContain("[installations] A (inst-A) can be reached again: its addon work resumes");
    expect(f.store.addons.forInstallation(f.a.id)[0]?.latestVersion).toBe("3.0");
  });

  test("My Addons' refresh of it is refused", async () => {
    const f = await fixture("refresh");
    f.takeOut();
    const before = f.snapshot();
    await expect(f.updates.refresh(f.a)).rejects.toThrow(InstallationUnavailableError);
    expect(f.snapshot()).toEqual(before);
  });

  test("automatic updates update the other installation and neither touch nor fail its addons", async () => {
    const f = await fixture("auto");
    f.store.updateSettings({ autoUpdate: true });
    f.takeOut();
    const before = f.snapshot();

    const result = await f.updates.autoUpdate(async () => "not_running");

    expect(result).toMatchObject({ updated: ["Suite"], failed: [] });
    expect(f.snapshot()).toEqual(before);
    expect(readFileSync(join(f.b.location, "Interface", "AddOns", "Suite", "core.lua"), "utf-8")).toBe("-- Suite 2.0\n");
  });

  test("Update all installations skips it instead of failing its addons", async () => {
    const f = await fixture("update-all");
    f.takeOut();
    const before = f.snapshot();

    const operations = await f.updates.updateAllInstallations();

    expect(operations).toEqual([expect.objectContaining({ addonId: f.idB, status: "updated" })]);
    expect(f.snapshot()).toEqual(before);
  });

  test("Update all in it alone is refused", async () => {
    const f = await fixture("update-all-one");
    f.takeOut();
    const before = f.snapshot();
    await expect(f.updates.updateAll(f.a)).rejects.toThrow(InstallationUnavailableError);
    expect(f.snapshot()).toEqual(before);
  });

  test("the update summary leaves it out", async () => {
    const f = await fixture("summary");
    f.takeOut();
    expect((await f.updates.updateSummary()).installations).toEqual([{ installationId: f.b.id, displayName: "B", updates: 1 }]);
  });

  test("clearing the Roll back cache keeps its Roll back labels", async () => {
    const f = await fixture("clear");
    await f.service.updateAddon(f.idA);
    await f.service.updateAddon(f.idB);
    expect(f.store.addons.forInstallation(f.a.id)[0]?.rollbackVersion).toBe("1.0");
    f.takeOut();
    const before = f.snapshot();

    await f.service.clearRollback();

    expect(f.snapshot()).toEqual(before);
    expect(f.store.addons.forInstallation(f.b.id)[0]?.rollbackVersion).toBeUndefined();
  });

  test("companion sync skips it without recreating its folder", async () => {
    const f = await fixture("companion");
    f.takeOut();
    const lines = await logged(() => f.updates.companion.regenerate());
    expect(existsSync(f.a.location)).toBe(false);
    expect(lines.filter((l) => l.includes("[companion]"))).toEqual([]);
  });
});

describe("unavailable takes precedence over recovery required", () => {
  /** A's update to 2.0 stops with its undo failing: A is recovery required, its marker stored. */
  async function recoveryRequiredInA(f: Fixture) {
    f.fs.failAt("state.write").failAt("folder.restore");
    const { operation } = await f.service.updateAddon(f.idA);
    f.fs.clear();
    expect(operation).toMatchObject({ status: "failed", recoveryRequired: true });
    expect(f.store.addons.markers()).toHaveLength(1);
  }

  test("while the folder is out: no recovery prompt, the refusal is unavailable, the marker kept", async () => {
    const f = await fixture("precedence");
    await recoveryRequiredInA(f);
    f.takeOut();
    const before = f.snapshot();

    expect(await f.service.recoveryStatuses()).toEqual([
      { installationId: f.a.id, status: "ready" },
      { installationId: f.b.id, status: "ready" },
    ]);
    await expect(f.service.updateAddon(f.idA)).rejects.toThrow(InstallationUnavailableError);
    expect(f.snapshot()).toEqual(before);

    // Back: recovery is what it was.
    f.putBack();
    expect(await f.service.recoveryStatuses()).toEqual([
      { installationId: f.a.id, status: "recoveryRequired" },
      { installationId: f.b.id, status: "ready" },
    ]);
    await expect(f.service.updateAddon(f.idA)).rejects.toThrow("needs recovery first");
  });

  test("removing it by hand drops its entry and records and keeps its recovery information", async () => {
    const f = await fixture("precedence-remove");
    await recoveryRequiredInA(f);
    f.takeOut();
    const { files, markers } = f.snapshot();

    await f.service.installations.remove(f.a.id);

    expect(f.store.installations.map((i) => i.id)).toEqual([f.b.id]);
    expect(f.store.addons.forInstallation(f.a.id)).toEqual([]);
    expect(f.snapshot()).toMatchObject({ files, markers });
  });
});
