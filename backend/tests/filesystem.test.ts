/**
 * Which filesystem a folder is on, as a client download remembers it
 * (Filesystem; #532), over a mount table and udev's links of the test's own.
 */

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { filesystemAt, sameFilesystem } from "../src/wow/cards/Filesystem";
import { type LeftClient, readLeftClients } from "../src/wow/install/LeftClients";

const EXT4 = "0f6d1b52-7a55-4d0c-9f53-1a0c2b7f2f10";
const BTRFS = "970a36bc-0168-465c-a630-e38975ba071f";

let root: string;
const at = (path: string) => join(root, path);
const folder = (path: string) => (mkdirSync(at(path), { recursive: true }), at(path));
const read = (path: string) =>
  filesystemAt(at(path), { homeDir: at("home/deck"), media: at("run/media"), devices: { mountinfo: at("mountinfo"), byUuid: at("by-uuid") } });
/** A mount table under the test's folder: device number, mounted folder, filesystem and source of each. */
const table = (...mounts: [device: string, mount: string, type: string, source: string][]) =>
  writeFileSync(at("mountinfo"), mounts.map(([device, mount, type, source], i) => `${i + 20} 1 ${device} / ${mount === "/" ? "/" : at(mount)} rw - ${type} ${source} rw\n`).join(""));
const SYSTEM: [string, string, string, string][] = [
  ["0:21", "/", "btrfs", "/dev/nvme0n1p4"],
  ["259:8", "home", "ext4", "/dev/nvme0n1p8"],
  ["0:26", "run", "tmpfs", "tmpfs"],
];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "wowdeck-filesystem-"));
  folder("home/deck/Games");
  folder("run/media/deck");
  folder("by-uuid");
  for (const [uuid, device] of [[EXT4, "nvme0n1p8"], ["1A2B-3C4D", "sda1"], ["4A6C21B86C21A001", "sdb1"], [BTRFS, "dm-3"]]) {
    symlinkSync(`../../${device}`, at(`by-uuid/${uuid}`));
  }
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("a removable drive is its UUID; the player's home is internal storage", async () => {
  folder("run/media/deck/USB/World of Warcraft");
  table(...SYSTEM, ["8:1", "run/media/deck/USB", "exfat", "/dev/sda1"]);

  expect(await read("run/media/deck/USB/World of Warcraft")).toBe("1A2B-3C4D");
  expect(await read("home/deck/Games")).toBe("internal");
});

test("a drive read through a link is the drive behind it", async () => {
  folder("run/media/deck/USB/World of Warcraft");
  symlinkSync(at("run/media/deck/USB"), at("home/deck/Drive"));
  table(...SYSTEM, ["8:17", "run/media/deck/USB", "ntfs3", "/dev/sdb1"]);

  expect(await read("home/deck/Drive/World of Warcraft")).toBe("4A6C21B86C21A001");
});

test("a bind mount and a btrfs subvolume of the home's or the system's filesystem are internal storage", async () => {
  folder("mnt/bind");
  folder("mnt/subvolume");
  table(...SYSTEM, ["259:8", "mnt/bind", "ext4", "/dev/nvme0n1p8"], ["0:21", "mnt/subvolume", "btrfs", "/dev/nvme0n1p4"]);

  expect(await read("mnt/bind")).toBe("internal");
  expect(await read("mnt/subvolume")).toBe("internal");
});

test("another drive mounted outside the media folder is its UUID, also a device mapper one; what no device holds is internal storage", async () => {
  folder("mnt/games");
  folder("mnt/mapped");
  folder("mnt/overlay");
  table(...SYSTEM, ["8:1", "mnt/games", "exfat", "/dev/sda1"], ["0:50", "mnt/mapped", "btrfs", "/dev/dm-3"], ["0:51", "mnt/overlay", "overlay", "overlay"]);

  expect(await read("mnt/games")).toBe("1A2B-3C4D");
  expect(await read("mnt/mapped")).toBe(BTRFS);
  expect(await read("mnt/overlay")).toBe("internal");
});

test("a drive udev links no UUID to, a media folder with no drive mounted, and no links at all are unknown", async () => {
  folder("run/media/deck/USB");
  folder("run/media/deck/Empty");
  table(...SYSTEM, ["8:33", "run/media/deck/USB", "exfat", "/dev/sdc1"]);

  expect(await read("run/media/deck/USB")).toBe("unknown");
  expect(await read("run/media/deck/Empty")).toBe("unknown");

  table(...SYSTEM, ["8:1", "run/media/deck/USB", "exfat", "/dev/sda1"]);
  rmSync(at("by-uuid"), { recursive: true });
  expect(await read("run/media/deck/USB")).toBe("unknown");
});

test("a folder that is gone is on the filesystem of the nearest one above it", async () => {
  table(...SYSTEM);

  expect(await read("home/deck/Games/World of Warcraft/_classic_era_")).toBe("internal");
  expect(await read("run/media/deck/USB/World of Warcraft")).toBe("unknown");
});

test("with no mount table, a folder on the home's own filesystem is still internal storage, and nothing else is told", async () => {
  folder("run/media/deck/USB");

  expect(await read("home/deck/Games")).toBe("internal");
  expect(await read("run/media/deck/USB")).toBe("unknown");
  expect(await filesystemAt("/proc", { homeDir: at("home/deck"), media: at("run/media"), devices: { mountinfo: at("none"), byUuid: at("none") } })).toBe("unknown");
});

test("an unknown filesystem equals nothing; one that was never kept equals internal storage only", () => {
  expect(sameFilesystem("1A2B-3C4D", "1A2B-3C4D")).toBe(true);
  expect(sameFilesystem("1A2B-3C4D", "5E6F-7A8B")).toBe(false);
  expect(sameFilesystem("1A2B-3C4D", "internal")).toBe(false);
  expect(sameFilesystem("unknown", "unknown")).toBe(false);
  expect(sameFilesystem(undefined, "internal")).toBe(true);
  expect(sameFilesystem(undefined, "1A2B-3C4D")).toBe(false);
  expect(sameFilesystem(undefined, "unknown")).toBe(false);
});

test("a cancelled client's record keeps its filesystem; one 1.7.1 or older saved has none and still loads, a damaged one is dropped", () => {
  const older: LeftClient = { appId: 3434826860, versionUid: "wow_classic_era", wowFolder: "/games/wow", clientFolder: "_classic_era_", sharedExisted: [], agent: "left", filesLeft: true };
  const kept = { ...older, filesystem: "1A2B-3C4D" };

  expect(readLeftClients([older, kept])).toEqual([older, kept]);
  expect(readLeftClients([null, 7, "", "/dev/sda1"].map((filesystem) => ({ ...older, filesystem })))).toEqual([]);
});
