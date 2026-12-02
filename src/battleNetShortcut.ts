/**
 * Install WoW's first step for a new Battle.net: the Steam shortcut that
 * owns Battle.net's Proton prefix (ADR 0021). Every Steam client call
 * Install WoW makes for it sits behind this module.
 */

import type { SavedShortcut } from "../backend/src/api/contracts";
import { engine } from "./engineLink";
import type { Rpc } from "./services/envelope";

/** The part of `SteamClient.Apps` that creates a shortcut. */
export interface ShortcutApps {
  AddShortcut(name: string, exe: string, startDir: string, launchOptions: string): Promise<number>;
  SetShortcutName(appId: number, name: string): void;
  SetShortcutExe(appId: number, exe: string): void;
  SetShortcutStartDir(appId: number, startDir: string): void;
  SpecifyCompatTool(appId: number, tool: string): void;
}

export interface ShortcutRequest {
  /** The branding's shortcut name. */
  name: string;
  /** Unquoted absolute paths; Steam stores them quoted. */
  exe: string;
  startDir: string;
}

/** `ok` only once Steam has saved the shortcut to `shortcuts.vdf`. */
export type ShortcutResult = { ok: true; shortcut: SavedShortcut } | { ok: false; error: string };

export interface BattleNetShortcutDeps {
  /** Steam's client API, or undefined when this Steam build lacks part of it. */
  apps(): ShortcutApps | undefined;
  rpc: Rpc;
  wait(ms: number): Promise<void>;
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

export function createBattleNetShortcut({ apps, rpc, wait }: BattleNetShortcutDeps) {
  /** The saved shortcut once it holds what was set, else null (not yet, or the read failed). */
  async function readBack(appId: number, expected: SavedShortcut): Promise<SavedShortcut | null> {
    try {
      const { shortcut } = await rpc("install.shortcut", { appId });
      const complete =
        shortcut?.name === expected.name &&
        shortcut.exe === expected.exe &&
        shortcut.startDir === expected.startDir;
      return complete ? shortcut : null;
    } catch {
      return null;
    }
  }

  return {
    /**
     * Add the shortcut, set its name, exe and start folder, fix Proton
     * Experimental, then wait for Steam to save it. On failure no shortcut
     * is claimed; one Steam made but didn't save is lost on its next exit.
     */
    async create(request: ShortcutRequest): Promise<ShortcutResult> {
      const steam = apps();
      if (!steam) return FAILED;
      const exe = quoted(request.exe);
      const startDir = quoted(request.startDir);
      let appId: number;
      try {
        appId = await steam.AddShortcut(request.name, exe, startDir, "");
        steam.SetShortcutName(appId, request.name);
        steam.SetShortcutExe(appId, exe);
        steam.SetShortcutStartDir(appId, startDir);
        steam.SpecifyCompatTool(appId, "proton_experimental");
      } catch {
        console.warn("wowdeck: Steam refused to create the Battle.net shortcut");
        return FAILED;
      }
      const expected = { appId, name: request.name, exe, startDir };
      for (let attempt = 0; attempt < READ_BACK_ATTEMPTS; attempt++) {
        if (attempt > 0) await wait(READ_BACK_INTERVAL_MS);
        const shortcut = await readBack(appId, expected);
        if (shortcut) return { ok: true, shortcut };
      }
      console.warn("wowdeck: Steam never saved the new Battle.net shortcut");
      return FAILED;
    },
  };
}

/**
 * G13: `AddShortcut`, the `SetShortcut*` setters and `SpecifyCompatTool`
 * are Steam's own (`@decky/ui` types them). LIVE on kaptan (spike #366,
 * 2026-12-01): AddShortcut resolved the appid in 385 ms, the setters ran
 * synchronously, `SpecifyCompatTool(appid, "proton_experimental")` reached
 * `config.vdf`. Any of them missing: creating fails and says so.
 */
function steamShortcutApps(): ShortcutApps | undefined {
  const apps = window.SteamClient?.Apps as Partial<ShortcutApps> | undefined;
  if (
    typeof apps?.AddShortcut !== "function" ||
    typeof apps.SetShortcutName !== "function" ||
    typeof apps.SetShortcutExe !== "function" ||
    typeof apps.SetShortcutStartDir !== "function" ||
    typeof apps.SpecifyCompatTool !== "function"
  ) {
    return undefined;
  }
  return apps as ShortcutApps;
}

export const battleNetShortcut = createBattleNetShortcut({
  apps: steamShortcutApps,
  rpc: engine.rpc,
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
});
