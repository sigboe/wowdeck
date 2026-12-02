/**
 * Notices drives coming and going under the removable media folder
 * (/run/media), so an Unavailable installation (GLOSSARY) comes back, and
 * one whose card is pulled goes grey, without a restart (#377).
 *
 * udisks2 creates a drive's mount point before mounting it and removes it
 * after unmounting, on /run's tmpfs, so a directory watch on the media
 * folder and on each user folder in it (/run/media/<user>) sees every
 * mount and unmount. Nothing is polled: the installations are checked only
 * after such an event, once the folder has been quiet a moment and once
 * more a little later, for a mount that finishes after its mount point
 * appears. A missing media folder (a desktop, DroidDeck's container) is
 * waited for through its parent.
 */

import { watch } from "node:fs";
import { basename, dirname } from "node:path";
import { isDirectory, listDirectory } from "../fs/safe-fs";
import { systemClock, type Clock } from "../utils/clock";
import { REMOVABLE_MEDIA_ROOT } from "./availability";

/** Quiet time after the last event before the installations are checked. */
export const MOUNT_SETTLE_MS = 1_000;
/** The second check after that, for a mount that lands after its mount point. */
export const MOUNT_FOLLOW_UP_MS = 4_000;

export type WatchDirectory = (
  path: string,
  onChange: (name: string | null) => void,
  onError: () => void,
) => { close(): void };

const nativeWatch: WatchDirectory = (path, onChange, onError) => {
  const watcher = watch(path, { persistent: false }, (_event, name) => onChange(name));
  watcher.on("error", onError);
  return watcher;
};

/** The media folder, the directory watch and the timers; the real ones unless tests say otherwise. */
export interface MountWatchOptions {
  /** The removable media folder (default /run/media). */
  root?: string;
  clock?: Clock;
  watchDirectory?: WatchDirectory;
}

/** Stops the watch; `ready` settles once the first folders are watched. */
export type CloseMountWatch = (() => void) & { ready: Promise<void> };

/**
 * Call `changed` after drives were mounted or unmounted under the media
 * folder, until the returned close is called. `changed` may answer with a
 * promise; the follow-up check waits for it.
 */
export function watchMounts(
  changed: () => void | Promise<void>,
  { root = REMOVABLE_MEDIA_ROOT, clock = systemClock, watchDirectory = nativeWatch }: MountWatchOptions = {},
): CloseMountWatch {
  const watchers = new Map<string, ReturnType<WatchDirectory>>();
  let closed = false;
  let rebind = false;
  /** Which look at the folders is the latest: an older one that ends later binds nothing. */
  let looks = 0;
  /** Which settled check is the latest: only it schedules the follow-up. */
  let checks = 0;
  let settle: unknown;
  let followUp: unknown;

  function moved(newFolders: boolean): void {
    if (closed) return;
    rebind ||= newFolders;
    if (settle !== undefined) clock.clearTimeout(settle);
    if (followUp !== undefined) clock.clearTimeout(followUp);
    followUp = undefined;
    settle = clock.setTimeout(async () => {
      settle = undefined;
      // A later check that starts while this one waits owns the follow-up.
      const check = ++checks;
      if (rebind) {
        rebind = false;
        await bind();
      }
      await changed();
      if (closed || settle !== undefined || check !== checks) return;
      if (followUp !== undefined) clock.clearTimeout(followUp);
      followUp = clock.setTimeout(async () => {
        followUp = undefined;
        if (!closed) await changed();
      }, MOUNT_FOLLOW_UP_MS);
    }, MOUNT_SETTLE_MS);
  }

  function listen(path: string, onChange: (name: string | null) => void): void {
    try {
      const watcher = watchDirectory(path, onChange, () => {
        if (watchers.get(path) !== watcher) return;
        watchers.delete(path);
        watcher.close();
        console.error(`[installations] lost the removable media watch on ${path}: watching again`);
        moved(true);
      });
      watchers.set(path, watcher);
    } catch (err) {
      console.error(`[installations] can't watch ${path} for removable media: ${String(err)}`);
    }
  }

  function closeWatchers(): void {
    for (const watcher of watchers.values()) watcher.close();
    watchers.clear();
  }

  /** Look at the folders, then watch what is there now in place of what was. */
  async function bind(): Promise<void> {
    const look = ++looks;
    const rootThere = await isDirectory(root);
    const parentThere = !rootThere && (await isDirectory(dirname(root)));
    const users = rootThere ? (await listDirectory(root)).filter((e) => e.isDirectory).map((e) => e.path) : [];
    if (closed || look !== looks) return;
    closeWatchers();
    if (!rootThere) {
      if (parentThere) {
        listen(dirname(root), (name) => {
          if (name === null || name === basename(root)) moved(true);
        });
      }
      return;
    }
    // A drive mounted straight in the media folder, or a new user folder.
    listen(root, () => moved(true));
    for (const user of users) {
      listen(user, () => moved(false));
    }
  }

  const ready = bind();
  return Object.assign(() => {
    closed = true;
    closeWatchers();
    if (settle !== undefined) clock.clearTimeout(settle);
    if (followUp !== undefined) clock.clearTimeout(followUp);
  }, { ready });
}
