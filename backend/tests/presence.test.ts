/**
 * What is there now (Presence; GLOSSARY: Card, Unavailable installation;
 * ADR 0025): one answer to whether a folder can be reached and, on a card,
 * whether that is its own card. Cards are the shared card fixture. A read
 * that blocks as one on a dead mount does is a named pipe nobody writes to.
 */

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { Presence, type PresenceOptions } from "../src/wow/cards/Presence";
import { CARD_ID, card } from "./helpers/card";

const OTHER_CARD_ID = "0b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b";

/** The card a folder has to be on: the one with this id, or, for null, one with no marker. */
const on = (cardId: string | null) => (id: string | null) => id === cardId;

const consoleError = console.error;
const logs: string[] = [];
const roots: string[] = [];
const pipes: string[] = [];
beforeEach(() => {
  logs.length = 0;
  console.error = (...args: unknown[]) => void logs.push(args.join(" "));
});
afterEach(async () => {
  // Blocked reads would outlive their test.
  for (const pipe of pipes.splice(0)) await answer(pipe);
  console.error = consoleError;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture(options: Partial<PresenceOptions> = {}) {
  const root = mkdtempSync(join(tmpdir(), "wowdeck-presence-"));
  roots.push(root);
  const presence = new Presence({ homeDir: "/home/deck", removableMedia: join(root, "run/media"), mountId: async () => null, ...options });
  return { root, presence };
}

/** Make `c`'s marker block whoever reads it; answers the marker's text. */
function block(c: ReturnType<typeof card>): string {
  const marker = join(c.wowFolder, "wowdeck.json");
  const text = readFileSync(marker, "utf8");
  rmSync(marker);
  expect(Bun.spawnSync(["mkfifo", marker]).exitCode).toBe(0);
  pipes.push(marker);
  return text;
}

/** Let the reads blocked on `pipe` go, with `text` as what they read. */
async function answer(pipe: string, text = ""): Promise<void> {
  await Bun.spawn(["sh", "-c", 'exec 3<>"$0"; rm "$0"; printf %s "$1" >&3; sleep 0.1', pipe, text]).exited;
}

test("a folder on a card is there only with its own card in; asked by path alone, with any", async () => {
  const { root, presence } = fixture();
  const c = card({ root });

  expect(await presence.folder(c.wowFolder, on(CARD_ID))).toBe("available");
  expect(await presence.folder(c.wowFolder, on(OTHER_CARD_ID))).toBe("notInserted");
  expect(await presence.folder(c.wowFolder, on(null))).toBe("notInserted");
  expect(await presence.folder(c.wowFolder)).toBe("available");
  c.unmount();
  expect(await presence.folder(c.wowFolder, on(CARD_ID))).toBe("notInserted");
  const unmarked = card({ root, label: "Unmarked", marker: null });
  expect(await presence.folder(unmarked.wowFolder, on(null))).toBe("available");
  expect(await presence.folder(unmarked.wowFolder, on(CARD_ID))).toBe("notInserted");
});

test("a folder off the removable drives is on no card: asked for on one, it isn't there", async () => {
  const { root, presence } = fixture();
  mkdirSync(join(root, "home"));

  expect(await presence.folder(join(root, "home"))).toBe("available");
  expect(await presence.folder(join(root, "home"), on(CARD_ID))).toBe("unavailable");
  expect(await presence.folder(join(root, "home"), on(null))).toBe("available");
  expect(await presence.cardOn(join(root, "home"))).toBeNull();
});

test("the card a path is on is its marker's: none for a card without one, no answer from a dead mount", async () => {
  const { root, presence } = fixture({ timeoutMs: 50 });
  const c = card({ root });
  const unmarked = card({ root, label: "Unmarked", marker: null });
  const straight = card({ root, label: "mmcblk0p1", straightInMedia: true, cardId: OTHER_CARD_ID });

  expect(await presence.cardOn(join(c.wowFolder, "_retail_"))).toMatchObject({ mount: c.mount, wowFolder: c.wowFolder, marker: { cardId: CARD_ID } });
  expect(await presence.cardOn(unmarked.wowFolder)).toBeNull();
  expect((await presence.cardOn(straight.wowFolder))?.marker.cardId).toBe(OTHER_CARD_ID);
  block(c);
  expect(await presence.cardOn(c.wowFolder)).toBeUndefined();
});

test("a drive that doesn't answer keeps no other card from being listed", async () => {
  const { root, presence } = fixture({ timeoutMs: 50 });
  block(card({ root }));
  const other = card({ root, label: "Other", cardId: OTHER_CARD_ID });

  expect((await presence.cards()).map(({ mount, marker }) => [basename(mount), marker.cardId])).toEqual([["Other", OTHER_CARD_ID]]);
  // The dead one's last read still blocks: it isn't scanned, and nothing on it is read.
  expect(await presence.drives()).toMatchObject({ answering: [other.mount], silent: [join(root, "run/media/deck/WoWCard")] });
  const { readable } = await presence.drives();
  expect(readable(other.wowFolder)).toBe(true);
  expect(readable(join(root, "run/media/deck/WoWCard/World of Warcraft"))).toBe(false);
  expect(readable("/home/deck/Games")).toBe(true);
});

test("what is behind SteamOS's link to a card is readable when the card answers, and a link to a dead one isn't", async () => {
  const { root, presence } = fixture({ timeoutMs: 50 });
  const c = card({ root });
  const other = card({ root, label: "Other", cardId: OTHER_CARD_ID });
  const media = join(root, "run/media");
  symlinkSync(c.mount, join(media, "mmcblk0p1"));
  symlinkSync(join("deck", "Other"), join(media, "Other"));
  symlinkSync(join(media, "deck/Gone"), join(media, "Gone"));
  symlinkSync(join(root, "home"), join(media, "home"));
  // A link may lead to another; one that leads to itself leads nowhere.
  symlinkSync(join(media, "mmcblk0p1"), join(media, "Again"));
  symlinkSync(join(media, "Loop"), join(media, "Loop"));

  const drives = await presence.drives();
  // A link is no drive of its own: a scan would find everything on the card twice.
  expect(drives.answering).toEqual([other.mount, c.mount]);
  expect(drives.silent.sort()).toEqual([join(media, "Gone"), join(media, "Loop")]);
  for (const name of ["mmcblk0p1", "Again", "Other", "home"]) expect(drives.readable(join(media, name, "World of Warcraft"))).toBe(true);
  expect(drives.readable(join(media, "Gone/World of Warcraft"))).toBe(false);

  block(c);
  expect(await presence.cards()).toHaveLength(1);
  const dead = await presence.drives();
  expect(dead.silent.sort()).toEqual([c.mount, ...["Again", "Gone", "Loop", "mmcblk0p1"].map((name) => join(media, name))].sort());
  expect(dead.readable(join(media, "mmcblk0p1/World of Warcraft"))).toBe(false);
});

test("a drive that answers after its time was slow, not dead: listeners hear it once it does", async () => {
  const { root, presence } = fixture({ timeoutMs: 50 });
  const c = card({ root });
  const text = block(c);
  let heard = 0;
  const late = new Promise<void>((resolve) => void presence.onLate(() => {
    heard++;
    resolve();
  }));

  expect(await presence.folder(c.wowFolder, on(CARD_ID))).toBe("notInserted");
  expect(heard).toBe(0);
  await answer(pipes.pop()!, text);
  await late;
  expect(heard).toBe(1);
  // Never which drive: its path and its card id are the player's.
  // (The test before may have let its own blocked drive go only now.)
  expect(new Set(logs)).toEqual(new Set(['{"component":"presence","drive":"slow"}']));
});

test("a dead mount asked again and again holds one file thread, and a card mounted anew at its path is in at once", async () => {
  let mountId = "41";
  const { root, presence } = fixture({ mountId: async () => mountId, timeoutMs: 20 });
  const c = card({ root });
  const text = block(c);
  const marker = pipes.pop()!;

  // One more than the engine has file threads: were each to hold one, no file would answer any more.
  const asked = await Promise.all(Array.from({ length: navigator.hardwareConcurrency + 1 }, () => presence.folder(c.wowFolder, on(CARD_ID))));
  const again = await presence.folder(c.wowFolder, on(CARD_ID));
  const alive = await Promise.race([stat(root).then(() => true), Bun.sleep(1_000).then(() => false)]);
  // The dead mount's read still blocks; the card is mounted anew.
  renameSync(marker, join(root, "pipe"));
  pipes.push(join(root, "pipe"));
  writeFileSync(marker, text);
  mountId = "42";
  const anew = alive && (await presence.folder(c.wowFolder, on(CARD_ID)));

  // Let the blocked reads go before anything is asserted, or they outlive the test.
  await answer(pipes.pop()!);
  expect(new Set(asked)).toEqual(new Set(["notInserted"]));
  expect(again).toBe("notInserted");
  expect(alive).toBe(true);
  expect(anew).toBe("available");
});

test("a card mounted anew after a dead one is in at once through SteamOS's link too", async () => {
  let mountId = "41";
  const media = (root: string) => join(root, "run/media");
  // The link itself is on /run, whose mount stays the same whichever card is in.
  const { root, presence } = fixture({ mountId: async (path) => (path.startsWith(`${media(root)}/deck/`) ? mountId : "25"), timeoutMs: 20 });
  const c = card({ root });
  const link = join(media(root), "mmcblk0p1");
  symlinkSync(c.mount, link);
  const behind = join(link, basename(c.wowFolder));
  const text = block(c);
  const marker = pipes.pop()!;

  const dead = await presence.folder(behind, on(CARD_ID));
  renameSync(marker, join(root, "pipe"));
  pipes.push(join(root, "pipe"));
  writeFileSync(marker, text);
  mountId = "42";
  const anew = await presence.folder(behind, on(CARD_ID));

  await answer(pipes.pop()!);
  expect(dead).toBe("notInserted");
  expect(anew).toBe("available");
});

test("a card asked for at its mount and through a link at once is named by the path each asked for", async () => {
  const { root, presence } = fixture();
  const c = card({ root });
  const link = join(root, "run/media/mmcblk0p1");
  symlinkSync(c.mount, link);

  // Three at once: the first is read at once, the others wait their turn together.
  const found = await Promise.all([presence.cardOn(c.mount), presence.cardOn(c.mount), presence.cardOn(link)]);
  expect(found.map((on) => on?.mount)).toEqual([c.mount, c.mount, link]);
});

/** Timers a test runs out by hand, and folder reads it answers by hand: each read takes as long as the test says. */
function byHand() {
  const timers = new Map<object, { task: () => void; ms: number }>();
  const reads: { path: string; answer: (there: boolean) => void }[] = [];
  return {
    options: {
      clock: {
        setTimeout: (task: () => void | Promise<void>, ms: number) => {
          const handle = {};
          timers.set(handle, { task: () => void task(), ms });
          return handle;
        },
        clearTimeout: (handle: unknown) => void timers.delete(handle as object),
      },
      isDirectory: (path: string) => new Promise<boolean>((answer) => reads.push({ path, answer })),
    },
    /** The time limits running now. */
    limits: () => [...timers.values()].map(({ ms }) => ms),
    runOut() {
      const due = [...timers.values()];
      timers.clear();
      for (const { task } of due) task();
    },
    /** The read under way, once there is one. */
    async read() {
      for (let i = 0; i < 1_000 && reads.length === 0; i++) await new Promise((r) => setImmediate(r));
      if (reads.length !== 1) throw new Error(`${reads.length} reads under way`);
      return reads.shift()!;
    },
    /** Let whatever is ready go on. */
    turns: async () => {
      for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
    },
  };
}

test("each read gets the whole time limit from its own start: folders waiting their turn on a healthy drive are all there", async () => {
  const drive = byHand();
  const { root, presence } = fixture(drive.options);
  const folders = ["a", "b", "c"].map((name) => join(root, "run/media/deck/Card", name));

  const asked = Promise.all(folders.map((folder) => presence.folder(folder)));
  for (const _ of folders) {
    const read = await drive.read();
    // One limit runs: the read's own. The others wait without one.
    expect(drive.limits()).toEqual([2_000]);
    read.answer(true);
  }

  expect(await asked).toEqual(["available", "available", "available"]);
});

test("a read that runs out answers everyone waiting for the drive, and whoever asks while it still blocks", async () => {
  const drive = byHand();
  const { root, presence } = fixture(drive.options);
  const folder = (name: string) => presence.folder(join(root, "run/media/deck/Card", name));

  const asked = Promise.all([folder("a"), folder("b"), folder("c")]);
  const blocked = await drive.read();
  drive.runOut();
  expect(await asked).toEqual(["notInserted", "notInserted", "notInserted"]);
  expect(await folder("d")).toBe("notInserted");
  // Nothing more was started on it, and nothing waits.
  expect(drive.limits()).toEqual([]);

  blocked.answer(true);
  await drive.turns();
  const again = folder("a");
  (await drive.read()).answer(true);
  expect(await again).toBe("available");
});

test("a drive that answers late gets twice the time from then on, up to 16 s, so looking again ends", async () => {
  const drive = byHand();
  const { root, presence } = fixture(drive.options);
  let heard = 0;
  presence.onLate(() => void heard++);
  const limits: number[] = [];

  for (let look = 0; look < 5; look++) {
    const asked = presence.folder(join(root, "run/media/deck/Card/a"));
    const read = await drive.read();
    limits.push(...drive.limits());
    drive.runOut();
    expect(await asked).toBe("notInserted");
    read.answer(true);
    await drive.turns();
  }

  expect(limits).toEqual([2_000, 4_000, 8_000, 16_000, 16_000]);
  expect(heard).toBe(5);
});

test("a late answer is told whatever it says, also a card with no marker, and to a listener that comes after it", async () => {
  const { root, presence } = fixture({ timeoutMs: 50 });
  const c = card({ root });
  block(c);

  expect(await presence.cardOn(c.wowFolder)).toBeUndefined();
  // What it reads in the end is no marker. Another test file's leftover engine may log meanwhile.
  await answer(pipes.pop()!, "nothing WoWDeck wrote");
  for (let i = 0; i < 200 && !logs.some((line) => line.includes('"presence"')); i++) await Bun.sleep(10);

  let heard = 0;
  const stop = presence.onLate(() => void heard++);
  expect(heard).toBe(1);
  stop();
  // Told once: the next listener has nothing to catch up on.
  presence.onLate(() => void heard++);
  expect(heard).toBe(1);
});
