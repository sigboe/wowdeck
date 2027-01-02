/**
 * Reactions that live behind the modules, not in the RPC handlers: a
 * provider's enable and disable hooks run on every path that flips it, and a
 * settings write reaches its subscribers whoever made it.
 */

import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RpcEvent } from "../src/api/contracts";
import { configFromEnv, startEngine } from "../src/engine";
import { ProviderRegistry } from "../src/wow/providers/provider-registry";
import { createStateStore } from "../src/wow/storage/StateStore";
import { TradeSkillMasterAuth, TradeSkillMasterProvider } from "../src/wow/tsm/TradeSkillMasterAuth";
import { loadCassette, ReplayNetwork } from "./providers/cassette";

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const done of cleanup.splice(0).reverse()) await done();
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A TradeSkillMaster source against a local token endpoint that always answers with a session. */
async function tradeSkillMaster() {
  const tokens = await Bun.file(join(import.meta.dir, "fixtures/tsm/token.json")).json();
  tokens.access_token = `e30.${Buffer.from(JSON.stringify({ preferred_username: "fixture-player" })).toString("base64url")}.fixture`;
  const mock = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json(tokens) });
  cleanup.push(() => mock.stop(true));
  const dir = tempDir("tsm-hooks-");
  const base = `http://127.0.0.1:${mock.port}`;
  const registry = new ProviderRegistry();
  const timers: unknown[] = [];
  const auth = new TradeSkillMasterAuth(dir, registry, { authorize: base, token: base, revoke: base }, {
    setTimeout: () => timers.push(0),
    clearTimeout: () => {},
  });
  cleanup.push(() => auth.cancel());
  registry.register(new TradeSkillMasterProvider(auth));
  const store = createStateStore(dir);
  registry.attachStore(store);
  /** An account remembered from an earlier sign-in. */
  const rememberAccount = () => {
    writeFileSync(join(dir, "tsm-refresh-token"), "fixture-refresh");
    writeFileSync(join(dir, "tsm-account"), "fixture-player");
  };
  return { registry, auth, store, rememberAccount };
}

test("turning TradeSkillMaster on through the registry continues the remembered session", async () => {
  const { registry, auth, rememberAccount } = await tradeSkillMaster();
  rememberAccount();

  await registry.setEnabled("TradeSkillMaster", true);

  expect(auth.status()).toMatchObject({ state: "signedIn", account: "fixture-player" });
  expect(registry.usable("TradeSkillMaster")).toBeDefined();
});

test("turning TradeSkillMaster off through the registry pauses the session and keeps the account", async () => {
  const { registry, auth, rememberAccount } = await tradeSkillMaster();
  rememberAccount();
  await registry.setEnabled("TradeSkillMaster", true);

  await registry.setEnabled("TradeSkillMaster", false);

  expect(auth.status()).toEqual({ state: "off", account: "fixture-player" });
  expect(registry.get("TradeSkillMaster")!.enabled).toBe(false);
});

test("TradeSkillMaster without an account refuses to turn on, and the choice is not stored", async () => {
  const { registry, store } = await tradeSkillMaster();

  await expect(registry.setEnabled("TradeSkillMaster", true)).rejects.toThrow("Sign in to TradeSkillMaster first");

  expect(registry.get("TradeSkillMaster")!.enabled).toBe(false);
  expect(store.settings.enabledProviders ?? []).not.toContain("TradeSkillMaster");
});

test("a settings write refreshes provider defaults through its subscription, whoever wrote it", async () => {
  const root = tempDir("wowdeck-engine-");
  const homeDir = join(root, "home");
  mkdirSync(homeDir, { recursive: true });
  const base = configFromEnv({ HOME: homeDir, WOWDECK_DATA_DIR: join(root, "data") }, "9.9.9");
  const engine = await startEngine({ ...base, network: new ReplayNetwork(await loadCassette("wowup-hub")), now: () => Date.UTC(2026, 10, 1) });
  const curse = async () => (await engine.call("providers.list", {})).providers.find((p) => p.id === "Curse")!;
  expect(await curse()).toMatchObject({ enabled: false, configured: false });

  // Not settings.set: a write from inside the engine reaches the same subscriber.
  engine.deps.store.updateSettings({ curseApiKey: "fixture-key" });

  expect(await curse()).toMatchObject({ enabled: true, configured: true });
});

/**
 * The engine with two installations and an addon of several sources in each.
 * `changed()` gives the ids each addons.changed named, since the last call.
 */
async function engineWithAddons() {
  const root = tempDir("wowdeck-source-toggle-");
  const homeDir = join(root, "home");
  const dataDir = join(root, "data");
  mkdirSync(homeDir, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  const installation = (id: string, clientType: number, folder: string) => {
    const location = join(root, "World of Warcraft", folder);
    mkdirSync(join(location, "Interface", "AddOns"), { recursive: true });
    return { id, clientType, location, label: id, displayName: id, selected: id === "retail", defaultAddonChannelType: 0, source: "manual" };
  };
  const addon = (id: string, installationId: string, providerName: string) => ({
    id,
    name: id,
    installationId,
    providerName,
    externalId: id,
    channelType: 0,
    installedVersion: "1.0",
    latestVersion: "2.0",
    installedExternalReleaseId: "1",
    externalLatestReleaseId: "2",
    installedFolders: id,
    installedFolderList: [id],
    isIgnored: false,
  });
  writeFileSync(
    join(dataDir, "state.json"),
    JSON.stringify({
      installations: [installation("retail", 0, "_retail_"), installation("era", 4, "_classic_era_")],
      addons: [
        addon("wowi-retail", "retail", "WowInterface"),
        addon("wowi-era", "era", "WowInterface"),
        addon("github-retail", "retail", "GitHub"),
        addon("curse-era", "era", "Curse"),
        addon("tsm-retail", "retail", "TradeSkillMaster"),
      ],
      settings: { selectedInstallationId: "retail" },
    }),
  );
  const events: RpcEvent[] = [];
  const engine = await startEngine({
    ...configFromEnv({ HOME: homeDir, WOWDECK_DATA_DIR: dataDir }, "9.9.9"),
    network: new ReplayNetwork(await loadCassette("wowup-hub")),
    now: () => Date.UTC(2026, 10, 1),
    out: (line) => {
      const message = JSON.parse(line) as RpcEvent;
      if ("event" in message) events.push(message);
    },
  });
  const changed = () => events.splice(0).flatMap((e) => (e.event === "addons.changed" ? [e.params.addonIds] : []));
  const updates = async () => {
    const { installations } = await engine.call("addons.updateSummary", { refresh: false });
    return Object.fromEntries(installations.map((i) => [i.installationId, i.updates]));
  };
  changed();
  return { engine, events, changed, updates };
}

test("turning a source off and on names its addons in every installation, and starts no check (#551)", async () => {
  const { engine, events, changed, updates } = await engineWithAddons();
  const before = await updates();

  for (const enabled of [false, true]) {
    await engine.call("providers.setEnabled", { providerId: "WowInterface", enabled });
    expect(events.map((e) => e.event)).toEqual(["addons.changed"]);
    expect(changed()).toEqual([["wowi-retail", "wowi-era"]]);
    const off = enabled ? 0 : 1;
    expect(await updates()).toEqual({ retail: before.retail! - off, era: before.era! - off });
  }
});

test("a refused change, and a source without addons, name none (#551)", async () => {
  const { engine, changed } = await engineWithAddons();

  await expect(engine.call("providers.setEnabled", { providerId: "TradeSkillMaster", enabled: true })).rejects.toThrow("Sign in to TradeSkillMaster first");
  await expect(engine.call("providers.setEnabled", { providerId: "GitHub", enabled: false })).rejects.toThrow("cannot be enabled or disabled");
  await engine.call("providers.setEnabled", { providerId: "TukUI", enabled: false });

  expect(changed()).toEqual([]);
});

test("signing out of TradeSkillMaster names its addons (#551)", async () => {
  const { engine, changed } = await engineWithAddons();

  await engine.call("tradeskillmaster.signOut", {});

  expect(changed()).toEqual([["tsm-retail"]]);
});

test("CurseForge getting or losing its key names its addons (#551)", async () => {
  const { engine, changed, updates } = await engineWithAddons();
  const before = await updates();

  await engine.call("settings.set", { settings: { curseApiKey: "fixture-key" } });
  expect(changed()).toEqual([["curse-era"]]);
  expect((await updates()).era).toBe(before.era! + 1);

  await engine.call("settings.set", { settings: { curseApiKey: null } });
  expect(changed()).toEqual([["curse-era"]]);
  expect(await updates()).toEqual(before);
});
