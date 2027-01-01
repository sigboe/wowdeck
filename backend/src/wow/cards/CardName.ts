/**
 * How WoWDeck names a card (GLOSSARY: Card): by its filesystem label, or as
 * "SD card" or "USB drive" when it has none. A mount folder's name isn't a
 * label to show: SteamOS mounts an unlabelled card by its UUID
 * (/run/media/<user>/<uuid>, Steam formats SD cards with no label), and
 * older SteamOS mounted the SD card by its device (/run/media/mmcblk0p1).
 *
 * The mount table also tells one mount at a path from the next (mountIdAt),
 * and which device a path is on (mountAt, for Filesystem).
 *
 * The device behind a mount comes from the kernel's mount table
 * (mountinfo), its label from udev's links in /dev/disk/by-label.
 */

import { readdir, readFile, readlink } from "../fs/disk";
import { basename, join } from "node:path";

/** Where the mount table and udev's label links are read. */
export interface CardDevices {
  /** The kernel's mount table: /proc/self/mountinfo. */
  mountinfo: string;
  /** udev's links from a filesystem label to its device: /dev/disk/by-label. */
  byLabel: string;
  /** udev's links from a filesystem UUID to its device: /dev/disk/by-uuid. */
  byUuid: string;
}

export const CARD_DEVICES: CardDevices = {
  mountinfo: "/proc/self/mountinfo",
  byLabel: "/dev/disk/by-label",
  byUuid: "/dev/disk/by-uuid",
};

/** The name WoWDeck shows for the card mounted at `mount`. */
export async function cardName(mount: string, devices: Pick<CardDevices, "mountinfo" | "byLabel">): Promise<string> {
  const device = await mountedDevice(mount, devices.mountinfo);
  const label = device === null ? null : await linkTo(device, devices.byLabel);
  if (label !== null) return label;
  // Without the mount table, the older layout's folder still names the device.
  return (device ?? basename(mount)).startsWith("mmcblk") ? "SD card" : "USB drive";
}

/** The device name (sda1, mmcblk0p1) mounted at `mount`; the topmost when several are; null when none is. */
async function mountedDevice(mount: string, mountinfo: string): Promise<string | null> {
  const table = await readFile(mountinfo, "utf8").catch(() => "");
  let device: string | null = null;
  for (const line of table.split("\n")) {
    // id parent major:minor root mountpoint options [optional…] - fstype source superoptions
    const fields = line.split(" ");
    const separator = fields.indexOf("-");
    if (separator < 6 || unescapeMountinfo(fields[4]!) !== mount) continue;
    const source = fields[separator + 2];
    if (source?.startsWith("/dev/")) device = basename(unescapeMountinfo(source));
  }
  return device;
}

/** A mount in the kernel's table. */
export interface Mount {
  /** New for each mount, also of the same drive at the same path. */
  id: string;
  /** The filesystem's device number (8:1): one for all its mounts, a bind mount's and a btrfs subvolume's too. */
  device: string;
  /** What is mounted: /dev/sda1, or a name of the filesystem's own (tmpfs, overlay, a ZFS dataset). */
  source: string;
}

/**
 * The kernel's id of the mount `path` is on, null when the table can't be
 * read. A drive mounted again at the same path gets a new one.
 */
export async function mountIdAt(path: string, mountinfo: string): Promise<string | null> {
  return (await mountAt(path, mountinfo))?.id ?? null;
}

/**
 * The mount `path` is on, null when the table can't be read. Follows no link
 * and reads nothing on the drive, so a dead mount can't block it.
 */
export async function mountAt(path: string, mountinfo: string): Promise<Mount | null> {
  const table = await readFile(mountinfo, "utf8").catch(() => "");
  let found: (Mount & { length: number }) | null = null;
  for (const line of table.split("\n")) {
    const fields = line.split(" ");
    if (fields.length < 5) continue;
    const mount = unescapeMountinfo(fields[4]!);
    // The deepest mount holds the path; of several at one place, the last.
    if ((path === mount || path.startsWith(mount === "/" ? "/" : `${mount}/`)) && mount.length >= (found?.length ?? 0)) {
      const separator = fields.indexOf("-", 6);
      const source = separator < 0 ? "" : unescapeMountinfo(fields[separator + 2] ?? "");
      found = { id: fields[0]!, device: fields[2]!, source, length: mount.length };
    }
  }
  return found;
}

/** The name of udev's link to `device` (sda1) in the folder `links`: its label in by-label, its UUID in by-uuid. Null without one. */
export async function linkTo(device: string, links: string): Promise<string | null> {
  for (const link of await readdir(links).catch(() => [] as string[])) {
    const target = await readlink(join(links, link)).catch(() => null);
    if (target !== null && basename(target) === device) return unescapeUdev(link);
  }
  return null;
}

/** mountinfo writes a space, tab, newline and backslash as an octal escape (\040). */
function unescapeMountinfo(field: string): string {
  return field.replace(/\\([0-7]{3})/g, (_, octal: string) => String.fromCharCode(parseInt(octal, 8)));
}

/** udev writes the bytes a link name can't hold as \xNN, and leaves UTF-8 as it is. */
function unescapeUdev(name: string): string {
  return name.replace(/\\x([0-9a-fA-F]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}
