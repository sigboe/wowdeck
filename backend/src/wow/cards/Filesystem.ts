/**
 * Which filesystem a folder is on, read without root (ADR 0025, #532): what a
 * client download remembers, so its cleanups delete on that filesystem only.
 * Two drives without WoWDeck's marker can mount at the same path, and only
 * this tells them apart.
 *
 * - "internal": the filesystem of the player's home or of `/`, whatever
 *   else is mounted from it: a bind mount and a btrfs subvolume have the same
 *   device number. Also one the kernel mounts from no device (overlay, a ZFS
 *   dataset, a network share): no drive is swapped there.
 * - a UUID: any other drive, by udev's link in /dev/disk/by-uuid to the
 *   device the mount table names. Also a second internal drive's.
 * - "unknown": a drive with no such link, and whatever else can't be told.
 *   It equals nothing, so nothing is deleted there.
 *
 * A folder in the removable media folder is never "internal": with no drive
 * mounted it is an empty folder on /run's tmpfs. Links are followed first,
 * so a folder reached through one is on the drive behind it. A folder that
 * isn't there has the filesystem of the nearest one above it.
 *
 * A container may have no /dev/disk/by-uuid or mount table (DroidDeck). The
 * mount table then isn't needed for the home's own filesystem: a folder with
 * its device number from stat is on it.
 *
 * The read touches the drive, so a dead one blocks it: Presence bounds it.
 * A UUID is personal data, as a path is: never logged.
 */

import { basename, dirname, join, relative } from "node:path";
import { realpath, stat } from "../fs/disk";
import { type CardDevices, linkTo, mountAt } from "./CardName";

/** "internal", "unknown", or a filesystem's UUID as udev writes it. */
export type Filesystem = string;

export const INTERNAL: Filesystem = "internal";
export const UNKNOWN: Filesystem = "unknown";

/** A stored filesystem: a word above, or a UUID (ext4's 8-4-4-4-12, exFAT's 1A2B-3C4D, NTFS's 16 digits). */
export function isFilesystem(value: unknown): value is Filesystem {
  return typeof value === "string" && /^[A-Za-z0-9-]{1,64}$/.test(value);
}

/**
 * Whether a folder on filesystem `now` is where a download that remembered
 * `then` went. One saved by 1.7.1 or before remembered none (undefined): it
 * can only be told to be the same on internal storage.
 */
export function sameFilesystem(then: Filesystem | undefined, now: Filesystem): boolean {
  return now !== UNKNOWN && now === (then ?? INTERNAL);
}

/** Whether a folder on filesystem `now` is surely not where a download that remembered `then` went: both are known, and differ. */
export function otherFilesystem(then: Filesystem | undefined, now: Filesystem): boolean {
  return then !== undefined && then !== UNKNOWN && now !== UNKNOWN && then !== now;
}

export interface FilesystemPlaces {
  homeDir: string;
  /** The removable media folder. */
  media: string;
  devices: Pick<CardDevices, "mountinfo" | "byUuid">;
}

/** The filesystem `path` is on (see above). Throws when its drive fails the read. */
export async function filesystemAt(path: string, { homeDir, media, devices }: FilesystemPlaces): Promise<Filesystem> {
  const folder = await nearestReal(path);
  const removable = `${folder}/`.startsWith(`${await realpath(media).catch(() => media)}/`);
  const mount = await mountAt(folder, devices.mountinfo);
  if (!removable) {
    const own = [await nearestReal(homeDir), "/"];
    if (!mount) {
      const device = (await stat(folder)).dev;
      for (const place of own) if ((await stat(place)).dev === device) return INTERNAL;
      return UNKNOWN;
    }
    if (!mount.source.startsWith("/dev/")) return INTERNAL;
    for (const place of own) if ((await mountAt(place, devices.mountinfo))?.device === mount.device) return INTERNAL;
  }
  if (!mount?.source.startsWith("/dev/")) return UNKNOWN;
  // udev links the kernel's name (dm-0), and the mount table may name a link to it (/dev/mapper/luks-…).
  const device = basename(await realpath(mount.source).catch(() => mount.source));
  const uuid = await linkTo(device, devices.byUuid);
  return isFilesystem(uuid) ? uuid : UNKNOWN;
}

/** `path` with its links followed, or the nearest folder above it that is there. */
async function nearestReal(path: string): Promise<string> {
  return (await nearest(path)).real;
}

/** `path` with its links followed as far as it is there: two paths to one folder read the same. */
export async function realPathOf(path: string): Promise<string> {
  const { at, real } = await nearest(path);
  return join(real, relative(at, path));
}

async function nearest(path: string): Promise<{ at: string; real: string }> {
  for (let at = path; ; at = dirname(at)) {
    try {
      return { at, real: await realpath(at) };
    } catch (err) {
      const { code } = err as NodeJS.ErrnoException;
      if ((code !== "ENOENT" && code !== "ENOTDIR") || at === dirname(at)) throw err;
    }
  }
}
