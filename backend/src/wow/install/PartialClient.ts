/**
 * Remove a partial WoW client from its WoW folder: the cleanup half of the
 * ADR 0022 handoff (and of #391's cancel), run only once the Agent is
 * stopped. The Agent can't remove it instead then: it refuses `/uninstall`
 * while it has a job (spike #366: error 2410, `conflict_op update`). What
 * the Agent keeps of the client (its record, the interrupted operation and
 * the client's rows in the shared files) isn't reachable from here: the
 * next Agent start in that Battle.net has it forget the client with
 * `/uninstall` (LeftClients, #436).
 *
 * What a download puts in the WoW folder. On kaptan (spike #366, step 5)
 * Classic Era's finalize made `_classic_era_`, `Data`, `.product.db` and
 * `Launcher.db` at the folder's root at once; Find WoW then read the
 * client's version from the root's `.build.info` (step 9), and Play
 * rewrote the root's `.product.db` and `Launcher.db` (step 15b). Only the
 * client folder (`_classic_era_`, from the client table) belongs to one
 * client. The rest is Battle.net's, shared by every client in that WoW
 * folder: CASC's `Data` holds every client's files, and `.build.info`,
 * `.product.db` and `Launcher.db` hold one row or setting per client.
 * `.patch.result` is Battle.net's own root file after a patch; kaptan's
 * fresh install hadn't written one yet. The Agent also makes its cache
 * `.battle.net` and `World of Warcraft Launcher.exe` at the root as a
 * download begins (E-25 on kaptan, 2026-12-03), shared the same way.
 *
 * The rule:
 * - the client's own folder always goes;
 * - the shared root files go only when no other client folder is left in
 *   the WoW folder. A client folder is any root entry named like
 *   Blizzard's (`_retail_`, `_classic_`, `_ptr_`, `_event1_`, …), whether
 *   WoWDeck's client table knows it or not;
 * - and only the shared root entries the download made: one that was there
 *   before it (`existingSharedEntries`, taken at install.download) stays.
 *   A `Data` in a folder that was never a WoW folder (`~/Games/Data`) is the
 *   player's, and an old Retail's `Data` beside its renamed `_retail_.old`
 *   (not a client folder name) still holds that client's files;
 * - nothing else at the root is touched: the WoW folder itself and the
 *   player's own files stay.
 *
 * Symlinks are never followed: a link (at the root or anywhere inside the
 * client folder) is removed as a link, and what it points to stays. A WoW
 * folder that is itself a link (or a file) is refused whole, since
 * everything under it would be the link's target (`NotAFolder`);
 * install.download refuses such a folder from the start
 * (`assertWowFolder`), so only a folder swapped for a link meanwhile gets
 * here.
 */

import { lstat, readdir, rmdir, unlink } from "node:fs/promises";
import { join } from "node:path";

/** Battle.net's files at a WoW folder's root, shared by every client in it (see above). */
export const SHARED_ROOT_ENTRIES: readonly string[] = [
  "Data",
  ".build.info",
  ".product.db",
  "Launcher.db",
  ".patch.result",
  ".battle.net",
  "World of Warcraft Launcher.exe",
];

/** Blizzard's client folder names: `_retail_`, `_classic_era_`, `_xptr_`. */
const CLIENT_FOLDER = /^_[A-Za-z0-9]+(?:_[A-Za-z0-9]+)*_$/;

async function lstatOrNull(path: string) {
  return lstat(path).catch((err: NodeJS.ErrnoException) => {
    if (err.code === "ENOENT") return null;
    throw err;
  });
}

/** The WoW folder exists but isn't a real directory: a symlink or a file. Code "not_a_folder". */
export class NotAFolder extends Error {
  readonly code = "not_a_folder";
  constructor() {
    super("The WoW folder is a link or a file, not a folder");
  }
}

/** Throws NotAFolder when `wowFolder` exists and isn't a real directory; a missing one passes (the Agent makes it). */
export async function assertWowFolder(wowFolder: string): Promise<void> {
  const stats = await lstatOrNull(wowFolder);
  if (stats && !stats.isDirectory()) throw new NotAFolder();
}

/** Remove `path` and everything under it without following a symlink anywhere. Returns false when nothing was there. */
async function removeTree(path: string): Promise<boolean> {
  const stats = await lstatOrNull(path);
  if (!stats) return false;
  if (!stats.isDirectory()) {
    // A file or a symlink (to a folder or not): unlink removes the entry, never its target.
    await unlink(path);
    return true;
  }
  for (const name of await readdir(path)) await removeTree(join(path, name));
  await rmdir(path);
  return true;
}

/** The shared root entries in `wowFolder` now (none when it doesn't exist): what a download must not remove later. */
export async function existingSharedEntries(wowFolder: string): Promise<string[]> {
  const found: string[] = [];
  for (const name of SHARED_ROOT_ENTRIES) if (await lstatOrNull(join(wowFolder, name))) found.push(name);
  return found;
}

/**
 * Remove client folder `clientFolder` (e.g. `_classic_era_`) from WoW folder
 * `wowFolder`, then Battle.net's shared root files when no other client is
 * left, except those in `existedBefore` (existingSharedEntries before the
 * download). Returns the root entries it removed. Throws on a name that isn't
 * one plain client folder name, and NotAFolder for a WoW folder that is a
 * link or a file, before touching anything.
 */
export async function removePartialClient(
  wowFolder: string,
  clientFolder: string,
  existedBefore: readonly string[],
): Promise<{ removed: string[] }> {
  if (!CLIENT_FOLDER.test(clientFolder)) throw new Error("Not a WoW client folder name");
  const root = await lstatOrNull(wowFolder);
  if (!root) return { removed: [] };
  if (!root.isDirectory()) throw new NotAFolder();
  const removed: string[] = [];
  if (await removeTree(join(wowFolder, clientFolder))) removed.push(clientFolder);
  const left = await readdir(wowFolder);
  if (left.some((name) => CLIENT_FOLDER.test(name))) return { removed };
  for (const name of SHARED_ROOT_ENTRIES) {
    if (existedBefore.includes(name)) continue;
    if (await removeTree(join(wowFolder, name))) removed.push(name);
  }
  return { removed };
}
