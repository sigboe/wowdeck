/**
 * Steam's "Allow downloads during gameplay", reported to the engine
 * (install.gameplay, #394): Install WoW's client download follows it.
 *
 * Depends on: Steam's `window.settingsStore.clientSettings`, which holds
 * the client setting `download_while_app_running` (a boolean, field 8010 of
 * Steam's client settings; its Downloads page reads it by that name), and
 * `window.SteamUIStore.RunningApps`, Steam's own running-app list (read in
 * Steam's UI bundle, 2026-12). Neither is reachable from the engine.
 * Fails as: a store or field that is missing, of another type, or throws
 * reads as null. The engine pauses for an unreadable setting while a game
 * runs, and for nothing while it can't tell whether one runs.
 *
 * What counts as a game: any app in Steam's running-app list, as Steam
 * counts it for its own downloads. WoWDeck's Battle.net shortcut and WoW
 * started through it count; the Agent helper, which the engine runs outside
 * Steam, doesn't.
 */

import type { GameplayReport } from "../backend/src/api/contracts";
import type { Clock } from "./clock";

/** The parts of Steam's window this reads. */
export interface SteamGameplayReach {
  SteamUIStore?: { RunningApps?: unknown } | null;
  settingsStore?: { clientSettings?: { download_while_app_running?: unknown } | null } | null;
}

export function readGameplay(steam: SteamGameplayReach): GameplayReport {
  let gameRunning: boolean | null = null;
  let downloadsAllowed: boolean | null = null;
  try {
    const apps = steam.SteamUIStore?.RunningApps;
    if (Array.isArray(apps)) gameRunning = apps.length > 0;
  } catch {
    // Unreadable: null.
  }
  try {
    const allowed = steam.settingsStore?.clientSettings?.download_while_app_running;
    if (typeof allowed === "boolean") downloadsAllowed = allowed;
  } catch {
    // Unreadable: null.
  }
  return { gameRunning, downloadsAllowed };
}

/** How often Steam's state is read: in memory, so cheap. */
const READ_MS = 2_000;
/** A report is sent again this often, so an engine that restarted hears it (it pauses nothing before the first). */
const RESEND_MS = 30_000;

export interface GameplayReportDeps {
  clock: Clock;
  read: () => GameplayReport;
  send: (report: GameplayReport) => Promise<unknown>;
}

/**
 * Report at start, on every change, and every RESEND_MS. A failed send
 * (engine not connected yet) is tried again at the next read. Returns the
 * stop.
 */
export function startGameplayReport(deps: GameplayReportDeps): () => void {
  let last: GameplayReport | null = null;
  let sinceSent = 0;
  const tick = (elapsed: number) => {
    sinceSent += elapsed;
    const report = deps.read();
    const changed =
      !last ||
      last.gameRunning !== report.gameRunning ||
      last.downloadsAllowed !== report.downloadsAllowed;
    if (!changed && sinceSent < RESEND_MS) return;
    last = report;
    sinceSent = 0;
    void deps.send(report).catch(() => {
      last = null;
    });
  };
  tick(0);
  const handle = deps.clock.setInterval(() => tick(READ_MS), READ_MS);
  return () => deps.clock.clearInterval(handle);
}
