/**
 * Install WoW's client download in a player's words (C02–C12): the one
 * place that turns the engine's InstallDownload into what every surface
 * draws (the QAM rows, the game page's box, the library tile, the wizard's
 * handoff page): its labels, which buttons show, and which do nothing.
 *
 * It keeps no copy of the engine's phase rules (#437). Which of pause,
 * resume and cancel the engine takes now, and why it refuses one, come
 * with the download (`actions`); whether it still runs comes as `running`.
 * The phase only picks words.
 */

import {
  START_UNREACHABLE_CODE,
  type DownloadAction,
  type InstallDownload,
  type InstallDownloadPhase,
} from "../backend/src/api/contracts";
import { installableWowClient } from "../backend/src/wow/clients";
import type { BoxText } from "./gamePageBox";
import { downloadReason, stoppedShort } from "./installDownload";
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
  /** Who paused it and what happens next, or the card to insert; null when not paused. */
  note: string | null;
}

const STATUS: Record<InstallDownloadPhase, string> = {
  starting: "Starting",
  preparing: "Preparing",
  checkingConnection: "Checking the connection",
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

/**
 * Who paused it and what happens next. While its WoW folder is missing the
 * engine refuses Resume, and its reason names the card to insert: that is
 * what the player needs, whoever paused it.
 */
function pausedNote(download: InstallDownload): string {
  const { resume } = download.actions;
  if (!resume.accepted && resume.reason?.code === "wow_folder_unavailable")
    return resume.reason.message;
  switch (download.pausedBy) {
    case "gameplay":
      return "Paused while a game runs. It goes on once the game closes.";
    case "wow_folder":
      // Its folder is back (Resume is taken): the engine resumes it next.
      return "Waiting for the WoW folder";
    case "agent":
      if (download.error && stoppedShort(download.error)) return downloadReason(download.error);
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
  };
}

/** The heading of an action the engine refused (C01). */
export function refusalTitle(action: DownloadAction): string {
  return `Couldn't ${action} the download`;
}

/** ADR 0022's handoff, the same on every surface: the QAM, the game page, the tile and the wizard. */
export interface HandoffText {
  title: string;
  text: string;
  /** What its button does: start the download's Battle.net shortcut, or the same install again. */
  does: "openBattleNet" | "tryAgain";
  button: string;
  /** Steam refused to start that shortcut: what to do instead; null otherwise. */
  refused: string | null;
}

/**
 * Whether the handoff with the download's `error` takes Try again: its start
 * failed because Blizzard couldn't be reached (#577), and Battle.net's
 * window would fail the same way.
 */
export function canTryAgain(error: { code: string } | null): boolean {
  return error?.code === START_UNREACHABLE_CODE;
}

const HANDOFF_TITLE = "Couldn't start the download";

/** The handoff's words: the connection and Try again when it can (`canTryAgain`), else Battle.net. */
export function handoffText(tryAgain: boolean, openRefused: boolean): HandoffText {
  if (tryAgain) {
    return {
      title: HANDOFF_TITLE,
      text: "Blizzard's servers didn't answer. Check your connection and try again.",
      does: "tryAgain",
      button: "Try again",
      refused: null,
    };
  }
  return {
    title: HANDOFF_TITLE,
    text: "Open Battle.net and install World of Warcraft there.",
    does: "openBattleNet",
    button: "Open Battle.net",
    refused: openRefused ? "Couldn't open Battle.net. Start it from your library." : null,
  };
}

/** Where the download is drawn: QAM rows (only what works shows), or Steam's game page (buttons keep their places, S34). */
export type DownloadSurface = "qam" | "page";

/** A button of the download, by its place and what it does. */
export interface DownloadButton {
  /**
   * Its place, kept while it changes its job: the toggle Resumes or Pauses,
   * and "pause" is a second Pause beside a Resume (a gameplay pause takes
   * both). The QAM keys focus memory by it.
   */
  slot: "toggle" | "pause" | "cancel" | HandoffText["does"];
  does: DownloadAction | HandoffText["does"];
  label: string;
  primary: boolean;
  /** A does nothing: the engine refuses it now, or a call is out. Still a focus stop. */
  inert: boolean;
  /** Greyed: another button's call is out. */
  faded: boolean;
  /** Its call is out (or the download resumes): Steam's spinner in place of its icon. */
  working: boolean;
}

export interface DownloadViewInput {
  download: InstallDownload | null;
  /** The action whose call is out. */
  busy: DownloadAction | null;
  /** The last action the engine refused, and why in a player's words. */
  refusal: { action: DownloadAction; reason: string } | null;
  /** Steam refused to start the handoff's Battle.net. */
  openRefused: boolean;
  /** Try again runs the install now; `reason`: why the last one started nothing. */
  again: { working: boolean; reason: string | null };
}

export type DownloadView =
  | { kind: "handoff"; handoff: HandoffText; buttons: DownloadButton[] }
  | {
      kind: "progress";
      progress: DownloadProgressView;
      buttons: DownloadButton[];
      refusal: { title: string; reason: string } | null;
    };

/**
 * The download as `surface` draws it: its progress and buttons while the
 * engine says it runs, ADR 0022's handoff after one, nothing otherwise
 * (none started, finished or cancelled).
 */
export function downloadView(
  input: DownloadViewInput,
  surface: DownloadSurface,
): DownloadView | null {
  const { download, busy, refusal, openRefused, again } = input;
  if (download?.phase === "handoff") {
    const tryAgain = canTryAgain(download.error);
    const text = handoffText(tryAgain, openRefused);
    const handoff = tryAgain ? { ...text, refused: again.reason } : text;
    const working = tryAgain && again.working;
    return {
      kind: "handoff",
      handoff,
      buttons: [
        {
          slot: handoff.does,
          does: handoff.does,
          label: working ? "Trying again…" : handoff.button,
          primary: true,
          inert: working,
          faded: false,
          working,
        },
      ],
    };
  }
  if (!download?.running) return null;
  return {
    kind: "progress",
    progress: downloadProgressView(download),
    buttons: actionButtons(download, busy, surface),
    refusal: refusal && { title: refusalTitle(refusal.action), reason: refusal.reason },
  };
}

/**
 * Pause, Resume and Cancel as the engine accepts them. The toggle Resumes
 * when the engine takes a resume, and Pauses otherwise; when it takes both
 * (a gameplay pause), a Pause shows beside it, so the player can keep it
 * paused once the game stops. A resuming download keeps its toggle,
 * reading "Resuming…": the player just pressed it, and focus stays on it
 * (DEVICE kaptan 2026-12-04: it vanished and focus fell to nothing).
 */
function actionButtons(
  download: InstallDownload,
  busy: DownloadAction | null,
  surface: DownloadSurface,
): DownloadButton[] {
  const { actions } = download;
  const resuming = download.phase === "resuming";
  const toggleDoes: DownloadAction = actions.resume.accepted
    ? "resume"
    : actions.pause.accepted
      ? "pause"
      : download.phase === "paused" || resuming
        ? "resume"
        : "pause";
  const working = (does: DownloadAction) => busy === does || (does === "resume" && resuming);
  const button = (slot: DownloadButton["slot"], does: DownloadAction): DownloadButton => ({
    slot,
    does,
    label: label(does, working(does)),
    primary: does === "resume" && actions.resume.accepted,
    inert: busy !== null || !actions[does].accepted,
    faded: busy !== null && busy !== does,
    working: working(does),
  });
  const qam = surface === "qam";
  const buttons: DownloadButton[] = [];
  if (!qam || actions.pause.accepted || actions.resume.accepted || working(toggleDoes))
    buttons.push(button("toggle", toggleDoes));
  if (toggleDoes === "resume" && actions.pause.accepted) buttons.push(button("pause", "pause"));
  if (!qam || actions.cancel.accepted) buttons.push(button("cancel", "cancel"));
  return buttons;
}

function label(does: DownloadAction, working: boolean): string {
  if (does === "cancel") return working ? "Cancelling…" : "Cancel";
  if (does === "pause") return working ? "Pausing…" : "Pause";
  return working ? "Resuming…" : "Resume";
}

export interface DownloadBoxView {
  spinner: boolean;
  line1: BoxText[];
  line2: string;
  percent: number | null;
  buttons: DownloadButton[];
}

/**
 * The download as a box on Steam's game page (#413), in the look of the
 * WoW addons box (gamePageBox.ts): line 1 the client and its phase, line 2
 * the facts or who paused it, the bar while it downloads or is paused.
 * Its buttons keep their places in every phase, faded when they do
 * nothing, so focus never falls off a button that went (S34). The handoff
 * shows ADR 0022's message with Open Battle.net, or Try again after a start
 * without a connection (#577). Null: nothing to show.
 */
export function downloadBoxView(input: DownloadViewInput): DownloadBoxView | null {
  const view = downloadView(input, "page");
  if (!view) return null;
  if (view.kind === "handoff") {
    return {
      spinner: false,
      line1: [{ text: view.handoff.title, tone: "strong" }],
      line2: view.handoff.refused ?? view.handoff.text,
      percent: null,
      buttons: view.buttons,
    };
  }
  const { progress, refusal } = view;
  return {
    spinner: progress.percent === null,
    line1: refusal
      ? [{ text: refusal.title, tone: "error" }]
      : [{ text: progress.client, tone: "strong" }, { text: ` · ${progress.status}` }],
    line2: refusal?.reason ?? progress.note ?? progress.facts.join(" · "),
    percent: progress.percent,
    buttons: view.buttons,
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
  if (!download?.running) return null;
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
