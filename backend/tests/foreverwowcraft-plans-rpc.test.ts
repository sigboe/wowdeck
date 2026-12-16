/**
 * The ForeverWowCraft Plans library and the routes WoWDeck fetches into it
 * (#476), through the engine's RPC handlers: real temporary game folders, a
 * manual clock, and a fake site (`.invalid`, never resolvable) serving
 * synthetic documents. Written files are read back through the engine's
 * SavedVariables reader. Fixtures are synthetic: no real saved file, scan,
 * character or account.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SavedVariablesReader } from "../src/wow/tsm/SavedVariables";
import { cleanUpFixtures, fwcFixture, USER_AGENT, type FwcFixture } from "./helpers/fwc";
import type { WowInstallation } from "../src/wow/models";

afterEach(cleanUpFixtures);

/** A Lua file as the game's data: every global, read as the engine reads SavedVariables. */
function luaGlobals(text: string | null): Record<string, any> {
  expect(text).not.toBeNull();
  const dir = mkdtempSync(join(tmpdir(), "wowdeck-fwc-read-"));
  try {
    writeFileSync(join(dir, "file.lua"), text!);
    const read = new SavedVariablesReader().read(join(dir, "file.lua"));
    if (read.status !== "ok") throw new Error(`doesn't read back: ${read.status}`);
    return { ...read.globals };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A JSON value as a Lua table reads back: lists keyed 1..n, every key a string, nulls gone. */
function asRead(value: unknown): unknown {
  if (Array.isArray(value)) return asRead(Object.fromEntries(value.map((v, i) => [String(i + 1), v])));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, v]) => v !== null)
        .map(([k, v]) => [/^0*[0-9]{1,10}$/.test(k) ? String(Number(k)) : k, asRead(v)]),
    );
  }
  return value;
}

/** Turn the source on and install the scanner into `i` (with its Plans library). */
async function withScanner(f: FwcFixture, ...installs: WowInstallation[]) {
  await f.call("foreverwowcraft.acceptConsent");
  for (const i of installs.length ? installs : [f.forever]) {
    const { operation } = await f.installScanner(i);
    expect(operation.status).toBe("installed");
  }
}

describe("the Plans library", () => {
  test("installing the scanner creates ForeverWowCraftPlans from the scanner's stubs, a library the scanner requires", async () => {
    const f = fwcFixture();
    await withScanner(f);

    expect(f.addonFile(f.forever, "ForeverWowCraftPlans", "ForeverWowCraftPlans.toc")).toBe(
      [
        "## Interface: 11508",
        "## Title: ForeverWowCraft Plans",
        "## Notes: What the helper on this PC fetched for ForeverWowCraft Scanner: the routes /fwc shows, the lists to scan, and when each auction house was last scanned. Written by the helper; nothing to set. Never on CurseForge: an update of the scanner there leaves this folder alone.",
        "## Author: ForeverWowCraft",
        "## Version: 1.8.12",
        "## Dependencies: ForeverWowCraftScanner",
        "## IconTexture: Interface\\AddOns\\ForeverWowCraftScanner\\icon",
        "",
        "Plans.lua",
        "Fresh.lua",
        "Queue.lua",
        "",
      ].join("\n"),
    );
    for (const file of ["Plans.lua", "Fresh.lua", "Queue.lua"]) {
      expect(f.addonFile(f.forever, "ForeverWowCraftPlans", file)).toBe(f.addonFile(f.forever, "ForeverWowCraftScanner", file));
    }
    expect(await f.listed(f.forever, "ForeverWowCraftPlans")).toMatchObject({
      providerId: "ForeverWowCraft",
      installedAsDependency: true,
      neededBy: ["ForeverWowCraftScanner"],
    });
    // Made on the Deck: the only download is the scanner's.
    expect(f.downloads()).toEqual([f.urlOf("v1.8.11")]);
  });

  test("a scanner update never replaces it, and removing the scanner leaves it as an unneeded library", async () => {
    const f = fwcFixture();
    await withScanner(f);
    writeFileSync(f.addonPath(f.forever, "ForeverWowCraftPlans", "Plans.lua"), "FWCS_PLANS = {}\n-- routes\n");
    f.publish("v1.8.12");
    await f.call("addons.refresh", { installationId: f.forever.id });
    expect((await f.listed(f.forever, "ForeverWowCraftPlans")).updateAvailable).toBe(false);

    const scanner = await f.listed(f.forever, "ForeverWowCraftScanner");
    expect((await f.call("addons.update", { addonId: scanner.id })).operation.status).toBe("updated");
    expect(f.scannerLua(f.forever)).toBe("-- ForeverWowCraftScanner 1.8.12 (fixture)\n");
    expect(f.addonFile(f.forever, "ForeverWowCraftPlans", "Plans.lua")).toBe("FWCS_PLANS = {}\n-- routes\n");

    expect((await f.listed(f.forever, "ForeverWowCraftScanner")).leavesUnneeded).toEqual(["ForeverWowCraftPlans"]);
    await f.call("addons.remove", { addonId: scanner.id, removeLibraries: false });
    expect(f.folders(f.forever, "ForeverWowCraftScanner")).toBe(false);
    expect(f.addonFile(f.forever, "ForeverWowCraftPlans", "Plans.lua")).toBe("FWCS_PLANS = {}\n-- routes\n");
    expect(await f.listed(f.forever, "ForeverWowCraftPlans")).toMatchObject({ installedAsDependency: true, neededBy: [] });
  });

  test("a ForeverWowCraftPlans folder already there is adopted as the library, not replaced", async () => {
    const f = fwcFixture();
    await f.call("foreverwowcraft.acceptConsent");
    f.putFolder(f.forever, "ForeverWowCraftPlans", "## Interface: 11508\n## Title: ForeverWowCraft Plans\n## Version: 1.8.11\n## Dependencies: ForeverWowCraftScanner\n", {
      "Plans.lua": "-- the official helper's\nFWCS_PLANS_WRITTEN = 1\nFWCS_PLANS = {}\n",
    });
    await f.installScanner(f.forever);
    await f.call("addons.refresh", { installationId: f.forever.id });

    expect(f.addonFile(f.forever, "ForeverWowCraftPlans", "Plans.lua")).toBe("-- the official helper's\nFWCS_PLANS_WRITTEN = 1\nFWCS_PLANS = {}\n");
    expect(await f.listed(f.forever, "ForeverWowCraftPlans")).toMatchObject({
      providerId: "ForeverWowCraft",
      installedAsDependency: true,
      neededBy: ["ForeverWowCraftScanner"],
      updateAvailable: false,
    });
  });

  test("a scanner and its library already on disk are adopted with the library needed by the scanner", async () => {
    const f = fwcFixture();
    await f.call("foreverwowcraft.acceptConsent");
    f.putFolder(f.forever, "ForeverWowCraftScanner", "## Interface: 11508\n## Title: ForeverWowCraft Scanner\n## Version: 1.8.11\n\nForeverWowCraftScanner.lua\n", {
      "ForeverWowCraftScanner.lua": "-- by hand\n",
    });
    f.putFolder(f.forever, "ForeverWowCraftPlans", "## Interface: 11508\n## Title: ForeverWowCraft Plans\n## Version: 1.8.11\n## Dependencies: ForeverWowCraftScanner\n", {
      "Plans.lua": "FWCS_PLANS = {}\n",
    });
    await f.call("addons.refresh", { installationId: f.forever.id });

    expect(await f.listed(f.forever, "ForeverWowCraftPlans")).toMatchObject({ providerId: "ForeverWowCraft", neededBy: ["ForeverWowCraftScanner"] });
    expect((await f.listed(f.forever, "ForeverWowCraftScanner")).leavesUnneeded).toEqual(["ForeverWowCraftPlans"]);
  });
});

// ---- the site: synthetic documents in the real shape ------------------------------------------

const T = 1796000000;
interface HouseSpec {
  key: string;
  realm: string;
  faction: string;
  realms?: string[];
  generated?: number;
}
const EU_A: HouseSpec = { key: "eupve--alliance", realm: "EU PvE", faction: "Alliance", realms: ["Fixture Realm EU", "FixtureRealmEU", "EU PvE"] };
const US_H: HouseSpec = { key: "uspvp--horde", realm: "US PvP", faction: "Horde", realms: ["Fixture Realm US", "US PvP"] };
const EU_H: HouseSpec = { key: "eupve--horde", realm: "EU PvE", faction: "Horde", realms: ["Fixture Realm EU", "EU PvE"] };
const US_A: HouseSpec = { key: "uspve--alliance", realm: "US PvE", faction: "Alliance", realms: ["US PvE"] };

function housesDoc(houses: HouseSpec[], extra: Record<string, unknown> = {}) {
  return {
    generated: T,
    helper: { plans_every: 600, fresh_every: 7200 },
    rules: [["^Fixture Realm (EU|US) Rule \\d+$", "\\1 PvE"]],
    realm_ids: { "4242": "Fixture Realm EU Rule 1", "9": "No House Realm" },
    houses: houses.map((h) => ({
      key: h.key,
      realm: h.realm,
      faction: h.faction,
      realms: h.realms ?? [h.realm],
      scan_newest: T,
      generated: h.generated ?? T,
      ladders: 2,
      ingame: true,
      prices: true,
      fishing: true,
    })),
    ...extra,
  };
}

function plansDoc(h: HouseSpec, items: Record<string, string> = { "2589": "Linen Cloth", "2996": "Bolt of Linen Cloth" }) {
  return {
    format: "fwc-plans/1",
    house: h.key,
    realm: h.realm,
    faction: h.faction,
    realms: h.realms ?? [h.realm],
    scanned_at: T,
    generated: h.generated ?? T,
    needs_helper: "1.1.0",
    items,
    plans: {
      "tailoring-trainer": {
        profession: "tailoring",
        skill_line: 197,
        variant: "trainer",
        start: 1,
        target: 50,
        net: -120,
        gaps: [],
        steps: [
          { from: 1, to: 3, recipe: "Bolt of Linen Cloth", spell: 2963, crafts: 2, uses: [[2589, 2]], makes: [2996, 1], per: [1, 1.25], buy: [2589] },
        ],
        buy: { "2589": [19, "ah"] },
        sell: { "2996": 40.5 },
      },
    },
    recipes: { "2963": [38, 40, 40, 0.75, 1], "3275": false },
  };
}

const pricesDoc = (h: HouseSpec) => ({ format: "fwc-prices/1", house: h.key, at: T, generated: T, prices: { "2589": 19, "2996": 41 }, seen: { "2996": T - 60 } });

const fishingDoc = (faction: string) => ({
  kind: "fishing",
  profession: "cooking",
  variant: "fishing",
  steps: [],
  names: { "6303": `Raw Slitherskin Mackerel (${faction})` },
  catch: { "6303": [["Elwynn Forest", 0.5]] },
  sold_by: {},
  notes: [[1, "Fish first", "tip"]],
});

/** Serve the site: houses.json, and every listed house's three documents. */
function serveSite(f: FwcFixture, houses: HouseSpec[], extra: Record<string, unknown> = {}) {
  f.served.set("data/houses.json", { json: housesDoc(houses, extra) });
  for (const h of houses) {
    f.served.set(`data/${h.key}/ingame.json`, { json: plansDoc(h) });
    f.served.set(`data/${h.key}/prices.json`, { json: pricesDoc(h) });
    f.served.set(`data/${h.key}/extra/cooking-fishing.ingame.json`, { json: fishingDoc(h.faction) });
  }
}

/** A synthetic saved file: characters on these realms and factions. Fixture: no real character. */
const savedWith = (chars: [realm: string, faction: string][]) =>
  `FWCS_DB = {\n["__chars"] = {\n${chars
    .map(([realm, faction], i) => `["${realm}|Fixture${i}"] = { ["name"] = "Fixture${i}", ["realm"] = "${realm}", ["faction"] = "${faction}", ["t"] = ${T + i} },`)
    .join("\n")}\n},\n}\n`;
const TWO_HOUSES = savedWith([["Fixture Realm EU", "Alliance"], ["Fixture Realm US", "Horde"]]);

const plansOf = (f: FwcFixture, i: WowInstallation) => luaGlobals(f.addonFile(i, "ForeverWowCraftPlans", "Plans.lua"));
/** The paths the site was asked for since the last call. */
const asked = (f: FwcFixture) => f.siteRequests.splice(0).map((r) => r.path);

describe("the routes reach the game", () => {
  test("characters on two houses get both houses' routes, prices and fishing routes, under WoWDeck's name", async () => {
    const f = fwcFixture();
    serveSite(f, [EU_A, US_H, EU_H, US_A]);
    f.putSaved(f.forever, "ACCOUNT", "ForeverWowCraftScanner.lua", TWO_HOUSES);
    await withScanner(f);
    await f.advance(0);

    expect(f.siteRequests.every((r) => r.headers["User-Agent"] === USER_AGENT)).toBe(true);
    expect(asked(f).sort()).toEqual(
      [
        "data/houses.json",
        "data/eupve--alliance/ingame.json",
        "data/uspvp--horde/ingame.json",
        "data/eupve--alliance/extra/cooking-fishing.ingame.json",
        "data/uspvp--horde/extra/cooking-fishing.ingame.json",
        "data/eupve--alliance/prices.json",
        "data/uspvp--horde/prices.json",
      ].sort(),
    );
    const plans = plansOf(f, f.forever);
    expect(Object.keys(plans).sort()).toEqual(["FWCS_PLANS", "FWCS_PLANS_WRITTEN", "FWCS_PRICES", "FWCS_REALM_IDS", "FWCS_ROUTES", "FWCS_SITE"]);
    expect(plans.FWCS_PLANS_WRITTEN).toBe(Math.floor(f.now() / 1000));
    expect(Object.keys(plans.FWCS_PLANS as object).sort()).toEqual(["eupve--alliance", "uspvp--horde"]);
    expect(plans.FWCS_PRICES).toEqual({
      "eupve--alliance": { at: T, prices: { "2589": 19, "2996": 41 }, seen: { "2996": T - 60 } },
      "uspvp--horde": { at: T, prices: { "2589": 19, "2996": 41 }, seen: { "2996": T - 60 } },
    });
    expect(plans.FWCS_ROUTES).toEqual({ Alliance: asRead(fishingDoc("Alliance")), Horde: asRead(fishingDoc("Horde")) });
    // Only the ids the site's rules name a house for.
    expect(plans.FWCS_REALM_IDS).toEqual({ "4242": "Fixture Realm EU Rule 1" });
    expect(plans.FWCS_SITE).toEqual({
      at: Math.floor(f.now() / 1000),
      houses: asRead([["eupve", "Alliance"], ["eupve", "Horde"], ["uspve", "Alliance"], ["uspvp", "Horde"]]),
    });
    // WoWDeck's kept copy is the same file.
    expect(f.kept(f.forever, "Plans.lua")).toBe(f.addonFile(f.forever, "ForeverWowCraftPlans", "Plans.lua"));
  });

  test("Plans.lua reads back as exactly the checked documents, realms as the addon compares them", async () => {
    const f = fwcFixture();
    serveSite(f, [EU_A]);
    f.putSaved(f.forever, "ACCOUNT", "ForeverWowCraftScanner.lua", savedWith([["Fixture Realm EU", "Alliance"]]));
    await withScanner(f);
    await f.advance(0);

    const { format: _format, ...doc } = plansDoc(EU_A);
    expect((plansOf(f, f.forever).FWCS_PLANS as any)["eupve--alliance"]).toEqual(asRead({ ...doc, realms: ["eupve", "fixturerealmeu"] }));
  });

  test("a look with nothing new fetches only houses.json and moves the stamp; a moved house alone is fetched again", async () => {
    const f = fwcFixture();
    serveSite(f, [EU_A, US_H]);
    f.putSaved(f.forever, "ACCOUNT", "ForeverWowCraftScanner.lua", TWO_HOUSES);
    await withScanner(f);
    await f.advance(0);
    asked(f);
    const first = plansOf(f, f.forever);

    await f.advance(600_000);
    expect(asked(f)).toEqual(["data/houses.json"]);
    const touched = plansOf(f, f.forever);
    expect(touched.FWCS_PLANS_WRITTEN).toBe((first.FWCS_PLANS_WRITTEN as number) + 600);
    expect(touched.FWCS_PLANS).toEqual(first.FWCS_PLANS);

    serveSite(f, [EU_A, { ...US_H, generated: T + 1800 }]);
    await f.advance(600_000);
    expect(asked(f).sort()).toEqual(
      ["data/houses.json", "data/uspvp--horde/ingame.json", "data/uspvp--horde/prices.json", "data/uspvp--horde/extra/cooking-fishing.ingame.json"].sort(),
    );
    const plans = plansOf(f, f.forever);
    expect((plans.FWCS_PLANS as any)["uspvp--horde"].generated).toBe(T + 1800);
    expect((plans.FWCS_PLANS as any)["eupve--alliance"]).toEqual((first.FWCS_PLANS as any)["eupve--alliance"]);
    expect(Object.keys(plans.FWCS_PRICES as object).sort()).toEqual(["eupve--alliance", "uspvp--horde"]);
    expect(Object.keys(plans.FWCS_ROUTES as object).sort()).toEqual(["Alliance", "Horde"]);
  });

  test("before the addon has seen a character, the houses of the client's region are fetched", async () => {
    const f = fwcFixture();
    serveSite(f, [EU_A, EU_H, US_A, US_H]);
    f.putConfigWtf(f.forever, 'SET locale "enUS"\nSET portal "EU"\n');
    await withScanner(f);
    await f.advance(0);

    expect(Object.keys(plansOf(f, f.forever).FWCS_PLANS as object).sort()).toEqual(["eupve--alliance", "eupve--horde"]);
    expect(asked(f).filter((p) => /^data\/[^/]+\/ingame\.json$/.test(p)).sort()).toEqual([
      "data/eupve--alliance/ingame.json",
      "data/eupve--horde/ingame.json",
    ]);
  });
});

/** A fixture whose first look wrote the routes of EU PvE Alliance. */
async function lookedOnce() {
  const f = fwcFixture();
  serveSite(f, [EU_A]);
  f.putSaved(f.forever, "ACCOUNT", "ForeverWowCraftScanner.lua", savedWith([["Fixture Realm EU", "Alliance"]]));
  await withScanner(f);
  await f.advance(0);
  asked(f);
  return f;
}
const moved = { ...EU_A, generated: T + 1800 };

describe("what the site sends is data, never code", () => {
  test("hostile strings read back as the same data and nothing else", async () => {
    const f = await lookedOnce();
    const doc = plansDoc(moved, {
      "2589": 'Quote " and backslash \\',
      "2996": "Long ]] bracket ]=] and --[[ comment",
      "3": "Line\nbreak, \r return, \u0001 control, \u0007 bell, \u007f delete",
      "4": "Pipe |cffff0000red|r and ||",
      "5": '"; os.exit() --',
      "6": "lone \ud800 surrogate, paired 😀",
    });
    (doc.plans as any)['evil"]=1,["x'] = { ...doc.plans["tailoring-trainer"], profession: "]]..os.exit()..[[" };
    doc.realms = [...doc.realms, 'Realm"]]--\n'];
    f.served.set("data/houses.json", { json: housesDoc([moved]) });
    f.served.set(`data/${moved.key}/ingame.json`, { json: doc });
    await f.advance(600_000);

    const plans = plansOf(f, f.forever);
    expect(Object.keys(plans).sort()).toEqual(["FWCS_PLANS", "FWCS_PLANS_WRITTEN", "FWCS_PRICES", "FWCS_REALM_IDS", "FWCS_ROUTES", "FWCS_SITE"]);
    const house = (plans.FWCS_PLANS as any)["eupve--alliance"];
    expect(Object.keys(plans.FWCS_PLANS as object)).toEqual(["eupve--alliance"]);
    expect(house.items).toEqual({
      "2589": 'Quote " and backslash \\',
      "2996": "Long ]] bracket ]=] and --[[ comment",
      "3": "Line\nbreak,  return,  control,  bell, \u007f delete",
      "4": "Pipe ||cffff0000red||r and ||||",
      "5": '"; os.exit() --',
      "6": "lone  surrogate, paired 😀",
    });
    expect(Object.keys(house.plans).sort()).toEqual(['evil"]=1,["x', "tailoring-trainer"]);
    expect(house.plans['evil"]=1,["x'].profession).toBe("]]..os.exit()..[[");
    expect(house.realms).toEqual(asRead(["eupve", "fixturerealmeu", "realm"]));
  });

  test("NaN in a document is not JSON: the site is unreachable, and the last routes stay", async () => {
    const f = await lookedOnce();
    const before = plansOf(f, f.forever).FWCS_PLANS;
    f.served.set("data/houses.json", { json: housesDoc([moved]) });
    f.served.set(`data/${moved.key}/ingame.json`, { text: JSON.stringify(plansDoc(moved)).replace('"scanned_at":1796000000', '"scanned_at":NaN') });
    await f.advance(600_000);

    const plans = plansOf(f, f.forever);
    expect(plans.FWCS_PLANS).toEqual(before!);
    expect(plans.FWCS_PLANS_PROBLEM).toEqual({ at: Math.floor(f.now() / 1000), kind: "reach" });
  });

  test("a number Lua can't write (1e999) is refused as unusable, and the last routes stay", async () => {
    const f = await lookedOnce();
    const before = plansOf(f, f.forever).FWCS_PLANS;
    f.served.set("data/houses.json", { json: housesDoc([moved]) });
    f.served.set(`data/${moved.key}/ingame.json`, { text: JSON.stringify(plansDoc(moved)).replace('"net":-120', '"net":1e999') });
    await f.advance(600_000);

    const plans = plansOf(f, f.forever);
    expect(plans.FWCS_PLANS).toEqual(before!);
    expect(plans.FWCS_PLANS_PROBLEM).toEqual({ at: Math.floor(f.now() / 1000), kind: "unusable" });
  });
});

describe("problems keep the last good routes", () => {
  const cases: [string, (f: FwcFixture) => void, string][] = [
    ["the site can't be reached", (f) => f.served.set("data/houses.json", { status: 503 }), "reach"],
    [
      "the routes need a newer helper than 1.8.12",
      (f) => {
        f.served.set("data/houses.json", { json: housesDoc([moved]) });
        f.served.set(`data/${moved.key}/ingame.json`, { json: { ...plansDoc(moved), needs_helper: "1.8.13" } });
      },
      "update",
    ],
    [
      "the site sends something unusable",
      (f) => {
        f.served.set("data/houses.json", { json: housesDoc([moved]) });
        f.served.set(`data/${moved.key}/ingame.json`, { json: { ...plansDoc(moved), items: { "2589": 7 } } });
      },
      "unusable",
    ],
  ];
  for (const [what, breakSite, kind] of cases) {
    test(`${what}: FWCS_PLANS_PROBLEM is ${kind}, the Scanner view says so, and the next good look clears it`, async () => {
      const f = await lookedOnce();
      const before = plansOf(f, f.forever);
      breakSite(f);
      await f.advance(600_000);

      for (const plans of [plansOf(f, f.forever), luaGlobals(f.kept(f.forever, "Plans.lua"))]) {
        expect(plans.FWCS_PLANS).toEqual(before.FWCS_PLANS!);
        expect(plans.FWCS_PRICES).toEqual(before.FWCS_PRICES!);
        expect(plans.FWCS_PLANS_WRITTEN).toBe(Math.floor(f.now() / 1000));
        expect(plans.FWCS_PLANS_PROBLEM).toEqual({ at: Math.floor(f.now() / 1000), kind });
      }
      const { routes } = await f.call("foreverwowcraft.state", { installationId: f.forever.id });
      expect(routes.problem).toEqual({ kind, at: f.now() });
      expect(routes.houses.map((h: any) => h.key)).toEqual(["eupve--alliance"]);

      serveSite(f, [moved]);
      await f.advance(600_000);
      expect(plansOf(f, f.forever).FWCS_PLANS_PROBLEM).toBeUndefined();
      expect((await f.call("foreverwowcraft.state", { installationId: f.forever.id })).routes.problem).toBeNull();
    });
  }

  test("a first look that fails writes a minimal Plans.lua with the problem", async () => {
    const f = fwcFixture();
    f.served.set("data/houses.json", { status: 500 });
    await withScanner(f);
    await f.advance(0);
    expect(luaGlobals(f.kept(f.forever, "Plans.lua"))).toEqual({
      FWCS_PLANS_WRITTEN: Math.floor(f.now() / 1000),
      FWCS_PLANS: {},
      FWCS_PLANS_PROBLEM: { at: Math.floor(f.now() / 1000), kind: "reach" },
    });
  });

  test("a bad price list is left out and the routes are written", async () => {
    const f = fwcFixture();
    serveSite(f, [EU_A]);
    f.served.set(`data/${EU_A.key}/prices.json`, { json: { ...pricesDoc(EU_A), prices: { "2589": "free" } } });
    f.putSaved(f.forever, "ACCOUNT", "ForeverWowCraftScanner.lua", savedWith([["Fixture Realm EU", "Alliance"]]));
    await withScanner(f);
    await f.advance(0);

    const plans = plansOf(f, f.forever);
    expect(Object.keys(plans.FWCS_PLANS as object)).toEqual(["eupve--alliance"]);
    expect(plans.FWCS_PRICES).toBeUndefined();
    expect(plans.FWCS_PLANS_PROBLEM).toBeUndefined();
    // Not asked for again until the house's data changes.
    asked(f);
    await f.advance(600_000);
    expect(asked(f)).toEqual(["data/houses.json"]);
  });
});

describe("the schedule", () => {
  test("follows plans_every on the clock, held to 60 s at least", async () => {
    const f = fwcFixture();
    serveSite(f, [EU_A]);
    f.served.set("data/houses.json", { json: housesDoc([EU_A], { helper: { plans_every: 120 } }) });
    await withScanner(f);
    await f.advance(0);
    // Beside the look, the saved-file watch checks for the game every 5 s, and the sightings are looked at every 600 s.
    const looks = () => f.timers.pending().filter((ms) => ms !== 5_000).sort((a, b) => a - b);
    expect(looks()).toEqual([120_000, 600_000]);
    asked(f);
    await f.advance(119_999);
    expect(asked(f)).toEqual([]);
    await f.advance(1);
    expect(asked(f)).toEqual(["data/houses.json"]);

    f.served.set("data/houses.json", { json: housesDoc([EU_A], { helper: { plans_every: 5 } }) });
    await f.advance(120_000);
    expect(looks()).toEqual([60_000, 360_000]);
  });

  test("turning the source off stops the looks and leaves the Plans library as it is", async () => {
    const f = await lookedOnce();
    const plans = f.addonFile(f.forever, "ForeverWowCraftPlans", "Plans.lua");
    await f.call("providers.setEnabled", { providerId: "ForeverWowCraft", enabled: false });
    expect(f.timers.pending()).toEqual([]);
    await f.advance(3_600_000);
    expect(asked(f)).toEqual([]);
    expect(f.addonFile(f.forever, "ForeverWowCraftPlans", "Plans.lua")).toBe(plans);

    await f.call("providers.setEnabled", { providerId: "ForeverWowCraft", enabled: true });
    await f.advance(0);
    expect(asked(f)).toEqual(["data/houses.json"]);
  });

  test("with the source off, nothing is fetched", async () => {
    const f = fwcFixture();
    serveSite(f, [EU_A]);
    f.putFolder(f.forever, "ForeverWowCraftScanner", "## Title: ForeverWowCraft Scanner\n## Version: 1.8.11\n");
    await f.advance(3_600_000);
    expect(f.siteRequests).toEqual([]);
  });
});

describe("every Forever installation", () => {
  test("each gets its own files, and an unreachable one is skipped without error", async () => {
    const f = fwcFixture({ foreverCount: 2 });
    const [first, second] = f.forevers as [WowInstallation, WowInstallation];
    serveSite(f, [EU_A, US_H]);
    f.putSaved(first, "ACCOUNT", "ForeverWowCraftScanner.lua", savedWith([["Fixture Realm EU", "Alliance"]]));
    f.putSaved(second, "OTHER", "ForeverWowCraftScanner.lua", savedWith([["Fixture Realm US", "Horde"]]));
    await withScanner(f, first, second);
    await f.advance(0);

    expect(Object.keys(plansOf(f, first).FWCS_PLANS as object)).toEqual(["eupve--alliance"]);
    expect(Object.keys(plansOf(f, second).FWCS_PLANS as object)).toEqual(["uspvp--horde"]);
    expect(Object.keys(luaGlobals(f.kept(second, "Plans.lua")).FWCS_PLANS as object)).toEqual(["uspvp--horde"]);
    expect(asked(f).filter((p) => p === "data/houses.json")).toHaveLength(1);

    // The card with the second installation is out.
    const secondPlans = f.addonFile(second, "ForeverWowCraftPlans", "Plans.lua");
    f.out.add(second.id);
    serveSite(f, [{ ...EU_A, generated: T + 1 }, { ...US_H, generated: T + 1 }]);
    await f.advance(600_000);
    expect(asked(f).sort()).toEqual(
      ["data/houses.json", "data/eupve--alliance/ingame.json", "data/eupve--alliance/prices.json", "data/eupve--alliance/extra/cooking-fishing.ingame.json"].sort(),
    );
    expect(f.addonFile(second, "ForeverWowCraftPlans", "Plans.lua")).toBe(secondPlans);
    expect(((plansOf(f, first).FWCS_PLANS as any)["eupve--alliance"]).generated).toBe(T + 1);
  });
});

describe("the Scanner view and diagnostics", () => {
  test("show the routes last fetched per house and the last problem", async () => {
    const f = await lookedOnce();
    const fetchedAt = f.now();
    const expected = {
      lookedAt: fetchedAt,
      houses: [{ key: "eupve--alliance", realm: "EU PvE", faction: "Alliance", fetchedAt, generated: T * 1000 }],
      problem: null,
    };
    expect((await f.call("foreverwowcraft.state", { installationId: f.forever.id })).routes).toEqual(expected);
    expect((await f.call("system.diagnostics")).foreverWowCraft).toEqual({
      enabled: true,
      identity: false,
      installations: [{ installationId: "forever", routes: expected, scans: { houses: [], waiting: null, shared: { scans: 0, prices: 0, places: 0 } } }],
    });

    // A look with nothing new: looked again, the house's routes still from the first fetch.
    await f.advance(600_000);
    expect((await f.call("foreverwowcraft.state", { installationId: f.forever.id })).routes).toEqual({
      ...expected,
      lookedAt: fetchedAt + 600_000,
    });
    expect(f.events.at(-1)).toBe("foreverwowcraft.changed");

    f.served.set("data/houses.json", { status: 404 });
    await f.advance(600_000);
    const problem = { kind: "reach", at: fetchedAt + 1_200_000 };
    expect((await f.call("foreverwowcraft.state", { installationId: f.forever.id })).routes.problem).toEqual(problem);
    expect((await f.call("system.diagnostics")).foreverWowCraft.installations[0].routes.problem).toEqual(problem);
  });

  test("another client's state has no routes", async () => {
    const f = fwcFixture();
    expect((await f.call("foreverwowcraft.state", { installationId: f.retail.id })).routes).toBeNull();
  });
});

describe("kept copies", () => {
  test("a new install of the library is made from WoWDeck's kept Plans.lua", async () => {
    const f = await lookedOnce();
    const kept = f.kept(f.forever, "Plans.lua");
    const scanner = await f.listed(f.forever, "ForeverWowCraftScanner");
    await f.call("addons.remove", { addonId: scanner.id, removeLibraries: true });
    expect(f.folders(f.forever, "ForeverWowCraftPlans")).toBe(false);

    f.served.set("data/houses.json", { status: 503 });
    await f.installScanner(f.forever);
    expect(f.addonFile(f.forever, "ForeverWowCraftPlans", "Plans.lua")).toBe(kept);
    expect(f.addonFile(f.forever, "ForeverWowCraftPlans", "Queue.lua")).toBe(f.addonFile(f.forever, "ForeverWowCraftScanner", "Queue.lua"));
  });
});
