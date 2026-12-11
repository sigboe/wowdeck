/**
 * The mount watch (#377) on its own: which folders it watches, when it
 * calls back, and that it never polls. A fake directory watch, mount table
 * and clock; the folders are real temporary ones.
 */

import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { MOUNT_FOLLOW_UP_MS, MOUNT_SETTLE_MS, watchMounts, type WatchDirectory, type WatchMountTable } from "../src/wow/installation/MountWatch";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

type Task = () => void | Promise<void>;

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "wowdeck-mount-watch-"));
  roots.push(root);
  let now = 0;
  const tasks = new Map<Task, number>();
  const watched = new Map<string, { change: (name: string | null) => void; fail: () => void }>();
  const watchDirectory: WatchDirectory = (path, change, fail) => {
    watched.set(path, { change, fail });
    return { close: () => watched.delete(path) };
  };
  const table = new Set<(target: string) => void>();
  const watchMountTable: WatchMountTable = (change) => {
    table.add(change);
    return { close: () => table.delete(change) };
  };
  let calls = 0;
  const media = join(root, "run", "media");
  const options = {
    root: media,
    watchDirectory,
    watchMountTable,
    clock: {
      setTimeout: (task: Task, ms: number) => {
        tasks.set(task, now + ms);
        return task;
      },
      clearTimeout: (task: unknown) => tasks.delete(task as Task),
    },
  };
  return {
    media,
    watched,
    /** Whether the mount table is followed now. */
    followsTable: () => table.size > 0,
    /** A file system mounted or unmounted at `target`, as findmnt --poll tells it. */
    mountTable: (target: string) => {
      for (const change of table) change(target);
    },
    pending: () => tasks.size,
    calls: () => calls,
    start: (changed: () => void | Promise<void> = () => { calls++; }) => watchMounts(changed, options),
    /** Start every timer due within `ms` without waiting for it to finish. */
    fire(ms: number): Promise<unknown>[] {
      const until = now + ms;
      const started: Promise<unknown>[] = [];
      for (const [task, at] of [...tasks].sort(([, a], [, b]) => a - b)) {
        if (at > until) break;
        tasks.delete(task);
        now = at;
        started.push(Promise.resolve(task()));
      }
      now = until;
      return started;
    },
    async advance(ms: number) {
      const until = now + ms;
      for (;;) {
        const next = [...tasks].sort(([, a], [, b]) => a - b)[0];
        if (!next || next[1] > until) break;
        tasks.delete(next[0]);
        now = next[1];
        await next[0]();
      }
      now = until;
    },
  };
}

test("watches the media folder and each user folder in it, and calls back twice after a mount, then rests", async () => {
  const f = fixture();
  mkdirSync(join(f.media, "deck"), { recursive: true });
  const close = f.start();
  await close.ready;
  expect([...f.watched.keys()].sort()).toEqual([f.media, join(f.media, "deck")]);
  expect(f.pending()).toBe(0);

  // Mount points come in quick succession: one quiet period for all.
  f.watched.get(join(f.media, "deck"))!.change("SD");
  await f.advance(MOUNT_SETTLE_MS - 1);
  f.watched.get(join(f.media, "deck"))!.change("USB");
  await f.advance(MOUNT_SETTLE_MS);
  expect(f.calls()).toBe(1);
  await f.advance(MOUNT_FOLLOW_UP_MS);
  expect(f.calls()).toBe(2);
  await f.advance(600_000);
  expect(f.calls()).toBe(2);
  expect(f.pending()).toBe(0);

  close();
  expect(f.watched.size).toBe(0);
});

test("a mount that lands after its mount point is noticed through the mount table, whenever it lands (#448)", async () => {
  const f = fixture();
  mkdirSync(join(f.media, "deck"), { recursive: true });
  const close = f.start();
  await close.ready;
  expect(f.followsTable()).toBe(true);

  // The mount point appears; both checks find it empty, and the watch rests.
  f.watched.get(join(f.media, "deck"))!.change("WoWCard");
  await f.advance(MOUNT_SETTLE_MS + MOUNT_FOLLOW_UP_MS);
  expect(f.calls()).toBe(2);
  await f.advance(70_000);
  expect(f.calls()).toBe(2);

  // The drive lands 70 s later: the mount table tells, and the checks run again.
  f.mountTable(join(f.media, "deck", "WoWCard"));
  await f.advance(MOUNT_SETTLE_MS + MOUNT_FOLLOW_UP_MS);
  expect(f.calls()).toBe(4);
  expect(f.pending()).toBe(0);

  // A mount outside the media folder, or of the media folder itself, is not a drive coming or going.
  f.mountTable("/home");
  f.mountTable(f.media);
  await f.advance(600_000);
  expect(f.calls()).toBe(4);

  close();
  expect(f.followsTable()).toBe(false);
});

test("with no media folder yet, waits for it through its parent and then watches it", async () => {
  const f = fixture();
  const run = dirname(f.media);
  mkdirSync(run, { recursive: true });
  await f.start().ready;
  expect([...f.watched.keys()]).toEqual([run]);

  f.watched.get(run)!.change("unrelated.pid");
  await f.advance(MOUNT_SETTLE_MS);
  expect(f.calls()).toBe(0);

  mkdirSync(join(f.media, "deck"), { recursive: true });
  f.watched.get(run)!.change("media");
  await f.advance(MOUNT_SETTLE_MS);
  expect(f.calls()).toBe(1);
  expect([...f.watched.keys()].sort()).toEqual([f.media, join(f.media, "deck")]);
});

test("a lost watch is set up again", async () => {
  const f = fixture();
  mkdirSync(join(f.media, "deck"), { recursive: true });
  await f.start().ready;
  f.watched.get(join(f.media, "deck"))!.fail();
  expect(f.watched.has(join(f.media, "deck"))).toBe(false);
  await f.advance(MOUNT_SETTLE_MS);
  expect(f.watched.has(join(f.media, "deck"))).toBe(true);
  expect(f.calls()).toBe(1);
});

test("no parent folder either: nothing to watch, and no error", async () => {
  const f = fixture();
  const close = f.start();
  await close.ready;
  expect(f.watched.size).toBe(0);
  close();
});

test("checks that overlap leave one follow-up, and none runs after close", async () => {
  const f = fixture();
  mkdirSync(join(f.media, "deck"), { recursive: true });
  const gates: (() => void)[] = [];
  let calls = 0;
  const close = f.start(() => {
    calls++;
    return new Promise<void>((resolve) => gates.push(resolve));
  });
  await close.ready;
  const deck = f.watched.get(join(f.media, "deck"))!;

  // The first check is still waiting when a second mount settles.
  deck.change("SD");
  const first = f.fire(MOUNT_SETTLE_MS);
  deck.change("USB");
  const second = f.fire(MOUNT_SETTLE_MS);
  expect(calls).toBe(2);
  for (const open of gates.splice(0)) open();
  await Promise.all([...first, ...second]);
  expect(f.pending()).toBe(1);

  close();
  expect(f.pending()).toBe(0);
  await Promise.all(f.fire(MOUNT_FOLLOW_UP_MS));
  expect(calls).toBe(2);
});
