/**
 * Install WoW's read-back of the Battle.net shortcut it created through
 * Steam's client API (ADR 0021): the shortcut counts as created only once
 * Steam has written it to a user's `shortcuts.vdf`.
 */

import { realpath } from "node:fs/promises";
import { join } from "node:path";
import type { SavedShortcut } from "../../api/contracts";
import { listDirectory } from "../fs/safe-fs";
import { readSteamShortcuts } from "../installation/SteamShortcuts";

/** A saved shortcut, and the Steam user folder (`userdata/<id>`) whose `shortcuts.vdf` holds it. */
export interface OwnedShortcut {
  shortcut: SavedShortcut;
  userDir: string;
}

export class ShortcutReadBack {
  constructor(private readonly steamHomes: () => string[]) {}

  /**
   * The shortcut with this appid in any Steam user's `shortcuts.vdf`, or
   * null. A file that can't be read yet (missing, or caught mid-write)
   * holds nothing: the caller asks again.
   */
  async find(appId: number): Promise<SavedShortcut | null> {
    return (await this.owners(appId))[0]?.shortcut ?? null;
  }

  /**
   * Every Steam user whose `shortcuts.vdf` holds this appid, with their
   * user folder. Several users can each have a shortcut with the same appid;
   * the caller decides what that means, never by picking one. A user
   * folder reached through two Steam homes (`~/.steam/steam` links to
   * `~/.local/share/Steam` on SteamOS and Jovian) counts once.
   */
  async owners(appId: number): Promise<OwnedShortcut[]> {
    const owners: OwnedShortcut[] = [];
    const seen = new Set<string>();
    for (const root of this.steamHomes()) {
      for (const user of await listDirectory(join(root, "userdata"))) {
        if (!user.isDirectory) continue;
        const real = await realpath(user.path).catch(() => user.path);
        if (seen.has(real)) continue;
        seen.add(real);
        let bytes: Uint8Array;
        try {
          bytes = await Bun.file(join(user.path, "config/shortcuts.vdf")).bytes();
        } catch {
          continue;
        }
        let shortcuts;
        try {
          shortcuts = readSteamShortcuts(bytes);
        } catch {
          continue;
        }
        const found = shortcuts.find((shortcut) => shortcut.appId === appId);
        if (found) {
          owners.push({
            shortcut: { appId, name: found.name ?? "", exe: found.exe, startDir: found.startDir, icon: found.icon ?? "", launchOptions: found.launchOptions },
            userDir: user.path,
          });
        }
      }
    }
    return owners;
  }
}
