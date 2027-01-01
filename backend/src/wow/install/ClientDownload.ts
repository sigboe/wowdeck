/**
 * WoWDeck's one client download as a state machine (GLOSSARY: Client
 * download). The state is the contract's InstallDownload; every change is
 * one event through `nextDownload`, which is pure: no clock, no Agent, no
 * I/O. ClientDownloadRunner drives it (the install call, the progress polls, then
 * the playable check, the registration) and publishes each new state.
 * Later steps add their phases and events here.
 *
 * Transitions, by phase:
 *
 *   starting    --accepted-->  preparing
 *   preparing   --progress-->  preparing | downloading | checking
 *   downloading --progress-->  preparing | downloading | checking
 *   starting | preparing --unanswered--> checkingConnection
 *   preparing | downloading --paused{by}--> paused (pausedBy: by)
 *   paused (gameplay) --paused{player}--> paused (player)
 *   preparing … repairing, resuming --paused{agent, error}--> paused (agent, error kept)
 *   preparing … repairing, resuming, paused (gameplay) --paused{wow_folder, error}--> paused (wow_folder, error kept)
 *   paused (wow_folder) --paused{player | gameplay}--> paused (player | gameplay, error cleared)
 *   paused      --resumed--->  resuming (pausedBy cleared)
 *   preparing | checkingConnection | downloading | resuming --lost--> resuming
 *   resuming    --progress-->  resuming (no sized download yet, or one not taken for the rest yet) | downloading | checking
 *   resuming    --paused{by}-> paused       (the Agent helper didn't start)
 *   checking    --checked--->  registering (playable) | repairing (not)
 *   repairing   --checked--->  registering (playable) | repairing (not)
 *   registering --registered-> finished
 *   starting … repairing, resuming, checkingConnection --failed--> stopping
 *   preparing | checkingConnection | downloading | paused | resuming --cancelled--> stopping (no error)
 *   stopping    --cleaned--->  handoff      (stopping with an error)
 *   stopping    --cleaned--->  cancelled    (stopping with no error)
 *
 * The playable check (spike #366): the Agent's `playable` turns true early
 * in a download (13 % for Classic Era) and once flipped back to false
 * after the download, so it is read from `GET /game/<uid>` once the Agent
 * reports the download done. "repairing" is the engine's `POST /update`
 * and its re-reads; how long it may take is the engine's bound, which
 * ends it with a "failed" ("not_playable").
 *
 * "registering" is Find WoW's detection run on the WoW folder (ClientDownloadRunner's
 * #register). It is part of reaching "finished", so a view told "finished"
 * already finds the installation in installations.list. It takes no
 * "failed": the client is downloaded and playable, so nothing about
 * registering it may stop or remove it. A registration that found nothing
 * or threw still ends "finished", with no installation.
 *
 * "stopping" is the one cleanup step (ClientDownloadRunner's #stopAndRemove): stop
 * the Agent, then remove the partial client; after "not_playable" the
 * client is fully downloaded and stays, for Battle.net's Scan and Repair
 * (#388). A failure ends in the ADR 0022
 * handoff once it is done; the player's cancel enters "stopping" with no
 * error and ends in "cancelled". "stopping" takes no failure, so a read
 * that fails while a cancel stops the Agent can't turn it into a handoff.
 * "finished", "handoff" and "cancelled" take no event: a new download
 * starts a new state.
 *
 * Cancel, by the player (install.cancel): the rule is that a cancel is
 * taken only while there is a partial client to give up and nothing of the
 * engine's is half done that a stop would leave unclear:
 * - preparing, downloading, resuming: the Agent downloads (or is being
 *   started again to); the cleanup stops it, then removes the files.
 * - checkingConnection: the start failed already; the cleanup it would
 *   come to runs at once, without waiting for the patch service.
 * - paused: the Agent is already stopped; the cleanup only removes them.
 * - starting: refused. The install call is in flight and the download's
 *   start returns once the Agent took it (or once a refusal is handed off), so
 *   the window is one RPC long; a stop then would race the Agent writing
 *   its first files and the finalize's own handoff.
 * - checking, repairing: refused. The client is fully downloaded; a cancel
 *   would throw away gigabytes the Agent is only checking, and a stop in
 *   the middle of Blizzard's repair leaves its files in an unknown state.
 *   Both end on their own (the repair within REPAIR_POLLS).
 * - registering: refused (#389): the client is playable; nothing may
 *   remove it.
 * - stopping: refused; it is already ending.
 *
 * A start that failed in a way the connection can cause (#577,
 * `maybeConnection`): without a network the Agent answers the install form
 * with status 500, or the install with state 1200 (kaptan, 2026-12-31), and
 * with packets dropped it doesn't answer the helper within 21 s (kaptan,
 * 2027-01-01). None of them says why. So "checkingConnection" asks
 * Blizzard's patch service first, and the failure names the connection when
 * that can't be reached (ClientDownloadRunner's #failStart). It is the one
 * failure the player can cancel meanwhile. After an engine restart the check
 * runs again. With Blizzard answering, an Agent lost after it took the
 * install call is recovered as any other ("lost").
 *
 * Pause and resume, by the player (install.pause, install.resume).
 * DEVICE (spike #366, kaptan): no pause call of the Agent's was recorded:
 * every answer carried `paused: false`, and none of the spike's calls set
 * it. So "paused" is the engine's own state, not the Agent's: ClientDownloadRunner
 * stops the Agent helper, which ends the Agent and with it the download,
 * and keeps the files. Resuming starts a fresh helper and sends `POST
 * /update`, which on kaptan carried a killed Retail download on from what
 * was on disk (GET /install/<uid> answered 404 after the restart). The
 * resumed download is then read from `GET /update/<uid>`, the same answer
 * shape. Its first answers (40 s on kaptan) repeat an old progress with a
 * 0-byte stage, so "resuming" keeps the place the pause left until the
 * Agent reports a sized download again. "paused" holds no Agent: it takes
 * no progress and no failure, and stays a running download, so no second
 * one starts while it waits. #393 keeps it across an engine restart.
 *
 * Who paused (#394, `pausedBy`): the player (install.pause) or gameplay
 * (Steam's "Allow downloads during gameplay", install.gameplay: a game
 * runs and the setting is off or unreadable, `gameplayHolds`). Both are
 * the same "paused": the Agent is stopped either way. A gameplay pause
 * resumes once no game runs; a player's never does by itself. So a
 * player's pause during a gameplay pause makes it the player's, and
 * nothing makes a player's pause a gameplay one. A resume whose Agent
 * helper didn't start waits paused for whoever resumed it. The engine
 * itself ("agent") pauses a recovery whose Agent helper couldn't start for
 * a reason of WoWDeck's side (`prefix_busy` after a reboot with Battle.net
 * open, `agent_dat_missing`), and a download that can't go on with something
 * on disk ("Kept", below): the state keeps that `error`, so a surface
 * can say why and offer Resume, and nothing but the player's resume (or a
 * cancel) ends it; gameplay reports never retry it.
 *
 * Kept (ClientDownloadRunner's #cantGoOn): an unexpected answer, or an Agent
 * that kept being lost, never deletes what was downloaded. Without a
 * connection the Agent takes a resume's `POST /update`, then answers state
 * 1200, or never begins with packets dropped (kaptan, 2027-01-01, 4 of 4);
 * neither says why, and the connection may be back by the time anyone asks.
 * So a download with something on disk (`downloadedSome`) waits paused by
 * the engine ("agent"), and its `error` names the connection when Blizzard
 * can't be reached. Only one with nothing downloaded, and Blizzard
 * answering, still ends in the handoff, which removes the client.
 *
 * Waiting for the WoW folder (#393, `pausedBy` "wow_folder"): the folder
 * is missing, usually an SD card that is out or not mounted yet after a
 * reboot (Battle.net's prefix is on internal storage, so it stays). A
 * failure of the Agent's while the folder is missing is the folder's, not
 * the Agent's: the engine stops the Agent and the download waits paused,
 * with `wowFolderUnavailable` as its `error`, instead of a recovery or a
 * handoff, and nothing is removed. A gameplay pause whose resume finds
 * the folder missing waits the same way. Each drive mounted or unmounted
 * checks the folder (a stat, no Agent call; #438) and resumes the download
 * once it is back; a game holding downloads then makes it a gameplay pause
 * instead.
 * The player's pause takes it over, and the player's resume is refused
 * while the folder is still missing, as under any pause (downloadActions).
 *
 * Recovery, by the engine (#392): the Agent helper or the Agent is lost
 * under the download, or the Agent lost the download's operation (its 404
 * to a progress read, spike #366, after a kill). While the Agent
 * downloads (`downloadRecoverable`), that is no handoff: the download goes
 * "resuming" and ClientDownloadRunner resumes it as install.resume does, with a
 * fresh helper and `POST /update`, never the install call again (the
 * Agent refused a second finalize after a kill: 405). The engine bounds
 * it (ClientDownloadRunner's RECOVERIES). Everything else the Agent answers
 * ends the download or keeps it paused ("Kept", below), and a paused, stopping or ended download is left alone. A
 * Steam restart or a suspend that the Agent survives needs nothing: the
 * next progress read answers (spike #366, kaptan: same Agent pid after
 * both). One the Agent doesn't survive shows up as a lost Agent.
 *
 * Saved across an engine restart or a reboot (#393): ClientDownloadRunner saves the
 * download (`savedDownload`) in the engine's state file on every phase
 * change, every change of who paused it or of the download's size, and on
 * a progress read that moved the percent 5 points up or down from the
 * saved one (its SAVE_EVERY_PERCENT), and reads it back at the next start
 * (`restoreDownload`). What the Agent worked on comes back "resuming" and
 * is recovered as a lost Agent is; "paused" stays paused, by whoever
 * paused it (a gameplay pause resumes at the first report with no game
 * running, ClientDownloadRunner.learn); "registering"
 * and "stopping" carry on. A download whose Battle.net is gone comes back
 * "stopping" with that error, so it ends in the handoff instead of
 * starting an Agent that has nothing to carry on. One whose WoW folder is
 * missing, and that the Agent worked on, comes back waiting paused for
 * the folder. An ended download saves nothing.
 *
 * Accepted actions (#437, `downloadActions`): which of pause, resume and
 * cancel the player may take now, and the refusal each call answers
 * otherwise. They are published with every state (`publishedDownload`),
 * so the views draw them and keep no copy of these phase lists. Resume
 * also depends on an outside fact, whether the WoW folder is there
 * (`WowFolderNow`): ClientDownloadRunner looks at each drive mounted or
 * unmounted and at each resume, and a refusal while it is missing names
 * the card.
 *
 * The progress answers are the Agent's `GET /install/<uid>`, undocumented
 * (ADR 0022), so `readAgentProgress` checks them against the shape
 * recorded on kaptan (spike #366, fixtures/install/agent/progress.json) and
 * anything else is "agent_unexpected".
 */

import type {
  DownloadActions,
  DownloadActionState,
  DownloadPauser,
  GameplayReport,
  InstallDownload,
  InstallDownloadPhase,
} from "../../api/contracts";
import { EngineError } from "../../bridge/jsonl";
import { type Filesystem, isFilesystem } from "../cards/Filesystem";
import { installableWowClient } from "../clients";
import { type ClientFiles, isClientFiles } from "./ClientFiles";
import { SHARED_ROOT_ENTRIES } from "./PartialClient";
import { type AgentAnswer, isFolder, isRecord, isShortcutAppId, unexpected as unexpectedAnswer } from "./Shapes";

/**
 * The download as the state machine holds it: the contract's
 * InstallDownload without what the engine derives from it on publishing
 * (`running`, `actions`: publishedDownload).
 */
export type DownloadState = Omit<InstallDownload, "running" | "actions"> & {
  /** While resuming, the smaller rest the Agent's last answers sized (restRose): never published or saved. */
  smallerRest?: SmallerRest;
};

/** A download stage's size, and the bytes it had when that size was first read. */
interface SmallerRest {
  total: number;
  from: number;
}

/** One progress answer from the Agent, the fields WoWDeck uses. */
export interface AgentProgress {
  /** The install operation's state: 1003 while it works, 1004 once download_complete (spike #366); nothing else is read. */
  state: number;
  /** 0 to 1. */
  progress: number;
  playable: boolean;
  downloadComplete: boolean;
  /** Bytes per second. */
  downloadRate: number;
  /** The Agent's estimate; meaningless while it reads file lists (14 449 s for Classic Era). */
  secondsLeft: number;
  /** The Agent's stage: 3 while it reads the file lists, 500 while it downloads, 1000 when done; bytes of that stage. */
  stage: { state: number; current: number; total: number };
}

export type DownloadEvent =
  | { type: "accepted" }
  /** The start failed with an unexpected answer of the Agent's: the engine asks whether Blizzard can be reached. */
  | { type: "unanswered" }
  | { type: "progress"; progress: AgentProgress }
  /** The player or gameplay paused it: the Agent is being stopped (or, from paused, already is). */
  | { type: "paused"; by: "player" | "gameplay" }
  /** A recovery couldn't start the Agent again for a reason of WoWDeck's side, or a download with something on disk can't go on (`error`): it waits for the player's resume. */
  | { type: "paused"; by: "agent"; error: EngineError }
  /** The Agent failed, or a resume found, with the WoW folder missing (`error`, wowFolderUnavailable): it waits for the folder. */
  | { type: "paused"; by: "wow_folder"; error: EngineError }
  /** The player resumed it: the engine starts the Agent again and asks it to continue. */
  | { type: "resumed" }
  /** The Agent helper or the Agent was lost under the download: the engine starts it again and asks it to continue. */
  | { type: "lost" }
  /** The player cancelled it: the Agent is being stopped and the partial client removed. */
  | { type: "cancelled" }
  /** The playable check's read of `GET /game/<uid>`. */
  | { type: "checked"; playable: boolean }
  /** Find WoW's detection ran on the WoW folder: the installation it registered, or null when it registered none. */
  | { type: "registered"; installationId: string | null }
  | { type: "failed"; error: EngineError }
  /** The cleanup step ended: the Agent is stopped and the partial client removed (or kept, when that wasn't safe). */
  | { type: "cleaned" };

/** The Agent's install operation states seen on kaptan. */
const WORKING = 1003;
const DONE = 1004;
/** The Agent's stage while it downloads the client's files. */
const DOWNLOADING = 500;

/** The Agent works on the download, or its start's failure is being looked into: a failure from these stops it. */
const ACTIVE: readonly InstallDownloadPhase[] = ["starting", "preparing", "checkingConnection", "downloading", "resuming", "checking", "repairing"];
const RUNNING: readonly InstallDownloadPhase[] = [...ACTIVE, "paused", "registering", "stopping"];
/** The Agent reports the download's progress. */
const PROGRESSING: readonly InstallDownloadPhase[] = ["preparing", "downloading", "resuming"];

/** The Agent works on the download: a failure pauses it in these, for a missing WoW folder or with what was downloaded kept. */
const AGENT_AT_WORK: readonly InstallDownloadPhase[] = ["preparing", "downloading", "resuming", "checking", "repairing"];

/** The player may cancel: the Agent downloads, is stopped for a pause, or is started again, or the start failed and the connection is checked. */
const CANCELLABLE: readonly InstallDownloadPhase[] = ["preparing", "checkingConnection", "downloading", "paused", "resuming"];

/**
 * How the Agent is lost under a download: the helper ended or stops
 * answering (helper_exited, agent_no_answer), the Agent stops answering the
 * helper (agent_gone, agent_unreachable), or the Agent no longer knows the
 * download's operation (operation_lost, readAgentProgress's 404).
 */
const LOST: readonly string[] = ["helper_exited", "agent_no_answer", "agent_gone", "agent_unreachable", "operation_lost"];

/**
 * How the Agent fails a start when it can't reach Blizzard (#577): an
 * answer that says nothing, or none at all. Not the rest: a helper that
 * ended, a prefix without an Agent, and what WoWDeck itself refuses.
 */
const MAYBE_CONNECTION: readonly string[] = ["agent_unexpected", "agent_unreachable", "agent_no_answer", "agent_gone"];

/** A start's failure that a lost connection can cause: Blizzard is asked before the player is told why. */
export function maybeConnection(error: EngineError): boolean {
  return MAYBE_CONNECTION.includes(error.code);
}

/** An event the phase doesn't take: a bug in the caller, never an Agent answer. */
export class IllegalTransition extends Error {
  constructor(phase: InstallDownloadPhase, event: DownloadEvent["type"]) {
    super(`A client download in "${phase}" can't take "${event}"`);
  }
}

/** The download still runs: a second one is refused, and the Agent helper stays. */
export function downloadRunning(download: DownloadState | null): boolean {
  return download !== null && RUNNING.includes(download.phase);
}

/** The Agent reports progress: the engine reads it until the phase changes to another. */
export function downloadProgressing(download: DownloadState | null): boolean {
  return download !== null && PROGRESSING.includes(download.phase);
}

/** The Agent downloads: it took the install call, and the download isn't past its end. A pause, the player's or gameplay's, stops it then. */
export function agentDownloading(download: DownloadState | null): boolean {
  return download !== null && (download.phase === "preparing" || download.phase === "downloading");
}

/**
 * Steam's rule for its own downloads ("Allow downloads during gameplay"):
 * a running game holds the download unless the setting allows downloads.
 * A setting that can't be read holds it (spec #371); a running state that
 * can't be read holds nothing, since there is no game to wait for.
 */
export function gameplayHolds(report: GameplayReport): boolean {
  return report.gameRunning === true && report.downloadsAllowed !== true;
}

/** The engine recovers from this failure, rather than handing off: the Agent was lost while it downloads. */
export function downloadRecoverable(download: DownloadState | null, error: EngineError): boolean {
  return downloadProgressing(download) && LOST.includes(error.code);
}

/** Something of the client was downloaded, so giving the download up would throw it away. */
export function downloadedSome({ bytes, percent }: DownloadState): boolean {
  return (bytes?.done ?? 0) > 0 || percent === 100;
}

/** A client download as it starts: the client, the WoW folder, the Battle.net's shortcut. */
export interface DownloadStart {
  appId: number;
  versionUid: string;
  folder: string;
}

/**
 * A mark of the client download as it was at one moment
 * (ClientDownloadRunner.mark): the runner tells by it whether the download
 * changed since, as every change replaces it. Only compared, never read.
 */
export type DownloadMark = object | null;

/** A new download, before the Agent has taken the install call. */
export function startDownload(start: DownloadStart): DownloadState {
  return {
    ...start,
    phase: "starting",
    percent: 0,
    bytes: null,
    bytesPerSecond: 0,
    secondsLeft: null,
    playable: false,
    error: null,
    installationId: null,
    pausedBy: null,
  };
}

/**
 * The handoff of a download that never started: the install run failed
 * before its download step took it (InstallRun), so the Agent wrote nothing
 * and the cleanup has nothing to remove. The same "handoff" a failed
 * download ends in, through the state machine's own steps.
 */
export function unstartedHandoff(start: DownloadStart, error: EngineError): DownloadState {
  return nextDownload(nextDownload(startDownload(start), { type: "failed", error }), { type: "cleaned" });
}

/**
 * What an engine restart needs of a download (state file
 * `installWowDownload`): the client, the WoW folder, Battle.net's shortcut,
 * whether the client folder was there before the download (the cleanup
 * keeps it then) and which of Battle.net's shared root entries were (the
 * cleanup keeps those, PartialClient), the phase, and the progress last shown. Not the rate:
 * nothing downloads across a restart.
 */
export interface SavedDownload {
  appId: number;
  versionUid: string;
  folder: string;
  existed: boolean;
  /** Battle.net's shared root entries in the WoW folder before the download; a record saved before this field counts them all, so its cleanup removes none. */
  sharedExisted: string[];
  phase: InstallDownloadPhase;
  percent: number;
  bytes: { done: number; total: number } | null;
  playable: boolean;
  error: { code: string; message: string } | null;
  /** Who paused it, in "paused" only; a record saved before #394 has none, and a pause in it reads as the player's. */
  pausedBy: DownloadPauser | null;
  /** The WoW folder went away while the Agent wrote, and the Agent hasn't carried on since (ClientDownloadRunner's DownloadTarget); a record saved before this field has none, read as false. */
  folderLost: boolean;
  /** The filesystem the WoW folder was on at the start (ClientDownloadRunner's DownloadTarget); a record saved before this field has none. */
  filesystem?: Filesystem;
  /** The client was in the installation list before the download (ClientDownloadRunner's DownloadTarget). */
  listed?: true;
  /** The client's files as the pause left them (ClientDownloadRunner's DownloadTarget); only while it is paused. */
  files?: ClientFiles;
}

/** What a saved download keeps of where it puts its client (ClientDownloadRunner's DownloadTarget), beside the download itself. */
export type SavedTarget = Pick<SavedDownload, "existed" | "folderLost" | "filesystem" | "listed" | "files"> & { sharedExisted: readonly string[] };

const PAUSERS: readonly DownloadPauser[] = ["player", "gameplay", "agent", "wow_folder"];

/** Why a download waits paused for its WoW folder (`pausedBy` "wow_folder"): an SD card out, or not mounted yet. */
export function wowFolderUnavailable(): EngineError {
  return new EngineError("wow_folder_unavailable", "Waiting for the WoW folder. Is the SD card inserted?");
}

/**
 * The handoff after the WoW folder went away while the Agent wrote (E-33,
 * kaptan: the Agent answered `POST /update` with error 2421 after a forced
 * eject, every time). Its files stay, so Battle.net can reuse what it can.
 */
export function wowFolderLost(): EngineError {
  return new EngineError(
    "wow_folder_lost",
    "The download couldn't carry on after the WoW folder was gone. What it downloaded stays there: open Battle.net and install World of Warcraft into the same folder.",
  );
}

/** The player's resume refused while the WoW folder is still missing. */
export function wowFolderStillMissing(): EngineError {
  return new EngineError("wow_folder_unavailable", "The WoW folder isn't available. Is the SD card inserted?");
}

/**
 * Whether the download's WoW folder is there, as the engine last found it
 * (a stat), and the name of the card it is on, null when it is on none
 * WoWDeck recorded.
 */
export type WowFolderNow = { there: true } | { there: false; card: string | null };

/**
 * Why the player's resume is refused while the WoW folder is missing: the
 * card to insert, when it is a card's. A folder wait and a gameplay pause
 * carry on by themselves once the card is in (and no game holds them), so
 * they say so; a player's pause waits for Resume.
 */
function folderMissing(download: DownloadState, card: string | null): EngineError {
  if (download.pausedBy === "wow_folder" || download.pausedBy === "gameplay") {
    return card === null
      ? wowFolderUnavailable()
      : new EngineError("wow_folder_unavailable", `Insert ${card}. The download goes on once it's in.`);
  }
  return card === null ? wowFolderStillMissing() : new EngineError("wow_folder_unavailable", `Insert ${card} to resume`);
}

/** What the download is doing, in the words a refusal gives as its reason. */
const DOING: Partial<Record<InstallDownloadPhase, string>> = {
  starting: "It's starting",
  preparing: "It isn't paused",
  checkingConnection: "It's checking the connection",
  downloading: "It isn't paused",
  paused: "It's paused already",
  resuming: "It's resuming",
  checking: "It's checking the download",
  repairing: "It's repairing the download",
  registering: "It's adding the installation",
  stopping: "It's stopping",
};

/**
 * The player's actions the engine takes now (install.pause,
 * install.resume, install.cancel), the one copy of the rules
 * (DownloadActions):
 * - pause: while the Agent downloads, and while paused for gameplay or for
 *   the WoW folder, which makes it the player's pause (it then stays
 *   paused when the game stops or the card comes back).
 * - resume: while paused, whoever paused it, once the WoW folder is there.
 * - cancel: see the rule above (CANCELLABLE).
 * A refusal carries the error the call answers.
 */
export function downloadActions(download: DownloadState, wowFolder: WowFolderNow = { there: true }): DownloadActions {
  const refused = (error: EngineError): DownloadActionState => ({ accepted: false, reason: { code: error.code, message: error.message } });
  const ok: DownloadActionState = { accepted: true, reason: null };
  const { phase, pausedBy } = download;
  if (!RUNNING.includes(phase)) {
    const none = new EngineError("no_download", "No WoW client download is running");
    return { pause: refused(none), resume: refused(none), cancel: refused(none) };
  }
  const doing = DOING[phase]!;
  const pausable = agentDownloading(download) || (phase === "paused" && (pausedBy === "gameplay" || pausedBy === "wow_folder"));
  const resume =
    phase !== "paused"
      ? refused(new EngineError("not_paused", doing))
      : wowFolder.there
        ? ok
        : refused(folderMissing(download, wowFolder.card));
  return {
    pause: pausable ? ok : refused(new EngineError("not_pausable", doing)),
    resume,
    cancel: CANCELLABLE.includes(phase) ? ok : refused(new EngineError("not_cancellable", doing)),
  };
}

/** The download as every view reads it: its state, whether it still runs, and the actions the engine takes now. */
export function publishedDownload(download: DownloadState, wowFolder: WowFolderNow = { there: true }): InstallDownload {
  const { smallerRest: _, ...shown } = download;
  return { ...shown, running: downloadRunning(download), actions: downloadActions(download, wowFolder) };
}

const PHASES: readonly InstallDownloadPhase[] = [...RUNNING, "finished", "handoff", "cancelled"];

/** The record to save for `download`; null once it ended, since nothing is left to carry on. */
export function savedDownload(download: DownloadState, target: SavedTarget): SavedDownload | null {
  if (!RUNNING.includes(download.phase)) return null;
  const { appId, versionUid, folder, phase, percent, bytes, playable, error, pausedBy } = download;
  const { existed, sharedExisted, folderLost, filesystem, listed, files } = target;
  return {
    appId,
    versionUid,
    folder,
    existed,
    sharedExisted: [...sharedExisted],
    phase,
    percent,
    bytes: bytes && { ...bytes },
    playable,
    error: error && { ...error },
    pausedBy,
    folderLost,
    ...(filesystem === undefined ? {} : { filesystem }),
    ...(listed ? { listed } : {}),
    ...(files ? { files: { ...files } } : {}),
  };
}

/**
 * The download a saved record comes back as at engine start; null for an
 * ended one. `gone` (Battle.net is missing) turns it to "stopping" with
 * that error, so it ends in the handoff. A WoW folder that is missing
 * (`wowFolderMissing`: an SD card out, or not mounted yet) turns one the
 * Agent worked on to "paused" for the folder, so no Agent starts until it
 * is back. A pause stays whoever's it was, and a check of the connection
 * is made again. A cancel that was stopping
 * stays a cancel, and a registration stays one: its client is downloaded
 * and playable, so nothing may remove it.
 */
export function restoreDownload(saved: SavedDownload, gone: EngineError | null, wowFolderMissing = false): DownloadState | null {
  if (!RUNNING.includes(saved.phase)) return null;
  const download: DownloadState = {
    appId: saved.appId,
    versionUid: saved.versionUid,
    folder: saved.folder,
    phase: saved.phase,
    percent: saved.percent,
    bytes: saved.bytes && { ...saved.bytes },
    bytesPerSecond: 0,
    secondsLeft: null,
    playable: saved.playable,
    error: saved.error && { ...saved.error },
    installationId: null,
    pausedBy: saved.phase === "paused" ? saved.pausedBy : null,
  };
  if (saved.phase === "registering" || saved.phase === "stopping") return download;
  if (gone) return { ...download, phase: "stopping", pausedBy: null, error: { code: gone.code, message: gone.message } };
  // A check of the connection runs again: the install never began, so there is nothing for an Agent to carry on.
  if (saved.phase === "paused" || saved.phase === "checkingConnection") return download;
  if (wowFolderMissing) {
    const { code, message } = wowFolderUnavailable();
    return { ...download, phase: "paused", pausedBy: "wow_folder", error: { code, message } };
  }
  // The Agent worked on it: recovered as a lost Agent is, through POST /update.
  return { ...download, phase: "resuming", error: null };
}

/** A stored record as saved, or null when anything in it is off: it names no installable client, or isn't one. */
export function readSavedDownload(stored: unknown): SavedDownload | null {
  if (!isRecord(stored)) return null;
  const { appId, versionUid, folder, existed, sharedExisted, phase, percent, bytes, playable, error, pausedBy, folderLost, filesystem, listed, files } = stored;
  if (!isShortcutAppId(appId)) return null;
  if (!installableWowClient(versionUid)) return null;
  if (!isFolder(folder)) return null;
  if (typeof existed !== "boolean" || typeof playable !== "boolean") return null;
  if (!PHASES.includes(phase as InstallDownloadPhase)) return null;
  if (!count(percent) || percent > 100) return null;
  if (bytes !== null && !(isRecord(bytes) && count(bytes.done) && count(bytes.total))) return null;
  if (error !== null && !(isRecord(error) && typeof error.code === "string" && typeof error.message === "string")) return null;
  if (sharedExisted !== undefined && !(Array.isArray(sharedExisted) && sharedExisted.every((name) => SHARED_ROOT_ENTRIES.includes(name)))) {
    return null;
  }
  if (pausedBy !== undefined && pausedBy !== null && !PAUSERS.includes(pausedBy as DownloadPauser)) return null;
  if (folderLost !== undefined && typeof folderLost !== "boolean") return null;
  if (filesystem !== undefined && !isFilesystem(filesystem)) return null;
  if (listed !== undefined && listed !== true) return null;
  if (files !== undefined && !isClientFiles(files)) return null;
  return {
    appId: appId as number,
    versionUid: versionUid as string,
    folder,
    existed,
    sharedExisted: sharedExisted === undefined ? [...SHARED_ROOT_ENTRIES] : [...(sharedExisted as string[])],
    phase: phase as InstallDownloadPhase,
    percent,
    bytes: bytes === null ? null : { done: bytes.done as number, total: bytes.total as number },
    playable,
    error: error === null ? null : { code: error.code as string, message: error.message as string },
    pausedBy: phase !== "paused" ? null : ((pausedBy as DownloadPauser | null | undefined) ?? "player"),
    folderLost: folderLost ?? false,
    ...(filesystem === undefined ? {} : { filesystem }),
    ...(listed ? { listed } : {}),
    ...(files ? { files: { digest: files.digest, newest: files.newest } } : {}),
  };
}

/** Two decimals of a percent: enough for 126 GB, steady enough for a view. */
function percentOf(fraction: number): number {
  return Math.round(Math.min(Math.max(fraction, 0), 1) * 10_000) / 100;
}

export function nextDownload(current: DownloadState, event: DownloadEvent): DownloadState {
  // Only an answer that sizes a smaller rest keeps it: everything else starts that count over.
  const { smallerRest, ...download } = current;
  const phase = download.phase;
  if (event.type === "failed" && ACTIVE.includes(phase)) {
    return { ...download, phase: "stopping", bytesPerSecond: 0, secondsLeft: null, error: { code: event.error.code, message: event.error.message } };
  }
  if (event.type === "cancelled" && CANCELLABLE.includes(phase)) {
    return { ...download, phase: "stopping", bytesPerSecond: 0, secondsLeft: null, error: null, pausedBy: null };
  }
  if (event.type === "cleaned" && phase === "stopping") return { ...download, phase: download.error ? "handoff" : "cancelled" };
  if (event.type === "accepted" && phase === "starting") return { ...download, phase: "preparing" };
  if (event.type === "unanswered" && (phase === "starting" || phase === "preparing")) {
    return { ...download, phase: "checkingConnection", bytesPerSecond: 0, secondsLeft: null };
  }
  if (event.type === "progress" && phase === "resuming" && !resumedDownloading(event.progress)) {
    return { ...download, bytesPerSecond: 0, secondsLeft: null, playable: event.progress.playable };
  }
  if (event.type === "progress" && (phase === "resuming" || phase === "downloading") && notTheRest(download, event.progress)) {
    const kept = { ...download, bytesPerSecond: phase === "downloading" ? event.progress.downloadRate : 0, secondsLeft: null, playable: event.progress.playable };
    if (phase === "downloading") return kept;
    const { total, current: done } = event.progress.stage;
    const same = smallerRest?.total === total && done >= smallerRest.from;
    const rest = same ? smallerRest : { total, from: done };
    if (!restRose(download, rest, done)) return { ...kept, smallerRest: rest };
  }
  if (event.type === "progress" && PROGRESSING.includes(phase)) return progressed(download, event.progress);
  // Nothing downloads: the Agent helper didn't start, or what the Agent answered stopped it.
  if (event.type === "paused" && event.by === "agent" && AGENT_AT_WORK.includes(phase)) {
    const error = { code: event.error.code, message: event.error.message };
    return { ...download, phase: "paused", bytesPerSecond: 0, secondsLeft: null, pausedBy: "agent", error };
  }
  if (event.type === "paused" && event.by === "wow_folder" && (AGENT_AT_WORK.includes(phase) || (phase === "paused" && download.pausedBy === "gameplay"))) {
    const error = { code: event.error.code, message: event.error.message };
    return { ...download, phase: "paused", bytesPerSecond: 0, secondsLeft: null, pausedBy: "wow_folder", error };
  }
  // The player's pause, or a game holding downloads once the folder is back, takes a wait for the WoW folder over.
  if (event.type === "paused" && (event.by === "player" || event.by === "gameplay") && phase === "paused" && download.pausedBy === "wow_folder") {
    return { ...download, pausedBy: event.by, error: null };
  }
  if (event.type === "paused" && (event.by === "player" || event.by === "gameplay") && (agentDownloading(download) || phase === "resuming")) {
    return { ...download, phase: "paused", bytesPerSecond: 0, secondsLeft: null, pausedBy: event.by };
  }
  // The player's pause during a gameplay pause: the Agent is already stopped; it now waits for the player.
  if (event.type === "paused" && phase === "paused" && download.pausedBy === "gameplay" && event.by === "player") {
    return { ...download, pausedBy: "player" };
  }
  if (event.type === "resumed" && phase === "paused") return { ...download, phase: "resuming", pausedBy: null, error: null };
  if (event.type === "lost" && (PROGRESSING.includes(phase) || phase === "checkingConnection")) {
    return { ...download, phase: "resuming", bytesPerSecond: 0, secondsLeft: null };
  }
  if (event.type === "checked" && (phase === "checking" || phase === "repairing")) {
    return { ...download, phase: event.playable ? "registering" : "repairing", playable: event.playable };
  }
  if (event.type === "registered" && phase === "registering") {
    return { ...download, phase: "finished", installationId: event.installationId };
  }
  throw new IllegalTransition(phase, event.type);
}

/** The resumed Agent reports a download again: sized, or done. Until then it repeats an old progress. */
function resumedDownloading(progress: AgentProgress): boolean {
  if (progress.state === DONE && progress.downloadComplete) return true;
  return progress.stage.state === DOWNLOADING && progress.stage.total > 0;
}

/**
 * Progress is saved once it moved this many points from the saved record,
 * up or down, as well as on every phase change (ClientDownloadRunner): a
 * restored download shows about where it was, and keeps the size a resumed
 * update may not give again (E-31 on kaptan: the update sized only what
 * was left). A drop is saved too (#432): a read that rose wrongly is
 * corrected by the next one.
 */
export const SAVE_EVERY_PERCENT = 5;

/**
 * How far the place a download shows can be behind the Agent: a restored
 * one by up to SAVE_EVERY_PERCENT points, and one more for the reads in
 * between.
 */
const placeLag = (total: number) => (total * (SAVE_EVERY_PERCENT + 1)) / 100;

/**
 * An answer that doesn't size what is left of the download, read once its
 * size is known: the place it stopped at stays. Skipping one costs
 * nothing: the Agent's done answer (state 1004) ends the download
 * whatever the stages said.
 *
 * - A download stage the Agent reports complete that is under half of
 *   what is left (#432). kaptan, 2026-12-05: right after a resume the
 *   Agent reported a small update stage that was already done. Read as
 *   what was left (E-30), it put the download at 100 % while the Agent
 *   was at 12.7 %.
 * - A download stage still under way that is smaller than what is left by
 *   more than the place can be behind (placeLag, #449). kaptan,
 *   2026-12-10, on a USB stick: the same reading at 100 % two minutes
 *   into a resume at 9.88 %, at about 5 KB/s. A stage that sizes what is
 *   left is never smaller than what is left, less that lag.
 * - A download stage with no size yet, and, until the bytes are nearly all
 *   there, a stage that isn't the download (#449). Their progress is the
 *   Agent's own operation's, which after a resume counts from where it
 *   took up again (E-30 read 0.0023 at 10.8 %). Near the end, a stage
 *   after the download is the client's last seconds (E-28).
 *
 * While resuming, a smaller stage that turns out to be the rest is taken
 * once its bytes rose far enough (restRose, #545).
 */
function notTheRest(download: DownloadState, progress: AgentProgress): boolean {
  const { stage } = progress;
  if (progress.state === DONE || !download.bytes) return false;
  const left = download.bytes.total - download.bytes.done;
  const lag = placeLag(download.bytes.total);
  if (stage.state !== DOWNLOADING) return left > lag;
  if (stage.total === 0) return true;
  if (stage.current >= stage.total && stage.total * 2 < left) return true;
  return stage.total < left - lag;
}

/**
 * While resuming, a smaller stage is what is left after all once it kept
 * its size while its bytes rose by this share of the whole download (#545).
 * kaptan, 2026-12-31: after a reload in the first percents the old Agent
 * downloaded on for about 15 s, so the new one sized 4021 MB where 4330 MB
 * were expected, and every later answer was dropped.
 *
 * The stages of #432 and #449 never rise that far: one is complete, the
 * other has a few MB in all, at 5 KB/s. 1 % of Classic Era is 44 MB: two or
 * three reads on the fast connection this takes.
 */
const REST_ROSE_PERCENT = 1;

function restRose(download: DownloadState, rest: SmallerRest, done: number): boolean {
  return done - rest.from >= ((download.bytes?.total ?? 0) * REST_ROSE_PERCENT) / 100;
}

function progressed(download: DownloadState, progress: AgentProgress): DownloadState {
  const { stage } = progress;
  if (progress.state === DONE && progress.downloadComplete) {
    // The Agent's last stage reads 0 of 0 when done: the total stays what it was.
    const total = download.bytes?.total ?? 0;
    return {
      ...download,
      phase: "checking",
      percent: 100,
      bytes: download.bytes && { done: total, total },
      bytesPerSecond: 0,
      secondsLeft: null,
      playable: progress.playable,
    };
  }
  const downloading = stage.state === DOWNLOADING;
  if (!downloading && download.phase === "downloading") {
    // A stage after the download (E-28: a resumed client's last seconds) is no "preparing" again: the bytes it had stay.
    return { ...download, percent: percentOf(progress.progress), bytesPerSecond: progress.downloadRate, secondsLeft: null, playable: progress.playable };
  }
  const known = download.bytes?.total ?? 0;
  if (downloading && stage.total > 0 && stage.total < known) {
    // E-30 on kaptan: a recovered Agent's update sized only what was left (3.9 of 4.4 GB) and counted from 0 %.
    // What was on disk before counts too, so the place it stopped at stays.
    const done = known - stage.total + Math.min(stage.current, stage.total);
    return {
      ...download,
      phase: "downloading",
      percent: percentOf(done / known),
      bytes: { done, total: known },
      bytesPerSecond: progress.downloadRate,
      secondsLeft: progress.downloadRate > 0 ? progress.secondsLeft : null,
      playable: progress.playable,
    };
  }
  return {
    ...download,
    phase: downloading ? "downloading" : "preparing",
    percent: percentOf(progress.progress),
    // A total of 0 is the Agent's stage before it knows the size (Retail, spike #366).
    bytes: downloading && stage.total > 0 ? { done: Math.min(stage.current, stage.total), total: stage.total } : null,
    bytesPerSecond: progress.downloadRate,
    secondsLeft: downloading && stage.total > 0 && progress.downloadRate > 0 ? progress.secondsLeft : null,
    playable: progress.playable,
  };
}

const unexpected = (detail: string) => unexpectedAnswer("download", detail);

const count = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;

/**
 * DEVICE: an operation that hasn't begun answers state 1008 (still
 * starting) or 1000 (queued). Spike #366 read 1008 once in an Agent's
 * first second; on kaptan (2026-12-03) GET /update answered 1008 2 s after
 * a recovery's POST /update (E-30), and 1000, `installed` false, while the
 * update waited behind the Agent's own self-update on a slow USB stick
 * (E-33). On kaptan (2026-12-05, E-49) GET /install answered 1008 3 s
 * after a first install's finalize, from a Battle.net just set up on the
 * USB stick, and 1000 on the next try. On kaptan (2026-12-06, #435, V3)
 * GET /install answered 1202 three seconds after a finalize, from an Agent
 * that had just taken up again the operation a cancel interrupted: it
 * clears that operation within about ten seconds of its start (T3a), and
 * the progress it carries is the old operation's. Read while following an
 * update, or an install before its first progress, each is no answer yet:
 * the download stays as it is, for at most STARTING_READS reads in a row
 * (neverStarted after that). Only the state is read.
 */
const NOT_BEGUN: readonly number[] = [1008, 1000, 1202];
export const STARTING_READS = 30;

export function operationStarting(answer: AgentAnswer): boolean {
  if (answer.status !== 200) return false;
  try {
    const body: unknown = JSON.parse(answer.body);
    return isRecord(body) && typeof body.state === "number" && NOT_BEGUN.includes(body.state);
  } catch {
    return false;
  }
}

export const neverStarted = (): EngineError => unexpected("progress state: the operation never began");

/** The Agent's "Failed to initialize the tact instance": state 1200 with error 5016 (#435, #451). */
const TACT_FAILED_STATE = 1200;
const TACT_FAILED_ERROR = 5016;

/**
 * Whether `GET /install/<uid>` answered that the Agent couldn't begin the
 * install: state 1200, error 5016 (fixture leftovers.json
 * `tactInstanceFailed`). Only the state and the error are read.
 */
export function tactInstanceFailed(answer: AgentAnswer): boolean {
  if (answer.status !== 200) return false;
  try {
    const body: unknown = JSON.parse(answer.body);
    return isRecord(body) && body.state === TACT_FAILED_STATE && body.error === TACT_FAILED_ERROR;
  } catch {
    return false;
  }
}

/**
 * Whether a progress answer shows the Agent at work on the client. DEVICE
 * (kaptan's WoWCard stick, 2026-12-28 and -29): in an install's first
 * seconds `GET /install/<uid>` answered state 1003 with stage 0, 0 of 0.
 * Three times the next answer, 3 to 11 s later, was 1200 with 5016 (fixture
 * leftovers.json `workingBeforeTheInstallBegan`).
 */
export function installBegun({ state, stage }: AgentProgress): boolean {
  return state === DONE || stage.state > 0 || stage.total > 0;
}

/** The Agent's answer to `GET /install/<uid>` or `GET /update/<uid>`; throws "operation_lost", "agent_unexpected" or "unauthorized". */
export function readAgentProgress(answer: AgentAnswer): AgentProgress {
  if (answer.status === 401) throw new EngineError("unauthorized", "The Agent refused the helper");
  // DEVICE (spike #366): 404 once the Agent lost the operation (killed and started again); the engine recovers from it.
  if (answer.status === 404) throw new EngineError("operation_lost", "The Agent lost the download");
  if (answer.status !== 200) throw unexpected(`progress status ${answer.status}`);
  let body: unknown;
  try {
    body = JSON.parse(answer.body);
  } catch {
    throw unexpected("progress not JSON");
  }
  if (!isRecord(body)) throw unexpected("progress not an object");
  const stage = body.extended_status;
  if (
    !count(body.state) ||
    !count(body.progress) ||
    typeof body.playable !== "boolean" ||
    typeof body.download_complete !== "boolean" ||
    !count(body.download_rate) ||
    !count(body.estimated_time_in_sec) ||
    !isRecord(stage) ||
    !count(stage.state) ||
    !count(stage.current) ||
    !count(stage.total)
  ) {
    throw unexpected("progress fields");
  }
  // DEVICE (spike #366): only these two were seen; anything else is the ADR 0022 handoff.
  if (body.state !== WORKING && !(body.state === DONE && body.download_complete === true)) {
    throw unexpected(`progress state ${body.state}`);
  }
  return {
    state: body.state,
    progress: body.progress,
    playable: body.playable,
    downloadComplete: body.download_complete,
    downloadRate: body.download_rate,
    secondsLeft: body.estimated_time_in_sec,
    stage: { state: stage.state, current: stage.current, total: stage.total },
  };
}

function parseObject(answer: AgentAnswer, what: string): Record<string, unknown> {
  if (answer.status === 401) throw new EngineError("unauthorized", "The Agent refused the helper");
  if (answer.status !== 200) throw unexpected(`${what} status ${answer.status}`);
  let body: unknown;
  try {
    body = JSON.parse(answer.body);
  } catch {
    throw unexpected(`${what} not JSON`);
  }
  if (!isRecord(body)) throw unexpected(`${what} not an object`);
  return body;
}

/**
 * The Agent's answer to `GET /game/<uid>` (spike #366,
 * fixtures/install/agent/game.json): whether the client is playable.
 * The answer's `product` is the client's patch product, even for an install
 * under another uid: `GET /game/wow_forever` answers `wowf` (Deck, 2026-12-13).
 * Throws "agent_unexpected" or "unauthorized".
 */
export function readGamePlayable(answer: AgentAnswer, patchProduct: string): boolean {
  const body = parseObject(answer, "game");
  if (body.product !== patchProduct) throw unexpected("game product");
  if (typeof body.playable !== "boolean") throw unexpected("game fields");
  return body.playable;
}

/** The body of `POST /update` for a client, as the spike sent it on kaptan. */
export function updateRequest(versionUid: string): string {
  return JSON.stringify({ uid: versionUid, priority: { insert_at_head: true, value: 900 } });
}

/**
 * The Agent's answer to `POST /update` (spike #366): 200 with the update
 * operation `/update/<uid>`. Throws "agent_unexpected" or "unauthorized".
 */
export function readUpdateStarted(answer: AgentAnswer, versionUid: string): void {
  const body = parseObject(answer, "update");
  if (body.response_uri !== `/update/${versionUid}`) throw unexpected("update operation");
}
