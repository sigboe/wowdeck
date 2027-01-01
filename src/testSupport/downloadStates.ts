/**
 * Client download states the engine can reach (GLOSSARY: Client download),
 * for the frontend's tests. Each is built through the engine's own state
 * machine (ClientDownload: startDownload, nextDownload) from the Agent's
 * answers recorded on kaptan (spike #366, the engine tests' fixtures), and
 * published as the engine publishes it (publishedDownload: `running` and
 * the accepted `actions`). No test writes a phase or an action by hand, so
 * a view can only be tested on states the engine actually sends.
 */

import { START_UNREACHABLE_CODE, type InstallDownload } from "../../backend/src/api/contracts";
import { EngineError } from "../../backend/src/bridge/jsonl";
import {
  type DownloadEvent,
  type DownloadState,
  nextDownload,
  publishedDownload,
  readAgentProgress,
  startDownload,
  wowFolderUnavailable,
  type WowFolderNow,
} from "../../backend/src/wow/install/ClientDownload";
import recorded from "../../backend/tests/fixtures/install/agent/progress.json";

export const DOWNLOAD_APP_ID = 3434826859;
/** The card the tests' downloads wait for while it is out (kaptan's USB stick). */
export const CARD = "WoWCard";

const START = {
  appId: DOWNLOAD_APP_ID,
  versionUid: "wow_classic_era",
  folder: "/home/deck/Games/World of Warcraft",
};
const CLASSIC_ERA = recorded.sequences.wow_classic_era;

/** Progress from the Agent's recorded answer `index` of Classic Era's download: 18 is at 43 %, 43 is done. */
const progress = (index: number): DownloadEvent => ({
  type: "progress",
  progress: readAgentProgress(CLASSIC_ERA[index]!),
});

const after = (state: DownloadState, ...events: DownloadEvent[]): DownloadState =>
  events.reduce(nextDownload, state);

const starting = () => startDownload(START);
const preparing = () => after(starting(), { type: "accepted" }, progress(0));
/** Downloading at the recorded answer `index` (2: sized, at 0 %; 18: 43 %). */
const downloading = (index = 18) =>
  after(starting(), { type: "accepted" }, progress(0), progress(index));
const paused = (by: "player" | "gameplay") => after(downloading(), { type: "paused", by });
const checking = () => after(downloading(42), progress(43));

const shown = (state: DownloadState, wowFolder?: WowFolderNow): InstallDownload =>
  publishedDownload(state, wowFolder);
const cardOut: WowFolderNow = { there: false, card: CARD };

/** The client download in each state a view draws, as the engine publishes it. */
export const downloadStates = {
  starting: () => shown(starting()),
  preparing: () => shown(preparing()),
  downloading: (index?: number) => shown(downloading(index)),
  pausedByPlayer: () => shown(paused("player")),
  pausedForGameplay: () => shown(paused("gameplay")),
  /** The player's pause, with the card pulled since: Resume is refused, naming the card. */
  pausedCardOut: () => shown(paused("player"), cardOut),
  /** Waiting for the card the WoW folder is on (a folder wait). */
  waitingForCard: () =>
    shown(
      after(downloading(), { type: "paused", by: "wow_folder", error: wowFolderUnavailable() }),
      cardOut,
    ),
  /** The engine's own pause: a recovery whose Agent helper couldn't start (`code`, e.g. "prefix_busy"). */
  pausedByEngine: (code = "prefix_busy") =>
    shown(
      after(
        paused("player"),
        { type: "resumed" },
        {
          type: "paused",
          by: "agent",
          error: new EngineError(code, "Something runs in the prefix"),
        },
      ),
    ),
  resuming: () => shown(after(paused("player"), { type: "resumed" })),
  checking: () => shown(checking()),
  repairing: () => shown(after(checking(), { type: "checked", playable: false })),
  registering: () => shown(after(checking(), { type: "checked", playable: true })),
  stopping: () => shown(after(downloading(), { type: "cancelled" })),
  finished: () =>
    shown(
      after(
        checking(),
        { type: "checked", playable: true },
        { type: "registered", installationId: "ea10c2ff0f95" },
      ),
    ),
  handoff: () =>
    shown(
      after(
        downloading(),
        { type: "failed", error: new EngineError("agent_lost", "The Agent kept stopping") },
        { type: "cleaned" },
      ),
    ),
  /** The start failed, and the engine asks whether Blizzard can be reached (#577). */
  checkingConnection: () => shown(after(preparing(), { type: "unanswered" })),
  /** The handoff of a start that failed without a connection (#577). */
  startUnreachable: () =>
    shown(
      after(
        preparing(),
        { type: "unanswered" },
        { type: "failed", error: new EngineError(START_UNREACHABLE_CODE, "No answer") },
        { type: "cleaned" },
      ),
    ),
  cancelled: () => shown(after(downloading(), { type: "cancelled" }, { type: "cleaned" })),
};
