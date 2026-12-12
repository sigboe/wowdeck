import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addonService } from "./helpers/addon-service";
import { AddonUpdates, type AddonUpdatesEvents } from "../src/wow/addons/AddonUpdates";
import { AddonProvider, type ScanMatch } from "../src/wow/providers/addon-provider";
import { ProviderRegistry } from "../src/wow/providers/provider-registry";
import { createStateStore } from "../src/wow/storage/StateStore";
import { DownloadService } from "../src/wow/downloads/DownloadService";
import { NetworkClient } from "../src/wow/net/network";
import { UpdateToastGate } from "../src/wow/notifications/UpdateToastGate";
import type { WowInstallation } from "../src/wow/models";
import { WowClientType, type AddonProviderType } from "../src/wow/types";

// RF-11: what each "check every installation" entry point does, in order.

/** Where the installations' folders are: there, so each one is available (GLOSSARY: Unavailable installation). */
const PRESENT = mkdtempSync(join(tmpdir(), "addon-updates-wow-"));

function installation(id: string, location = join(PRESENT, id)): WowInstallation {
  mkdirSync(location, { recursive: true });
  return {
    id,
    clientType: WowClientType.Retail,
    location,
    label: "_retail_",
    displayName: id,
    selected: false,
    defaultAddonChannelType: 0,
    source: "detected",
  };
}

/** A real service over two installations whose steps only record themselves. */
function recordingStack(events: AddonUpdatesEvents = {}) {
  const dir = mkdtempSync(join(tmpdir(), "addon-updates-"));
  const store = createStateStore(dir);
  store.setInstallations([installation("A"), installation("B")]);
  store.updateSettings({ autoUpdate: true, updateToastEnabled: true });
  const registry = new ProviderRegistry();
  const service = addonService(store, registry, new DownloadService(new NetworkClient(), join(dir, "dl")), {
    addonsChanged: () => {},
    operationResult: () => {},
  });
  const calls: string[] = [];
  service.scanInstallation = async (i) => (calls.push(`scan ${i.id}`), []);
  service.refreshMetadata = async (i) => (calls.push(`refresh ${i.id}`), { updated: 0, failed: 0, failures: [] });
  service.listAddons = async (i) => (calls.push(`list ${i.id}`), []);
  const updates = new AddonUpdates(service, registry, store, events);
  updates.autoUpdate = async () => (calls.push("autoUpdate"), null);
  updates.companion.regenerate = async (ids) => {
    calls.push(`regenerate ${ids?.join(",") ?? "all"}`);
  };
  return { store, service, updates, calls, dir };
}

/** Checking one installation: rescan, ask the providers, rewrite its companion data. */
const CHECK_A = ["scan A", "refresh A", "regenerate A"];
const CHECK_B = ["scan B", "refresh B", "regenerate B"];
const FULL_CHECK = [...CHECK_A, ...CHECK_B, "autoUpdate"];

// One flow for every entry point (owner decision 2026-10-20). Before RF-11
// discovery skipped auto-update, the Steam page check skipped the scan and
// the in-game data rewrite, and Update all skipped both too.
describe("checking every installation (RF-11)", () => {
  test("installation discovery runs the full check", async () => {
    const { updates, calls } = recordingStack();
    await updates.checkAll();
    expect(calls).toEqual(FULL_CHECK);
  });

  test("the daily check (toast) runs the full check", async () => {
    const { store, updates, calls } = recordingStack();
    await new UpdateToastGate(store, updates).checkNow();
    expect(calls).toEqual(FULL_CHECK);
  });

  test("the Steam page check runs the full check, then counts", async () => {
    const { updates, calls } = recordingStack();
    const summary = await updates.updateSummary(true);
    expect(calls).toEqual(FULL_CHECK);
    expect(summary).toEqual({
      installations: [
        { installationId: "A", displayName: "A", updates: 0 },
        { installationId: "B", displayName: "B", updates: 0 },
      ],
      failures: [],
    });
  });

  test("the Steam page count without a refresh checks nothing", async () => {
    const { updates, calls } = recordingStack();
    await updates.updateSummary(false);
    expect(calls).toEqual([]);
  });

  test("Update all installations: the check without auto-update, then one run updating every one", async () => {
    const { updates, calls } = recordingStack();
    updates.eligibleFor = (i) => (calls.push(`updates of ${i.id}`), []);
    await updates.updateAllInstallations();
    // Every installation is checked before the run starts, so its total is known up front (#253).
    expect(calls).toEqual([...CHECK_A, ...CHECK_B, "updates of A", "updates of B"]);
  });

  test("My Addons' refresh checks only that installation, then lists it", async () => {
    const { service, updates, calls } = recordingStack();
    service.refreshMetadata = async (i) => (calls.push(`refresh ${i.id}`), { updated: 3, failed: 1, failures: [] });
    const result = await updates.refresh(service.installations.require("B"));
    expect(calls).toEqual([...CHECK_B, "list B"]);
    expect(result).toEqual({ addons: [], updated: 3, failed: 1, failures: [] });
  });

  test("My Addons' Check for updates checks every installation, its own first, then auto-updates and lists it (#399)", async () => {
    const { service, updates, calls } = recordingStack();
    const result = await updates.refresh(service.installations.require("B"), true);
    expect(calls).toEqual([...CHECK_B, ...CHECK_A, "autoUpdate", "list B"]);
    expect(result).toEqual({ addons: [], updated: 0, failed: 0, failures: [] });
  });

  test("My Addons' Check for updates names the sources that failed in every installation it checked (#398)", async () => {
    const { service, updates } = recordingStack();
    const timedOut = { installationId: "A", providerId: "Curse", addons: 2, reason: "timeout" as const };
    service.refreshMetadata = async (i) =>
      i.id === "A" ? { updated: 0, failed: 2, failures: [timedOut] } : { updated: 1, failed: 0, failures: [] };
    const result = await updates.refresh(service.installations.require("B"), true);
    expect(result).toMatchObject({ updated: 1, failed: 0, failures: [timedOut] });
  });

  test("My Addons' refresh reports a failed check, after rewriting the companion data", async () => {
    const { service, updates, calls } = recordingStack();
    service.refreshMetadata = async () => {
      throw new Error("SD card removed");
    };
    await expect(updates.refresh(service.installations.require("A"))).rejects.toThrow("SD card removed");
    expect(calls).toEqual(["scan A", "regenerate A"]);
  });

  test("concurrent checks share one pass; each still asks for auto-update", async () => {
    const { updates, calls } = recordingStack();
    await Promise.all([updates.checkAll(), updates.checkAll()]);
    expect(calls).toEqual([...FULL_CHECK, "autoUpdate"]);
  });

  test("a failing installation does not stop the others", async () => {
    const { service, updates, calls } = recordingStack();
    const scan = service.scanInstallation;
    service.scanInstallation = async (i) => {
      if (i.id === "A") {
        throw new Error("SD card removed");
      }
      return scan(i);
    };
    await updates.checkAll();
    expect(calls).toEqual(["regenerate A", ...CHECK_B, "autoUpdate"]);
  });
});

/** A provider whose scan records each installation it is asked about, and can be held mid-scan. */
class ScanCountingProvider extends AddonProvider {
  name: AddonProviderType = "TukUI";
  enabled = true;
  scanned: string[] = [];
  #held: Promise<void> | null = null;
  #release: () => void = () => {};
  #entered: () => void = () => {};
  /** Settles once the first scan has started. */
  readonly scanning = new Promise<void>((resolve) => (this.#entered = resolve));

  hold(): void {
    this.#held = new Promise((resolve) => (this.#release = resolve));
  }

  release(): void {
    this.#held = null;
    this.#release();
  }

  override async scan(i: WowInstallation): Promise<Map<string, ScanMatch>> {
    this.scanned.push(i.id);
    this.#entered();
    await this.#held;
    return new Map();
  }

  override isConfigured(): boolean {
    return true;
  }
}

/** A real stack: two installations on disk, B left out of automatic checks. */
function scanningStack(events: AddonUpdatesEvents = {}) {
  const dir = mkdtempSync(join(tmpdir(), "addon-updates-pass-"));
  const at = (id: string) => {
    const location = join(dir, id);
    mkdirSync(join(location, "Interface", "AddOns"), { recursive: true });
    return installation(id, location);
  };
  const store = createStateStore(join(dir, "data"));
  store.setInstallations([at("A"), { ...at("B"), autoUpdateEnabled: false }]);
  const registry = new ProviderRegistry();
  const provider = new ScanCountingProvider();
  registry.register(provider);
  registry.attachStore(store);
  const service = addonService(store, registry, new DownloadService(new NetworkClient(), join(dir, "dl")), {
    addonsChanged: () => {},
    operationResult: () => {},
  });
  return { provider, service, updates: new AddonUpdates(service, registry, store, events) };
}

describe("one shared check pass", () => {
  // #399: every surface follows a pass, whichever one started it.
  test("a pass says when it starts and ends, around its checks", async () => {
    const stack = recordingStack({
      checking: ({ running, installationIds }) => stack.calls.push(`${running ? "checking" : "checked"} ${installationIds.join(",")}`),
    });
    await stack.updates.checkAll();
    expect(stack.calls).toEqual(["checking A,B", ...CHECK_A, ...CHECK_B, "checked A,B", "autoUpdate"]);
  });

  test("a pass whose installation fails still says it ended", async () => {
    const log: string[] = [];
    const { service, updates } = recordingStack({ checking: ({ running }) => log.push(running ? "start" : "end") });
    service.scanInstallation = async () => {
      throw new Error("SD card removed");
    };
    await expect(updates.refresh(service.installations.require("A"))).rejects.toThrow("SD card removed");
    expect(log).toEqual(["start", "end"]);
  });

  test("My Addons' refresh joining a check of every installation adds no pass of its own", async () => {
    const log: string[] = [];
    const { provider, service, updates } = scanningStack({
      checking: ({ running, installationIds }) => log.push(`${running ? "start" : "end"} ${installationIds.join(",")}`),
    });
    provider.hold();
    const all = updates.checkAll({ manual: true });
    await provider.scanning;
    const one = updates.refresh(service.installations.require("A"));
    provider.release();
    await Promise.all([all, one]);
    expect(log).toEqual(["start A,B", "end A,B"]);
  });

  test("a manual check started during an automatic one shares its scan and refresh pass", async () => {
    const { provider, updates } = scanningStack();
    provider.hold();
    const automatic = updates.checkAll();
    await provider.scanning;
    const manual = updates.checkAll({ manual: true });
    provider.release();
    await Promise.all([automatic, manual]);
    // A once, from the automatic pass; B (left out of automatic checks) once, for the manual one.
    expect(provider.scanned).toEqual(["A", "B"]);
  });

  test("My Addons' refresh during a check of every installation joins it", async () => {
    const { provider, service, updates } = scanningStack();
    provider.hold();
    const all = updates.checkAll({ manual: true });
    await provider.scanning;
    const one = updates.refresh(service.installations.require("A"));
    provider.release();
    await Promise.all([all, one]);
    expect(provider.scanned).toEqual(["A", "B"]);
  });
});

test("automatic checks skip quiet installations but manual refresh and Update all include them", async () => {
  const { store, service, updates, calls } = recordingStack();
  store.setInstallations([installation("A"), { ...installation("B"), autoUpdateEnabled: false }, { ...installation("C"), hidden: true }]);
  await updates.checkAll();
  expect(calls).toEqual([...CHECK_A, "autoUpdate"]);
  expect((await updates.updateSummary(false)).installations).toEqual([{ installationId: "A", displayName: "A", updates: 0 }]);
  calls.length = 0;
  await updates.refresh(service.installations.require("B"));
  expect(calls).toEqual([...CHECK_B, "list B"]);
  calls.length = 0;
  updates.eligibleFor = (i) => (calls.push(`updates of ${i.id}`), []);
  await updates.updateAllInstallations();
  expect(calls).toContain("scan B");
  expect(calls).toContain("scan C");
  expect(calls).toContain("updates of C");
});

test("installation preferences default on legacy state and survive hiding and reload", async () => {
  const { dir, service } = recordingStack();
  expect((await service.installations.listed())[0]).toMatchObject({ autoUpdateEnabled: true, hidden: false });
  await service.installations.update("A", { hidden: true });
  expect(service.installations.automatic().map(i => i.id)).toEqual(["B"]);
  const reloaded = createStateStore(dir);
  expect(reloaded.installations.find(i => i.id === "A")).toMatchObject({ hidden: true, autoUpdateEnabled: true });
  expect(await service.installations.update("A", { hidden: false })).toMatchObject({ autoUpdateEnabled: true, hidden: false });
  await service.installations.update("A", { autoUpdateEnabled: false });
  await service.installations.update("A", { hidden: true });
  expect((await service.installations.update("A", { hidden: false })).autoUpdateEnabled).toBe(false);
});


test("Steam background checks skip quiet installations; explicit Check again scans them", async () => {
  const { store, updates, calls } = recordingStack();
  store.setInstallations([installation("A"), { ...installation("B"), hidden: true }]);
  await updates.updateSummary(true);
  expect(calls).toEqual([...CHECK_A, "autoUpdate"]);
  calls.length = 0;
  await updates.updateSummary(true, true);
  expect(calls).toEqual(FULL_CHECK);
});

describe("a card back during another installation's check", () => {
  test("the check it missed runs once that pass ends", async () => {
    const { store, service, updates, calls } = recordingStack();
    const a = store.installations.find((i) => i.id === "A")!;
    rmSync(a.location, { recursive: true });
    // B's check waits until A's folder is back and A has asked to resume.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let reached!: () => void;
    const atB = new Promise<void>((resolve) => (reached = resolve));
    const scan = service.scanInstallation;
    service.scanInstallation = async (i) => {
      if (i.id === "B") {
        reached();
        await held;
      }
      return scan(i);
    };

    const pass = updates.checkAll({ autoUpdate: false });
    await atB;
    mkdirSync(a.location, { recursive: true });
    const resumed = updates.resume("A");
    release();
    await Promise.all([pass, resumed]);

    expect(calls.filter((c) => c === "scan A")).toHaveLength(1);
    expect(calls.indexOf("scan A")).toBeGreaterThan(calls.indexOf("regenerate B"));
  });
});
