/**
 * Notices drives coming and going under the removable media folder
 * (/run/media), so an Unavailable installation (GLOSSARY) comes back, and
 * one whose card is pulled goes grey, without a restart (#377).
 *
 * udisks2 creates a drive's mount point before mounting it and removes it
 * after unmounting, on /run's tmpfs, so a directory watch on the media
 * folder and on each user folder in it (/run/media/<user>) sees every
 * mount point come and go. The mount itself makes no directory event, and
 * it can land long after its mount point: on kaptan a slow USB stick
 * mounted 70 s later, while the kernel still wrote out the drive's
 * previous mount (#448). So the kernel's mount table is followed too
 * (`findmnt --poll`, which sleeps until the table changes), and a mount or
 * unmount under the media folder counts as an event. Where findmnt is
 * missing, the directory watch alone remains. Nothing is polled: the
 * installations are checked only after an event, once the folder has been
 * quiet a moment and once more a little later. A missing media folder (a
 * desktop, DroidDeck's container) is waited for through its parent.
 */

import { watch } from "../fs/disk";
import { basename, dirname } from "node:path";
import { isDirectory, listDirectory } from "../fs/safe-fs";
import { systemClock, type Clock } from "../utils/clock";
import { REMOVABLE_MEDIA_ROOT } from "../cards/Presence";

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

/**
 * Follow the kernel's mount table: `onChange` gets the mount point of each
 * file system mounted or unmounted, until the returned close is called.
 */
export type WatchMountTable = (onChange: (target: string) => void) => { close(): void };

/** findmnt's raw output writes a space, tab, newline and backslash as a hex escape (\x20). */
function unescapeRaw(field: string): string {
  return field.replace(/\\x([0-9a-fA-F]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}

/** util-linux's tools on SteamOS, and on NixOS, where Decky's service PATH lacks them (kaptan). */
function hostTool(name: string): string | null {
  return [name, `/usr/bin/${name}`, `/bin/${name}`, `/run/current-system/sw/bin/${name}`]
    .map((path) => Bun.which(path)).find((path) => path !== null) ?? null;
}

/**
 * util-linux's `findmnt --poll`: one line per mount or unmount, nothing in
 * between. Under `setpriv --pdeathsig`, so the kernel ends it with the
 * engine however the engine ends (Decky kills it; tests never close it).
 * Without findmnt, nothing.
 */
const findmntPoll: WatchMountTable = (onChange) => {
  const findmnt = hostTool("findmnt");
  if (!findmnt) {
    console.error("[installations] findmnt is missing: a drive is noticed by its mount point alone");
    return { close() {} };
  }
  const setpriv = hostTool("setpriv");
  const poll = [findmnt, "--poll", "--noheadings", "--raw", "--output", "TARGET"];
  let closed = false;
  let proc: ReturnType<typeof Bun.spawn<"ignore", "pipe", "ignore">>;
  try {
    proc = Bun.spawn(setpriv ? [setpriv, "--pdeathsig", "KILL", ...poll] : poll, {
      stdin: "ignore", stdout: "pipe", stderr: "ignore",
    });
  } catch (err) {
    console.error(`[installations] can't follow the mount table: ${String(err)}`);
    return { close() {} };
  }
  proc.unref();
  void (async () => {
    let rest = "";
    const decoder = new TextDecoder();
    for await (const chunk of proc.stdout) {
      rest += decoder.decode(chunk, { stream: true });
      const lines = rest.split("\n");
      rest = lines.pop()!;
      for (const line of lines) if (line) onChange(unescapeRaw(line));
    }
    if (!closed) console.error("[installations] findmnt stopped: a drive is noticed by its mount point alone");
  })().catch(() => {});
  return {
    close() {
      closed = true;
      proc.kill();
    },
  };
};

/** The media folder, the directory watch, the mount table and the timers; the real ones unless tests say otherwise. */
export interface MountWatchOptions {
  /** The removable media folder (default /run/media). */
  root?: string;
  clock?: Clock;
  watchDirectory?: WatchDirectory;
  watchMountTable?: WatchMountTable;
}

/**
 * Stops the watch; `ready` settles once the first folders are watched;
 * `again` calls `changed` as after a mount, for a drive too slow to answer
 * the last check (Presence.onLate).
 */
export type CloseMountWatch = (() => void) & { ready: Promise<void>; again: () => void };

/**
 * Call `changed` after drives were mounted or unmounted under the media
 * folder, until the returned close is called. `changed` may answer with a
 * promise; the follow-up check waits for it.
 */
export function watchMounts(
  changed: () => void | Promise<void>,
  { root = REMOVABLE_MEDIA_ROOT, clock = systemClock, watchDirectory = nativeWatch, watchMountTable = findmntPoll }: MountWatchOptions = {},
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
  // A file system mounted or unmounted under the media folder, whenever it lands (#448).
  const table = watchMountTable((target) => {
    if (target.startsWith(`${root}/`)) moved(false);
  });
  return Object.assign(() => {
    closed = true;
    closeWatchers();
    table.close();
    if (settle !== undefined) clock.clearTimeout(settle);
    if (followUp !== undefined) clock.clearTimeout(followUp);
  }, { ready, again: () => moved(false) });
}
