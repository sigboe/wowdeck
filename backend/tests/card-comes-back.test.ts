/**
 * A card comes back without a restart (#377): the engine watches the
 * removable media folder, and a mount or unmount there checks every
 * installation's availability again. installations.changed goes out only
 * when one flipped. The real engine, serving, with WoW on the shared card
 * fixture under a temporary media folder: a card set up by hand, with no
 * Battle.net or marker of WoWDeck's. The watcher and its clock are fakes
 * the test drives, so nothing waits on the wall clock.
 */

import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { RpcEvent } from "../src/api/contracts";
import { assembleEngine, configFromEnv, type EngineConfig } from "../src/engine";
import { card as cardOnDisk, mediaWatch } from "./helpers/card";
import { loadCassette, ReplayNetwork } from "./providers/cassette";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

/** What a fixture sets up before the engine it serves starts. */
interface CardSetup {
  /** Start with the card out (a first engine found its installations); `out` is where the card's folder lies meanwhile. */
  startOut?: (out: string) => void;
  /** The companion addon (WowUp) in Retail's AddOns. */
  companion?: boolean;
}

/** A card set up by hand at `<media>/deck/<label>`, with Retail and Classic Era, one addon folder each. */
const wowCard = (root: string, options: { label?: string; straightInMedia?: boolean; watch?: ReturnType<typeof mediaWatch> } = {}) =>
  cardOnDisk({ root, label: "SD", marker: null, battleNet: false, clients: ["_retail_", "_classic_era_"], ...options });

/**
 * The engine serving, with WoW on a card at `<media>/deck/SD`. `takeOut`
 * and `putBack` unmount and mount the card, and tell the watcher on the
 * user's media folder, as inotify would.
 */
async function cardFixture(setup: CardSetup = {}) {
  const root = mkdtempSync(join(tmpdir(), "wowdeck-card-back-"));
  roots.push(root);
  const homeDir = join(root, "deck");
  const watch = mediaWatch(root);
  const c = wowCard(root, { watch });
  const { media, userMedia, away: out } = c;
  const card = c.mount;
  if (setup.companion) {
    mkdirSync(join(retailIn(card), "Interface", "AddOns", "WowUp"));
    writeFileSync(join(retailIn(card), "Interface", "AddOns", "WowUp", "WowUp.toc"), "## Title: WowUp\n## Interface: 110002\n");
  }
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
    removableMedia: watch.removableMedia,
  };
  if (setup.startOut) {
    await assembleEngine(config).start();
    c.unmount({ tell: false });
    setup.startOut(out);
  }
  const engine = assembleEngine(config);
  await engine.start();
  let end!: () => void;
  const ended = new Promise<void>((resolve) => (end = resolve));
  const serving = engine.serve((async function* () { await ended; })());
  // The watch looks at the media folder before it watches it.
  await watch.ready(userMedia);
  const { installations } = await engine.call("installations.list", {});
  const changed = () => events.filter((e) => e.event === "installations.changed");
  return {
    engine,
    root,
    timers: watch,
    watch,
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
      c.unmount();
    },
    /** Put the card back at `at`; `tell: false` mounts it with no event, as if the watch missed it. */
    putBack(at = card, { tell = true } = {}) {
      c.mountAt(basename(at), { tell });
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
    expect(f.watch.watches(f.userMedia)).toBe(true);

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
    f.watch.notify(join(f.userMedia, "USB"));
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
    f.watch.notify(join(f.userMedia, "USB"));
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
    await settleUntil(() => f.changed().length === 2);
    expect(f.changed()).toHaveLength(2);
    expect(f.checks()).toBe(before);
  } finally {
    await f.close();
  }
});

test("the watch closes with the engine", async () => {
  const f = await cardFixture();
  await f.close();
  expect(f.watch.watches(f.userMedia) || f.watch.watches(f.media)).toBe(false);
});

/** Settle the work an event or a call started without waiting for it. */
async function settle(): Promise<void> {
  for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r));
}

/**
 * Settle until `done` holds, for work that ends with no event to wait on.
 * Bounded, so a check that never comes true fails at its expect.
 */
async function settleUntil(done: () => boolean): Promise<void> {
  for (let i = 0; i < 1_000 && !done(); i++) await settle();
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
    await settleUntil(() => f.events.some((e) => e.event === "wtf.completed"));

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
    // The catch-up runs the WTF recovery and the update check before the
    // Companion write, with no event at its end.
    await settleUntil(() => existsSync(companionData(f.card)));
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
    const old = wowCard(f.root, { label: "mmcblk0p1", straightInMedia: true }).mount;

    const { installations } = await f.engine.call("installations.detect", {});

    expect(installations.filter((i) => i.path.startsWith(old)).map((i) => [i.gameType, i.availability])).toEqual([
      ["retail", "available"],
      ["classic_era", "available"],
    ]);
  } finally {
    await f.close();
  }
});

test("a card too slow to answer while the engine started is on the list once it does, with nobody mounting anything", async () => {
  const root = mkdtempSync(join(tmpdir(), "wowdeck-card-slow-start-"));
  roots.push(root);
  const watch = mediaWatch(root);
  const c = cardOnDisk({ root, clients: ["_classic_era_"], watch });
  const marker = join(c.wowFolder, "wowdeck.json");
  const text = readFileSync(marker, "utf8");
  rmSync(marker);
  expect(Bun.spawnSync(["mkfifo", marker]).exitCode).toBe(0);
  const events: RpcEvent[] = [];
  const engine = assembleEngine({
    ...configFromEnv({ HOME: join(root, "deck"), WOWDECK_DATA_DIR: join(root, "data") }, "9.9.9"),
    network: new ReplayNetwork(await loadCassette("wowup-hub")),
    now: () => Date.UTC(2026, 11, 28),
    out: (line) => void events.push(JSON.parse(line) as RpcEvent),
    removableMedia: watch.removableMedia,
    availability: { timeoutMs: 100 },
  });
  await engine.start();
  const atStart = (await engine.call("installations.list", {})).installations;
  // The blocked read gets its answer before the engine serves: nobody listens yet.
  await Bun.spawn(["sh", "-c", 'exec 3<>"$0"; rm "$0"; printf %s "$1" >&3; sleep 0.2', marker, text]).exited;
  writeFileSync(marker, text);
  await Bun.sleep(100);

  let end!: () => void;
  const ended = new Promise<void>((resolve) => (end = resolve));
  const serving = engine.serve((async function* () { await ended; })());
  await watch.ready(c.userMedia);
  await watch.settle();

  const now = (await engine.call("installations.list", {})).installations;
  end();
  await serving;
  expect(atStart).toEqual([]);
  expect(now).toMatchObject([{ path: join(c.wowFolder, "_classic_era_"), availability: "available" }]);
  expect(events.find((e) => e.event === "installations.changed")?.params).toMatchObject({ installations: [{ id: now[0]!.id }] });
});
