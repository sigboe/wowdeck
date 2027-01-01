/**
 * WoWDeck's one client download, engine side (GLOSSARY: Client download):
 * the runner that drives ClientDownload's state machine through Blizzard's
 * Agent. It starts the download for the install run, answers
 * install.pause, install.resume, install.cancel and
 * install.downloadState for InstallWow, learns outside
 * facts (Steam's gameplay rule, a mount, a card's move) through one entry
 * point (learn), and carries a saved download on at engine start (restore).
 * It follows the download, recovers a lost Agent, checks the client is
 * playable, registers it, and hands off and cleans up (ADR 0022).
 * InstallWow owns the Agent helper's lifecycle; the runner reaches it only
 * through AgentAccess.
 */

import { mkdir, readdir, stat } from "../fs/disk";
import { dirname, join, relative } from "node:path";
import { type BlizzardRegion, type DownloadAction, type GameplayReport, type InstallDownload, type PlayOwner, START_UNREACHABLE_CODE } from "../../api/contracts";
import { EngineError } from "../../bridge/jsonl";
import { installableWowClient } from "../clients";
import { AgentHelper } from "./AgentHelper";
import type { CardBattleNet } from "../cards/CardBattleNet";
import type { Cards } from "../cards/Cards";
import { type Filesystem, INTERNAL, UNKNOWN } from "../cards/Filesystem";
import { type FolderMove, movedPath } from "../cards/FolderMove";
import {
  agentDownloading,
  downloadActions,
  downloadedSome,
  type DownloadEvent,
  type DownloadMark,
  type DownloadStart,
  type DownloadState,
  downloadProgressing,
  downloadRecoverable,
  downloadRunning,
  gameplayHolds,
  installBegun,
  nextDownload,
  publishedDownload,
  readAgentProgress,
  readGamePlayable,
  readUpdateStarted,
  restoreDownload,
  type SavedDownload,
  type SavedTarget,
  savedDownload,
  startDownload,
  STARTING_READS,
  maybeConnection,
  neverStarted,
  tactInstanceFailed,
  unstartedHandoff,
  updateRequest,
  operationStarting,
  wowFolderLost,
  wowFolderStillMissing,
  wowFolderUnavailable,
  type WowFolderNow,
  SAVE_EVERY_PERCENT,
} from "./ClientDownload";
import { agentDropped, clientListed } from "../launch/BattleNetInstalls";
import {
  agentFolder,
  ANOTHER_DRIVE_CODE,
  asEngineError,
  BATTLE_NET_DIR,
  DownloadCancelled,
  errorCode,
  installableClient,
  isHandoffCode,
  log,
  refuseOnDroidDeck,
} from "./InstallCommon";
import { type ClientFiles, clientFiles, hasPlayerData, sameClientFiles } from "./ClientFiles";
import { finalizeInstall, readInstallForm } from "./InstallForm";
import { type InterruptedClientStore, InterruptedClients } from "./InterruptedClients";
import { clientKey, type KeepFiles, type LeftClient, type LeftClientStore, LeftClients, type LeftFiles, onlyLeftovers } from "./LeftClients";
import { assertWowFolder, existingSharedEntries, NotAFolder, removePartialClient } from "./PartialClient";
import { CONNECTION_TIMEOUT_MS, PatchServiceUnreachable, type PatchStatus } from "./PatchVersions";
import type { PrefixRunner } from "./PrefixRunner";
import { isFolder, LOCALE } from "./Shapes";

/** A client's own folder `clientFolder` in WoW folder `folder`, and the Battle.net shortcut it is installed through. */
export interface ClientFolder {
  appId: number;
  folder: string;
  clientFolder: string;
}

/** What the download needs of the engine (InstallWowDeps carries it). */
export interface ClientDownloadDeps {
  runner: PrefixRunner;
  /** Steam's `steamapps/compatdata` folder, where Steam looks for a shortcut's prefix; null when no Steam is found. */
  compatRoot: () => Promise<string | null>;
  /** WoWDeck's client download changed (`install.download`). */
  download: (event: InstallDownload) => void;
  /**
   * Find WoW's detection, run for a client downloaded into `folder`
   * (its own folder `clientFolder` there) through shortcut `appId`
   * (InstallationService.register, then `installations.changed`). Answers
   * the installation's id, null when detection found none, or undefined
   * when the folder's drive doesn't answer yet.
   */
  register: (download: ClientFolder) => Promise<string | null | undefined>;
  /** The installation list, as the download asks it about its own client. Absent: it lists none. */
  installations?: {
    /** Whether the client is in the list (InstallationService.lists). */
    lists(client: ClientFolder): Promise<boolean>;
    /** A cleanup gave the client up: take it off the list, with its addon records (InstallationService.forget, then `installations.changed`). */
    forget(client: ClientFolder): Promise<void>;
  };
  wait: (ms: number) => Promise<void>;
  /** A patch product live or retired on Blizzard's patch service, each try within `timeoutMs` (PatchVersions.patchStatus). */
  patchStatus: (patchProduct: string, timeoutMs?: number) => Promise<PatchStatus>;
  playOwner: PlayOwner;
  /**
   * The player's home folder. A WoW folder that doesn't exist yet is
   * created at the start, with its missing parents only inside this folder
   * (`~/Games`); elsewhere its parent, a drive's mount point, must be there.
   * Absent: only the WoW folder itself is created.
   */
  homeDir?: string;
  /**
   * The client download saved in the engine's state file (StateStore
   * `installWowDownload`), so an engine restart carries it on: `save` on
   * every phase change and every SAVE_EVERY_PERCENT points of progress
   * (null once it ended), `load` once at start.
   */
  saved: { load(): SavedDownload | null; save(saved: SavedDownload | null): void };
  /** The card a card Battle.net's shortcut belongs to, and whether it is in (the card module, ADR 0025). Absent: none is. */
  cards?: Pick<Cards, "of" | "out" | "folderThere" | "filesystemOf" | "onFilesystem" | "anotherDriveAt">;
  /** The clients a cleanup removed that the Agent still holds (LeftClients), kept across engine restarts. Absent: kept in memory. */
  leftClients?: LeftClientStore;
  /** The downloads given up that the Agent still holds (InterruptedClients), kept across engine restarts. Absent: kept in memory. */
  interrupted?: InterruptedClientStore;
}

/**
 * A client folder whose files aren't a whole client
 * (ClientDownloadRunner.unfinishedClients):
 * - "downloading": WoWDeck's download isn't done with it;
 * - "removing": a cleanup gave it up, and its files still wait to be removed;
 * - "stranded": the same, but nothing says its drive is the one the download
 *   went to, so WoWDeck may never remove them.
 */
export interface UnfinishedClient {
  location: string;
  state: "downloading" | "removing" | "stranded";
}

/** The Agent helper as InstallWow lends it to the download. */
export interface AgentAccess {
  /** The one Agent helper: starting (helper null) or running; null when none runs. */
  running(): RunningAgent | null;
  /** `agent` is no longer the running one; nothing changes when another is, or for null. */
  release(agent: RunningAgent | null): void;
  /**
   * The download's Agent helper: a fresh one, or the one running in its
   * prefix. Another prefix's is "busy". A fresh start ends once `cutShort`
   * turns true, with what it started stopped (AgentHelper.start).
   */
  startFor(appId: number, cutShort?: () => boolean): Promise<RunningAgent>;
  /** One call through the running helper; a helper that ended is gone for good, so it is cleared and a new start can run. */
  through<T>(agent: RunningAgent, work: () => Promise<T>): Promise<T>;
  /** The shortcut's compat data folder; throws "steam_missing" when no Steam is found. */
  compatData(appId: number): Promise<string>;
}

/** A folder there now (through a link too); false for anything else or nothing. */
function isDirectory(path: string): Promise<boolean> {
  return stat(path).then(
    (s) => s.isDirectory(),
    () => false,
  );
}

/**
 * How often a running download's progress is read. The spike polled every
 * 10 s; 2 s keeps a progress bar moving. The helper keeps the Agent alive
 * on its own, so this is only for the view.
 */
const PROGRESS_POLL_MS = 2000;

/**
 * Agent starts an install run makes for the Agent to forget the clients it
 * holds (startForgetting, #447): the first, and the one that completes
 * what the first held (T3c).
 */
const FORGET_STARTS = 2;

/**
 * How many times the playable check re-reads `GET /game/<uid>` after
 * `POST /update`, PROGRESS_POLL_MS apart: 5 minutes. DEVICE (spike #366,
 * kaptan): the one flipped client was playable again in under 40 s (a
 * 23 MB update).
 */
const REPAIR_POLLS = 150;

/**
 * How many recoveries in a row (ClientDownload "lost") the engine tries
 * before it gives up with "agent_lost" (#cantGoOn). In a row:
 * a progress answer read between two of them starts the count over. One
 * kill, Steam restart or suspend needs one recovery. A second covers a
 * recovery that the same event's aftermath ends (Steam still ending what
 * runs in the prefix as it restarts). A third lost with no progress read
 * between means this prefix can't keep an Agent running, so more would
 * only loop. Each try is bounded by the helper's start (about 100 s) and
 * one `POST /update`, so it gives up within about 5 minutes.
 */
const RECOVERIES = 3;
/** How long a recovery waits before it starts the Agent again, so a Steam restart or a wake from suspend settles first. */
const RECOVERY_WAIT_MS = 5000;

/**
 * How long a new download waits after the Agent refused to begin it with
 * 5016 (tactInstanceFailed) before it reads the form and finalizes once
 * more, in the same Agent start. DEVICE (#451, kaptan's WoWCard stick,
 * 2026-12-11): an Agent stopped after its own update while it held an
 * uninstall validates its helper service at its next start (2110),
 * completes the uninstall at once, and answers the first finalize in that
 * start with 1200 and 5016. Read again and finalized 5 s and 20 s later in
 * the same start, the download began every time (.scratch probe runs
 * b1-c2same, b2-s5, b2-s20).
 */
const TACT_RETRY_MS = 20_000;

/**
 * How long a download restored at engine start waits for the frontend's
 * first gameplay report (install.gameplay) before it starts the Agent
 * anyway. The frontend reports at plugin load and every 30 s after, so a
 * running frontend is heard well within this; a missing one doesn't hold
 * the download forever.
 */
const FIRST_REPORT_WAIT_MS = 60_000;

/**
 * The Agent helper and what this Agent run holds: the clients whose form it
 * handed out, by version UID, with the folder and region each was read for.
 * A form is finalized once, so a download takes its form out.
 */
export interface RunningAgent {
  appId: number;
  /** The card Battle.net this is (ADR 0025); null for one on internal storage. */
  card: CardBattleNet | null;
  helper: AgentHelper | null;
  forms: Map<string, { folder: string; region: BlizzardRegion | null }>;
}

/** Why a start failed, or a download can't go on, when Blizzard can't be reached (#577). */
const startUnreachable = () => new EngineError(START_UNREACHABLE_CODE, "Blizzard's servers didn't answer. Check your connection and try again.");

/** What #restartAgentAndFollow came to: following, superseded by a cancel, or failed in its start or its `POST /update`. */
type Restart =
  | { outcome: "following" }
  | { outcome: "superseded" }
  | { outcome: "start_failed"; error: unknown }
  | { outcome: "update_failed"; agent: RunningAgent; error: unknown };

/**
 * Where the download puts its client, for the cleanup step: the WoW folder,
 * the client's folder in it (`_classic_era_`), and whether that client
 * folder was there before the download started, or was changed elsewhere
 * during a pause (#confirmFiles), so it isn't WoWDeck's to remove, and which of Battle.net's shared root entries were (PartialClient
 * keeps those). `folderLost`: the WoW folder went away while the Agent
 * wrote (an SD card pulled), and no progress read has answered since. A
 * handoff then keeps the files (E-33, kaptan: after a forced eject the
 * Agent refused `POST /update` with error 2421 every time), so Battle.net
 * can reuse what was downloaded. `filesystem`: what tells the drive the
 * WoW folder was on at the start (Cards.filesystemOf), since a cleanup
 * deletes on that one only (#532); absent for a download 1.7.1 or older saved.
 * "unknown" is asked again while the Agent downloads (#knowDrive).
 * `listed`: the client was in the installation list before the download, so
 * a cleanup leaves it there. Absent: it wasn't, or 1.7.1 or older saved the
 * download, whose scans could add the client meanwhile (#546). `files`:
 * the client's files as a pause left them (#readFiles), since the drive may
 * go to another machine until the resume (#531).
 */
export interface DownloadTarget extends SavedTarget {
  wowFolder: string;
  clientFolder: string;
}

/**
 * A fact from outside the download that it follows (ClientDownloadRunner.learn):
 * - "gameplay": the frontend's report of Steam's "Allow downloads during
 *   gameplay" and whether a game runs (install.gameplay). Only Steam's UI
 *   can read it, so it is the one source of Steam's gameplay rule.
 * - "mounts": the engine's mount watcher saw a drive mounted or unmounted
 *   (MountWatch). Which drive isn't said: the download's WoW folder is
 *   looked at again (#438).
 * - "moved": a card is in at a new mount path (Cards.follow, #430).
 * - "replaced": a card's shortcut `to` took the place of its removed ones,
 *   `from` (CardAdopt, #424).
 */
export type OutsideFact =
  | { type: "gameplay"; report: GameplayReport }
  | { type: "mounts" }
  | { type: "moved"; moves: readonly FolderMove[] }
  | { type: "replaced"; from: readonly number[]; to: number };

/** WoWDeck's one client download (running, or the last one to end: ClientDownload) and where it puts its client. */
interface CurrentDownload {
  download: DownloadState;
  target: DownloadTarget;
}

export class ClientDownloadRunner {
  /** A download's start between its checks and its first state: no second start may pass meanwhile. */
  #claimed = false;
  /** WoWDeck's one client download (CurrentDownload); null before the first. */
  #current: CurrentDownload | null = null;
  /**
   * Whether the download's WoW folder was there at the engine's last look
   * (#wowFolderThere): a resume is refused while it isn't, naming the card
   * (ClientDownload downloadActions).
   */
  #wowFolder: WowFolderNow = { there: true };
  /**
   * Bumped by a pause and by a cancel: Agent work started before (a
   * #follow, a resume, a recovery) sees itself superseded (#superseded),
   * reads no more and drops what it was doing.
   */
  #generation = 0;
  /** A pause stopping the Agent; a resume and a cancel wait for it. */
  #pausing: Promise<void> | null = null;
  /** A resume or a recovery starting the Agent and asking it to carry on; a cancel waits for it, then stops what it started. */
  #restarting: Promise<unknown> | null = null;
  /** A check of the connection (#whyFailed) waits for an answer: a cancel ends the wait. */
  #stopChecking: (() => void) | null = null;
  /**
   * The drive may have been away since the Agent last wrote there: the
   * engine started again, the WoW folder went while the Agent wrote, or a
   * pause's read of the files failed. Until the Agent answers progress again,
   * a cleanup removes only what something says is still WoWDeck's own
   * (#keepsFiles).
   */
  #away = false;
  /** The read of the client's files behind a pause (#readFiles), until it ends. */
  #reading: Promise<ClientFiles | null> | null = null;
  /** The cancelled clients whose files are being read right after the Agent stopped (#removeIfStopped): their late cleanup waits for it. */
  #leftReading = new Set<string>();
  /** How often the drives were looked at again (#mounts), and whether a registration waits for the next look (#register). */
  #looks = 0;
  #registerWaits = false;
  /** Recoveries in a row since the Agent last answered a progress read (RECOVERIES). */
  #recoveries = 0;
  /** The percent the saved record holds. */
  #savedPercent = 0;
  /** The frontend's last report of Steam's "Allow downloads during gameplay" (install.gameplay); nothing known before the first. */
  #gameplay: GameplayReport = { gameRunning: null, downloadsAllowed: null };
  /** The player resumed while gameplay held the download: it downloads through this game, until no game runs. */
  #downloadsThroughGame = false;
  /** Whether the frontend reported gameplay since the engine started, and who waits for its first report. */
  #reported = false;
  #reportWaiters: (() => void)[] = [];
  /** The clients a cleanup removed that the Agent still holds, until it forgets them. */
  #left: LeftClients;
  /** The downloads given up that the Agent takes up again at its next start, and the drive each went to. */
  #interrupted: InterruptedClients;
  /** The last removal of partial clients a cleanup couldn't reach (#removeLeftFiles); the next waits for it. */
  #removingLeft: Promise<void> = Promise.resolve();

  constructor(
    private deps: ClientDownloadDeps,
    private agents: AgentAccess,
  ) {
    this.#interrupted = new InterruptedClients(deps.interrupted);
    this.#left = new LeftClients({
      wait: deps.wait,
      store: deps.leftClients,
      onItsDrive: ({ appId, wowFolder, filesystem }) => this.#onFilesystem(appId, wowFolder, filesystem),
      forgotten: ({ appId, versionUid }) => this.#interrupted.drop(appId, versionUid),
    });
  }

  /**
   * Before every Agent start in `appId`'s Battle.net: throws
   * ANOTHER_DRIVE_CODE while surely another drive is where a download it still
   * holds was going, since the Agent would carry that on there
   * (InterruptedClients). With no drive there it has nowhere to write, and
   * a drive that can't be told from the first one, or doesn't answer, refuses
   * nothing: with the right drive in, that would never end. One its Agent
   * dropped meanwhile (agentDropped) refuses nothing either, and its record ends.
   */
  async #refuseAnotherDrive(appId: number): Promise<void> {
    // A record of 1.7.0's has no filesystem: a card with WoWDeck's marker there is another drive all the same.
    const older = this.#left.recorded(appId).filter(({ filesystem }) => filesystem === undefined);
    for (const { versionUid, wowFolder, filesystem } of [...this.#interrupted.of(appId), ...older]) {
      if (!(await this.#anotherDriveAt(appId, wowFolder, filesystem))) continue;
      // A fixed mount point with nothing mounted: internal storage, with no WoW folder of anyone's.
      if ((await this.deps.cards!.filesystemOf(appId, wowFolder)) === INTERNAL && !(await isDirectory(wowFolder))) continue;
      const compatData = await this.agents.compatData(appId).catch(() => null);
      if (compatData !== null && (await agentDropped(join(compatData, "pfx"), versionUid))) {
        // An Agent started with no drive there forgot the download: nothing is left to carry on.
        this.#interrupted.drop(appId, versionUid);
        log({ interrupted: "dropped", client: versionUid });
        continue;
      }
      log({ agent: "refused", reason: ANOTHER_DRIVE_CODE, client: versionUid });
      throw new EngineError(
        ANOTHER_DRIVE_CODE,
        `Battle.net would carry on an unfinished ${installableClient(versionUid).shortName} download on the wrong drive. ` +
          "Put back the drive it was going to, or take out the one in its place, then try again.",
      );
    }
  }

  /** The clients a cleanup removed from `appId`'s Battle.net that its Agent still lists until its next start (LeftClients.held). */
  leftClients(appId: number): string[] {
    return this.#left.held(appId);
  }

  /**
   * The install run's Agent start (InstallWow): start the Agent helper in
   * `appId`'s prefix with `start`, then have the Agent forget the clients a
   * cleanup removed from its WoW folders (LeftClients), before the install
   * form.
   * What is on disk is looked at before the Agent starts, since it puts
   * things back as it starts: a partial client a cleanup couldn't reach
   * goes first, its folder being back (#removeLeftFiles).
   *
   * An Agent that still holds a client (it took the uninstall but held it
   * behind its own update, T3b) answers a new install of any client with
   * state 0 and never begins it (#447), so the download would end in the
   * handoff. Its next start completes what it held (T3c): the helper is
   * stopped with `stop` and started once more, and the Agent asked again.
   * One that still holds a client then throws "forget_held" with the helper
   * stopped: the run starts no download, and the player's next Start asks
   * again. No Agent starts while another drive is where one of them went
   * (#refuseAnotherDrive). One that holds them because it can't reach
   * Blizzard throws the connection's error instead (#577), with the helper
   * stopped too.
   */
  async startForgetting(appId: number, start: () => Promise<RunningAgent>, stop: () => Promise<void>): Promise<RunningAgent> {
    await this.#removeLeftFiles();
    await this.#left.check(appId);
    for (let starts = 1; ; starts++) {
      await this.#refuseAnotherDrive(appId);
      const { agent, held, offline } = await this.#startAndForget(appId, start);
      if (offline) {
        await stop();
        throw startUnreachable();
      }
      if (held.length === 0) return agent;
      const last = starts === FORGET_STARTS;
      for (const uid of held) log({ forget: last ? "held" : "restart", client: uid });
      await stop();
      if (last) throw new EngineError("forget_held", "Battle.net is still removing a client from an earlier download");
    }
  }

  /** One Agent start and its forget: the agent, the clients it still holds, and whether Blizzard can't be reached. */
  async #startAndForget(appId: number, start: () => Promise<RunningAgent>): Promise<{ agent: RunningAgent; held: string[]; offline: boolean }> {
    const agent = await start();
    const helper = agent.helper!;
    const download = this.#download;
    const running = downloadRunning(download) && download!.appId === appId ? download!.versionUid : null;
    let offline = false;
    const held = await this.#left.forget(
      appId,
      (...args) => this.agents.through(agent, () => helper.call(...args)),
      running,
      async (versionUid) => !(offline = await this.#unreachable(versionUid, "forget_held")),
    );
    // The helper ended while the Agent forgot: the start has nothing running to answer with.
    if (this.agents.running() !== agent) throw new EngineError("helper_exited", "The Agent helper ended by itself");
    return { agent, held, offline };
  }

  get #download(): DownloadState | null {
    return this.#current?.download ?? null;
  }

  /**
   * The clients whose files aren't a whole client yet: the download's,
   * until it is playable and registers, and each cancelled one whose files
   * still wait to be removed (InstallationService leaves them out). Read
   * from the state file's records, so a scan before restore knows them too.
   * A client handed off to Battle.net with its files kept is Battle.net's to
   * finish, so it isn't one. Nor is what another drive at the same path holds.
   */
  async unfinishedClients(): Promise<UnfinishedClient[]> {
    const found: UnfinishedClient[] = [];
    const add = async (client: ClientFolder & { filesystem?: Filesystem }, state: UnfinishedClient["state"]) => {
      if (await this.#anotherDriveAt(client.appId, client.folder, client.filesystem)) return;
      found.push({ location: join(client.folder, client.clientFolder), state });
    };
    const saved = this.deps.saved.load();
    if (saved && saved.phase !== "registering") {
      await add({ ...saved, clientFolder: installableClient(saved.versionUid).folder }, saved.phase === "stopping" ? "removing" : "downloading");
    }
    for (const left of this.#left.waiting()) {
      const removable = await this.#onFilesystem(left.appId, left.wowFolder, left.filesystem);
      await add({ ...left, folder: left.wowFolder }, removable ? "removing" : "stranded");
    }
    return found;
  }

  /**
   * Whether the download runs through the Agent now (the install run's
   * stop of the helper after a failure refuses then). A paused download
   * holds no helper.
   */
  holdsAgent(): boolean {
    return downloadRunning(this.#download) && this.#download!.phase !== "paused";
  }

  /**
   * Engine start (#393): read back the download an earlier engine saved,
   * and carry it on (ClientDownload restoreDownload). Answers once the
   * download is in place, so install.downloadState already holds it; the
   * Agent work goes on in the background. One the Agent worked on waits
   * for the frontend's first gameplay report (FIRST_REPORT_WAIT_MS at
   * most): a game running then pauses it for gameplay; otherwise it is
   * recovered as a lost Agent is (#recover: the helper left from before
   * stopped, a fresh one, `POST /update`, the same RECOVERIES bound). A
   * paused one stays paused, with only a helper left from before stopped.
   * A Battle.net gone by now ends it in the handoff through the one cleanup
   * step (#stopAndRemove), so it removes no more than a handoff ever does.
   * A WoW folder missing by now (an SD card out, or not mounted yet) makes
   * one the Agent worked on wait paused for it, with no Agent started and
   * nothing removed; a drive mounted resumes it once the folder is back.
   */
  async restore(): Promise<void> {
    try {
      await this.#restoreDownload();
    } finally {
      // A card put back while no engine ran (#450).
      void this.#removeLeftFiles();
    }
  }

  async #restoreDownload(): Promise<void> {
    const saved = this.deps.saved.load();
    if (!saved) return;
    const client = installableWowClient(saved.versionUid);
    const carriesOn = saved.phase !== "registering" && saved.phase !== "stopping";
    const gone = carriesOn ? await this.#battleNetGone(saved) : null;
    const wowFolderMissing = carriesOn && !gone && !(await this.#ownFolderThere(saved.appId, saved.folder, saved.filesystem));
    const download = client ? restoreDownload(saved, gone, wowFolderMissing) : null;
    if (!download) {
      this.deps.saved.save(null);
      log({ restore: "cleared", phase: saved.phase });
      return;
    }
    // A folder found missing under a download the Agent worked on went away while it wrote.
    const folderLost = saved.folderLost || (saved.phase !== "paused" && download.pausedBy === "wow_folder");
    const target = { wowFolder: saved.folder, clientFolder: client!.folder, existed: saved.existed, sharedExisted: saved.sharedExisted, folderLost, filesystem: saved.filesystem, listed: saved.listed, files: saved.files };
    this.#recoveries = 0;
    this.#away = true;
    this.#wowFolder = wowFolderMissing ? { there: false, card: this.#cardName(saved.appId) } : { there: true };
    this.#publish(download, target);
    log({ restore: download.phase, client: download.versionUid, code: download.error?.code });
    void this.#carryOn(download);
  }

  /**
   * Why a saved download can't go on: Battle.net, which it ran in, is gone;
   * null when it is there, or out with its card (ADR 0025): the download
   * then waits for the card's WoW folder, as for any card out.
   */
  async #battleNetGone(saved: SavedDownload): Promise<EngineError | null> {
    const cards = this.deps.cards;
    if (cards?.of(saved.appId) && (await cards.out(saved.appId))) return null;
    const compatData = await this.agents.compatData(saved.appId).catch(() => null);
    if (!compatData || !(await isDirectory(join(compatData, ...BATTLE_NET_DIR)))) {
      return new EngineError("battle_net_gone", "Battle.net, which the download ran in, is gone");
    }
    return null;
  }

  /**
   * Whether `folder`, a WoW folder of `appId`'s Battle.net, is there now
   * (Cards.folderThere): on a card, only while that Battle.net's own card is in.
   */
  #folderThere(appId: number, folder: string): Promise<boolean> {
    return this.deps.cards?.folderThere(appId, folder) ?? isDirectory(folder);
  }

  /** Whether `folder` is on the filesystem a download through `appId`'s Battle.net went to (Cards.onFilesystem), so a cleanup may delete in it. */
  #onFilesystem(appId: number, folder: string, filesystem: Filesystem | undefined): Promise<boolean> {
    return this.deps.cards?.onFilesystem(appId, folder, filesystem) ?? Promise.resolve(true);
  }

  /** Whether the drive at `folder` is surely another than the one a download through `appId`'s Battle.net went to (Cards.anotherDriveAt). */
  #anotherDriveAt(appId: number, folder: string, filesystem: Filesystem | undefined): Promise<boolean> {
    return this.deps.cards?.anotherDriveAt(appId, folder, filesystem) ?? Promise.resolve(false);
  }

  /**
   * Whether a download's own WoW folder is there now (#folderThere), and
   * not on what is surely another drive: the Agent would carry the download
   * on there, over that drive's files (InterruptedClients).
   */
  async #ownFolderThere(appId: number, folder: string, filesystem: Filesystem | undefined): Promise<boolean> {
    return (await this.#folderThere(appId, folder)) && !(await this.#anotherDriveAt(appId, folder, filesystem));
  }

  /**
   * The download's WoW folder is there now (#ownFolderThere, no Agent call):
   * false while its SD card is out or not mounted, or another drive is in
   * its place. What it finds is the fact a resume is accepted on
   * (#wowFolder): a change of it that changes the accepted actions is
   * announced, as any change of the download is.
   */
  async #wowFolderThere(): Promise<boolean> {
    const { target } = this.#current!;
    const folder = target.wowFolder;
    const there = await this.#ownFolderThere(this.#download!.appId, folder, target.filesystem);
    // Another download, or a move, came meanwhile: what was found is no longer about the current folder.
    if (this.#current?.target === target && target.wowFolder === folder) this.#learnWowFolder(there);
    return there;
  }

  /** Take what a look found of the WoW folder; announce the download when that changes what it accepts. */
  #learnWowFolder(there: boolean): void {
    const before = JSON.stringify(this.#shown().actions);
    this.#wowFolder = this.#wowFolderNow(there);
    if (JSON.stringify(this.#shown().actions) !== before) this.deps.download(this.#shown());
  }

  /** The name of the card the shortcut's Battle.net is on, as WoWDeck shows it (GLOSSARY: Card); null for none, or a record from before names. */
  #cardName(appId: number): string | null {
    return this.deps.cards?.of(appId)?.name ?? null;
  }

  #wowFolderNow(there: boolean): WowFolderNow {
    return there ? { there } : { there, card: this.#cardName(this.#download!.appId) };
  }

  /**
   * A failure while the Agent works on the download, before it is handed
   * off or recovered: with the WoW folder missing at that moment (#393),
   * the failure is the folder's, not the Agent's, so the Agent is stopped
   * and the download waits paused for the folder, removing nothing.
   * "there": the folder is there, and the caller goes on as before.
   * "superseded": a pause or a cancel came meanwhile and owns the download.
   */
  async #waitIfWowFolderMissing(superseded: () => boolean): Promise<"there" | "waiting" | "superseded"> {
    const there = await this.#wowFolderThere();
    if (superseded()) return "superseded";
    if (there) return "there";
    log({ wowFolder: "waiting", client: this.#download!.versionUid });
    // Before the pause, so the pause's save holds it.
    this.#current!.target.folderLost = true;
    this.#away = true;
    await this.#pause({ type: "paused", by: "wow_folder", error: wowFolderUnavailable() });
    return "waiting";
  }

  /** The restored download's own next step. Never throws. */
  async #carryOn(download: DownloadState): Promise<void> {
    const { appId, versionUid } = download;
    switch (download.phase) {
      case "resuming": {
        // Steam's gameplay rule is known only once the frontend reports it: a game may run now.
        const superseded = this.#superseded();
        await this.#firstReport();
        // A cancel meanwhile owns the download.
        if (superseded()) return;
        if (gameplayHolds(this.#gameplay) && !this.#downloadsThroughGame) {
          this.#apply({ type: "paused", by: "gameplay" });
          log({ gameplay: "paused", client: versionUid });
          await this.#stopLeftHelper(appId);
          return;
        }
        await this.#recover(null, versionUid, new EngineError("engine_restarted", "The engine started again"));
        return;
      }
      case "stopping":
        await this.#stopAndRemove(null);
        this.#cleaned();
        return;
      case "checkingConnection":
        await this.#stopLeftHelper(appId);
        // A cancel meanwhile owns the download.
        if (this.#download?.phase === "checkingConnection") await this.#failStart(null, asEngineError(null));
        return;
      case "paused":
        await this.#stopLeftHelper(appId);
        return;
      case "registering":
        await this.#stopLeftHelper(appId);
        await this.#register();
        return;
    }
  }

  /** The frontend's first gameplay report since the engine started, or FIRST_REPORT_WAIT_MS, whichever comes first. */
  async #firstReport(): Promise<void> {
    if (this.#reported) return;
    const reported = new Promise<void>((resolve) => this.#reportWaiters.push(resolve));
    await Promise.race([reported, this.deps.wait(FIRST_REPORT_WAIT_MS)]);
  }

  /**
   * Stop an Agent helper an earlier engine left running in the download's
   * prefix (it outlives the engine, AgentHelper), and the Agent with it, so
   * a later start doesn't find the prefix busy. Anything else running
   * there (Battle.net the player opened) stays. Never throws.
   */
  async #stopLeftHelper(appId: number): Promise<void> {
    try {
      const compatData = await this.agents.compatData(appId);
      const left = await AgentHelper.stopLeft(this.deps.runner, compatData);
      if (left) log({ restore: left === "helper" ? "stopped_left_helper" : "stopped_leftovers" });
    } catch (err) {
      log({ restore: "stop", code: errorCode(err) });
    }
  }

  /** install.downloadState (contracts.ts). */
  downloadState(): { download: InstallDownload | null } {
    return { download: this.#download && this.#shown() };
  }

  /** The current download as every view reads it (ClientDownload publishedDownload). */
  #shown(): InstallDownload {
    return publishedDownload(this.#download!, this.#wowFolder);
  }

  /**
   * The one way outside facts reach the download (#438): Steam's gameplay
   * rule, a drive mounted or unmounted, a card at a new mount path, and
   * one with a new shortcut.
   * Answers at once with the download as it is; what a fact starts (a
   * pause, a resume, a look at the WoW folder) goes on behind it.
   */
  learn(fact: OutsideFact): { download: InstallDownload | null } {
    switch (fact.type) {
      case "gameplay":
        this.#gameplayReport(fact.report);
        break;
      case "mounts":
        this.#mounts();
        break;
      case "moved":
        this.#move(fact.moves);
        break;
      case "replaced":
        this.#replace(fact.from, fact.to);
        break;
    }
    return this.downloadState();
  }

  /**
   * A card at a new mount path (Cards.follow, #430): a download whose WoW
   * folder is in one of `moves` follows it, saved and announced, whatever
   * its phase while it runs, so a resume and the folder's own check look
   * at the new path. The card's prefix follows through the card's record.
   * Any other download, or none, is left as it is.
   */
  #move(moves: readonly FolderMove[]): void {
    this.#left.move(moves);
    void this.#removeLeftFiles();
    const current = this.#current;
    if (!current || !downloadRunning(current.download)) return;
    const to = movedPath(current.target.wowFolder, moves, (move) => move.appIds.includes(current.download.appId));
    if (to === null) return;
    current.target.wowFolder = to;
    this.#current = { download: { ...current.download, folder: to }, target: current.target };
    this.#save();
    this.deps.download(this.#shown());
    log({ download: "moved", client: current.download.versionUid });
    // At its new path, the folder may be there again: what a resume is accepted on follows.
    void this.#wowFolderThere();
  }

  /**
   * A card's shortcut `to` took the place of its removed ones, `from`: the
   * card is known by `to` alone from now on, so a download through one of
   * them, the Agent helper it runs in and the clients a cleanup removed go
   * by `to` too. Then what waits for the card is looked at again.
   */
  #replace(from: readonly number[], to: number): void {
    this.#left.replace(from, to);
    const agent = this.agents.running();
    if (agent && from.includes(agent.appId)) agent.appId = to;
    const current = this.#current;
    if (current && downloadRunning(current.download) && from.includes(current.download.appId)) {
      this.#current = { download: { ...current.download, appId: to }, target: current.target };
      this.#save();
      this.deps.download(this.#shown());
      log({ download: "shortcut_replaced", client: current.download.versionUid });
    }
    this.#mounts();
  }

  /**
   * The install run's download step (InstallRun): finalize the client's
   * form, then follow the download in the background until it ends.
   */
  async download(versionUid: string, folder: string, language = "enUS"): Promise<{ download: InstallDownload }> {
    refuseOnDroidDeck(this.deps.playOwner, "DroidDeck sets up its WoW clients itself");
    if (!isFolder(folder)) throw new EngineError("invalid_request", "Not an absolute folder");
    if (typeof language !== "string" || !LOCALE.test(language)) throw new EngineError("invalid_request", "Not a Blizzard locale");
    const client = installableClient(versionUid);
    if (this.#claimed || downloadRunning(this.#download)) {
      throw new EngineError("download_running", "WoWDeck is already downloading a WoW client");
    }
    const agent = this.agents.running();
    if (!agent?.helper) throw new EngineError("agent_not_running", "The Agent helper isn't running");
    const read = agent.forms.get(versionUid);
    if (read?.folder !== folder) {
      throw new EngineError("form_not_read", "Read this client's install form for this folder first");
    }
    const helper = agent.helper;
    // Before the first await: the JSONL server runs requests at once, so a second start must find the slot taken.
    this.#claimed = true;
    let target: DownloadTarget;
    try {
      target = await this.#targetFor(agent.appId, versionUid, folder, client.folder);
      await this.#left.drop(agent.appId, versionUid, target.wowFolder);
    } finally {
      this.#claimed = false;
    }
    agent.forms.delete(versionUid);
    this.#recoveries = 0;
    this.#away = false;
    this.#reading = null;
    this.#wowFolder = { there: true };
    this.#publish(startDownload({ appId: agent.appId, versionUid, folder }), target);
    const call = (...args: Parameters<typeof helper.call>) => helper.call(...args);
    const finalize = () =>
      this.agents.through(agent, () => finalizeInstall(call, client, agentFolder(folder, agent.card), language, read.region, this.deps.wait));
    try {
      await finalize();
    } catch (err) {
      throw await this.#failStart(agent, asEngineError(err));
    }
    this.#apply({ type: "accepted" });
    // The Agent holds this download of the client now, not an earlier one.
    this.#interrupted.drop(agent.appId, versionUid);
    // A 5016 before the install begins: the form read again and finalized once more, in this start (TACT_RETRY_MS).
    const again = async () => {
      await this.agents.through(agent, () => readInstallForm(call, client, folder, read.region));
      await finalize();
    };
    void this.#follow(agent, versionUid, `/install/${versionUid}`, again);
    return { download: this.#shown() };
  }

  /** A mark of the download as it is now (InstallRun): every change replaces it. */
  mark(): DownloadMark {
    return this.#current;
  }

  /**
   * The handoff of a download that never started (InstallRun, ADR 0022):
   * the install run failed before its download step published one, so the
   * download is in "handoff" through `start.appId`, with nothing removed
   * and nothing for the Agent to forget. Nothing changes when the download
   * changed since `mark` (the download's start handed off itself) or one
   * runs. Answers why, as #failStart does; the download stands in
   * "checkingConnection" while that is asked, so every view shows it and the
   * player can cancel.
   */
  async handOffUnstarted(start: DownloadStart, error: EngineError, mark: DownloadMark): Promise<EngineError> {
    if (this.#current !== mark || downloadRunning(this.#download)) return error;
    const client = installableClient(start.versionUid);
    this.#wowFolder = { there: true };
    const target = { wowFolder: start.folder, clientFolder: client.folder, existed: true, sharedExisted: [], folderLost: false };
    let reason = error;
    if (maybeConnection(error)) {
      this.#publish(nextDownload(startDownload(start), { type: "unanswered" }), target);
      const found = await this.#connectionFailure(error);
      if (!found) return new DownloadCancelled();
      reason = found;
    }
    log({ download: "handoff", client: start.versionUid, code: reason.code, started: false });
    this.#publish(unstartedHandoff(start, reason), target);
    return reason;
  }

  /**
   * A new download's start failed: hand it off. Answers why: `error`; the
   * connection, when that can be why and Blizzard can't be reached
   * (#connectionFailure); or DownloadCancelled, when the player cancelled
   * meanwhile, which owns the cleanup. Never throws.
   */
  async #failStart(agent: RunningAgent | null, error: EngineError): Promise<EngineError> {
    const reason = maybeConnection(error) ? await this.#connectionFailure(error) : error;
    if (!reason) return new DownloadCancelled();
    await this.#handOff(agent, reason);
    return reason;
  }

  /**
   * Whether a start's failure `error` was the connection (#577): ask Blizzard's patch service about the client once, in the phase
   * "checkingConnection". Answers the connection's error when the service
   * can't be reached, else `error`; null once a cancel came, which doesn't
   * wait for the service.
   */
  async #connectionFailure(error: EngineError): Promise<EngineError | null> {
    if (this.#download!.phase !== "checkingConnection") this.#apply({ type: "unanswered" });
    return this.#whyFailed(error);
  }

  /** The connection's error when Blizzard can't be reached, else `error`; null once a pause or a cancel came, which doesn't wait for the answer. */
  async #whyFailed(error: EngineError): Promise<EngineError | null> {
    const { versionUid } = this.#download!;
    const superseded = this.#superseded();
    const cancelled = new Promise<void>((resolve) => (this.#stopChecking = resolve));
    const unreachable = await Promise.race([this.#unreachable(versionUid, error.code), cancelled]);
    if (superseded()) return null;
    this.#stopChecking = null;
    return unreachable ? startUnreachable() : error;
  }

  /**
   * A download whose install had begun, or that was resumed, can't go on
   * (`error`): it is paused with its files, for the player to resume, rather
   * than handed off, which would delete them (ClientDownload, "Kept"). Blizzard's
   * patch service is asked once, so the pause can name the connection. Still
   * handed off, with the service answering: one with nothing downloaded, and
   * one whose WoW folder went away, which keeps its files too. So is a client
   * that stayed unplayable. Answers why, or DownloadCancelled when a pause or
   * a cancel came meanwhile, which then owns the download. Never throws.
   */
  async #cantGoOn(agent: RunningAgent | null, error: EngineError): Promise<EngineError> {
    const reason = error.code === "not_playable" ? error : await this.#whyFailed(error);
    if (!reason) return new DownloadCancelled();
    const { download, target } = this.#current!;
    if (reason === error && (error.code === "not_playable" || target.folderLost || !downloadedSome(download))) {
      await this.#handOff(agent, error);
    } else {
      await this.#pause({ type: "paused", by: "agent", error: reason });
    }
    return reason;
  }

  /** Ask Blizzard's patch service about the client once: true when it can't be reached. `lost`: what failed, for the log. */
  async #unreachable(versionUid: string, lost: string): Promise<boolean> {
    let failed: PatchServiceUnreachable | null = null;
    try {
      await this.deps.patchStatus(installableClient(versionUid).patchProduct, CONNECTION_TIMEOUT_MS);
    } catch (err) {
      // Any other failure says nothing about the connection.
      if (err instanceof PatchServiceUnreachable) failed = err;
    }
    log({ connection: failed ? "unreachable" : "answered", client: versionUid, lost, reason: failed?.why });
    return failed !== null;
  }

  /**
   * Install WoW offers `~/Games/World of Warcraft` and a drive's `World of
   * Warcraft` before they exist; the download starts in a folder that is
   * there, so a missing one later means a drive gone (#393). Parents are
   * made only inside the home folder: a drive's missing mount point means
   * the drive is out, and making it would put the client on the root disk.
   */
  async #createWowFolder(wowFolder: string): Promise<void> {
    if (await isDirectory(wowFolder)) return;
    const home = this.deps.homeDir;
    const inHome = home !== undefined && !relative(home, dirname(wowFolder)).startsWith("..");
    try {
      await mkdir(wowFolder, { recursive: inHome });
    } catch {
      log({ wowFolder: "not created" });
      throw new EngineError("wow_folder_unavailable", "Couldn't create the WoW folder. Is the SD card inserted?");
    }
  }

  /**
   * Where a download of `versionUid` into `wowFolder` through `appId`'s
   * Battle.net puts its client, and what was there before it. Throws
   * "not_a_folder" for a link or a file. After a cleanup removed this
   * client from this folder (LeftClients), the shared root entries that
   * earlier download made are the Agent's, put back as it started (DEVICE,
   * #435, T4a and q4 on kaptan), and so may be what is in its client folder
   * (#putBack): they count as this download's own, so its cleanup removes
   * them too. Not with another drive at that path: what is there is that
   * drive's.
   */
  async #targetFor(appId: number, versionUid: string, wowFolder: string, clientFolder: string): Promise<DownloadTarget> {
    // Another card in its place would get the client, and have its own taken for this download's.
    if (await this.deps.cards?.out(appId)) throw new EngineError("wow_folder_unavailable", "The card this Battle.net is on isn't in");
    // The cleanup refuses a WoW folder that is a link (PartialClient), so a download never starts in one.
    await assertWowFolder(wowFolder).catch((err) => {
      throw err instanceof NotAFolder ? new EngineError(err.code, err.message) : err;
    });
    await this.#createWowFolder(wowFolder);
    const filesystem = await this.deps.cards?.filesystemOf(appId, wowFolder);
    const left = await this.#left.find(appId, versionUid, wowFolder);
    // DEVICE (kaptan, 2026-12-05, E-49): the Agent made an empty `_classic_era_` while it read the install form, so a client folder
    // counts as the player's own only when it holds something; an empty one goes with a handoff's partial client.
    const there = await readdir(join(wowFolder, clientFolder)).catch((): string[] => []);
    const existed = there.length > 0 && !(left && (await this.#putBack(left, there)));
    const shared = await existingSharedEntries(wowFolder);
    const sharedExisted = left ? shared.filter((name) => left.sharedExisted.includes(name)) : shared;
    const listed = (await this.deps.installations?.lists({ appId, folder: wowFolder, clientFolder })) ? { listed: true as const } : {};
    return { wowFolder, clientFolder, existed, sharedExisted, folderLost: false, filesystem, ...listed };
  }

  /**
   * Whether what is in the client folder (`there`) of `left`, a client an
   * earlier cleanup gave up, is the Agent's or the cleanup's own leftovers,
   * rather than a client the player installed there since:
   * - the files the Agent's uninstall leaves are nobody's;
   * - files the cleanup couldn't reach are WoWDeck's as far as #keepsFiles says;
   * - an Agent asked to forget the client without a word that it did may have
   *   taken the client up again as it started (T4a);
   * - one that forgot it puts nothing back, and with one not asked, the
   *   folder wasn't looked at before it started (LeftClients.check).
   */
  async #putBack(left: LeftClient, there: readonly string[]): Promise<boolean> {
    if (onlyLeftovers(there)) return true;
    try {
      if (left.filesLeft) return (await this.#keepsFiles(left, () => this.#notUnfinished(left))) === null;
      return left.agent === "asked" && !(await hasPlayerData(join(left.wowFolder, left.clientFolder)));
    } catch {
      return false;
    }
  }

  /**
   * install.pause (contracts.ts). DEVICE (spike #366, kaptan): no pause
   * call of the Agent's was recorded (every answer read `paused: false`),
   * so WoWDeck doesn't guess one. What the spike proved instead: stopping
   * the Agent stops the download at once and keeps what is on disk, and
   * after a fresh Agent start `POST /update` carries it on (resume). So a
   * pause stops the Agent helper, which ends the Agent. The device check
   * (E-28, kaptan) must confirm the network goes idle once the pause
   * answers, that nothing is left running in the prefix, and that the
   * resumed download finishes playable.
   */
  async pause(): Promise<{ download: InstallDownload }> {
    const download = this.#download;
    this.#refuseUnless("pause");
    if (download!.phase === "paused") {
      // The Agent is stopped already (or being stopped): the pause only becomes the player's.
      const was = download!.pausedBy;
      this.#apply({ type: "paused", by: "player" });
      await this.#pausing;
      log({ pause: "paused", client: download!.versionUid, was });
      return { download: this.#shown() };
    }
    await this.#pause({ type: "paused", by: "player" });
    log({ pause: "paused", client: download!.versionUid });
    return { download: this.#shown() };
  }

  /** Pause the download, for whoever it is: stop the Agent, keep the files. Never throws. */
  async #pause(pause: DownloadEvent & { type: "paused" }): Promise<void> {
    const { appId } = this.#download!;
    // First, so the progress read under way can't hand off when the Agent goes.
    this.#generation++;
    this.#apply(pause);
    const pausing = this.#stopForPause(appId);
    this.#pausing = pausing;
    await pausing;
    if (this.#pausing === pausing) this.#pausing = null;
  }

  /**
   * install.gameplay (contracts.ts): the frontend's report of Steam's
   * "Allow downloads during gameplay" and whether a game runs. Steam's
   * rule (ClientDownload gameplayHolds) pauses a downloading download for
   * gameplay; once it no longer holds, a gameplay pause resumes as
   * install.resume would. A player's pause stays. The pause or the resume
   * goes on behind it, and #follow pauses a download that only reaches
   * "preparing" or "downloading" later. The report doesn't look at the
   * WoW folder: a mount does (#mounts, #438).
   */
  #gameplayReport(report: GameplayReport): void {
    const known = (value: unknown) => value === null || typeof value === "boolean";
    if (!report || !known(report.gameRunning) || !known(report.downloadsAllowed)) {
      throw new EngineError("invalid_request", "Not a gameplay report");
    }
    this.#gameplay = { gameRunning: report.gameRunning, downloadsAllowed: report.downloadsAllowed };
    if (!gameplayHolds(this.#gameplay)) this.#downloadsThroughGame = false;
    this.#reported = true;
    for (const waiter of this.#reportWaiters.splice(0)) waiter();
    const download = this.#download;
    if (this.#gameplayPauses()) {
      log({ gameplay: "paused", client: download!.versionUid });
      void this.#pause({ type: "paused", by: "gameplay" });
    } else if (!gameplayHolds(this.#gameplay) && download?.phase === "paused" && download.pausedBy === "gameplay") {
      void this.#resumeForGameplay();
    }
  }

  /**
   * A drive mounted or unmounted (#438): a download waiting for its WoW
   * folder resumes once the folder is back (#resumeForWowFolder); under
   * any other pause, a card pulled or put back changes whether a resume
   * is accepted, so the folder is looked at again. A look only: a drive
   * that isn't the download's changes nothing. A partial client a cleanup
   * couldn't reach goes once its folder is back (#removeLeftFiles). A
   * registration whose drive didn't answer runs again (#register).
   */
  #mounts(): void {
    this.#looks++;
    void this.#removeLeftFiles();
    const download = this.#download;
    if (download?.phase === "registering" && this.#registerWaits) void this.#register();
    if (download?.phase !== "paused") return;
    if (download.pausedBy === "wow_folder") void this.#resumeForWowFolder();
    else void this.#wowFolderThere();
  }

  /** Steam's rule holds the download now, and the player didn't choose to download through this game. */
  #gameplayPauses(): boolean {
    return gameplayHolds(this.#gameplay) && !this.#downloadsThroughGame && agentDownloading(this.#download);
  }

  /**
   * No game holds a download paused for gameplay any more: resume it as
   * install.resume does, or, with its WoW folder missing now, let it wait
   * for the folder instead. Never throws.
   */
  async #resumeForGameplay(): Promise<void> {
    const download = this.#download!;
    const { appId, versionUid } = download;
    const there = await this.#wowFolderThere();
    // Another report, the player or a cancel acted meanwhile.
    if (this.#download !== download) return;
    if (!there) {
      this.#apply({ type: "paused", by: "wow_folder", error: wowFolderUnavailable() });
      log({ wowFolder: "waiting", client: versionUid });
      return;
    }
    try {
      await this.#startResume(appId, versionUid, "gameplay");
      log({ gameplay: "resumed", client: versionUid });
    } catch (err) {
      log({ gameplay: "resume_failed", client: versionUid, code: asEngineError(err).code });
    }
  }

  /**
   * A drive mounted while the download waits for its WoW folder (#393, #438):
   * once the folder is back, resume it as install.resume does, unless a
   * game holds downloads, which makes it a gameplay pause (it then resumes
   * when the game stops). A look only: no Agent call while the folder is
   * missing. Never throws.
   */
  async #resumeForWowFolder(): Promise<void> {
    const download = this.#download!;
    const { appId, versionUid } = download;
    const there = await this.#wowFolderThere();
    if (this.#download !== download || !there) return;
    if (gameplayHolds(this.#gameplay) && !this.#downloadsThroughGame) {
      this.#apply({ type: "paused", by: "gameplay" });
      log({ wowFolder: "back", client: versionUid, gameplay: "paused" });
      return;
    }
    try {
      await this.#startResume(appId, versionUid, "wow_folder");
      log({ wowFolder: "resumed", client: versionUid });
    } catch (err) {
      log({ wowFolder: "resume_failed", client: versionUid, code: asEngineError(err).code });
    }
  }

  /** Stop the Agent for a pause, keeping the files, which are read behind it (#readFiles). Never throws: the download is paused either way. */
  async #stopForPause(appId: number): Promise<void> {
    const agent = this.agents.running();
    this.agents.release(agent);
    await this.#stopAgent(appId, agent, "pause");
    if (this.#download?.phase === "paused") this.#readFiles();
  }

  /**
   * Keep what the Agent left of the client, while the pause holds it and the
   * drive hasn't been away yet: a cleanup after the drive was away tells by
   * it whether the files are still WoWDeck's (#531). In the background, since
   * a large client has thousands of files.
   */
  #readFiles(): void {
    const { target } = this.#current!;
    if (this.#away || target.existed) return;
    const reading = this.#knowDrive()
      .then(() => clientFiles(target.wowFolder, target.clientFolder))
      .catch(() => null);
    this.#reading = reading;
    void reading.then((files) => {
      if (this.#reading !== reading) return;
      this.#reading = null;
      if (this.#current?.target !== target || this.#download!.phase !== "paused") return;
      if (files) target.files = files;
      else this.#away = true;
      this.#save();
    });
  }

  /**
   * Before the Agent carries the download on, after which its files say
   * nothing any more: files that changed since the pause aren't WoWDeck's
   * own (another machine carried the client on), so no cleanup of this
   * download removes them. Nor one the player played, when the drive may
   * have been away with nothing known of its files. Never throws.
   */
  async #confirmFiles(): Promise<void> {
    this.#reading = null;
    const { target } = this.#current!;
    const { files } = target;
    if (target.existed || !(files || this.#away)) return;
    try {
      const players = files
        ? !sameClientFiles(files, await clientFiles(target.wowFolder, target.clientFolder))
        : await hasPlayerData(join(target.wowFolder, target.clientFolder));
      if (files) this.#away = false;
      if (players) {
        target.existed = true;
        log({ resume: "client_changed", client: this.#download!.versionUid });
      }
    } catch {
      this.#away = true;
    }
    target.files = undefined;
    this.#save();
  }

  /**
   * A drive too slow to tell its filesystem as the download started (#532)
   * is asked again while it can only be the same one; otherwise no cleanup
   * could ever confirm it.
   */
  async #knowDrive(): Promise<void> {
    const { target, download } = this.#current!;
    const { wowFolder } = target;
    if (target.filesystem !== UNKNOWN || this.#away || !(await this.#folderThere(download.appId, wowFolder))) return;
    const filesystem = await this.deps.cards!.filesystemOf(download.appId, wowFolder);
    if (filesystem === undefined || filesystem === UNKNOWN || target.wowFolder !== wowFolder) return;
    target.filesystem = filesystem;
    if (this.#current?.target === target) this.#save();
  }

  /**
   * Stop the download's Agent, keeping the files: `agent`'s helper, or with
   * none everything running in appId's prefix; `agent` is no longer the
   * running one after. Answers the prefix's compat data folder, null when
   * it couldn't be found. Never throws: a failed stop is logged under `why`,
   * and a later start finds the prefix busy if anything stayed (DEVICE),
   * which leaves the download paused.
   */
  async #stopAgent(appId: number, agent: RunningAgent | null, why: "pause" | "recover" | "cleanup" | "finish"): Promise<string | null> {
    let compatData = agent?.helper?.compatData ?? null;
    try {
      if (agent?.helper) await agent.helper.stop();
      else {
        compatData = await this.agents.compatData(appId);
        await this.deps.runner.stop(compatData);
      }
    } catch (err) {
      log({ [why]: "stop", code: errorCode(err) });
    } finally {
      this.agents.release(agent);
    }
    return compatData;
  }

  /**
   * install.resume (contracts.ts): start the Agent helper again (or use
   * the one the player started in the download's prefix), ask Blizzard's
   * update to carry the client on (`POST /update`, spike #366), then follow
   * `GET /update/<uid>` as the download was followed. A helper that can't
   * start for a reason of WoWDeck's side leaves it paused, and so does
   * anything the Agent answers unexpectedly once something was downloaded
   * (#cantGoOn). With the WoW folder missing it is refused, and stays paused.
   */
  async resume(): Promise<{ download: InstallDownload }> {
    // A fresh look at the WoW folder first: the rule refuses a resume while it is missing.
    if (this.#download?.phase === "paused") await this.#wowFolderThere();
    this.#refuseUnless("resume");
    const { appId, versionUid } = this.#download!;
    // The player chose to download now: a game running now doesn't pause it again until no game runs.
    if (gameplayHolds(this.#gameplay)) this.#downloadsThroughGame = true;
    await this.#startResume(appId, versionUid, "player");
    return { download: this.#shown() };
  }

  /**
   * Resume the paused download for `by`; a helper start that fails for a
   * reason of WoWDeck's side leaves it paused for `by` again (for the
   * folder's own resume: paused by the agent, with why).
   */
  async #startResume(appId: number, versionUid: string, by: "player" | "gameplay" | "wow_folder"): Promise<void> {
    const running = this.agents.running();
    if (running && (running.appId !== appId || !running.helper)) throw new EngineError("busy", "The Agent helper runs for another Battle.net");
    this.#apply({ type: "resumed" });
    this.#recoveries = 0;
    const resuming = this.#resume(appId, versionUid, by);
    this.#restarting = resuming;
    try {
      await resuming;
    } finally {
      if (this.#restarting === resuming) this.#restarting = null;
    }
  }

  /**
   * The resume's Agent work: start the helper, `POST /update`, then follow.
   * A cancel that comes meanwhile (superseded) owns the cleanup: the
   * resume then neither hands off nor waits paused again, and answers
   * DownloadCancelled.
   */
  async #resume(appId: number, versionUid: string, by: "player" | "gameplay" | "wow_folder"): Promise<void> {
    const superseded = this.#superseded();
    await this.#pausing;
    const restart = await this.#restartAgentAndFollow(appId, versionUid, superseded, () => {
      log({ resume: "resumed", client: versionUid });
    });
    switch (restart.outcome) {
      case "following":
        return;
      case "superseded":
        throw new DownloadCancelled();
      case "start_failed": {
        const error = asEngineError(restart.error);
        if (isHandoffCode(error)) throw await this.#failedResume(null, error, superseded);
        // Nobody asked for the folder's own resume, and gameplay's would be tried again at every report: they say why.
        const tells = by === "wow_folder" || (by === "gameplay" && error.code === ANOTHER_DRIVE_CODE);
        this.#apply(tells ? { type: "paused", by: "agent", error } : { type: "paused", by });
        log({ resume: "failed", code: error.code });
        throw restart.error;
      }
      case "update_failed":
        throw await this.#failedResume(restart.agent, asEngineError(restart.error), superseded);
    }
  }

  /** A resume the Agent failed (#cantGoOn), unless the WoW folder is missing: then the download waits for it. Answers, or throws, what the resume answers. */
  async #failedResume(agent: RunningAgent | null, error: EngineError, superseded: () => boolean): Promise<EngineError> {
    const folder = await this.#waitIfWowFolderMissing(superseded);
    if (folder === "superseded") return new DownloadCancelled();
    if (folder === "waiting") {
      // The refusal the download now publishes: the card to insert.
      this.#refuseUnless("resume");
      return wowFolderStillMissing();
    }
    return this.#cantGoOn(agent, error);
  }

  /**
   * What a resume and a recovery both do: start the download's Agent
   * helper (or use the one running in its prefix), ask Blizzard's update
   * to carry the client on, then `resumed()` and follow `/update/<uid>`.
   * "superseded" once a cancel came meanwhile, which owns the cleanup; a
   * failed start or `POST /update` is the caller's to handle. Never throws.
   */
  async #restartAgentAndFollow(appId: number, versionUid: string, superseded: () => boolean, resumed: () => void): Promise<Restart> {
    let agent: RunningAgent;
    try {
      // First, so a refused resume keeps what the pause read of the files.
      await this.#refuseAnotherDrive(appId);
      await this.#confirmFiles();
      agent = await this.agents.startFor(appId, superseded);
    } catch (error) {
      return superseded() ? { outcome: "superseded" } : { outcome: "start_failed", error };
    }
    if (superseded()) return { outcome: "superseded" };
    try {
      await this.#askUpdate(agent, versionUid);
    } catch (error) {
      return superseded() ? { outcome: "superseded" } : { outcome: "update_failed", agent, error };
    }
    if (superseded()) return { outcome: "superseded" };
    resumed();
    void this.#follow(agent, versionUid, `/update/${versionUid}`);
    return { outcome: "following" };
  }

  /** Ask Blizzard's update to carry the client on (`POST /update`, spike #366); never the install call again. */
  async #askUpdate(agent: RunningAgent, versionUid: string): Promise<void> {
    const helper = agent.helper!;
    const update = await this.agents.through(agent, () => helper.call("POST", "/update", updateRequest(versionUid)));
    readUpdateStarted(update, versionUid);
  }

  /**
   * Recovery (ClientDownload "lost", #392): the Agent helper or the Agent
   * was lost while it downloads. Stop what is left of it (the files stay),
   * wait RECOVERY_WAIT_MS, start the helper again and send `POST /update`,
   * as install.resume does, then follow `/update/<uid>`. Another loss on
   * the way tries again, up to RECOVERIES in a row, then gives up with
   * "agent_lost". Any other Agent answer gives up too (#cantGoOn); a helper that can't
   * start for a reason of WoWDeck's side leaves it paused. A cancel that
   * comes meanwhile (superseded) owns the cleanup. Never throws.
   */
  async #recover(agent: RunningAgent | null, versionUid: string, lost: EngineError): Promise<void> {
    const recovering = this.#recovering(agent, versionUid, lost).catch((err) => {
      log({ recover: "failed", code: asEngineError(err).code });
    });
    this.#restarting = recovering;
    await recovering;
    if (this.#restarting === recovering) this.#restarting = null;
  }

  async #recovering(agent: RunningAgent | null, versionUid: string, lost: EngineError): Promise<void> {
    const superseded = this.#superseded();
    const { appId } = this.#download!;
    this.#apply({ type: "lost" });
    let error = lost;
    let current: RunningAgent | null = agent;
    for (;;) {
      if (++this.#recoveries > RECOVERIES) {
        log({ recover: "gave_up", client: versionUid, code: error.code });
        if ((await this.#waitIfWowFolderMissing(superseded)) !== "there") return;
        await this.#cantGoOn(current, new EngineError("agent_lost", "The Agent kept stopping during the download"));
        return;
      }
      log({ recover: "lost", client: versionUid, code: error.code, attempt: this.#recoveries });
      await this.#stopAgent(appId, current, "recover");
      if (superseded()) return;
      await this.deps.wait(RECOVERY_WAIT_MS);
      if (superseded()) return;
      // Another drive may be there by now.
      if ((await this.#waitIfWowFolderMissing(superseded)) !== "there") return;
      const restart = await this.#restartAgentAndFollow(appId, versionUid, superseded, () => {
        log({ recover: "resumed", client: versionUid, attempt: this.#recoveries });
      });
      if (restart.outcome === "following" || restart.outcome === "superseded") return;
      const failure = asEngineError(restart.error);
      const failed = restart.outcome === "update_failed" ? restart.agent : null;
      if (downloadRecoverable(this.#download, failure)) {
        [error, current] = [failure, failed];
        continue;
      }
      if (failed || isHandoffCode(failure)) {
        if ((await this.#waitIfWowFolderMissing(superseded)) !== "there") return;
        await this.#cantGoOn(failed, failure);
      } else {
        this.#apply({ type: "paused", by: "agent", error: failure });
        log({ recover: "paused", client: versionUid, code: failure.code });
      }
      return;
    }
  }

  /**
   * install.cancel (contracts.ts): stop the Agent, then remove the partial
   * client, as the handoff does (#stopAndRemove), and end "cancelled".
   * Which phases take a cancel, and why the others don't, is
   * ClientDownload's rule. From paused the Agent is already stopped: only
   * a helper the player started in the download's prefix since is stopped,
   * since its Agent could take the job up again; one in another prefix
   * stays. Battle.net and its shortcut stay.
   */
  async cancel(): Promise<{ download: InstallDownload }> {
    const download = this.#download;
    this.#refuseUnless("cancel");
    const { appId, versionUid } = download!;
    // First, so the progress read or the resume under way stops reading and never hands off when the Agent goes.
    this.#generation++;
    this.#apply({ type: "cancelled" });
    this.#stopChecking?.();
    this.#stopChecking = null;
    await this.#pausing;
    await this.#restarting?.catch(() => {});
    const running = this.agents.running();
    const agent = running?.appId === appId ? running : null;
    // A start that failed before the install call stopped its Agent and wrote nothing: what runs in the prefix now isn't the download's.
    const unstarted = download!.phase === "checkingConnection" && this.#current!.target.existed;
    if ((download!.phase === "paused" || unstarted) && !agent?.helper) await this.#removeAfterPause();
    else await this.#stopAndRemove(agent);
    if (unstarted) this.#apply({ type: "cleaned" });
    else this.#cleaned();
    log({ cancel: "cancelled", client: versionUid });
    return { download: this.#shown() };
  }

  /**
   * Read the Agent's progress from its operation (`/install/<uid>`, or
   * `/update/<uid>` once resumed) until it reports the download done, then
   * check the client is playable. A lost Agent while it downloads is
   * recovered (#recover); any other failure keeps what was downloaded or
   * ends in the handoff (#cantGoOn, ADR 0022: never retried). Either waits for the WoW folder instead
   * when it is missing (#waitIfWowFolderMissing). A pause ends the reading: what was being
   * read when the Agent stopped is dropped, never handed off.
   * `finalizeAgain` (a new download's install only): a 5016 before the
   * install's first progress has it read the form and finalize once more
   * after TACT_RETRY_MS, in the same Agent start; a second one hands off.
   * A new download that fails before its install began is a failed start
   * (#failStart); an Agent lost that early is recovered only once Blizzard
   * answered (#connectionFailure).
   */
  async #follow(agent: RunningAgent, versionUid: string, operation: string, finalizeAgain?: () => Promise<void>): Promise<void> {
    const helper = agent.helper!;
    const superseded = this.#superseded();
    /** Answers in a row that said the operation hasn't begun (operationStarting). */
    let starting = 0;
    /** The install answered progress of its own once (installBegun): a later 1008 or 5016 there is unexpected. */
    let begun = false;
    let tactRetry = finalizeAgain;
    try {
      while (downloadProgressing(this.#download)) {
        if (this.#gameplayPauses()) {
          // A game runs and Steam's setting holds downloads: pause for it; the pause ends this reading.
          log({ gameplay: "paused", client: versionUid });
          void this.#pause({ type: "paused", by: "gameplay" });
          return;
        }
        await this.deps.wait(PROGRESS_POLL_MS);
        if (superseded()) return;
        const answer = await this.agents.through(agent, () => helper.call("GET", operation));
        if (superseded()) return;
        if ((operation.startsWith("/update/") || !begun) && operationStarting(answer)) {
          if (++starting > STARTING_READS) throw neverStarted();
          continue;
        }
        if (!begun && tactRetry && tactInstanceFailed(answer)) {
          const retry = tactRetry;
          tactRetry = undefined;
          log({ download: "finalize_again", client: versionUid, error: 5016 });
          await this.deps.wait(TACT_RETRY_MS);
          // A cancel or a pause meanwhile ends this reading, as at the loop's top.
          if (superseded() || !downloadProgressing(this.#download)) return;
          await retry();
          if (superseded()) return;
          starting = 0;
          continue;
        }
        starting = 0;
        const progress = readAgentProgress(answer);
        this.#apply({ type: "progress", progress });
        begun ||= installBegun(progress);
        this.#recoveries = 0;
        this.#away = false;
        const { target } = this.#current!;
        if (target.folderLost || target.files) {
          // The Agent carried on after the WoW folder came back: a later handoff removes the partial client again.
          target.folderLost = false;
          target.files = undefined;
          this.#save();
        }
        await this.#knowDrive();
        if (superseded()) return;
      }
      if (this.#download?.phase === "checking") await this.#checkPlayable(agent, versionUid);
    } catch (err) {
      if (superseded()) return;
      const error = asEngineError(err);
      // An SD card out fails the Agent too: that waits for the folder rather than a recovery or a handoff.
      if ((await this.#waitIfWowFolderMissing(superseded)) !== "there") return;
      const starting = finalizeAgain && !begun;
      if (downloadRecoverable(this.#download, error)) {
        const reason = starting && maybeConnection(error) ? await this.#connectionFailure(error) : error;
        if (reason === error) await this.#recover(agent, versionUid, error);
        else if (reason) await this.#handOff(agent, reason);
      } else if (starting) await this.#failStart(agent, error);
      else await this.#cantGoOn(agent, error);
      return;
    }
    if (this.#download?.phase !== "registering") return;
    // Downloaded and playable: the Agent has no more work, so it stops
    // before "finished" says ready (a Play then starts Battle.net in a
    // quiet prefix). Detection reads the WoW folder only.
    await this.#stopAgent(this.#download.appId, agent, "finish");
    await this.#register();
  }

  /**
   * The registration (ClientDownload "registering"): Find WoW's detection
   * on the WoW folder, linked to the download's shortcut, then "finished".
   * Never throws and never hands off: the client is downloaded and
   * playable, so a registration that fails only leaves it unregistered,
   * for Find WoW installations to pick up. While the folder's drive doesn't
   * answer, busy with what the Agent just wrote, it stays "registering" and
   * goes on at the next look at the drives (#mounts).
   */
  async #register(): Promise<void> {
    const { appId } = this.#download!;
    const { wowFolder, clientFolder } = this.#current!.target;
    let installationId: string | null = null;
    this.#registerWaits = false;
    const looks = this.#looks;
    try {
      await this.#left.finished(wowFolder, clientFolder, ({ appId, filesystem }) => this.#anotherDriveAt(appId, wowFolder, filesystem));
      const registered = await this.deps.register({ appId, folder: wowFolder, clientFolder });
      if (registered === undefined) {
        log({ register: "no_answer", client: clientFolder });
        // The next look may have come already, while this one ended.
        if (looks !== this.#looks) return await this.#register();
        this.#registerWaits = true;
        return;
      }
      installationId = registered;
      log({ register: installationId ? "registered" : "not_found", client: clientFolder });
    } catch (err) {
      log({ register: "failed", client: clientFolder, code: (err as { code?: unknown }).code ?? "unknown" });
    }
    this.#apply({ type: "registered", installationId });
  }

  /**
   * The playable check (ClientDownload "checking", "repairing"): read
   * `GET /game/<uid>`; when unplayable, ask Blizzard's update once
   * (`POST /update`) and re-read up to REPAIR_POLLS times. Throws when the
   * client stays unplayable ("not_playable") or the Agent answers anything
   * unexpected.
   */
  async #checkPlayable(agent: RunningAgent, versionUid: string): Promise<void> {
    const helper = agent.helper!;
    const { patchProduct } = installableClient(versionUid);
    const read = async (): Promise<DownloadEvent> => {
      const answer = await this.agents.through(agent, () => helper.call("GET", `/game/${versionUid}`));
      return { type: "checked", playable: readGamePlayable(answer, patchProduct) };
    };
    this.#apply(await read());
    if (this.#download?.phase !== "repairing") return;
    const update = await this.agents.through(agent, () => helper.call("POST", "/update", updateRequest(versionUid)));
    readUpdateStarted(update, versionUid);
    for (let poll = 0; poll < REPAIR_POLLS; poll++) {
      await this.deps.wait(PROGRESS_POLL_MS);
      this.#apply(await read());
      if (this.#download?.phase !== "repairing") return;
    }
    throw new EngineError("not_playable", "The downloaded client isn't playable. Open Battle.net and use Scan and Repair on it.");
  }

  /**
   * ADR 0022: the Agent answered something unexpected. Stop, clean up and
   * end in the handoff, which names Battle.net's shortcut (the download's
   * appId) for the player to install from, or to repair the client in
   * after "not_playable". Battle.net and its shortcut stay. After the WoW
   * folder went away while the Agent wrote (DownloadTarget `folderLost`),
   * it is "wow_folder_lost" whatever the Agent answered, which keeps the
   * files; the Agent's own error goes to the log.
   */
  async #handOff(agent: RunningAgent | null, error: EngineError): Promise<void> {
    if (this.#current!.target.folderLost) {
      log({ handoff: "wow_folder_lost", lost: error.code });
      error = wowFolderLost();
    }
    this.#apply({ type: "failed", error });
    await this.#stopAndRemove(agent);
    this.#cleaned();
  }

  /**
   * The cleanup of a download given up is done. Whatever it removed, the
   * Agent still holds the download (InterruptedClients), unless it was
   * complete.
   */
  #cleaned(): void {
    const { download, target } = this.#current!;
    const { appId, versionUid, error } = download;
    if (error?.code !== "not_playable" && !this.deps.cards?.of(appId)) {
      this.#interrupted.add({ appId, versionUid, wowFolder: target.wowFolder, filesystem: target.filesystem });
    }
    this.#apply({ type: "cleaned" });
  }

  /**
   * The one cleanup step (ClientDownload "stopping"), shared by the handoff
   * and #391's cancel: stop the Agent, then remove the partial client.
   * In that order, because the Agent refuses `/uninstall` while it has a
   * job (spike #366: error 2410) and would keep writing the files. The
   * files stay when the Agent can't be shown stopped (nothing may be left
   * in the prefix), or when the client folder was there before the download.
   * A "not_playable" handoff keeps them too (#388): the client is fully
   * downloaded, so Battle.net's Scan and Repair reuses the files rather
   * than downloading it all again. So does a "wow_folder_lost" one (#393,
   * E-33), so Battle.net can reuse what was downloaded. PartialClient holds the rule for
   * Battle.net's shared root files. Once the files are removed, the Agent
   * still holds the client, and its next start in this Battle.net has it
   * forget it (LeftClients, #436); kept files keep the Agent's record too.
   * Never throws: the download ends either
   * way. With no helper (a resume whose helper didn't start), everything in
   * the download's prefix is ended.
   */
  async #stopAndRemove(agent: RunningAgent | null): Promise<void> {
    const compatData = await this.#stopAgent(this.#download!.appId, agent, "cleanup");
    const code = this.#download!.error?.code;
    if (code === "not_playable" || code === "wow_folder_lost") {
      log({ cleanup: "kept", reason: code });
      return;
    }
    await this.#removeIfStopped(compatData);
  }

  /** The cleanup step for a cancel while paused: the pause stopped the Agent already, so it only checks that nothing runs there. */
  async #removeAfterPause(): Promise<void> {
    let compatData: string | null = null;
    try {
      compatData = await this.agents.compatData(this.#download!.appId);
    } catch (err) {
      log({ cleanup: "stop", code: errorCode(err) });
    }
    await this.#removeIfStopped(compatData);
  }

  /**
   * Remove the partial client once nothing runs in its prefix (`compatData`,
   * null when unknown); never one that was there before, nor, after its drive
   * may have been away, one that may be the player's by now (#keepsFiles).
   */
  async #removeIfStopped(compatData: string | null): Promise<void> {
    const { target } = this.#current!;
    const left = compatData === null ? null : await this.deps.runner.processes(compatData).catch(() => null);
    if (left === null || left.length > 0) {
      log({ cleanup: "kept", reason: "agent_running" });
      return;
    }
    if (target.existed) {
      log({ cleanup: "kept", reason: "client_existed" });
      return;
    }
    await this.#knowDrive();
    const { appId, versionUid } = this.#download!;
    const { filesystem, files, listed } = target;
    /** Where the folder is by now: a card's move may come while it is looked at. */
    const record = (): LeftClient => ({
      appId, versionUid, wowFolder: target.wowFolder, clientFolder: target.clientFolder, sharedExisted: [...target.sharedExisted], agent: "left",
      ...(filesystem === undefined ? {} : { filesystem }), ...(files ? { files } : {}), ...(listed ? { listed } : {}),
    });
    // Its card is out (#450), or another drive is in its place (#532): the files go once the folder is back.
    const later = async (reason: "wow_folder_missing" | "drive_not_confirmed") => {
      log({ cleanup: "later", reason });
      this.#leaveForLater(record());
      // With the folder out, only when it is sure which drive's client is meant: on internal storage, or by the card's id.
      if (await this.#onFilesystem(appId, target.wowFolder, filesystem)) await this.#forgetListed(record());
    };
    // Asked first: another card at the same path holds a client of its own there.
    if (!(await this.#folderThere(appId, target.wowFolder))) return later("wow_folder_missing");
    if (!(await this.#onFilesystem(appId, target.wowFolder, filesystem))) return later("drive_not_confirmed");
    try {
      const keep = this.#away || files ? await this.#keepsFiles(record(), () => this.#notUnfinished(record())) : null;
      // Pulled as the files were read.
      if (keep && !(await this.#folderThere(appId, target.wowFolder))) return await later("wow_folder_missing");
      if (keep) {
        log({ cleanup: "kept", reason: keep });
        return;
      }
      const { removed } = await removePartialClient(target.wowFolder, target.clientFolder, target.sharedExisted);
      // Pulled as the cleanup ran.
      if (removed.length === 0 && !(await this.#folderThere(appId, target.wowFolder))) return await later("wow_folder_missing");
      log({ cleanup: "removed", entries: removed });
      // The Agent still holds the client: its next start in this Battle.net has it forget it (LeftClients).
      this.#left.left(record());
      await this.#forgetListed(record());
    } catch (err) {
      if (err instanceof NotAFolder) {
        // Swapped for a link since the download's start checked it: everything under it is the link's target.
        log({ cleanup: "kept", reason: err.code });
        return;
      }
      log({ cleanup: "failed", code: (err as NodeJS.ErrnoException).code ?? "unknown" });
    }
  }

  /**
   * Leave `client`'s files for a cleanup once its WoW folder is there
   * (#removeLeftFiles). A drive can also read as out because it is slow,
   * busy with what the Agent just wrote. It wasn't away then, so what the
   * Agent left is read now, as behind a pause, and the cleanup waits for that.
   */
  #leaveForLater(client: LeftClient): void {
    this.#left.left(client, true);
    if (client.files || this.#away) {
      // The card may be back already, its mount seen before this record.
      void this.#removeLeftFiles();
      return;
    }
    const reading = this.#reading ?? clientFiles(client.wowFolder, client.clientFolder).catch(() => null);
    const name = clientKey(client);
    this.#leftReading.add(name);
    void reading.then((files) => {
      this.#leftReading.delete(name);
      if (files) this.#left.know(client, files);
      return this.#removeLeftFiles();
    });
  }

  /**
   * The cleaned-up client leaves the installation list, unless it was in
   * it before the download. Scans leave an unfinished client out, so this
   * is for one a scan of 1.7.1 or older added (#546). Never throws: one that
   * can't be taken off (recovery required) stays for the player to remove.
   */
  async #forgetListed({ appId, wowFolder, clientFolder, listed }: LeftClient): Promise<void> {
    if (listed) return;
    try {
      await this.deps.installations?.forget({ appId, folder: wowFolder, clientFolder });
    } catch (err) {
      log({ cleanup: "still_listed", client: clientFolder, code: errorCode(err) });
    }
  }

  /**
   * Remove the partial clients a cleanup couldn't reach (#450, LeftClients
   * `filesLeft`) whose WoW folder is back: once a drive mounts, a card
   * moves, the engine starts, and before an Agent start. One after another,
   * so two never remove the same files at once. Never throws.
   */
  #removeLeftFiles(): Promise<void> {
    this.#removingLeft = this.#removingLeft
      .then(() => this.#left.removeFiles((client) => this.#leftFiles(client), (client) => this.#forgetListed(client)))
      .catch(() => {});
    return this.#removingLeft;
  }

  /**
   * What to do now with the files of `client` a cleanup couldn't reach. They
   * wait while another drive is at the WoW folder's path (#onFilesystem). As
   * the cleanup, they go only when nothing runs in the client's prefix, and
   * never while a download goes into the same WoW folder; only while that
   * Battle.net's `product.db` lists the client as unfinished; and only while
   * something says that no other machine carried it on (#531, #keepsFiles).
   * Both are read once nothing runs there, so nothing finishes the client
   * after the read, and the rest is asked again after them: Battle.net may
   * have started, or the card may have gone, which reads as no product.db
   * and as changed files.
   */
  async #leftFiles(client: LeftClient): Promise<LeftFiles> {
    // Before any wait: once the read ends, only a record read after it has the files.
    if (this.#leftReading.has(clientKey(client))) return "wait";
    const compatData = await this.agents.compatData(client.appId).catch(() => null);
    const held = async (): Promise<LeftFiles | null> => {
      if (!(await this.#folderThere(client.appId, client.wowFolder))) return "out";
      if (!(await this.#onFilesystem(client.appId, client.wowFolder, client.filesystem))) return "out";
      const current = this.#current;
      if (current && downloadRunning(current.download) && current.target.wowFolder === client.wowFolder) return "wait";
      const running = compatData === null ? null : await this.deps.runner.processes(compatData).catch(() => null);
      if (running === null) return "wait";
      return running.length === 0 ? null : { keep: "agent_running" };
    };
    const before = await held();
    if (before) return before;
    const listed = await this.#notUnfinished(client);
    const keep = listed ?? (await this.#keepsFiles(client, async () => null).catch(() => undefined));
    const after = await held();
    if (after) return after;
    // Files that couldn't be read say nothing yet.
    if (keep === undefined) return "wait";
    return keep ? { keep } : "remove";
  }

  /** Why the `product.db` of `client`'s Battle.net doesn't say that the client is unfinished; null when it does (clientListed). */
  async #notUnfinished(client: LeftClient): Promise<KeepFiles | null> {
    const compatData = await this.agents.compatData(client.appId).catch(() => null);
    if (compatData === null) return "product_db_unreadable";
    const listed = await clientListed(join(compatData, "pfx"), client.versionUid, client.wowFolder, client.clientFolder);
    switch (listed) {
      case "unfinished":
        return null;
      case "installed":
        return "client_installed";
      case "not_listed":
        return "client_not_listed";
      case "unreadable":
        return "product_db_unreadable";
    }
  }

  /**
   * Why the files of `client`, whose drive may have been away since the Agent
   * wrote there, may be the player's by now; null when something says they
   * are still the partial client WoWDeck's Agent left (#531):
   * - its files read as they did then (ClientFiles);
   * - it is on internal storage, which no other machine writes to;
   * - a card's own Battle.net went everywhere the card did, so its
   *   `product.db` speaks for the client (`notUnfinished`).
   * The player's settings or addons in it keep it whatever the rest says.
   * Throws when the files can't be read.
   */
  async #keepsFiles(client: LeftClient, notUnfinished: () => Promise<KeepFiles | null>): Promise<KeepFiles | null> {
    if (await hasPlayerData(join(client.wowFolder, client.clientFolder))) return "player_data";
    if (client.files) {
      return sameClientFiles(client.files, await clientFiles(client.wowFolder, client.clientFolder)) ? null : "files_changed";
    }
    if (this.deps.cards?.of(client.appId)) return notUnfinished();
    return (client.filesystem ?? INTERNAL) === INTERNAL ? null : "files_unknown";
  }

  /** Throw the refusal the download publishes for `action` (ClientDownload downloadActions), unless it is accepted now. */
  #refuseUnless(action: DownloadAction): void {
    const download = this.#download;
    const state = download ? downloadActions(download, this.#wowFolder)[action] : null;
    if (state?.accepted) return;
    const reason = state?.reason ?? { code: "no_download", message: "No WoW client download is running" };
    throw new EngineError(reason.code, reason.message);
  }

  /** A check that turns true once a pause or a cancel bumps the generation after this call. */
  #superseded(): () => boolean {
    const generation = this.#generation;
    return () => generation !== this.#generation;
  }

  #apply(event: DownloadEvent): void {
    const download = this.#download!;
    const next = nextDownload(download, event);
    if (next.phase !== download.phase) log({ download: next.phase, client: next.versionUid, code: next.error?.code });
    this.#publish(next);
  }

  /**
   * The one place the download state changes: every view hears of it, and
   * a new phase, a pause that changed hands, a size the Agent now gives,
   * or progress SAVE_EVERY_PERCENT points up or down from the saved record
   * is saved for an engine restart. A
   * new download comes with its `target`; a change to the current one
   * keeps the current target.
   */
  #publish(download: DownloadState, target: DownloadTarget = this.#current!.target): void {
    const before = this.#download;
    this.#current = { download, target };
    if (
      before?.phase !== download.phase ||
      before?.pausedBy !== download.pausedBy ||
      before?.bytes?.total !== download.bytes?.total ||
      Math.abs(download.percent - this.#savedPercent) >= SAVE_EVERY_PERCENT
    ) {
      this.#save();
    }
    this.deps.download(this.#shown());
  }

  /** Save the current download for an engine restart. */
  #save(): void {
    const { download, target } = this.#current!;
    this.deps.saved.save(savedDownload(download, target));
    this.#savedPercent = download.percent;
  }
}
