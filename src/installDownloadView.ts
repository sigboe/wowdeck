/**
 * Install WoW's client download in a player's words (C02–C12): what every
 * surface's progress block shows for the engine's InstallDownload.
 */

import type { InstallDownload, InstallDownloadPhase } from "../backend/src/api/contracts";
import { installableWowClient } from "../backend/src/wow/clients";
import { downloadReason } from "./installDownload";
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

export function downloadProgressView(download: InstallDownload): DownloadProgressView {
  const { phase } = download;
  const measured = phase === "downloading" || phase === "paused";
  const percent = Math.min(100, Math.max(0, download.percent));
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
