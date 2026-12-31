/**
 * What an update check says while and after it runs (#398): a log line per
 * source call and per installation, every attempt of a retried request,
 * the addons.checkProgress events the UI's progress line follows, and the
 * sources that failed with their reason in the check's answer. A real
 * AddonService and AddonUpdates; fake sources whose calls go through
 * NetworkClient to a local server (no network).
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addonService } from "./helpers/addon-service";
import { AddonUpdates } from "../src/wow/addons/AddonUpdates";
import type { AddonRecord } from "../src/wow/addons/AddonRecords";
import { AddonProvider } from "../src/wow/providers/addon-provider";
import { ProviderRegistry } from "../src/wow/providers/provider-registry";
import { createStateStore } from "../src/wow/storage/StateStore";
import { DownloadService } from "../src/wow/downloads/DownloadService";
import { NetworkClient } from "../src/wow/net/network";
import type { EventMap } from "../src/api/contracts";
import type { WowAddon, WowInstallation } from "../src/wow/models";
import { WowClientType, type AddonProviderType } from "../src/wow/types";

const roots: string[] = [];
let server: ReturnType<typeof Bun.serve>;
/** What the local server answers, by path: a status, or "hang". */
const answers = new Map<string, Array<number | "hang">>();

beforeEach(() => {
  answers.clear();
  server = Bun.serve({
    port: 0,
    fetch(req) {
      const queue = answers.get(new URL(req.url).pathname) ?? [];
      const next = queue.length > 1 ? queue.shift()! : (queue[0] ?? 200);
      if (next === "hang") return new Promise<Response>(() => {});
      return next === 200 ? Response.json([]) : new Response("no", { status: next });
    },
  });
});

afterEach(() => {
  server.stop(true);
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/**
 * A source whose call is one request to /<name> per addon, answering no
 * updates. `perAddon`: like GitHub, it leaves an addon it failed on
 * unanswered instead of failing the call.
 */
class NetSource extends AddonProvider {
  enabled = true;
  readonly network = new NetworkClient();
  constructor(
    readonly name: AddonProviderType,
    readonly perAddon = false,
  ) {
    super();
  }
  override async getAll(_i: WowInstallation, ids: string[]) {
    for (const _id of this.perAddon ? ids : [ids[0]]) {
      try {
        await this.network.getJson(`http://localhost:${server.port}/${this.name}`, { timeoutMs: 100, ...(this.perAddon && { retries: 0 }) });
      } catch (error) {
        if (!this.perAddon) throw error;
      }
    }
    return { searchResults: [], gone: [] };
  }
  override isValidAddonId(): boolean {
    return true;
  }
}

function installation(root: string, id: string, displayName: string): WowInstallation {
  const location = join(root, id, "_classic_era_");
  mkdirSync(join(location, "Interface", "AddOns"), { recursive: true });
  return {
    id,
    clientType: WowClientType.Classic,
    location,
    label: "_classic_era_",
    displayName,
    selected: false,
    defaultAddonChannelType: 0,
    source: "detected",
  };
}

function record(installationId: string, providerName: AddonProviderType, n: number): AddonRecord {
  return {
    id: `${installationId}-${providerName}-${n}`,
    name: `${providerName} ${n}`,
    installationId,
    providerName,
    externalId: String(n),
    installedVersion: "1.0",
  } as WowAddon;
}

/** "Checked Era" with two WowUp Hub addons and one GitHub addon; times from a clock that moves 1 s per read. */
function stack(options: { perAddonGitHub?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), "wowdeck-check-progress-"));
  roots.push(root);
  const store = createStateStore(join(root, "data"));
  const era = installation(root, "era", "Checked Era");
  store.setInstallations([era]);
  store.addons.create(record("era", "WowUpHub", 1));
  store.addons.create(record("era", "WowUpHub", 2));
  store.addons.create(record("era", "GitHub", 3));
  const registry = new ProviderRegistry();
  registry.register(new NetSource("WowUpHub"));
  registry.register(new NetSource("GitHub", options.perAddonGitHub));
  const service = addonService(store, registry, new DownloadService(new NetworkClient(), join(root, "dl")), {
    addonsChanged: () => {},
    operationResult: () => {},
  });
  // The folder scan isn't what this is about, and would drop records whose folders aren't there.
  service.scanInstallation = async () => [];
  const progress: EventMap["addons.checkProgress"][] = [];
  let tick = 0;
  const updates = new AddonUpdates(service, registry, store, { checkProgress: (p) => progress.push(p) }, () => 1000 * tick++);
  updates.companion.regenerate = async () => {};
  return { updates, era, progress };
}

let logs: string[];
let spy: ReturnType<typeof spyOn>;
beforeEach(() => {
  logs = [];
  spy = spyOn(console, "error").mockImplementation((...args: unknown[]) => void logs.push(args.join(" ")));
});
afterEach(() => spy.mockRestore());

/** This file's own [check] lines, durations as "_ s": an engine an earlier test file left may still log one of its own. */
const checkLines = () => logs.filter((l) => l.startsWith("[check]") && l.includes("Checked Era")).map((l) => l.replace(/\d+\.\d s/g, "_ s"));

describe("the check's log (#398)", () => {
  test("one line per source call and one per installation", async () => {
    const { updates, era } = stack();
    await updates.refresh(era);
    expect(checkLines()).toEqual([
      "[check] Checked Era: WowUp Hub, 2 addons, 1 request, 1 attempt, _ s, ok",
      "[check] Checked Era: GitHub, 1 addon, 1 request, 1 attempt, _ s, ok",
      "[check] Checked Era: checked 3 addons in _ s, 0 failed",
    ]);
  });

  test("a retried request shows every attempt", async () => {
    answers.set("/GitHub", [429, 200]);
    const { updates, era } = stack();
    await updates.refresh(era);
    expect(checkLines()).toEqual([
      "[check] Checked Era: WowUp Hub, 2 addons, 1 request, 1 attempt, _ s, ok",
      "[check] Checked Era: GitHub request, attempt 1 of 3, _ s, HTTP 429, retrying",
      "[check] Checked Era: GitHub request, attempt 2 of 3, _ s, ok",
      "[check] Checked Era: GitHub, 1 addon, 1 request, 2 attempts, _ s, ok",
      "[check] Checked Era: checked 3 addons in _ s, 0 failed",
    ]);
  });

  test("a source that times out says so, and the answer names it with the reason", async () => {
    answers.set("/WowUpHub", ["hang"]);
    const { updates, era } = stack();
    const answer = await updates.refresh(era);
    expect(checkLines()).toEqual([
      "[check] Checked Era: WowUp Hub request, attempt 1 of 3, _ s, timeout, retrying",
      "[check] Checked Era: WowUp Hub request, attempt 2 of 3, _ s, timeout, retrying",
      "[check] Checked Era: WowUp Hub request, attempt 3 of 3, _ s, timeout",
      "[check] Checked Era: WowUp Hub, 2 addons, 1 request, 3 attempts, _ s, timeout",
      "[check] Checked Era: GitHub, 1 addon, 1 request, 1 attempt, _ s, ok",
      "[check] Checked Era: checked 3 addons in _ s, 2 failed",
    ]);
    expect(answer.failed).toBe(2);
    expect(answer.failures).toEqual([{ installationId: "era", providerId: "WowUpHub", addons: 2, reason: "timeout" }]);
  });

  test("a source that keeps each addon's failure to itself still reports it (GitHub)", async () => {
    answers.set("/GitHub", ["hang"]);
    const { updates, era } = stack({ perAddonGitHub: true });
    const answer = await updates.refresh(era);
    expect(checkLines()).toContain("[check] Checked Era: GitHub, 1 addon, 1 request, 1 attempt, _ s, timeout, partial answer");
    expect(answer.failures).toEqual([{ installationId: "era", providerId: "GitHub", addons: 1, reason: "timeout" }]);
    expect(answer.failed).toBe(1);
  });

  test("a rate-limited source is named in the update summary's answer", async () => {
    answers.set("/GitHub", [429]);
    const { updates } = stack();
    const { failures } = await updates.updateSummary(true, true);
    expect(failures).toEqual([{ installationId: "era", providerId: "GitHub", addons: 1, reason: "rate_limited" }]);
  });

  test("no line carries a URL", async () => {
    answers.set("/GitHub", [500, 404]);
    const { updates, era } = stack();
    await updates.refresh(era);
    expect(checkLines().length).toBeGreaterThan(0);
    expect(checkLines().filter((l) => l.includes("http"))).toEqual([]);
  });
});

describe("addons.checkProgress (#398)", () => {
  test("the installation, then each source as its call starts and ends, with the pass's running time", async () => {
    const { updates, era, progress } = stack();
    await updates.refresh(era);
    // The clock reads 0 at the pass's start and moves 1 s per read.
    expect(progress).toEqual([
      { installationId: "era", displayName: "Checked Era", providerId: null, elapsedMs: 1000 },
      { installationId: "era", displayName: "Checked Era", providerId: "WowUpHub", elapsedMs: 2000 },
      { installationId: "era", displayName: "Checked Era", providerId: null, elapsedMs: 3000 },
      { installationId: "era", displayName: "Checked Era", providerId: "GitHub", elapsedMs: 4000 },
      { installationId: "era", displayName: "Checked Era", providerId: null, elapsedMs: 5000 },
    ]);
  });
});
