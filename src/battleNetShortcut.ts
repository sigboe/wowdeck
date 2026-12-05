/**
 * Install WoW's first step for a new Battle.net: the Steam shortcut that
 * owns Battle.net's Proton prefix (ADR 0021). Every Steam client call
 * Install WoW makes for it sits behind this module.
 */

import type { SavedShortcut, SetupCard } from "../backend/src/api/contracts";
import { engine } from "./engineLink";
import type { Rpc } from "./services/envelope";
import { listSteamShortcuts, type SteamGame } from "./steamLibrary";

/** The part of `SteamClient.Apps` that creates a shortcut. */
export interface ShortcutApps {
  AddShortcut(name: string, exe: string, startDir: string, launchOptions: string): Promise<number>;
  SetShortcutName(appId: number, name: string): void;
  SetShortcutExe(appId: number, exe: string): void;
  SetShortcutStartDir(appId: number, startDir: string): void;
  SpecifyCompatTool(appId: number, tool: string): void;
  RemoveShortcut(appId: number): void;
  /** Optional: only a card's shortcut needs it (ADR 0025). */
  SetShortcutLaunchOptions?(appId: number, launchOptions: string): void;
  /** Start an app by its game ID, as Steam's Play does; optional, since only the handoff needs it. */
  RunGame?(gameId: string, launchOptions: string, show: number, flags: number): unknown;
}

/**
 * The game ID Steam starts a shortcut by: its appid in the high 32 bits,
 * the shortcut type in the low ones, as a decimal string (DEVICE
 * 2026-11-18, docs/hardware/2026-11-18-steam-launch-delivery).
 */
function shortcutGameId(appId: number): string {
  return ((BigInt(appId) << 32n) | 0x02000000n).toString();
}

export interface ShortcutRequest {
  /** The branding's shortcut name (Brandings.ts). */
  name: string;
  /** The card the Battle.net goes on (ADR 0025); absent for internal storage. */
  card?: SetupCard;
}

/** `ok` only once Steam has saved the shortcut to `shortcuts.vdf`. */
export type ShortcutResult = { ok: true; shortcut: SavedShortcut } | { ok: false; error: string };

export interface BattleNetShortcutDeps {
  /** Steam's client API, or undefined when this Steam build lacks part of it. */
  apps(): ShortcutApps | undefined;
  rpc: Rpc;
  wait(ms: number): Promise<void>;
  /** The non-Steam shortcuts in Steam's library (steamLibrary.ts), for a card shortcut's name; none when absent. */
  library?(): SteamGame[];
}

/**
 * A card shortcut's name (ADR 0025): the branding's name, or, when another
 * shortcut in the library already has it (whatever its case), the branding's
 * name with the card's name after it: "World of Warcraft (WoWCard)", so a
 * Battle.net on internal storage and one on a card can be told apart. The
 * shortcut `self` never counts as taken.
 */
export function cardShortcutName(
  name: string,
  card: string,
  library: SteamGame[],
  self?: number,
): string {
  const wanted = name.toLocaleLowerCase();
  const taken = library.some(
    (game) => game.appId !== self && game.name.toLocaleLowerCase() === wanted,
  );
  return taken ? `${name} (${card})` : name;
}

/**
 * DEVICE (kaptan, spike #366): Steam wrote `shortcuts.vdf` about 50 ms
 * after the last setter, and a hard kill inside that window lost the
 * shortcut. 20 reads 250 ms apart give it about 5 s.
 */
const READ_BACK_INTERVAL_MS = 250;
const READ_BACK_ATTEMPTS = 20;
const FAILED: ShortcutResult = { ok: false, error: "Couldn't create the Battle.net shortcut" };

const quoted = (path: string) => `"${path}"`;

/**
 * LIVE (spike #366): AddShortcut took these, and the setters replaced them
 * at once. The real exe holds the appid, so it is known only after.
 */
const PLACEHOLDER_EXE = "/usr/bin/true";
const PLACEHOLDER_START_DIR = "/tmp";

export function createBattleNetShortcut({
  apps,
  rpc,
  wait,
  library = () => [],
}: BattleNetShortcutDeps) {
  /** The saved shortcut once it holds what was set, else null (not yet, or the read failed). */
  async function readBack(
    appId: number,
    expected: Omit<SavedShortcut, "icon">,
  ): Promise<SavedShortcut | null> {
    try {
      const { shortcut } = await rpc("install.shortcut", { appId });
      const complete =
        shortcut?.name === expected.name &&
        shortcut.exe === expected.exe &&
        shortcut.startDir === expected.startDir &&
        shortcut.launchOptions === expected.launchOptions;
      return complete ? shortcut : null;
    } catch {
      return null;
    }
  }

  /** The name `shortcuts.vdf` holds for `appId`; null when it isn't there or the read failed. */
  async function savedName(appId: number): Promise<string | null> {
    try {
      return (await rpc("install.shortcut", { appId })).shortcut?.name ?? null;
    } catch {
      return null;
    }
  }

  /** Remove a shortcut Install WoW made; a Steam that refuses is left as it is. */
  function remove(appId: number): void {
    try {
      apps()?.RemoveShortcut(appId);
    } catch {
      console.warn("wowdeck: Steam refused to remove the Battle.net shortcut");
    }
  }

  /**
   * Battle.net's launcher in the shortcut's own prefix, or in the card's
   * (install.launcher), with the launch option a card's needs; null when the
   * engine can't say.
   */
  async function launcher(
    appId: number,
    card: SetupCard | undefined,
  ): Promise<{ exe: string; startDir: string; launchOptions: string } | null> {
    try {
      const { result } = await rpc("install.launcher", {
        appId,
        ...(card ? { card: card.folder } : {}),
      });
      return result;
    } catch {
      return null;
    }
  }

  return {
    /**
     * Add the shortcut, set its name, point it at Battle.net's launcher in
     * its own prefix, fix Proton Experimental, then wait for Steam to save
     * it. On failure no shortcut is claimed and the new one is removed.
     * A card's shortcut (ADR 0025) points into the card's prefix, sets that
     * prefix with its launch option, and takes cardShortcutName's name.
     */
    async create(request: ShortcutRequest): Promise<ShortcutResult> {
      const steam = apps();
      if (!steam) return FAILED;
      const { card } = request;
      if (card && typeof steam.SetShortcutLaunchOptions !== "function") return FAILED;
      const name = card ? cardShortcutName(request.name, card.name, library()) : request.name;
      let appId: number;
      try {
        appId = await steam.AddShortcut(name, PLACEHOLDER_EXE, PLACEHOLDER_START_DIR, "");
      } catch {
        console.warn("wowdeck: Steam refused to create the Battle.net shortcut");
        return FAILED;
      }
      const target = await launcher(appId, card);
      if (!target) {
        remove(appId);
        return FAILED;
      }
      const exe = quoted(target.exe);
      const startDir = quoted(target.startDir);
      try {
        steam.SetShortcutName(appId, name);
        steam.SetShortcutExe(appId, exe);
        steam.SetShortcutStartDir(appId, startDir);
        if (target.launchOptions) steam.SetShortcutLaunchOptions!(appId, target.launchOptions);
        steam.SpecifyCompatTool(appId, "proton_experimental");
      } catch {
        console.warn("wowdeck: Steam refused to set up the Battle.net shortcut");
        remove(appId);
        return FAILED;
      }
      const expected = { appId, name, exe, startDir, launchOptions: target.launchOptions };
      for (let attempt = 0; attempt < READ_BACK_ATTEMPTS; attempt++) {
        if (attempt > 0) await wait(READ_BACK_INTERVAL_MS);
        const shortcut = await readBack(appId, expected);
        if (shortcut) return { ok: true, shortcut };
      }
      console.warn("wowdeck: Steam never saved the new Battle.net shortcut");
      remove(appId);
      return FAILED;
    },
    remove,

    /**
     * Rename the shortcut `appId` Install WoW made (the branding page,
     * #408), then wait for Steam to save the name, as `create` does. False
     * when Steam refuses the name or never saves it; the shortcut keeps
     * whatever name Steam has. A card's shortcut takes cardShortcutName's name.
     */
    async rename(appId: number, branded: string, card?: SetupCard): Promise<boolean> {
      const steam = apps();
      if (!steam) return false;
      const name = card ? cardShortcutName(branded, card.name, library(), appId) : branded;
      try {
        steam.SetShortcutName(appId, name);
      } catch {
        console.warn("wowdeck: Steam refused to rename the Battle.net shortcut");
        return false;
      }
      for (let attempt = 0; attempt < READ_BACK_ATTEMPTS; attempt++) {
        if (attempt > 0) await wait(READ_BACK_INTERVAL_MS);
        if ((await savedName(appId)) === name) return true;
      }
      console.warn("wowdeck: Steam never saved the Battle.net shortcut's new name");
      return false;
    },

    /**
     * Point the card shortcut `appId` at its card's new mount path (ADR
     * 0025, install.cardsMoved): its exe, start folder and launch option,
     * then wait for Steam to save them, as `create` does. Its name, artwork
     * and app id stay. False when Steam can't set all three or never saves
     * them; the shortcut is then left as Steam has it.
     */
    async retarget(
      appId: number,
      target: { exe: string; startDir: string; launchOptions: string },
    ): Promise<boolean> {
      const steam = apps();
      if (typeof steam?.SetShortcutLaunchOptions !== "function") return false;
      const exe = quoted(target.exe);
      const startDir = quoted(target.startDir);
      try {
        steam.SetShortcutExe(appId, exe);
        steam.SetShortcutStartDir(appId, startDir);
        steam.SetShortcutLaunchOptions(appId, target.launchOptions);
      } catch {
        console.warn("wowdeck: Steam refused to point the card's shortcut at its new path");
        return false;
      }
      for (let attempt = 0; attempt < READ_BACK_ATTEMPTS; attempt++) {
        if (attempt > 0) await wait(READ_BACK_INTERVAL_MS);
        try {
          const { shortcut } = await rpc("install.shortcut", { appId });
          if (
            shortcut?.exe === exe &&
            shortcut.startDir === startDir &&
            shortcut.launchOptions === target.launchOptions
          ) {
            return true;
          }
        } catch {
          // Asked again on the next attempt.
        }
      }
      console.warn("wowdeck: Steam never saved the card shortcut's new path");
      return false;
    },

    /**
     * Start the shortcut through Steam, as its Play does: Battle.net opens
     * in its own window (the handoff, ADR 0022). False when Steam can't
     * start it.
     */
    start(appId: number): boolean {
      const steam = apps();
      if (typeof steam?.RunGame !== "function") return false;
      try {
        void Promise.resolve(steam.RunGame(shortcutGameId(appId), "", -1, 0)).catch(() => {});
        return true;
      } catch {
        console.warn("wowdeck: Steam refused to start the Battle.net shortcut");
        return false;
      }
    },
  };
}

/**
 * G13: `AddShortcut`, the `SetShortcut*` setters, `SpecifyCompatTool` and
 * `RemoveShortcut` are Steam's own (`@decky/ui` types them). LIVE on kaptan
 * (spike #366, 2026-12-01): AddShortcut resolved the appid in 385 ms, the
 * setters ran synchronously, `SpecifyCompatTool(appid, "proton_experimental")`
 * reached `config.vdf`, and RemoveShortcut removed the wiped shortcut.
 * Any of them missing: creating fails and says so.
 * `SetShortcutLaunchOptions(appId, options)`: LIVE on kaptan (spike #367,
 * 2026-12-04), set the card prefix's launch option; missing, only a card's
 * shortcut fails. `RunGame(gameId, "",
 * -1, 0)` is what WoWDeck's Play already calls for a shortcut (DEVICE
 * 2026-11-18, steamLaunchActions.ts); missing, Open Battle.net says it
 * couldn't.
 */
function steamShortcutApps(): ShortcutApps | undefined {
  const apps = window.SteamClient?.Apps as Partial<ShortcutApps> | undefined;
  if (
    typeof apps?.AddShortcut !== "function" ||
    typeof apps.SetShortcutName !== "function" ||
    typeof apps.SetShortcutExe !== "function" ||
    typeof apps.SetShortcutStartDir !== "function" ||
    typeof apps.SpecifyCompatTool !== "function" ||
    typeof apps.RemoveShortcut !== "function"
  ) {
    return undefined;
  }
  return apps as ShortcutApps;
}

export const battleNetShortcut = createBattleNetShortcut({
  apps: steamShortcutApps,
  rpc: engine.rpc,
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  library: listSteamShortcuts,
});
