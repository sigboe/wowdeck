/**
 * TradeSkillMaster's background work and an Unavailable installation
 * (GLOSSARY, #376): the auction-data sync and auto-follow read and write
 * only the installations whose folders can be reached, as the availability
 * check says. Classic Era twice, each with its own realm; the second one's
 * card reads as out though its files are still there, as a dead mount's
 * would be, so any direct read of them would show.
 */

import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { availabilityProbe } from "../src/wow/installation/availability";
import { InstallationService } from "../src/wow/installation/InstallationService";
import type { WowInstallation } from "../src/wow/models";
import { ProviderRegistry } from "../src/wow/providers/provider-registry";
import { createStateStore } from "../src/wow/storage/StateStore";
import { TradeSkillMasterAuth, TradeSkillMasterProvider } from "../src/wow/tsm/TradeSkillMasterAuth";
import { TradeSkillMasterData } from "../src/wow/tsm/TradeSkillMasterData";

const UNTOUCHED = "-- untouched\n";

test("the auction-data sync and auto-follow leave an unavailable installation alone", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tsm-unavailable-"));
  const tokens = await Bun.file(join(import.meta.dir, "fixtures/tsm/token.json")).json();
  const realms = ["Here", "Away"].map((name, n) => ({
    realmId: n + 1, localizedName: name, regionId: 1,
    region: { regionId: 1, gameVersion: "Classic Era", regionPrefix: "eu" },
    auctionHouses: [{ type: "Horde", auctionHouseId: 10 + n }],
  }));
  const follows: { realmId: number; auctionHouseType: string; id: string }[] = [];
  const mock = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    const path = new URL(req.url).pathname;
    if (path === "/realms") return Response.json({ items: realms });
    if (path === "/regions") return Response.json({ items: [realms[0]!.region] });
    if (path === "/versions") return Response.json([]);
    if (path === "/follows" && req.method === "POST") {
      const body = await req.json() as { realmId: number; auctionHouseType: string };
      follows.push({ ...body, id: String(body.realmId) });
      return Response.json({});
    }
    if (path === "/follows") return Response.json({ items: follows });
    return Response.json(tokens);
  } });
  const base = `http://127.0.0.1:${mock.port}`;
  const timers = new Map<number, { fn: () => unknown; ms: number }>();
  let timer = 0;
  const registry = new ProviderRegistry();
  const store = createStateStore(dir);
  const auth = new TradeSkillMasterAuth(dir, "1", registry, {
    authorize: base, token: base, revoke: base,
    realms: base + "/realms", regions: base + "/regions", gameVersions: base + "/versions", userRealms: base + "/follows",
  }, {
    now: () => 1_000_000,
    setTimeout(fn, ms) { timers.set(++timer, { fn, ms }); return timer; },
    clearTimeout(id) { timers.delete(id as number); },
  });
  const provider = new TradeSkillMasterProvider(auth);
  registry.register(provider);
  registry.attachStore(store);
  registry.get("TradeSkillMaster")!.enabled = true;

  const installations: WowInstallation[] = ["here", "away"].map((id) => ({
    id, location: join(dir, id, "_classic_era_"), clientType: 2, label: id, displayName: id,
    selected: id === "here", defaultAddonChannelType: 0, source: "detected",
  }));
  store.setInstallations(installations);
  const write = (path: string, content: string) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  };
  const appData = (i: WowInstallation) => join(i.location, "Interface/AddOns/TradeSkillMaster_AppHelper/AppData.lua");
  for (const [n, i] of installations.entries()) {
    write(appData(i), UNTOUCHED);
    const saved = join(i.location, "WTF/Account/TEST/SavedVariables");
    write(join(saved, "TradeSkillMaster.lua"), `TradeSkillMasterDB = { _scopeKeys = { factionrealm = { "Horde - ${realms[n]!.localizedName}" } } }`);
    write(join(saved, "TradeSkillMaster_AppHelper.lua"), 'TradeSkillMaster_AppHelperDB = { region = "EU" }');
  }
  const away = installations[1]!;
  const probe = availabilityProbe({ isDirectory: async (location) => location !== away.location });
  const data = new TradeSkillMasterData(auth, provider, new InstallationService(store, async () => {}, () => {}, probe), dir, () => {});
  try {
    writeFileSync(join(dir, "tsm-refresh-token"), "fixture");
    await auth.restore();
    await data.ready;
    for (const [id, { fn, ms }] of [...timers]) {
      if (ms === 1500) {
        timers.delete(id);
        await fn();
      }
    }

    expect(follows.map((f) => f.realmId)).toEqual([1]);
    expect(readFileSync(appData(installations[0]!), "utf8")).not.toBe(UNTOUCHED);
    expect(readFileSync(appData(away), "utf8")).toBe(UNTOUCHED);
  } finally {
    await auth.signOut().catch(() => {});
    mock.stop(true);
    rmSync(dir, { recursive: true, force: true });
  }
});
