/**
 * The player's sightings going up to the ForeverWowCraft pipe, and the scan
 * lists coming down into Queue.lua (#478), through the engine's RPC handlers:
 * real temporary game folders, a manual clock, and an in-process mock pipe
 * behind the fake network at a `.invalid` host, which records every request.
 * Nothing here can reach the project's pipe. The saved file is synthetic; the
 * documents and marks it must produce come from upstream's own code
 * (fixtures/foreverwowcraft/upstream-sightings.py).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SavedVariablesReader } from "../src/wow/tsm/SavedVariables";
import { cleanUpFixtures, fwcFixture, type FwcFixture } from "./helpers/fwc";

afterEach(cleanUpFixtures);

const FIXTURES = join(import.meta.dir, "fixtures/foreverwowcraft");
/** A synthetic saved file holding merchants, trainers, recipe scrolls and recipe colours. */
const SIGHTINGS = readFileSync(join(FIXTURES, "ForeverWowCraftScanner-sightings.lua"), "utf8");
/** What upstream's helper sends for SIGHTINGS, and for it with one recipe colour's time made negative. */
const UPSTREAM: Record<"sightings" | "badColours", { text: string; mark: string }> = JSON.parse(
  readFileSync(join(FIXTURES, "upstream-sightings.json"), "utf8"),
);
/** upstream-sightings.py makes the same change. */
const BAD_COLOUR: [string, string] = ['["t"] = 1796000500', '["t"] = -1'];
/** SIGHTINGS with one more ware at a merchant. */
const MORE = SIGHTINGS.replace("\t\t\t\t[2321] = {", "\t\t\t\t[2322] = {\n\t\t\t\t\t[\"price\"] = 7,\n\t\t\t\t\t[\"t\"] = 1796000900,\n\t\t\t\t},\n\t\t\t\t[2321] = {");
/** A saved file whose sightings are recipe colours alone. */
const COLOURS_ONLY = SIGHTINGS.replace(/\t\["__vendors"\][\s\S]*?\n\t\["__colours"\]/, '\t["__colours"]');
const START = 1_796_001_000_000;
const DAY = 86_400_000;
const CHECK = 600_000;
const FILE = "ForeverWowCraftScanner.lua";

const vendors = (f: FwcFixture) => f.pipe.to("/v1/vendors");
const lists = (f: FwcFixture) => f.pipe.to("/v1/lists");
const turn = (f: FwcFixture, enabled: boolean) => f.call("providers.setEnabled", { providerId: "ForeverWowCraft", enabled });

/** Move the clock on, running what falls due. */
async function after(f: FwcFixture, ms: number) {
  await f.advance(ms);
  await f.flush();
}

/** The source turned on over a saved file holding `saved`, the scanner installed, the first check done. */
async function on(saved: string | null = SIGHTINGS) {
  const f = fwcFixture({ start: START });
  if (saved !== null) f.putSaved(f.forever, "ACCOUNT", FILE, saved);
  await f.call("foreverwowcraft.acceptConsent");
  expect((await f.installScanner(f.forever)).operation.status).toBe("installed");
  await after(f, 0);
  return f;
}

/** A Lua file as the game's data, read as the engine reads SavedVariables. */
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

/** A Lua list as the reader keeps it (a table keyed 1..n), as an array, all the way down. */
function asLists(value: any): any {
  if (typeof value !== "object" || value === null) return value;
  const keys = Object.keys(value);
  if (keys.length && keys.every((k, i) => k === String(i + 1))) return keys.map((k) => asLists(value[k]));
  return Object.fromEntries(keys.map((k) => [k, asLists(value[k])]));
}

describe("sightings", () => {
  test("go up once the source is on, as upstream's document and mark, registering for it", async () => {
    const f = await on();
    expect(f.pipe.requests.map((r) => r.path)).toEqual(["/v1/register", "/v1/vendors", "/v1/lists"]);
    expect(vendors(f).map((r) => r.text)).toEqual([UPSTREAM.sightings.text]);
    expect(vendors(f)[0]!.headers["Content-Encoding"]).toBe("gzip");
    expect(JSON.parse(f.kept(f.forever, "sent.json")!)).toEqual({ __vendors: UPSTREAM.sightings.mark });
  });

  test("the merchants and trainers sent are counted for the Scanner view, the last document's, not a sum", async () => {
    const f = await on();
    const doc = JSON.parse(UPSTREAM.sightings.text);
    const places = Object.keys(doc.vendors).length + Object.keys(doc.trainers).length;
    expect(places).toBeGreaterThan(0);
    const shared = async () => (await f.call("foreverwowcraft.state", { installationId: f.forever.id })).scans!.shared;
    expect(await shared()).toEqual({ scans: 0, prices: 0, places });
    f.putSaved(f.forever, "ACCOUNT", FILE, MORE);
    await after(f, CHECK);
    expect(vendors(f)).toHaveLength(2);
    expect((await shared()).places).toBe(places);
  });

  test("are checked every 600 s; unchanged they send nothing, changed they go at the next check", async () => {
    const f = await on();
    await after(f, CHECK);
    expect(vendors(f)).toHaveLength(1);

    f.putSaved(f.forever, "ACCOUNT", FILE, MORE);
    await after(f, CHECK - 1);
    expect(vendors(f)).toHaveLength(1);
    await after(f, 1);
    expect(vendors(f)).toHaveLength(2);
    expect(vendors(f)[1]!.json.vendors["1111"].items["2322"]).toEqual({ price: 7, stack: 1, n: -1, usable: false, t: 1796000900 });
  });

  test("turning the source off stops the checks", async () => {
    const f = await on();
    await turn(f, false);
    f.putSaved(f.forever, "ACCOUNT", FILE, MORE);
    await after(f, 3 * CHECK);
    expect(vendors(f)).toHaveLength(1);
    expect(f.timers.pending()).toEqual([]);
  });

  test("with no merchants, trainers or recipe scrolls send nothing, and register for nothing", async () => {
    for (const saved of [COLOURS_ONLY, null]) {
      const f = await on(saved);
      await after(f, 2 * CHECK);
      expect(f.pipe.requests).toEqual([]);
    }
  });

  test("bad recipe colours are dropped and the rest sent, as upstream does", async () => {
    const f = await on(SIGHTINGS.replace(...BAD_COLOUR));
    expect(vendors(f).map((r) => r.text)).toEqual([UPSTREAM.badColours.text]);
    expect(JSON.parse(f.kept(f.forever, "sent.json")!)).toEqual({ __vendors: UPSTREAM.badColours.mark });
  });

  test("a pipe out of reach is tried again after 30 s, then twice as long", async () => {
    const f = fwcFixture({ start: START });
    f.putSaved(f.forever, "ACCOUNT", FILE, SIGHTINGS);
    f.pipe.queue("/v1/vendors", { down: true }, { down: true });
    await f.call("foreverwowcraft.acceptConsent");
    await f.installScanner(f.forever);
    await after(f, 0);
    expect(vendors(f)).toHaveLength(1);
    await after(f, 29_999);
    expect(vendors(f)).toHaveLength(1);
    await after(f, 1);
    expect(vendors(f)).toHaveLength(2);
    await after(f, 59_999);
    expect(vendors(f)).toHaveLength(2);
    await after(f, 1);
    expect(vendors(f).map((r) => r.text)).toEqual([UPSTREAM.sightings.text, UPSTREAM.sightings.text, UPSTREAM.sightings.text]);
    expect(JSON.parse(f.kept(f.forever, "sent.json")!)).toEqual({ __vendors: UPSTREAM.sightings.mark });
  });
});

/** Lists as the pipe serves them, names hostile to a careless Lua writer among them. */
const LISTS = {
  format: "fwc-lists/1",
  generated: 1796000000,
  queue: {
    "FWC All Professions": [
      [2589, "Linen Cloth"],
      [2592, 'Quote " and backslash \\'],
    ],
    'evil"]=1,["x': [
      [2996, "Long ]] bracket ]=] and --[[ comment"],
      [3, "Line\nbreak, \r return, \u0001 control"],
      [4, "Pipe |cffff0000red|r"],
    ],
  },
};
/** What the reader reads back of LISTS' Queue.lua: control characters gone, `|` written `||`. */
const READ_BACK = {
  "FWC All Professions": [
    [2589, "Linen Cloth"],
    [2592, 'Quote " and backslash \\'],
  ],
  'evil"]=1,["x': [
    [2996, "Long ]] bracket ]=] and --[[ comment"],
    [3, "Line\nbreak,  return,  control"],
    [4, "Pipe ||cffff0000red||r"],
  ],
};

const queueOf = (text: string | null) => {
  const globals = luaGlobals(text);
  expect(Object.keys(globals)).toEqual(["FWCS_QUEUE"]);
  return asLists(globals.FWCS_QUEUE);
};

describe("scan lists", () => {
  test("are fetched with the identity once a day and written to Queue.lua, read back as the pipe's lists", async () => {
    const f = fwcFixture({ start: START });
    f.pipe.setLists(LISTS);
    f.putSaved(f.forever, "ACCOUNT", FILE, SIGHTINGS);
    await f.call("foreverwowcraft.acceptConsent");
    await f.installScanner(f.forever);
    await after(f, 0);

    expect(lists(f)).toHaveLength(1);
    expect(lists(f)[0]!.headers.Authorization).toBe(vendors(f)[0]!.headers.Authorization);
    expect(queueOf(f.kept(f.forever, "Queue.lua"))).toEqual(READ_BACK);
    expect(f.addonFile(f.forever, "ForeverWowCraftPlans", "Queue.lua")).toBe(f.kept(f.forever, "Queue.lua"));

    await after(f, DAY - 1);
    expect(lists(f)).toHaveLength(1);
    await after(f, CHECK);
    expect(lists(f)).toHaveLength(2);
    expect(f.pipe.to("/v1/register")).toHaveLength(1);
  });

  test("are never fetched without an identity: a read registers nothing", async () => {
    const f = await on(null);
    f.pipe.setLists(LISTS);
    await after(f, DAY + CHECK);
    expect(f.pipe.requests).toEqual([]);
    expect(f.kept(f.forever, "Queue.lua")).toBeNull();
  });

  test("a token the pipe no longer knows is forgotten, never registered for: the next upload registers", async () => {
    const f = await on();
    f.pipe.forgetTokens();
    await after(f, DAY);
    expect(f.pipe.requests.map((r) => r.path)).toEqual(["/v1/register", "/v1/vendors", "/v1/lists", "/v1/lists"]);
    expect((await f.call("foreverwowcraft.state", {})).identity).toBe(false);

    f.putSaved(f.forever, "ACCOUNT", FILE, MORE);
    await after(f, CHECK);
    expect(f.pipe.requests.map((r) => r.path).slice(4)).toEqual(["/v1/register", "/v1/vendors", "/v1/lists"]);
  });

  test("a 429 is waited out for its Retry-After before anything more goes", async () => {
    const f = fwcFixture({ start: START });
    f.putSaved(f.forever, "ACCOUNT", FILE, SIGHTINGS);
    f.pipe.queue("/v1/vendors", { status: 429, retryAfter: 900 });
    await f.call("foreverwowcraft.acceptConsent");
    await f.installScanner(f.forever);
    await after(f, 0);
    await after(f, 899_999);
    expect(vendors(f)).toHaveLength(1);
    await after(f, 1);
    expect(vendors(f).map((r) => r.text)).toEqual([UPSTREAM.sightings.text, UPSTREAM.sightings.text]);
  });

  test("a 404 (no lists set) or a document that isn't lists leaves Queue.lua as it was", async () => {
    const f = fwcFixture({ start: START });
    f.pipe.setLists(LISTS);
    f.putSaved(f.forever, "ACCOUNT", FILE, SIGHTINGS);
    await f.call("foreverwowcraft.acceptConsent");
    await f.installScanner(f.forever);
    await after(f, 0);
    const kept = f.kept(f.forever, "Queue.lua");
    const installed = f.addonFile(f.forever, "ForeverWowCraftPlans", "Queue.lua");

    f.pipe.setLists(null);
    await after(f, DAY);
    expect(lists(f)).toHaveLength(2);
    f.pipe.setLists({ ...LISTS, queue: { ["L".repeat(81)]: [[1, "x"]] } });
    await after(f, DAY);
    expect(lists(f)).toHaveLength(3);

    expect(f.kept(f.forever, "Queue.lua")).toBe(kept);
    expect(f.addonFile(f.forever, "ForeverWowCraftPlans", "Queue.lua")).toBe(installed);
    expect(f.pipe.to("/v1/register")).toHaveLength(1);
  });
});
