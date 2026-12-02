/**
 * A card comes back without a restart (#377): the engine watches the
 * removable media folder, and a mount or unmount there checks every
 * installation's availability again. installations.changed goes out only
 * when one flipped. The real engine, serving, with WoW on a fake card under
 * a temporary media folder; the watcher and its clock are fakes the test
 * drives, so nothing waits on the wall clock.
 */

import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { RpcEvent } from "../src/api/contracts";
import { assembleEngine, configFromEnv, type EngineConfig } from "../src/engine";
import { loadCassette, ReplayNetwork } from "./providers/cassette";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

type Task = () => void | Promise<void>;

/** Timers that run only when the test advances them. */
function manualTimers() {
  let now = 0;
  const tasks = new Map<Task, number>();
  return {
    clock: {
      setTimeout(task: Task, ms: number) {
        tasks.set(task, now + ms);
        return task;
      },
      clearTimeout(task: unknown) {
        tasks.delete(task as Task);
      },
    },
    pending: () => tasks.size,
    async advance(ms: number) {
      const until = now + ms;
      for (;;) {
        const next = [...tasks].sort(([, a], [, b]) => a - b)[0];
        if (!next || next[1] > until) break;
        tasks.delete(next[0]);
        now = next[1];
        await next[0]();
        // Let the probes and the announcement they start settle.
        for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
      }
      now = until;
    },
  };
}

const PRODUCT: Record<string, string> = { _retail_: "wow", _classic_era_: "wow_classic_era" };

/** WoW at `<card>/World of Warcraft` with Retail and Classic Era, one addon folder each. */
function writeWow(card: string): void {
  const wowRoot = join(card, "World of Warcraft");
  for (const [flavor, folder] of [["_retail_", "RetailOnly"], ["_classic_era_", "EraOnly"]] as const) {
    const addon = join(wowRoot, flavor, "Interface", "AddOns", folder);
    mkdirSync(addon, { recursive: true });
    writeFileSync(join(addon, `${folder}.toc`), `## Title: ${folder}\n## Interface: 110002\n`);
    writeFileSync(join(wowRoot, flavor, ".flavor.info"), `Product Flavor!STRING:0\n${PRODUCT[flavor]}\n`);
  }
  writeFileSync(join(wowRoot, ".build.info"), "Product!STRING:0|Version!STRING:0\nwow|11.0.2\nwow_classic_era|1.15.7\n");
}

/** What a fixture sets up before the engine it serves starts. */
interface CardSetup {
  /** Start with the card out (a first engine found its installations); `out` is where the card's folder lies meanwhile. */
  startOut?: (out: string) => void;
  /** The companion addon (WowUp) in Retail's AddOns. */
  companion?: boolean;
}

/**
 * The engine serving, with WoW on a card at `<media>/deck/SD`. `takeOut`
 * and `putBack` move the card's folder the way an unmount and a mount do,
 * and tell the watcher on the user's media folder, as inotify would.
 */
async function cardFixture(setup: CardSetup = {}) {
  const root = mkdtempSync(join(tmpdir(), "wowdeck-card-back-"));
  roots.push(root);
  const homeDir = join(root, "deck");
  const media = join(root, "media");
  const userMedia = join(media, "deck");
  const card = join(userMedia, "SD");
  const out = join(root, "SD.out");
  writeWow(card);
  if (setup.companion) {
    mkdirSync(join(retailIn(card), "Interface", "AddOns", "WowUp"));
    writeFileSync(join(retailIn(card), "Interface", "AddOns", "WowUp", "WowUp.toc"), "## Title: WowUp\n## Interface: 110002\n");
  }
  const timers = manualTimers();
  const watched = new Map<string, (name: string | null) => void>();
  const events: RpcEvent[] = [];
  const base = configFromEnv({ HOME: homeDir, WOWDECK_DATA_DIR: join(root, "data") }, "9.9.9");
  // The fixture's folders aren't in the cassette: each check of an
  // installation asks for their fingerprints once, and that miss counts it.
  const network = new ReplayNetwork(await loadCassette("wowup-hub"));
  const config: EngineConfig = {
    ...base,
    network,
    now: () => Date.UTC(2026, 10, 1),
    out: (line) => {
      const message = JSON.parse(line) as RpcEvent;
      if ("event" in message) events.push(message);
    },
    removableMedia: {
      root: media,
      clock: timers.clock,
      watchDirectory: (path, onChange) => {
        watched.set(path, onChange);
        return { close: () => watched.delete(path) };
      },
    },
  };
  if (setup.startOut) {
    await assembleEngine(config).start();
    renameSync(card, out);
    setup.startOut(out);
  }
  const engine = assembleEngine(config);
  await engine.start();
  let end!: () => void;
  const ended = new Promise<void>((resolve) => (end = resolve));
  const serving = engine.serve((async function* () { await ended; })());
  // The watch looks at the media folder before it watches it.
  for (let i = 0; i < 200 && !watched.has(userMedia); i++) await new Promise((r) => setImmediate(r));
  const notify = (path: string) => watched.get(dirname(path))?.(basename(path));
  const { installations } = await engine.call("installations.list", {});
  const changed = () => events.filter((e) => e.event === "installations.changed");
  return {
    engine,
    timers,
    watched,
    media,
    userMedia,
    card,
    out,
    retail: installations.find((i) => i.gameType === "retail")!.id,
    era: installations.find((i) => i.gameType === "classic_era")!.id,
    events,
    changed,
    checks: () => network.misses.filter((miss) => miss.includes("/addons/fingerprint")).length,
    takeOut() {
      renameSync(card, out);
      notify(card);
    },
    /** Put the card back at `at`; `tell: false` mounts it with no event, as if the watch missed it. */
    putBack(at = card, { tell = true } = {}) {
      renameSync(out, at);
      if (tell) notify(at);
    },
    async close() {
      end();
      await serving;
    },
  };
}

/** Retail's flavor folder on the card, or where it lies while the card is out. */
const retailIn = (card: string) => join(card, "World of Warcraft", "_retail_");

test("taking the card out and putting it back announces each flip with the new availability", async () => {
  const f = await cardFixture();
  try {
    expect(f.watched.has(f.userMedia)).toBe(true);

    f.takeOut();
    await f.timers.advance(5_000);
    const out = f.changed();
    expect(out).toHaveLength(1);
    expect(out[0]!.params).toMatchObject({
      installations: [
        { id: f.retail, availability: "notInserted" },
        { id: f.era, availability: "notInserted" },
      ],
    });

    f.putBack();
    await f.timers.advance(5_000);
    const back = f.changed();
    expect(back).toHaveLength(2);
    expect(back[1]!.params).toMatchObject({
      installations: [
        { id: f.retail, availability: "available" },
        { id: f.era, availability: "available" },
      ],
    });
  } finally {
    await f.close();
  }
});

test("a mount that flips nothing announces nothing, and no timer keeps polling", async () => {
  const f = await cardFixture();
  try {
    mkdirSync(join(f.userMedia, "USB"));
    f.watched.get(f.userMedia)?.("USB");
    await f.timers.advance(60_000);
    expect(f.changed()).toEqual([]);
    expect(f.timers.pending()).toBe(0);
  } finally {
    await f.close();
  }
});

test("a card mounted under a new path is found again by Find WoW; the old entries stay, not inserted", async () => {
  const f = await cardFixture();
  try {
    f.takeOut();
    f.putBack(join(f.userMedia, "SD-renamed"));
    await f.timers.advance(5_000);

    const { installations } = await f.engine.call("installations.detect", {});

    const byId = new Map(installations.map((i) => [i.id, i]));
    expect(byId.get(f.retail)?.availability).toBe("notInserted");
    expect(byId.get(f.era)?.availability).toBe("notInserted");
    const found = installations.filter((i) => i.id !== f.retail && i.id !== f.era);
    expect(found.map((i) => [i.gameType, i.availability, i.path])).toEqual([
      ["retail", "available", join(f.userMedia, "SD-renamed", "World of Warcraft", "_retail_")],
      ["classic_era", "available", join(f.userMedia, "SD-renamed", "World of Warcraft", "_classic_era_")],
    ]);
    expect(await f.engine.call("addons.list", { installationId: found[0]!.id })).toMatchObject({
      addons: [{ name: "RetailOnly" }],
    });

    await f.engine.call("installations.remove", { installationId: f.retail });
    expect((await f.engine.call("installations.list", {})).installations.map((i) => i.id)).not.toContain(f.retail);
  } finally {
    await f.close();
  }
});

test("a check skipped while the card was out runs once when it's back, and only once", async () => {
  const f = await cardFixture();
  try {
    f.takeOut();
    await f.timers.advance(5_000);
    await f.engine.call("addons.updateSummary", { refresh: true });
    const skipped = f.checks();

    f.putBack();
    await f.timers.advance(5_000);
    const resumed = f.checks() - skipped;

    mkdirSync(join(f.userMedia, "USB"));
    f.watched.get(f.userMedia)?.("USB");
    await f.timers.advance(5_000);
    expect(f.checks() - skipped).toBe(resumed);

    // What one check of both installations costs, for comparison.
    await f.engine.call("addons.updateSummary", { refresh: true });
    const one = f.checks() - skipped - resumed;
    expect(one).toBeGreaterThan(0);
    expect(resumed).toBe(one);
  } finally {
    await f.close();
  }
});

test("a card out and back with no check missed runs no check", async () => {
  const f = await cardFixture();
  try {
    const before = f.checks();
    f.takeOut();
    await f.timers.advance(5_000);
    f.putBack();
    await f.timers.advance(5_000);
    expect(f.changed()).toHaveLength(2);
    expect(f.checks()).toBe(before);
  } finally {
    await f.close();
  }
});

test("the watch closes with the engine", async () => {
  const f = await cardFixture();
  await f.close();
  expect(f.watched.size).toBe(0);
});

/** Settle the work an event or a call started without waiting for it. */
async function settle(): Promise<void> {
  for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r));
}

test("the WTF recovery skipped at startup runs when the card is back, before a backup can act on it", async () => {
  const f = await cardFixture({
    // A restore stopped halfway: the old WTF folder set aside, the new one never in place.
    startOut: (out) => {
      mkdirSync(join(retailIn(out), "WTF-pre-restore-1"));
      writeFileSync(join(retailIn(out), "WTF-pre-restore-1", "Config.wtf"), 'SET portal "EU"\n');
    },
  });
  try {
    expect(existsSync(join(retailIn(f.out), "WTF-pre-restore-1"))).toBe(true);

    // Back, and a backup asked for before any mount event: the backup reads the healed folder.
    f.putBack(f.card, { tell: false });
    await f.engine.call("wtf.create", { installationId: f.retail });
    for (let i = 0; i < 100 && !f.events.some((e) => e.event === "wtf.completed"); i++) await settle();

    expect(existsSync(join(retailIn(f.card), "WTF", "Config.wtf"))).toBe(true);
    expect(existsSync(join(retailIn(f.card), "WTF-pre-restore-1"))).toBe(false);
    const completed = f.events.find((e) => e.event === "wtf.completed");
    expect(completed?.params).toMatchObject({ installationId: f.retail, error: null });
  } finally {
    await f.close();
  }
});

test("a card out and back after a startup recovery that ran heals nothing again", async () => {
  const f = await cardFixture();
  try {
    f.takeOut();
    await f.timers.advance(5_000);
    // Left while the card was out: a recovery run on the way back would move it.
    mkdirSync(join(retailIn(f.out), "WTF-pre-restore-1"));
    f.putBack();
    await f.timers.advance(5_000);
    expect(existsSync(join(retailIn(f.card), "WTF-pre-restore-1"))).toBe(true);
  } finally {
    await f.close();
  }
});

/** Where the companion data addon is written in Retail's AddOns. */
const companionData = (card: string) => join(retailIn(card), "Interface", "AddOns", "wowup_data_addon");

test("a Companion sync skipped while the card was out runs when it's back", async () => {
  const f = await cardFixture({ companion: true });
  try {
    f.takeOut();
    await f.timers.advance(5_000);
    // A provider toggle regenerates every installation's companion data.
    await f.engine.call("providers.setEnabled", { providerId: "TukUI", enabled: false });
    await settle();
    expect(existsSync(companionData(f.out))).toBe(false);

    f.putBack();
    await f.timers.advance(5_000);
    expect(existsSync(companionData(f.card))).toBe(true);
  } finally {
    await f.close();
  }
});

test("a card out and back with no Companion sync skipped writes none", async () => {
  const f = await cardFixture({ companion: true });
  try {
    f.takeOut();
    await f.timers.advance(5_000);
    f.putBack();
    await f.timers.advance(5_000);
    expect(existsSync(companionData(f.card))).toBe(false);
  } finally {
    await f.close();
  }
});

test("Find WoW finds a card mounted straight in the media folder, as older SteamOS mounts it", async () => {
  const f = await cardFixture();
  try {
    const old = join(f.media, "mmcblk0p1");
    writeWow(old);

    const { installations } = await f.engine.call("installations.detect", {});

    expect(installations.filter((i) => i.path.startsWith(old)).map((i) => [i.gameType, i.availability])).toEqual([
      ["retail", "available"],
      ["classic_era", "available"],
    ]);
  } finally {
    await f.close();
  }
});
