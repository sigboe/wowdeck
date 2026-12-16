/**
 * The player's scans going up to the ForeverWowCraft pipe (#477), through
 * the engine's RPC handlers: real temporary game folders, a manual clock, the
 * saved-file watch fired by hand, and an in-process mock pipe behind the fake
 * network at a `.invalid` host, which records every request. Nothing here can
 * reach the project's pipe. The saved file is synthetic; the documents and
 * marks it must produce come from upstream's own code (fixtures/
 * foreverwowcraft/upstream-scans.py).
 */
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SavedVariablesReader } from "../src/wow/tsm/SavedVariables";
import { cleanUpFixtures, fwcFixture, HELPER, USER_AGENT, type FwcFixture } from "./helpers/fwc";
import { DEFAULT_FWC_PIPE } from "../src/wow/fwc/pipe";
import type { WowInstallation } from "../src/wow/models";

afterEach(cleanUpFixtures);

const FIXTURES = join(import.meta.dir, "fixtures/foreverwowcraft");
/** A synthetic saved file: one Alliance house, and a Horde dataset saved with no realm that the file attributes. */
const SAVED = readFileSync(join(FIXTURES, "ForeverWowCraftScanner.lua"), "utf8");
/** What upstream's helper sends for SAVED: each document's text and mark, and the key its mark is kept under. */
const UPSTREAM: { sent: string; text: string; mark: string }[] = JSON.parse(readFileSync(join(FIXTURES, "upstream-scans.json"), "utf8"));
/** Just after the newest item in SAVED was scanned (epoch ms). */
const START = 1_796_000_300_000;
/** SAVED with the Alliance house scanned again a little later: new content, same house. */
const RESCANNED = SAVED.replace('["t"] = 1796000100', '["t"] = 1796000250');

/** The source turned on, the scanner installed in each installation, everything at rest. */
async function sending(options: Parameters<typeof fwcFixture>[0] = {}, pick: (f: FwcFixture) => WowInstallation[] = (f) => [f.forever]) {
  const f = fwcFixture({ start: START, ...options });
  await f.call("foreverwowcraft.acceptConsent");
  for (const i of pick(f)) {
    expect((await f.installScanner(i)).operation.status).toBe("installed");
  }
  await f.advance(0);
  await f.flush();
  return f;
}

/** Save in game, and let the save settle. */
async function saved(f: FwcFixture, text = SAVED, i: WowInstallation = f.forever) {
  await f.save(i, text);
  await f.advance(1500);
  await f.flush();
}

/** Move the clock on, running what falls due. */
async function after(f: FwcFixture, ms: number) {
  await f.advance(ms);
  await f.flush();
}

const scans = (f: FwcFixture) => f.pipe.to("/v1/scans");
const paths = (f: FwcFixture) => f.pipe.requests.map((r) => r.path);
const turn = (f: FwcFixture, enabled: boolean) => f.call("providers.setEnabled", { providerId: "ForeverWowCraft", enabled });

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

describe("a save in game", () => {
  test("goes up 1.5 s after it settles, as upstream's documents and marks, registering once", async () => {
    const f = await sending();
    await f.save(f.forever, SAVED);
    await f.advance(1499);
    expect(f.pipe.requests).toEqual([]);
    await after(f, 1);

    expect(paths(f)).toEqual(["/v1/register", "/v1/scans", "/v1/scans"]);
    expect(f.pipe.requests[0]!.json).toEqual({ helper: HELPER });
    expect(scans(f).map((r) => r.text)).toEqual(UPSTREAM.map((u) => u.text));
    for (const request of f.pipe.requests) {
      expect(request.headers["User-Agent"]).toBe(USER_AGENT);
    }
    expect(scans(f).every((r) => r.headers["Content-Encoding"] === "gzip")).toBe(true);
    expect(JSON.parse(f.kept(f.forever, "sent.json")!)).toEqual(Object.fromEntries(UPSTREAM.map((u) => [u.sent, u.mark])));
  });

  test("with the same content sends nothing, and nor does a restart", async () => {
    const f = await sending();
    await saved(f);
    expect(scans(f)).toHaveLength(2);
    await saved(f);
    expect(scans(f)).toHaveLength(2);

    // The engine starts again over the same folders: the marks are kept.
    const again = fwcFixture({ start: START + 60_000, reuse: f.root });
    again.startHelper();
    await after(again, 0);
    await saved(again);
    // Only the day's lists are read, with the kept identity.
    expect(again.pipe.requests.map((r) => r.path)).toEqual(["/v1/lists"]);
  });

  test("a scan saved before the source was turned on goes up once it is on (the backlog)", async () => {
    const f = fwcFixture({ start: START });
    f.putSaved(f.forever, "ACCOUNT", "ForeverWowCraftScanner.lua", SAVED);
    await f.call("foreverwowcraft.acceptConsent");
    expect((await f.installScanner(f.forever)).operation.status).toBe("installed");
    await after(f, 0);
    expect(scans(f).map((r) => r.text)).toEqual(UPSTREAM.map((u) => u.text));

    // Off, a save waits; on again, it goes.
    await turn(f, false);
    await f.save(f.forever, SAVED.replaceAll('1795990000', '1795990001'));
    await after(f, 60_000);
    expect(scans(f)).toHaveLength(2);
    await turn(f, true);
    await after(f, 0);
    expect(scans(f)).toHaveLength(3);
  });

  test("a dataset saved with no realm goes up only when the file attributes it with certainty", async () => {
    // A second realm id: the file no longer says whose the Horde dataset is.
    const unsure = SAVED.replace("[424242] = ", "[424243] = \"Elsewhere\",\n\t\t[424242] = ");
    const f = await sending();
    await saved(f, unsure);
    expect(scans(f).map((r) => [r.json.realm, r.json.faction])).toEqual([["CAMWOWEU4Realm1PvE", "Alliance"]]);
  });

  test("a document the pipe's validator would refuse isn't sent", async () => {
    const long = "R".repeat(81);
    const f = await sending();
    await saved(f, SAVED.replaceAll("CAMWOWEU4Realm1PvE|Alliance", `${long}|Alliance`).replace('["|Horde"]', '["__x"]'));
    expect(scans(f)).toEqual([]);
    const state = await f.call("foreverwowcraft.state", { installationId: f.forever.id });
    expect(state.scans.houses).toEqual([{ realm: long, faction: "Alliance", at: START + 1500, outcome: "refused" }]);
    expect(state.scans.waiting).toBeNull();
  });
});

describe("registration", () => {
  test("happens at the first upload only: turning on, reads and a save with nothing new never register", async () => {
    const f = await sending();
    await f.call("foreverwowcraft.state", { installationId: f.forever.id });
    await f.call("system.diagnostics");
    await after(f, 600_000);
    expect(f.pipe.requests).toEqual([]);
    expect((await f.call("foreverwowcraft.state", {})).identity).toBe(false);

    await saved(f);
    await saved(f, RESCANNED.replace('["t"] = 1796000250', '["t"] = 1796000900'));
    expect(f.pipe.to("/v1/register")).toHaveLength(1);
    expect((await f.call("foreverwowcraft.state", {})).identity).toBe(true);
  });

  test("keeps the identity in a file only the user can read, and never logs the token", async () => {
    const logged = spyOn(console, "error");
    try {
      const f = await sending();
      await saved(f);
      const file = join(f.fwcRoot, "identity.json");
      expect(statSync(file).mode & 0o777).toBe(0o600);
      const token = scans(f)[0]!.headers.Authorization!.replace("Bearer ", "");
      expect(readFileSync(file, "utf8")).toContain(token);
      const lines = logged.mock.calls.map((call) => call.map(String).join(" ")).join("\n");
      expect(lines).toContain("registered");
      expect(lines).not.toContain(token);
      expect(JSON.stringify(await f.call("system.diagnostics"))).not.toContain(token);
    } finally {
      logged.mockRestore();
    }
  });

  test("a token the pipe no longer knows registers again and retries once", async () => {
    const f = await sending();
    await saved(f);
    f.pipe.forgetTokens();
    f.pipe.requests.length = 0;
    await saved(f, RESCANNED.replace('["t"] = 1796000250', '["t"] = 1796000900'));
    expect(f.pipe.requests.map((r) => r.path)).toEqual(["/v1/scans", "/v1/register", "/v1/scans"]);
    expect(f.pipe.requests[0]!.headers.Authorization).not.toBe(f.pipe.requests[2]!.headers.Authorization);
  });

  test("a 429 is waited out for its Retry-After, then the next save registers", async () => {
    const f = await sending();
    f.pipe.queue("/v1/register", { status: 429, retryAfter: 300 });
    await saved(f);
    expect(paths(f)).toEqual(["/v1/register"]);

    // A save during the wait goes once the wait is over, registering again then, once.
    await f.save(f.forever, SAVED);
    await after(f, 1500);
    await after(f, 298_499);
    expect(paths(f)).toEqual(["/v1/register"]);
    await after(f, 1);
    expect(paths(f)).toEqual(["/v1/register", "/v1/register", "/v1/scans", "/v1/scans"]);
  });

  test("a 429 naming no wait holds registering off for an hour", async () => {
    const f = await sending();
    f.pipe.queue("/v1/register", { status: 429 });
    await saved(f);
    await f.save(f.forever, SAVED);
    await after(f, 3_599_999);
    expect(paths(f)).toEqual(["/v1/register"]);
    await after(f, 1);
    expect(paths(f).filter((p) => p === "/v1/register")).toHaveLength(2);
  });

  test("X forgets the identity, and the next upload registers anew", async () => {
    const f = await sending();
    await saved(f);
    const first = scans(f)[0]!.headers.Authorization;
    expect(await f.call("foreverwowcraft.forgetIdentity")).toEqual({ forgotten: true });
    expect(existsSync(join(f.fwcRoot, "identity.json"))).toBe(false);
    expect((await f.call("foreverwowcraft.state", {})).identity).toBe(false);
    expect(f.events.at(-1)).toBe("foreverwowcraft.changed");
    expect(await f.call("foreverwowcraft.forgetIdentity")).toEqual({ forgotten: false });

    await saved(f, RESCANNED.replace('["t"] = 1796000250', '["t"] = 1796000900'));
    expect(f.pipe.to("/v1/register")).toHaveLength(2);
    expect(scans(f).at(-1)!.headers.Authorization).not.toBe(first);
  });
});

describe("failures", () => {
  test("a pipe out of reach is tried again after 30 s, doubling to 15 minutes, and shows as a waiting scan", async () => {
    const f = await sending();
    f.pipe.queue("/v1/register", ...Array.from({ length: 7 }, () => ({ down: true as const })));
    await saved(f);
    expect(paths(f)).toEqual(["/v1/register"]);
    const waiting = (await f.call("foreverwowcraft.state", { installationId: f.forever.id })).scans.waiting;
    expect(waiting).toEqual({ reason: "unreachable", since: START + 1500, retryAt: START + 1500 + 30_000 });
    expect((await f.call("system.diagnostics")).foreverWowCraft.installations[0].scans.waiting).toEqual(waiting);

    for (const wait of [30, 60, 120, 240, 480, 900, 900]) {
      const before = f.pipe.requests.length;
      await after(f, wait * 1000 - 1);
      expect(f.pipe.requests.length).toBe(before);
      await after(f, 1);
      expect(f.pipe.requests.length).toBeGreaterThan(before);
    }
    // The pipe is back: the scans went up, and nothing waits.
    expect(scans(f)).toHaveLength(2);
    expect((await f.call("foreverwowcraft.state", { installationId: f.forever.id })).scans.waiting).toBeNull();
  });

  test("a refused scan is tried again too, and shows as refused", async () => {
    const f = await sending();
    f.pipe.queue("/v1/scans", { status: 400, body: { error: "no items" } });
    await saved(f);
    expect(scans(f)).toHaveLength(2);
    const state = await f.call("foreverwowcraft.state", { installationId: f.forever.id });
    expect(state.scans.waiting).toMatchObject({ reason: "refused", retryAt: START + 1500 + 30_000 });
    expect(state.scans.houses.find((h: any) => h.faction === "Alliance").outcome).toBe("refused");
    await after(f, 30_000);
    expect(scans(f)).toHaveLength(3);
    expect((await f.call("foreverwowcraft.state", { installationId: f.forever.id })).scans.waiting).toBeNull();
  });

  test("a 429 on a scan is waited out, and the scan goes with the next save", async () => {
    const f = await sending();
    f.pipe.queue("/v1/scans", { status: 429, retryAfter: 120 });
    await saved(f);
    expect(scans(f)).toHaveLength(1);
    expect((await f.call("foreverwowcraft.state", { installationId: f.forever.id })).scans.waiting).toMatchObject({
      reason: "tooSoon",
      retryAt: START + 1500 + 120_000,
    });
    // Not on its own.
    await after(f, 600_000);
    expect(scans(f)).toHaveLength(1);
    await saved(f);
    expect(scans(f)).toHaveLength(3);
  });

  test("a save during a 429's wait goes once the wait is over; with no Retry-After the wait is 60 s", async () => {
    const f = await sending();
    f.pipe.queue("/v1/scans", { status: 429 });
    await saved(f);
    await saved(f);
    expect(scans(f)).toHaveLength(1);
    await after(f, 60_000 - 1500 - 1);
    expect(scans(f)).toHaveLength(1);
    await after(f, 1);
    expect(scans(f)).toHaveLength(3);
  });
});

describe("freshness", () => {
  test("learns from a 201, writes Fresh.lua, and skips a scan inside the window without a request", async () => {
    const f = await sending();
    await saved(f);
    const fresh = luaGlobals(f.kept(f.forever, "Fresh.lua")).FWCS_FRESH;
    expect(fresh).toMatchObject({ fresh: 600, houses: { CAMWOWEU4Realm1PvE: { Alliance: { newest: 1796000100 } } } });
    expect(f.addonFile(f.forever, "ForeverWowCraftPlans", "Fresh.lua")).toBe(f.kept(f.forever, "Fresh.lua"));

    f.pipe.requests.length = 0;
    await saved(f, RESCANNED);
    expect(f.pipe.requests).toEqual([]);
    const state = await f.call("foreverwowcraft.state", { installationId: f.forever.id });
    expect(state.scans.houses.find((h: any) => h.faction === "Alliance")).toEqual({
      realm: "CAMWOWEU4Realm1PvE",
      faction: "Alliance",
      at: START + 3000,
      outcome: "notNeeded",
    });
    // Dealt with: the same scan isn't looked at again.
    expect(Object.keys(JSON.parse(f.kept(f.forever, "sent.json")!))).toHaveLength(2);
  });

  test("learns from a 200 as from a 201", async () => {
    const f = await sending();
    f.pipe.queue("/v1/scans", { status: 200, body: { id: 7, new: false } });
    await saved(f);
    expect(luaGlobals(f.kept(f.forever, "Fresh.lua")).FWCS_FRESH.houses).toEqual({
      CAMWOWEU4Realm1PvE: { Alliance: { newest: 1796000100 } },
    });
    expect((await f.call("foreverwowcraft.state", { installationId: f.forever.id })).scans.houses[0].outcome).toBe("taken");
  });

  test("a 409 sets the house's newest and the window, and the scan counts as dealt with", async () => {
    const f = await sending();
    f.pipe.setFresh(900);
    f.pipe.seed("CAMWOWEU4Realm1PvE|Alliance", 1796000000);
    await saved(f);
    const fresh = luaGlobals(f.kept(f.forever, "Fresh.lua")).FWCS_FRESH;
    expect(fresh.fresh).toBe(900);
    expect(fresh.houses).toEqual({ CAMWOWEU4Realm1PvE: { Alliance: { newest: 1796000000 } } });
    expect((await f.call("foreverwowcraft.state", { installationId: f.forever.id })).scans.houses[0]).toMatchObject({
      faction: "Alliance",
      outcome: "notNeeded",
    });
    f.pipe.requests.length = 0;
    await saved(f);
    expect(f.pipe.requests).toEqual([]);
  });
});

describe("the source and the installations", () => {
  test("turning the source off stops every watch, timer and request", async () => {
    const f = await sending();
    f.pipe.queue("/v1/register", { down: true });
    await saved(f);
    expect(f.watching()).toBeGreaterThan(0);
    await turn(f, false);
    expect(f.watching()).toBe(0);
    expect(f.timers.pending()).toEqual([]);
    f.pipe.requests.length = 0;
    await f.save(f.forever, RESCANNED);
    await after(f, 3_600_000);
    expect(f.pipe.requests).toEqual([]);
  });

  test("two Forever installations share one identity, and an unreachable one is skipped until it's back", async () => {
    const f = await sending({ foreverCount: 2 }, (g) => g.forevers);
    const [first, second] = f.forevers as [WowInstallation, WowInstallation];
    f.out.add(second.id);
    await f.save(second, RESCANNED);
    await saved(f, SAVED, first);
    expect(scans(f).map((r) => r.text)).toEqual(UPSTREAM.map((u) => u.text));

    f.out.delete(second.id);
    await saved(f, RESCANNED, second);
    expect(f.pipe.to("/v1/register")).toHaveLength(1);
    expect(new Set(scans(f).map((r) => r.headers.Authorization)).size).toBe(1);
    // The second installation keeps its own marks: both its scans went to the pipe, which found the
    // Alliance one not needed and had the Horde one already.
    expect(scans(f)).toHaveLength(4);
    expect(Object.keys(JSON.parse(f.kept(second, "sent.json")!))).toHaveLength(2);
  });

  test("the Scanner view and diagnostics show each house's last scan", async () => {
    const f = await sending();
    await saved(f);
    const houses = [
      { realm: "CAMWOWEU4Realm1PvE", faction: "Alliance", at: START + 1500, outcome: "taken" },
      { realm: "CAMWOWEU4Realm1PvE", faction: "Horde", at: START + 1500, outcome: "taken" },
    ];
    // Both scans taken: 4 items priced at Alliance, 1 at Horde.
    const shared = { scans: 2, prices: 5, places: 0 };
    expect((await f.call("foreverwowcraft.state", { installationId: f.forever.id })).scans).toEqual({ houses, waiting: null, shared });
    const diagnostics = (await f.call("system.diagnostics")).foreverWowCraft;
    expect(diagnostics.identity).toBe(true);
    expect(diagnostics.installations[0].scans).toEqual({ houses, waiting: null, shared });
  });

  test("the totals count only scans the pipe took, and a scans file from before them starts at 0", async () => {
    const f = await sending();
    writeFileSync(f.keptPath(f.forever, "scans.json"), JSON.stringify({ houses: [], waiting: null }));
    expect((await f.call("foreverwowcraft.state", { installationId: f.forever.id })).scans!.shared).toEqual({ scans: 0, prices: 0, places: 0 });
    await saved(f);
    await f.save(f.forever, SAVED);
    await after(f, 3_600_000);
    // The same scans again are marked sent: nothing more is counted.
    expect((await f.call("foreverwowcraft.state", { installationId: f.forever.id })).scans!.shared).toEqual({ scans: 2, prices: 5, places: 0 });
  });
});

describe("a test fixture's saved file and the project's pipe", () => {
  /** A saved file holding scans and sightings, each marked WOWDECK_FIXTURE. */
  const SIGHTINGS = readFileSync(join(FIXTURES, "ForeverWowCraftScanner-sightings.lua"), "utf8");

  test("its scans and sightings are never sent when the pipe's address is the project's, and nothing spins", async () => {
    const f = await sending({ pipeBase: DEFAULT_FWC_PIPE });
    await saved(f, SAVED);
    await saved(f, SIGHTINGS);
    // Past the next looks at the sightings (every 600 s).
    await after(f, 3 * 600_000);
    expect(f.sends).toEqual([]);
    expect(f.pipe.requests).toEqual([]);
    // Only the next look waits: no round set for now, over and over.
    expect(f.timers.pending().every((ms) => ms > 0)).toBe(true);
  });

  test("the same files go to any other pipe", async () => {
    const f = await sending();
    await saved(f, SAVED);
    await saved(f, SIGHTINGS);
    await after(f, 600_000);
    expect(paths(f)).toEqual(expect.arrayContaining(["/v1/register", "/v1/scans", "/v1/vendors"]));
  });
});
