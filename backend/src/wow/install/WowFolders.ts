/**
 * Install WoW's location page, engine side: the WoW folders it offers
 * (install.wowFolders), the check of the player's own pick
 * (install.checkWowFolder), and the free space on the drive that would hold
 * each. The frontend reads no path or filesystem itself (AGENTS.md rule 3).
 */

import { readdir, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import type { PlayOwner, WowFolderChoice } from "../../api/contracts";
import { EngineError } from "../../bridge/jsonl";
import { type CardDevices, cardName } from "../installation/CardName";
import { log, refuseOnDroidDeck } from "./InstallCommon";
import { assertWowFolder, NotAFolder } from "./PartialClient";
import { isFolder } from "./Shapes";

/** What statfs(2) tells of the drive holding a path; node's statfs gives this. */
export interface DriveStats {
  /** The filesystem's magic number (FILESYSTEM). */
  type: number;
  bavail: number | bigint;
  bsize: number | bigint;
}

export interface WowFoldersDeps {
  homeDir: string;
  /** Where removable drives mount (/run/media). */
  mediaRoot: string;
  playOwner: PlayOwner;
  /** node's statfs; throws for a path that isn't there. */
  statfs: (path: string) => Promise<DriveStats>;
  /** Where a card's device and label are read (CARD_DEVICES). */
  devices: CardDevices;
}

/** statfs(2) magic numbers (linux/magic.h). */
export const FILESYSTEM = {
  ext4: 0xef53, // ext2 and ext3 too
  btrfs: 0x9123683e,
  xfs: 0x58465342,
  f2fs: 0xf2f52010,
  exfat: 0x2011bab0,
  ntfs: 0x5346544e,
  ntfs3: 0x7366746e,
  vfat: 0x4d44,
  /** A FUSE drive: exFAT or NTFS through exfat-fuse or ntfs-3g. */
  fuseblk: 0x65735546,
} as const;

/** Filesystems a WoW folder on a card may use: Linux ones, which keep Proton's file names and modes. */
const LINUX_FILESYSTEMS: ReadonlySet<number> = new Set([FILESYSTEM.ext4, FILESYSTEM.btrfs, FILESYSTEM.xfs, FILESYSTEM.f2fs]);

/** The WoW folder's name, as Battle.net names it. */
const WOW_FOLDER = "World of Warcraft";

export class WowFolders {
  constructor(private deps: WowFoldersDeps) {}

  /** install.wowFolders (contracts.ts). */
  async list(): Promise<{ choices: WowFolderChoice[] }> {
    refuseOnDroidDeck(this.deps.playOwner, "DroidDeck sets up its WoW clients itself");
    const offered: Pick<WowFolderChoice, "folder" | "kind" | "card">[] = [
      { folder: join(this.deps.homeDir, "Games", WOW_FOLDER), kind: "default" },
    ];
    for (const mount of await this.#mounts()) {
      if (LINUX_FILESYSTEMS.has(await this.#filesystem(mount))) {
        offered.push({ folder: join(mount, WOW_FOLDER), kind: "card", card: await cardName(mount, this.deps.devices) });
      }
    }
    const choices: WowFolderChoice[] = [];
    for (const choice of offered) {
      try {
        await refuseUnusable(choice.folder);
      } catch (err) {
        // A link or a prefix where the default or a card's folder would be: offered as nothing.
        log({ check: "wowFolders", kind: choice.kind, left: (err as EngineError).code });
        continue;
      }
      choices.push({ ...choice, ...(await this.#drive(choice.folder)) });
    }
    return { choices };
  }

  /**
   * The card a WoW folder `folder` is on, the one install.wowFolders offers
   * or one the player picked (install.checkWowFolder): the card's mount and
   * the name WoWDeck shows for it; null for a folder on internal storage,
   * on a drive not formatted for Linux, or one either call refuses. A WoW
   * folder on a card gets the card's own Battle.net (ADR 0025).
   */
  async card(folder: string): Promise<{ mount: string; name: string } | null> {
    refuseOnDroidDeck(this.deps.playOwner, "DroidDeck sets up its WoW clients itself");
    if (!isFolder(folder)) return null;
    const usable = await refuseUnusable(folder).then(() => true, () => false);
    return usable ? this.#cardOf(folder) : null;
  }

  /** install.checkWowFolder (contracts.ts). */
  async check(folder: unknown): Promise<{ choice: WowFolderChoice }> {
    refuseOnDroidDeck(this.deps.playOwner, "DroidDeck sets up its WoW clients itself");
    if (!isFolder(folder)) throw new EngineError("invalid_request", "Not an absolute folder");
    await refuseUnusable(folder);
    const card = await this.#cardOf(folder);
    return { choice: { folder, kind: "custom", ...(card ? { card: card.name } : {}), ...(await this.#drive(folder)) } };
  }

  /** The card formatted for Linux with `folder` below its mount, with its name; null when none has. */
  async #cardOf(folder: string): Promise<{ mount: string; name: string } | null> {
    for (const mount of await this.#mounts()) {
      if (!below(mount, folder) || !LINUX_FILESYSTEMS.has(await this.#filesystem(mount))) continue;
      return { mount, name: await cardName(mount, this.deps.devices) };
    }
    return null;
  }

  /** Whether `folder` is there, and the free space on the drive that would hold it. */
  async #drive(folder: string): Promise<Pick<WowFolderChoice, "exists" | "freeBytes">> {
    const probe = await nearestExisting(folder);
    return { exists: probe === folder, freeBytes: probe === null ? null : await this.#freeBytes(probe) };
  }

  /**
   * Each drive mounted in the user's media folder (SteamOS:
   * /run/media/<user>/<label>) or straight in the media folder (older
   * SteamOS: /run/media/mmcblk0p1), by name. A folder there with nothing
   * mounted sits on /run's tmpfs, so the filesystem check leaves it out.
   */
  #mounts(): Promise<string[]> {
    return mediaMounts(this.deps.mediaRoot, this.deps.homeDir);
  }

  /** The filesystem's magic number of the drive at `path`; 0 when it can't be read. */
  async #filesystem(path: string): Promise<number> {
    return this.deps.statfs(path).then((drive) => drive.type, () => 0);
  }

  async #freeBytes(path: string): Promise<number | null> {
    try {
      const drive = await this.deps.statfs(path);
      return Number(drive.bavail) * Number(drive.bsize);
    } catch {
      return null;
    }
  }
}

/**
 * Throws "not_a_folder" for a symlink or a file (install.download refuses
 * those) and "in_prefix" for a folder inside a Proton prefix, also one
 * reached through a link on the way.
 */
async function refuseUnusable(folder: string): Promise<void> {
  await assertWowFolder(folder).catch((err) => {
    throw err instanceof NotAFolder ? new EngineError(err.code, err.message) : err;
  });
  const existing = await nearestExisting(folder);
  const resolved = existing && join(await realpath(existing).catch(() => existing), relative(existing, folder));
  if (inPrefix(folder) || (resolved !== null && inPrefix(resolved))) {
    throw new EngineError("in_prefix", "The folder is inside a Proton prefix");
  }
}

/** A path at or below a Proton prefix: `…/compatdata/<appid>/pfx`. */
function inPrefix(path: string): boolean {
  const parts = path.split("/");
  return parts.some((part, i) => part === "compatdata" && parts[i + 2] === "pfx");
}

/** Whether `path` lies below `root`. */
function below(root: string, path: string): boolean {
  const inside = relative(root, path);
  return inside !== "" && !inside.startsWith("..") && !isAbsolute(inside);
}

/** `path` itself when it is there, else its nearest parent that is; null when none is. */
async function nearestExisting(path: string): Promise<string | null> {
  for (let probe = path; ; probe = dirname(probe)) {
    if (await stat(probe).then(() => true, () => false)) return probe;
    if (dirname(probe) === probe) return null;
  }
}

/**
 * Each folder a drive may be mounted at: in the user's media folder
 * (SteamOS: /run/media/<user>/<label>) or straight in the media folder
 * (older SteamOS: /run/media/mmcblk0p1), sorted. Not every one holds a
 * mounted drive: one with nothing mounted is an empty folder on /run's tmpfs.
 */
export async function mediaMounts(mediaRoot: string, homeDir: string): Promise<string[]> {
  const userMedia = join(mediaRoot, basename(homeDir));
  const mounts = [...(await folders(userMedia)), ...(await folders(mediaRoot)).filter((path) => path !== userMedia)];
  return mounts.sort();
}

/** The folders in `path`, not following links; none when it can't be read. */
async function folders(path: string): Promise<string[]> {
  const entries = await readdir(path, { withFileTypes: true }).catch(() => []);
  return entries.filter((entry) => entry.isDirectory()).map((entry) => join(path, entry.name));
}
