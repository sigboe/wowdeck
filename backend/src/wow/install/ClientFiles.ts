/**
 * What a partial client's files look like, so a later cleanup can tell
 * whether they are still the ones WoWDeck's Agent left (#531; GLOSSARY:
 * Cancel). A drive that isn't a card with a Battle.net of its own goes to
 * another PC without this one hearing of it: the `product.db` here still
 * says "unfinished" once the client is finished there. So the files speak for
 * themselves: they are read once the Agent is stopped for a pause, and again
 * before anything is deleted.
 *
 * Compared are the path and size of every file in the client folder and in
 * Battle.net's shared root entries (`Data` holds most of a client), and the
 * newest file's time. Finishing a client adds files, so the paths and sizes
 * alone tell it; the time also tells a file written again at its size. FAT
 * keeps times to two seconds and in local time with no zone, so an untouched
 * drive can read a whole number of quarter hours off after a clock change or
 * with other mount options: that much difference counts as the same.
 *
 * `hasPlayerData`: the Agent never makes a `WTF` or an `Interface` folder
 * (kaptan, E-24: a finished client has neither before it first runs), so one
 * that holds something is the player's.
 *
 * Paths are personal data: only their hash is kept.
 */

import { join } from "node:path";
import { lstat, readdir } from "../fs/disk";
import { SHARED_ROOT_ENTRIES } from "./PartialClient";
import { isRecord } from "./Shapes";

/** The files of a client as they were at one read. */
export interface ClientFiles {
  /** SHA-256 over each file's path and size. */
  digest: string;
  /** The newest file's modification time, in seconds; 0 without a file. */
  newest: number;
}

/** The longest and the smallest step a time zone is off UTC by, and how coarse FAT's times are; in seconds. */
const ZONES_SPAN = 26 * 3600;
const ZONE_STEP = 15 * 60;
const COARSE = 2;

export function isClientFiles(value: unknown): value is ClientFiles {
  return isRecord(value) && typeof value.digest === "string" && /^[0-9a-f]{64}$/.test(value.digest) && Number.isSafeInteger(value.newest);
}

/** The files of client folder `clientFolder` and the shared entries in `wowFolder` now. Throws when they can't all be read, also for no `wowFolder`. */
export async function clientFiles(wowFolder: string, clientFolder: string): Promise<ClientFiles> {
  const hash = new Bun.CryptoHasher("sha256");
  let newest = 0;
  const add = async (name: string): Promise<void> => {
    const path = join(wowFolder, name);
    const stats = await lstat(path);
    if (stats.isDirectory()) {
      for (const entry of (await readdir(path)).sort()) await add(`${name}/${entry}`);
      return;
    }
    // A link is read as a link: what it leads to isn't the client's.
    hash.update(`${name}\0${stats.size}\n`);
    newest = Math.max(newest, Math.floor(stats.mtimeMs / 1000));
  };
  const there = await readdir(wowFolder);
  for (const name of [clientFolder, ...SHARED_ROOT_ENTRIES]) if (there.includes(name)) await add(name);
  return { digest: hash.digest("hex"), newest };
}

/** Whether nothing changed between two reads of a client's files (see the file's comment). */
export function sameClientFiles(then: ClientFiles, now: ClientFiles): boolean {
  const off = Math.abs(now.newest - then.newest);
  const step = off % ZONE_STEP;
  return then.digest === now.digest && off <= ZONES_SPAN + COARSE && (step <= COARSE || step >= ZONE_STEP - COARSE);
}

/** Whether the client folder holds a `WTF` or an `Interface` folder with something in it, in any case (FAT, NTFS). Throws when it can't be read. */
export async function hasPlayerData(client: string): Promise<boolean> {
  const inside = (path: string) =>
    readdir(path).catch((err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT" || err.code === "ENOTDIR") return [];
      throw err;
    });
  for (const name of await inside(client)) {
    if (/^(wtf|interface)$/i.test(name) && (await inside(join(client, name))).length > 0) return true;
  }
  return false;
}
