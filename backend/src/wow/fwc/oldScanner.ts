/**
 * The scanner under its old name, ForeverCraftScanner (project-owned,
 * adapted from ForeverWowCraft-Helper v1.8.12, fwchelper/scan.py:
 * install_addon and carry_over_saved_scans, MIT). An install from before
 * 29 Sep 2026 has it; with the new one beside it, two scanners would both
 * run. Replacing it carries each WoW account's saved scans to the new name.
 *
 * Changes from upstream: the saved file is carried also when the old one is
 * newer than a new one already there (upstream only when the new one is
 * absent), and the carry is all or nothing across accounts: every file is
 * written beside its target first, then swapped in, and undone when a later
 * step fails.
 */
import { join } from "node:path";
import { readdir, readFile, rename, stat, unlink, writeFile } from "../fs/disk";
import { scanAddonFolder } from "../addons/AddonScanner";
import { isDeveloperCopy } from "../addons/folderOwnership";
import type { AddonFolder, WowInstallation } from "../models";
import { getAddonsPath } from "../installation/InstallationDetector";
import { FWC_SCANNER_FOLDER } from "./ForeverWowCraftProvider";

/** The scanner's folder, and its saved file's name, before the rename. */
export const OLD_SCANNER_FOLDER = "ForeverCraftScanner";
/** The saved table's global under the old name and the new one. */
const OLD_SAVED = "FCS_DB";
const SAVED = "FWCS_DB";
/** Suffixes of the carry's own files beside a saved file. */
const NEXT = ".wowdeck-carry";
const PREVIOUS = ".wowdeck-previous";

/**
 * The old-name scanner in this installation's AddOns folder, unless it is a
 * developer's copy (left alone, as every source's developer addons are).
 */
export async function findOldScanner(installation: WowInstallation): Promise<AddonFolder | undefined> {
  const folder = await scanAddonFolder(OLD_SCANNER_FOLDER, join(getAddonsPath(installation), OLD_SCANNER_FOLDER), installation.clientType);
  return folder && !isDeveloperCopy(folder) ? folder : undefined;
}

/** A carry written beside its targets: swap it in, then keep or undo it. */
export interface Carry {
  /** How many accounts' saved files it carries. */
  readonly count: number;
  /** Swap every new saved file in. A failure puts back what it swapped. */
  commit(): Promise<void>;
  /** Put back every saved file as it was before commit. */
  undo(): Promise<void>;
  /** After a commit that stands: drop the saved files it replaced. */
  finish(): Promise<void>;
  /**
   * After a failure: drop the prepared files not swapped in. Files an undo
   * couldn't put back stay beside their targets.
   */
  discard(): Promise<void>;
}

interface Move {
  /** The saved file under the new name. */
  target: string;
  /** Whether there was one before the carry. */
  existed: boolean;
}

const mtime = async (path: string) => (await stat(path).catch(() => undefined))?.mtimeMs;

/**
 * Prepare the carry of the old saved scans in `wtfPath`: under each WoW
 * account whose ForeverCraftScanner.lua has no ForeverWowCraftScanner.lua
 * beside it, or an older one, write the same data under the new variable
 * name beside the target. The old file stays. Nothing a player or the game
 * reads changes until commit. A failure removes what was written.
 */
export async function prepareCarry(wtfPath: string): Promise<Carry> {
  const accountsPath = join(wtfPath, "Account");
  const accounts = (await readdir(accountsPath, { withFileTypes: true }).catch(() => []))
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
  const moves: Move[] = [];
  try {
    for (const account of accounts) {
      const saved = join(accountsPath, account, "SavedVariables");
      const old = join(saved, `${OLD_SCANNER_FOLDER}.lua`);
      const target = join(saved, `${FWC_SCANNER_FOLDER}.lua`);
      const [oldAt, newAt] = [await mtime(old), await mtime(target)];
      if (oldAt === undefined || (newAt !== undefined && newAt >= oldAt)) {
        continue;
      }
      moves.push({ target, existed: newAt !== undefined });
      const text = await readFile(old, "utf8");
      // Every line that assigns the old global, as upstream's re.sub.
      await writeFile(target + NEXT, text.replace(new RegExp(`^${OLD_SAVED}\\b`, "gm"), SAVED));
    }
  } catch (err) {
    await discard(moves);
    throw err;
  }

  const swapped: Move[] = [];
  const undo = async () => {
    for (const move of swapped.splice(0).reverse()) {
      await (move.existed ? rename(move.target + PREVIOUS, move.target) : unlink(move.target));
    }
  };
  return {
    count: moves.length,
    async commit() {
      try {
        for (const move of moves) {
          if (move.existed) {
            await rename(move.target, move.target + PREVIOUS);
          }
          try {
            await rename(move.target + NEXT, move.target);
          } catch (err) {
            if (move.existed) await rename(move.target + PREVIOUS, move.target);
            throw err;
          }
          swapped.push(move);
        }
      } catch (err) {
        await undo();
        throw err;
      }
    },
    undo,
    async finish() {
      await Promise.all(moves.map((m) => unlink(m.target + PREVIOUS).catch(() => {})));
    },
    discard: () => discard(moves),
  };
}

/** Remove the carry's prepared files that weren't swapped in. */
async function discard(moves: Move[]): Promise<void> {
  await Promise.all(moves.map((m) => unlink(m.target + NEXT).catch(() => {})));
}
