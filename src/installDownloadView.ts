/**
 * Install WoW's client download in a player's words (C02–C12): what every
 * surface's progress block shows for the engine's InstallDownload.
 */

import type { InstallDownload, InstallDownloadPhase } from "../backend/src/api/contracts";
import { installableWowClient } from "../backend/src/wow/clients";
import type { BoxText } from "./gamePageBox";
import { downloadReason, type DownloadAction } from "./installDownload";
import { downloadInProgress } from "./installRun";
import { formatBytes, plural } from "./text";

export interface DownloadProgressView {
  /** The client's name, as the wizard lists it. */
  client: string;
  /** The phase in a player's words, with the percent while it downloads or is paused. */
  status: string;
  /** The bar's percent; null shows a spinner instead (nothing to measure). */
  percent: number | null;
  /** Bytes done of the total, the rate and the time left, as they are known. */
  facts: string[];
  /** Who paused it and what happens next; null when not paused. */
  note: string | null;
  canPause: boolean;
  canResume: boolean;
  /** Resume was pressed and the engine is starting the download again. */
  resuming: boolean;
  canCancel: boolean;
}

const STATUS: Record<InstallDownloadPhase, string> = {
  starting: "Starting",
  preparing: "Preparing",
  downloading: "Downloading",
  paused: "Paused",
  resuming: "Resuming",
  checking: "Checking",
  repairing: "Repairing",
  registering: "Adding the installation",
  finished: "Done",
  stopping: "Stopping",
  handoff: "Stopped",
  cancelled: "Cancelled",
};

/** The client's name from its version UID: "WoW" for one WoWDeck doesn't know. */
export function clientName(versionUid: string): string {
  return installableWowClient(versionUid)?.shortName ?? "WoW";
}

/** "Less than a minute left", "3 minutes left", "1 hour 20 minutes left" (C10: never "5 h"). */
export function timeLeft(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  if (minutes < 1) return "Less than a minute left";
  if (minutes < 60) return `${plural(minutes, "minute")} left`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return `${plural(hours, "hour")}${rest ? ` ${plural(rest, "minute")}` : ""} left`;
}

function pausedNote(download: InstallDownload): string {
  switch (download.pausedBy) {
    case "gameplay":
      return "Paused while a game runs. It goes on once the game closes.";
    case "wow_folder":
      return "Waiting for the WoW folder. Is the SD card inserted?";
    case "agent":
      return download.error
        ? `Couldn't start Blizzard's downloader. ${downloadReason(download.error)}`
        : "Couldn't start Blizzard's downloader. Resume to try again.";
    default:
      return "You paused it";
  }
}

/** The engine's percent, kept within 0–100. */
function boundedPercent(download: InstallDownload): number {
  return Math.min(100, Math.max(0, download.percent));
}

export function downloadProgressView(download: InstallDownload): DownloadProgressView {
  const { phase } = download;
  const measured = phase === "downloading" || phase === "paused";
  const percent = boundedPercent(download);
  const facts: string[] = [];
  if (measured && download.bytes) {
    facts.push(`${formatBytes(download.bytes.done)} of ${formatBytes(download.bytes.total)}`);
  }
  if (phase === "downloading") {
    if (download.bytesPerSecond > 0) facts.push(`${formatBytes(download.bytesPerSecond)}/s`);
    if (download.secondsLeft !== null) facts.push(timeLeft(download.secondsLeft));
  }
  return {
    client: clientName(download.versionUid),
    status: measured ? `${STATUS[phase]} · ${Math.floor(percent)}%` : STATUS[phase],
    percent: measured ? percent : null,
    facts,
    note: phase === "paused" ? pausedNote(download) : null,
    canPause: phase === "preparing" || phase === "downloading",
    canResume: phase === "paused",
    resuming: phase === "resuming",
    canCancel:
      phase === "preparing" ||
      phase === "downloading" ||
      phase === "paused" ||
      phase === "resuming",
  };
}

/**
 * Pause or Resume's label on every surface: the call that is out, then the
 * phase. Resuming reads "Resuming…" until the download runs again.
 */
export function toggleLabel(view: DownloadProgressView, busy: DownloadAction | null): string {
  if (busy === "pause") return "Pausing…";
  if (busy === "resume" || view.resuming) return "Resuming…";
  return view.canResume ? "Resume" : "Pause";
}

/** The heading of an action the engine refused (C01). */
export function refusalTitle(action: DownloadAction): string {
  return `Couldn't ${action} the download`;
}

/** ADR 0022's handoff, in the words the wizard's handoff page uses. */
export const HANDOFF_TITLE = "Couldn't start the download";
export const HANDOFF_TEXT = "Open Battle.net and install World of Warcraft there.";
export const OPEN_REFUSED = "Couldn't open Battle.net. Start it from your library.";

/** A button of the game page's download box, by what it does. */
export interface DownloadBoxButton {
  action: "toggle" | "cancel" | "openBattleNet";
  label: string;
  primary: boolean;
  /** Shown faded, still a focus stop; A does nothing. */
  inert: boolean;
}

export interface DownloadBoxView {
  spinner: boolean;
  line1: BoxText[];
  line2: string;
  percent: number | null;
  buttons: DownloadBoxButton[];
}

export interface DownloadBoxInput {
  download: InstallDownload | null;
  busy: DownloadAction | null;
  refusal: { action: DownloadAction; reason: string } | null;
  /** Steam refused to start the handoff's Battle.net. */
  openRefused: boolean;
}

/**
 * The download as a box on Steam's game page (#413), in the look of the
 * WoW addons box (gamePageBox.ts): line 1 the client and its phase, line 2
 * the facts or who paused it, the bar while it downloads or is paused.
 * Its buttons keep their places in every phase, faded when they do
 * nothing, so focus never falls off a button that went (S34). The handoff
 * shows ADR 0022's message with Open Battle.net. Null: nothing to show.
 */
export function downloadBoxView({
  download,
  busy,
  refusal,
  openRefused,
}: DownloadBoxInput): DownloadBoxView | null {
  if (download?.phase === "handoff") {
    return {
      spinner: false,
      line1: [{ text: HANDOFF_TITLE, tone: "strong" }],
      line2: openRefused ? OPEN_REFUSED : HANDOFF_TEXT,
      percent: null,
      buttons: [{ action: "openBattleNet", label: "Open Battle.net", primary: true, inert: false }],
    };
  }
  if (!downloadInProgress(download)) return null;
  const view = downloadProgressView(download);
  return {
    spinner: view.percent === null,
    line1: refusal
      ? [{ text: refusalTitle(refusal.action), tone: "error" }]
      : [{ text: view.client, tone: "strong" }, { text: ` · ${view.status}` }],
    line2: refusal?.reason ?? view.note ?? view.facts.join(" · "),
    percent: view.percent,
    buttons: [
      {
        action: "toggle",
        label: toggleLabel(view, busy),
        primary: view.canResume,
        inert: busy !== null || !(view.canPause || view.canResume),
      },
      {
        action: "cancel",
        label: busy === "cancel" ? "Cancelling…" : "Cancel",
        primary: false,
        inert: busy !== null || !view.canCancel,
      },
    ],
  };
}

/** What the download's shortcut tile shows in Steam's library (#415). */
export interface DownloadTileMark {
  state: "downloading" | "paused" | "handoff";
  /** Whole percent for the ring; null when there is nothing to measure. */
  percent: number | null;
  /** The mark in words, for the badge's aria-label. */
  label: string;
}

/**
 * The client download as a mark on its Battle.net shortcut's library tile
 * (home and grid; steamDom/homeBadge.ts draws it). Null: the tile shows its
 * usual badge, if any.
 */
export function downloadTileMark(download: InstallDownload | null): DownloadTileMark | null {
  if (download?.phase === "handoff") {
    return { state: "handoff", percent: null, label: HANDOFF_TITLE };
  }
  if (!downloadInProgress(download)) return null;
  const view = downloadProgressView(download);
  // Resuming keeps the ring where the download stopped (DEVICE kaptan: it
  // fell to empty for a few seconds, then jumped back).
  const percent = download.phase === "resuming" ? boundedPercent(download) : view.percent;
  return {
    state: download.phase === "paused" ? "paused" : "downloading",
    percent: percent === null ? null : Math.floor(percent),
    label: `${view.client} · ${view.status}`,
  };
}
