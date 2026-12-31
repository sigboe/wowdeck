/**
 * The update check's requests to the sources (#397): each attempt gets the
 * check's deadline, however long the source asked to wait, and opens its own
 * connection, so a check right after a wake that changed the network never
 * waits on a socket from before. Outside a check, requests keep their own
 * timeout and reuse connections. A real AddonService and AddonUpdates; a
 * fake source whose call goes through NetworkClient to a local server that
 * counts connections (no network).
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addonService } from "./helpers/addon-service";
import { AddonService } from "../src/wow/addons/AddonService";
import { AddonUpdates } from "../src/wow/addons/AddonUpdates";
import type { AddonRecord } from "../src/wow/addons/AddonRecords";
import { AddonProvider } from "../src/wow/providers/addon-provider";
import { ProviderRegistry } from "../src/wow/providers/provider-registry";
import { createStateStore } from "../src/wow/storage/StateStore";
import { DownloadService } from "../src/wow/downloads/DownloadService";
import { NetworkClient } from "../src/wow/net/network";
import type { WowAddon, WowInstallation } from "../src/wow/models";
import { WowClientType } from "../src/wow/types";

/** The deadline the tests give a check request, instead of the engine's 12 s. */
const DEADLINE_MS = 200;

const roots: string[] = [];
let server: Server;
let url: string;
const sockets = new Set<Socket>();
/** Connections the server accepted, and requests it read. */
let connections = 0;
let requests = 0;
/** What each request gets, in turn ("hang": read and never answered); the last repeats. */
let answers: Array<"ok" | "hang">;

beforeEach(async () => {
  connections = 0;
  requests = 0;
  answers = ["ok"];
  server = createServer((socket) => {
    connections++;
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    let pending = "";
    socket.on("data", (data) => {
      pending += data.toString();
      for (let end = pending.indexOf("\r\n\r\n"); end !== -1; end = pending.indexOf("\r\n\r\n")) {
        pending = pending.slice(end + 4);
        requests++;
        const answer = answers.length > 1 ? answers.shift()! : answers[0];
        // Keep-alive: the client may hand this connection to a later request.
        if (answer === "ok") socket.write("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n[]");
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  url = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}/mods`;
});

afterEach(async () => {
  for (const socket of sockets) socket.destroy();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A source whose call is one request to the local server; `timeoutMs` is what it asks for (none: the client's default). */
class NetSource extends AddonProvider {
  readonly name = "WowUpHub";
  enabled = true;
  readonly network = new NetworkClient();
  constructor(readonly timeoutMs?: number) {
    super();
  }
  override async getAll() {
    await this.network.getJson(url, this.timeoutMs === undefined ? {} : { timeoutMs: this.timeoutMs });
    return { searchResults: [], gone: [] };
  }
  override isValidAddonId(): boolean {
    return true;
  }
}

/** "Checked Era" with one addon from `source`, the check requests' deadline shortened to DEADLINE_MS. */
function stack(source = new NetSource()) {
  const root = mkdtempSync(join(tmpdir(), "wowdeck-check-requests-"));
  roots.push(root);
  const location = join(root, "era", "_classic_era_");
  mkdirSync(join(location, "Interface", "AddOns"), { recursive: true });
  const era: WowInstallation = {
    id: "era",
    clientType: WowClientType.Classic,
    location,
    label: "_classic_era_",
    displayName: "Checked Era",
    selected: false,
    defaultAddonChannelType: 0,
    source: "detected",
  };
  const store = createStateStore(join(root, "data"));
  store.setInstallations([era]);
  store.addons.create({ id: "a1", name: "A", installationId: "era", providerName: "WowUpHub", externalId: "1", installedVersion: "1.0" } as WowAddon as AddonRecord);
  const registry = new ProviderRegistry();
  registry.register(source);
  const service = addonService(store, registry, new DownloadService(new NetworkClient(), join(root, "dl")), {
    addonsChanged: () => {},
    operationResult: () => {},
  });
  service.checkRequestTimeoutMs = DEADLINE_MS;
  service.scanInstallation = async () => [];
  const updates = new AddonUpdates(service, registry, store, {});
  updates.companion.regenerate = async () => {};
  return { updates, era, service };
}

let logs: string[];
let spy: ReturnType<typeof spyOn>;
beforeEach(() => {
  logs = [];
  spy = spyOn(console, "error").mockImplementation((...args: unknown[]) => void logs.push(args.join(" ")));
});
afterEach(() => spy.mockRestore());

/** This file's own check lines: an engine an earlier test file left may still log one of its own. */
const checkLines = () => logs.filter((l) => l.startsWith("[check]") && l.includes("Checked Era")).map((l) => l.replace(/\d+\.\d s/g, "_ s"));

describe("the check's requests (#397)", () => {
  test("a connection that never answers is given up at the deadline, and the retry's answer counts", async () => {
    answers = ["hang", "ok"];
    const { updates, era } = stack();
    const started = performance.now();
    const answer = await updates.refresh(era);
    // One deadline and the 0.5 s backoff, not the client's 30 s default.
    expect(performance.now() - started).toBeLessThan(DEADLINE_MS + 500 + 1000);
    expect(checkLines()).toEqual([
      "[check] Checked Era: WowUp Hub request, attempt 1 of 3, _ s, timeout, retrying",
      "[check] Checked Era: WowUp Hub request, attempt 2 of 3, _ s, ok",
      "[check] Checked Era: WowUp Hub, 1 addon, 1 request, 2 attempts, _ s, ok",
      "[check] Checked Era: checked 1 addon in _ s, 0 failed",
    ]);
    expect(answer.failures).toEqual([]);
  });

  test("every request opens its own connection, never one left idle by an earlier call", async () => {
    // An idle keep-alive connection, as a check or install before a sleep leaves.
    await new NetworkClient().getJson(url);
    expect(connections).toBe(1);
    const { updates, era } = stack();
    await updates.refresh(era);
    await updates.refresh(era);
    expect(requests).toBe(3);
    expect(connections).toBe(3);
  });

  test("the folder scan's source requests get the same deadline and their own connections", async () => {
    await new NetworkClient().getJson(url);
    // The scan's first attempt never gets an answer; its retry and the source's call do.
    answers = ["hang", "ok"];
    const source = new NetSource();
    source.scan = async () => {
      await source.network.getJson(url);
      return new Map();
    };
    const { updates, era, service } = stack(source);
    service.scanInstallation = AddonService.prototype.scanInstallation.bind(service);
    const started = performance.now();
    await updates.refresh(era);
    expect(performance.now() - started).toBeLessThan(DEADLINE_MS + 500 + 1000);
    expect(requests).toBe(4);
    expect(connections).toBe(4);
  });

  test("a source that never answers costs three deadlines and the backoff, even when it asks to wait longer", async () => {
    answers = ["hang"];
    const { updates, era } = stack(new NetSource(30_000));
    const started = performance.now();
    const answer = await updates.refresh(era);
    expect(performance.now() - started).toBeLessThan(3 * DEADLINE_MS + 500 + 1000 + 1000);
    expect(requests).toBe(3);
    expect(answer.failures).toEqual([{ installationId: "era", providerId: "WowUpHub", addons: 1, reason: "timeout" }]);
  });
});

describe("requests outside a check (#397)", () => {
  test("reuse an idle connection and keep the timeout they ask for", async () => {
    const client = new NetworkClient();
    await client.getJson(url);
    await client.getJson(url);
    expect(connections).toBe(1);
    answers = ["hang"];
    const started = performance.now();
    await expect(client.getJson(url, { timeoutMs: DEADLINE_MS * 3, retries: 0 })).rejects.toThrow("timed out after 600 ms");
    expect(performance.now() - started).toBeGreaterThanOrEqual(DEADLINE_MS * 3 - 50);
  });
});
