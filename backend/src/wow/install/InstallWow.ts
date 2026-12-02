/**
 * Install WoW, engine side (GLOSSARY: Install WoW). It answers every
 * `install.*` method; each step starts its processes only through the
 * prefix runner (ADR 0020).
 */

import { lstat, mkdir, rm, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import {
  AGENT_HANDOFF_CODES,
  type AgentStatus,
  type GameplayReport,
  type ExistingBattleNet,
  type InstallableClient,
  type InstallDownload,
  type InstallForm,
  type InstallProgress,
  type InstallSetupCompletion,
  type InstallSetupJob,
  type InstallStep,
  type PlayOwner,
  type SavedShortcut,
} from "../../api/contracts";
import { EngineError } from "../../bridge/jsonl";
import { installableWowClients } from "../clients";
import { AgentHelper } from "./AgentHelper";
import {
  type DownloadEvent,
  downloadCancellable,
  downloadPausable,
  downloadProgressing,
  downloadRecoverable,
  downloadRunning,
  gameplayHolds,
  nextDownload,
  readAgentProgress,
  readGamePlayable,
  readUpdateStarted,
  restoreDownload,
  type SavedDownload,
  savedDownload,
  startDownload,
  updateRequest,
} from "./ClientDownload";
import { finalizeInstall, readInstallForm } from "./InstallForm";
import { assertWowFolder, existingSharedEntries, NotAFolder, removePartialClient } from "./PartialClient";
import { PatchServiceUnreachable, type PatchStatus } from "./PatchVersions";
import type { PrefixRunner, RunOutcome } from "./PrefixRunner";

export interface InstallWowDeps {
  runner: PrefixRunner;
  /** Steam's `steamapps/compatdata` folder, where Steam looks for a shortcut's prefix; null when no Steam is found. */
  compatRoot: () => Promise<string | null>;
  /** The prefixes Install WoW made (ADR 0020: the engine runs Blizzard's programs only in those or the player's chosen one). */
  prefixes: { add(appId: number): void; has(appId: number): boolean };
  progress: (event: InstallProgress) => void;
  /** A Battle.net setup ended (`install.setupCompleted`). */
  completed: (event: InstallSetupCompletion) => void;
  /** WoWDeck's client download changed (`install.download`). */
  download: (event: InstallDownload) => void;
  /**
   * Find WoW's detection, run for a client downloaded into `folder`
   * (its own folder `clientFolder` there) through shortcut `appId`
   * (InstallationService.register, then `installations.changed`). Answers
   * the installation's id, or null when detection found none.
   */
  register: (download: { appId: number; folder: string; clientFolder: string }) => Promise<string | null>;
  /** The shortcut read-back (ShortcutReadBack). */
  shortcuts: { find(appId: number): Promise<SavedShortcut | null> };
  /** Every Steam user's shortcuts, as Find WoW reads them (InstallationDetector.steamShortcuts). */
  steamShortcuts: () => Promise<{ appId: number; name?: string }[]>;
  /** Save Blizzard's installer at this path (BattleNetInstaller); throws an EngineError. */
  fetchInstaller: (destination: string) => Promise<void>;
  wait: (ms: number) => Promise<void>;
  playOwner: PlayOwner;
  /** A patch product live or retired on Blizzard's patch service (PatchVersions.patchStatus). */
  patchStatus: (patchProduct: string) => Promise<PatchStatus>;
  /**
   * The client download saved in the engine's state file (StateStore
   * `installWowDownload`), so an engine restart carries it on: `save` on
   * every phase change (null once it ended), `load` once at start.
   */
  saved: { load(): SavedDownload | null; save(saved: SavedDownload | null): void };
}

/** A Steam shortcut's appid: a positive 32-bit integer. */
function isShortcutAppId(appId: unknown): appId is number {
  return Number.isInteger(appId) && (appId as number) > 0 && (appId as number) < 2 ** 32;
}

/** Blizzard's locale form: `enUS`, `deDE`, `zhTW`. */
const LOCALE = /^[a-z]{2}[A-Z]{2}$/;

/** Battle.net's own folder inside a prefix, as setup's `--installpath` names it. */
const BATTLE_NET_WINDOWS = "C:\\Program Files (x86)\\Battle.net";
const BATTLE_NET_DIR = ["pfx", "drive_c", "Program Files (x86)", "Battle.net"];
const LAUNCHER = "Battle.net Launcher.exe";
/** The Agent helper's command line names its script (AgentHelper): one an earlier engine left running in a prefix. */
const LEFT_HELPER = /\bagent-helper\.js\b/i;
/** Setup's last act starts this (spike #366); its command line is how the engine sees setup finish. */
const RUNNING_BATTLE_NET = /\\Battle\.net\\Battle\.net\.exe\b/i;
/** Where the installer waits beside the prefix while it runs; removed after. */
const INSTALLER_DIR = "wowdeck-setup";

/**
 * DEVICE (spike #366, kaptan): setup took about 78 s on a fast line. It
 * downloads Battle.net itself (about 780 MB), so a slow line gets up to
 * 30 minutes, checked every 2 s.
 */
const SETUP_POLL_MS = 2000;
const SETUP_POLLS = 900;
/**
 * How long a stopped setup run gets to return: 20 × 0.5 s. Spike #366:
 * it returned as soon as Battle.net was killed.
 */
const STOP_POLL_MS = 500;
const STOP_POLLS = 20;

/**
 * How often a running download's progress is read. The spike polled every
 * 10 s; 2 s keeps a progress bar moving. The helper keeps the Agent alive
 * on its own, so this is only for the view.
 */
const PROGRESS_POLL_MS = 2000;

/**
 * How many times the playable check re-reads `GET /game/<uid>` after
 * `POST /update`, PROGRESS_POLL_MS apart: 5 minutes. DEVICE (spike #366,
 * kaptan): the one flipped client was playable again in under 40 s (a
 * 23 MB update).
 */
const REPAIR_POLLS = 150;

/**
 * How many recoveries in a row (ClientDownload "lost") the engine tries
 * before it ends the download in the handoff with "agent_lost". In a row:
 * a progress answer read between two of them starts the count over. One
 * kill, Steam restart or suspend needs one recovery. A second covers a
 * recovery that the same event's aftermath ends (Steam still ending what
 * runs in the prefix as it restarts). A third lost with no progress read
 * between means this prefix can't keep an Agent running, so more would
 * only loop. Each try is bounded by the helper's start (about 100 s) and
 * one `POST /update`, so the handoff comes within about 5 minutes.
 */
const RECOVERIES = 3;
/** How long a recovery waits before it starts the Agent again, so a Steam restart or a wake from suspend settles first. */
const RECOVERY_WAIT_MS = 5000;

/**
 * How long a download restored at engine start waits for the frontend's
 * first gameplay report (install.gameplay) before it starts the Agent
 * anyway. The frontend reports at plugin load and every 30 s after, so a
 * running frontend is heard well within this; a missing one doesn't hold
 * the download forever.
 */
const FIRST_REPORT_WAIT_MS = 60_000;

/** Structured and path-free (AGENTS.md rule 8). */
function log(fields: Record<string, unknown>): void {
  console.error(JSON.stringify({ component: "install", ...fields }));
}

function isHandoffCode(error: EngineError): boolean {
  return (AGENT_HANDOFF_CODES as readonly string[]).includes(error.code);
}

function asEngineError(err: unknown): EngineError {
  return err instanceof EngineError ? err : new EngineError("agent_unexpected", "The Agent answered with something unexpected");
}

/** A step's failure: the step it failed in and why. */
class StepFailure extends Error {
  constructor(
    readonly step: InstallStep,
    readonly cause: EngineError,
  ) {
    super(cause.message);
  }
}

/**
 * The Agent helper and what this Agent run holds: the clients whose form it
 * handed out, by version UID, with the folder each was read for. A form is
 * finalized once, so a download takes its form out.
 */
interface RunningAgent {
  appId: number;
  helper: AgentHelper | null;
  forms: Map<string, string>;
}

/**
 * Where the download puts its client, for the cleanup step: the WoW folder,
 * the client's folder in it (`_classic_era_`), and whether that client
 * folder was there before the download started, so it isn't WoWDeck's to
 * remove, and which of Battle.net's shared root entries were (PartialClient
 * keeps those).
 */
interface DownloadTarget {
  wowFolder: string;
  clientFolder: string;
  existed: boolean;
  sharedExisted: readonly string[];
}

/** An absolute host path with no control characters. */
function isFolder(folder: unknown): folder is string {
  return typeof folder === "string" && isAbsolute(folder) && !/\p{Cc}/u.test(folder);
}

export class InstallWow {
  /** A step is running: Install WoW makes one prefix at a time. */
  #busy = false;
  #job: InstallSetupJob | null = null;
  /** The one Agent helper: starting (helper null) or running. */
  #agent: RunningAgent | null = null;
  /** An install.download between its checks and its first state: no second start may pass meanwhile. */
  #claimed = false;
  /** WoWDeck's one client download: running, or the last one to end (ClientDownload). */
  #download: InstallDownload | null = null;
  /** Where #download puts its client. */
  #target: DownloadTarget | null = null;
  /** Bumped by a pause: a #follow started before it reads no more and drops what it was reading. */
  #follows = 0;
  /** A pause stopping the Agent; a resume and a cancel wait for it. */
  #pausing: Promise<void> | null = null;
  /** A resume or a recovery starting the Agent and asking it to carry on; a cancel waits for it, then stops what it started. */
  #resuming: Promise<unknown> | null = null;
  /** Recoveries in a row since the Agent last answered a progress read (RECOVERIES). */
  #recoveries = 0;
  /** The frontend's last report of Steam's "Allow downloads during gameplay" (install.gameplay); nothing known before the first. */
  #gameplay: GameplayReport = { gameRunning: null, downloadsAllowed: null };
  /** The player resumed while gameplay held the download: it downloads through this game, until no game runs. */
  #downloadsThroughGame = false;
  /** Whether the frontend reported gameplay since the engine started, and who waits for its first report. */
  #reported = false;
  #reportWaiters: (() => void)[] = [];

  constructor(private deps: InstallWowDeps) {}

  /** install.available (contracts.ts): not on DroidDeck, whose store sets up Battle.net. */
  available(): { available: boolean } {
    return { available: this.deps.playOwner !== "droiddeck" };
  }

  /**
   * install.battleNets (contracts.ts): the shortcuts whose prefix holds
   * Battle.net's folder, once each (two Steam folders can be one, linked).
   */
  async battleNets(): Promise<{ battleNets: ExistingBattleNet[] }> {
    if (this.deps.playOwner === "droiddeck") {
      throw new EngineError("not_on_droiddeck", "DroidDeck sets up Battle.net itself");
    }
    const compatRoot = await this.deps.compatRoot();
    if (!compatRoot) return { battleNets: [] };
    const found = new Map<number, ExistingBattleNet>();
    for (const shortcut of await this.deps.steamShortcuts()) {
      if (found.has(shortcut.appId)) continue;
      const folder = join(compatRoot, String(shortcut.appId), ...BATTLE_NET_DIR);
      if (await stat(folder).then((s) => s.isDirectory(), () => false)) {
        found.set(shortcut.appId, { appId: shortcut.appId, name: shortcut.name ?? "" });
      }
    }
    return { battleNets: [...found.values()] };
  }

  /**
   * install.clients (contracts.ts): the installable clients whose patch
   * product is live, all checked at once. One unreachable check fails the
   * whole list, so a retired client is never offered unchecked.
   */
  async clients(): Promise<{ clients: InstallableClient[] }> {
    if (this.deps.playOwner === "droiddeck") {
      throw new EngineError("not_on_droiddeck", "DroidDeck sets up its WoW clients itself");
    }
    const candidates = installableWowClients();
    let statuses: PatchStatus[];
    try {
      statuses = await Promise.all(candidates.map((client) => this.deps.patchStatus(client.patchProduct)));
    } catch (err) {
      if (!(err instanceof PatchServiceUnreachable)) throw err;
      log({ check: "clients", product: err.product, outcome: "versions_unreachable" });
      throw new EngineError("versions_unreachable", "Couldn't reach Blizzard to check which WoW versions can be installed");
    }
    const live = candidates.filter((_, i) => statuses[i] === "live");
    const retired = candidates.filter((_, i) => statuses[i] === "retired").map((client) => client.patchProduct);
    if (retired.length > 0) log({ check: "clients", retired });
    return {
      clients: live.map((client) => ({
        versionUid: client.versionUid,
        patchProduct: client.patchProduct,
        folder: client.folder,
        name: client.shortName,
      })),
    };
  }

  /** install.createPrefix (contracts.ts). Throws an EngineError naming the failure. */
  async createPrefix(appId: number): Promise<{ appId: number }> {
    this.#refuseToStart(appId);
    this.#busy = true;
    try {
      return await this.#createPrefix(appId);
    } finally {
      this.#busy = false;
    }
  }

  /** install.launcher (contracts.ts). */
  async launcher(appId: number): Promise<{ exe: string; startDir: string }> {
    if (!isShortcutAppId(appId)) throw new EngineError("invalid_request", "Not a Steam shortcut appid");
    const startDir = join(await this.#compatData(appId), ...BATTLE_NET_DIR);
    return { exe: join(startDir, LAUNCHER), startDir };
  }

  /** install.setupJob (contracts.ts). */
  setupJob(): InstallSetupJob | null {
    return this.#job && { ...this.#job };
  }

  /**
   * install.setupBattleNet (contracts.ts): checks what it can at once,
   * then runs the setup as a job and answers without waiting for it.
   */
  async setupBattleNet(appId: number, lang = "enUS"): Promise<{ appId: number }> {
    this.#refuseToStart(appId);
    if (typeof lang !== "string" || !LOCALE.test(lang)) throw new EngineError("invalid_request", "Not a Blizzard locale");
    this.#busy = true;
    let compatData: string;
    try {
      compatData = await this.#freshCompatData(appId);
    } catch (err) {
      this.#busy = false;
      throw err;
    }
    this.#job = { appId, step: "shortcut", lang };
    void this.#setup(appId, compatData, lang).then((completion) => {
      // Free first, so a view told of the end finds no job running.
      this.#job = null;
      this.#busy = false;
      this.deps.completed(completion);
    });
    return { appId };
  }

  /** install.agentStart (contracts.ts). */
  async agentStart(appId: number): Promise<{ appId: number }> {
    if (!isShortcutAppId(appId)) throw new EngineError("invalid_request", "Not a Steam shortcut appid");
    if (this.deps.playOwner === "droiddeck") {
      throw new EngineError("not_on_droiddeck", "DroidDeck runs Battle.net's Agent itself");
    }
    // ADR 0020: Blizzard's programs run only in a prefix Install WoW made.
    if (!this.deps.prefixes.has(appId)) throw new EngineError("unknown_prefix", "Install WoW didn't make this prefix");
    if (this.#agent) throw new EngineError("busy", "The Agent helper already runs");
    if (this.#busy) throw new EngineError("busy", "A Battle.net setup is running");
    const agent: RunningAgent = { appId, helper: null, forms: new Map() };
    this.#agent = agent;
    try {
      agent.helper = await AgentHelper.start(this.deps, await this.#compatData(appId));
    } catch (err) {
      this.#agent = null;
      throw err;
    }
    return { appId };
  }

  /** install.agentStatus (contracts.ts). */
  async agentStatus(): Promise<{ agent: AgentStatus | null }> {
    const agent = this.#agent;
    if (!agent?.helper) return { agent: null };
    const helper = agent.helper;
    return { agent: await this.#throughAgent(agent, () => helper.status(agent.appId)) };
  }

  /** install.form (contracts.ts): one read per call, never retried (ADR 0022); the caller re-reads while `estimating`. */
  async form(versionUid: string, folder: string): Promise<{ form: InstallForm }> {
    if (this.deps.playOwner === "droiddeck") {
      throw new EngineError("not_on_droiddeck", "DroidDeck sets up its WoW clients itself");
    }
    if (!isFolder(folder)) throw new EngineError("invalid_request", "Not an absolute folder");
    const client = installableWowClients().find((candidate) => candidate.versionUid === versionUid);
    if (!client) throw new EngineError("not_installable", "Not a WoW client Install WoW can download");
    const agent = this.#agent;
    if (!agent?.helper) throw new EngineError("agent_not_running", "The Agent helper isn't running");
    const helper = agent.helper;
    const form = await this.#throughAgent(agent, () => readInstallForm((...args) => helper.call(...args), client, folder));
    agent.forms.set(versionUid, folder);
    log({ form: versionUid, needsUpTo: form.needsUpTo, estimating: form.estimating });
    return { form };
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
   * A WoW folder or a Battle.net gone by now ends it in the handoff through
   * the one cleanup step (#stopAndRemove), so it removes no more than a
   * handoff ever does.
   */
  async restore(): Promise<void> {
    const saved = this.deps.saved.load();
    if (!saved) return;
    const client = installableWowClients().find((candidate) => candidate.versionUid === saved.versionUid);
    const gone = saved.phase === "registering" || saved.phase === "stopping" ? null : await this.#gone(saved);
    const download = client ? restoreDownload(saved, gone) : null;
    if (!download) {
      this.deps.saved.save(null);
      log({ restore: "cleared", phase: saved.phase });
      return;
    }
    this.#target = { wowFolder: saved.folder, clientFolder: client!.folder, existed: saved.existed, sharedExisted: saved.sharedExisted };
    this.#recoveries = 0;
    this.#publish(download);
    log({ restore: download.phase, client: download.versionUid, code: download.error?.code });
    void this.#carryOn(download);
  }

  /** Why a saved download can't go on: its WoW folder or Battle.net is gone; null when both are there. */
  async #gone(saved: SavedDownload): Promise<EngineError | null> {
    const isDir = (path: string) => stat(path).then((s) => s.isDirectory(), () => false);
    const compatRoot = await this.deps.compatRoot();
    if (!compatRoot || !(await isDir(join(compatRoot, String(saved.appId), ...BATTLE_NET_DIR)))) {
      return new EngineError("battle_net_gone", "Battle.net, which the download ran in, is gone");
    }
    if (!(await isDir(saved.folder))) return new EngineError("wow_folder_gone", "The WoW folder the download went into is gone");
    return null;
  }

  /** The restored download's own next step. Never throws. */
  async #carryOn(download: InstallDownload): Promise<void> {
    const { appId, versionUid } = download;
    switch (download.phase) {
      case "resuming": {
        // Steam's gameplay rule is known only once the frontend reports it: a game may run now.
        const follow = this.#follows;
        await this.#firstReport();
        // A cancel meanwhile owns the download.
        if (follow !== this.#follows) return;
        if (gameplayHolds(this.#gameplay) && !this.#downloadsThroughGame) {
          this.#apply({ type: "paused", by: "gameplay" });
          log({ gameplay: "paused", client: versionUid });
          await this.#stopLeftHelper(appId);
          return;
        }
        await this.#recover(null, null, versionUid, new EngineError("engine_restarted", "The engine started again"));
        return;
      }
      case "stopping":
        await this.#stopAndRemove(null, null);
        this.#apply({ type: "cleaned" });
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
      const compatData = await this.#compatData(appId);
      const running = await this.deps.runner.processes(compatData);
      if (!running.some((command) => LEFT_HELPER.test(command))) return;
      await this.deps.runner.stop(compatData);
      log({ restore: "stopped_left_helper" });
    } catch (err) {
      log({ restore: "stop", code: err instanceof EngineError ? err.code : "unknown" });
    }
  }

  /** install.downloadState (contracts.ts). */
  downloadState(): { download: InstallDownload | null } {
    return { download: this.#download && { ...this.#download } };
  }

  /**
   * install.download (contracts.ts): finalize the client's form, then
   * follow the download in the background until it ends.
   */
  async download(versionUid: string, folder: string, language = "enUS"): Promise<{ download: InstallDownload }> {
    if (this.deps.playOwner === "droiddeck") {
      throw new EngineError("not_on_droiddeck", "DroidDeck sets up its WoW clients itself");
    }
    if (!isFolder(folder)) throw new EngineError("invalid_request", "Not an absolute folder");
    if (typeof language !== "string" || !LOCALE.test(language)) throw new EngineError("invalid_request", "Not a Blizzard locale");
    const client = installableWowClients().find((candidate) => candidate.versionUid === versionUid);
    if (!client) throw new EngineError("not_installable", "Not a WoW client Install WoW can download");
    if (this.#claimed || downloadRunning(this.#download)) {
      throw new EngineError("download_running", "WoWDeck is already downloading a WoW client");
    }
    const agent = this.#agent;
    if (!agent?.helper) throw new EngineError("agent_not_running", "The Agent helper isn't running");
    if (agent.forms.get(versionUid) !== folder) {
      throw new EngineError("form_not_read", "Read this client's install form for this folder first");
    }
    const helper = agent.helper;
    // Before the first await: the JSONL server runs requests at once, so a second start must find the slot taken.
    this.#claimed = true;
    try {
      this.#target = await this.#targetFor(folder, client.folder);
    } finally {
      this.#claimed = false;
    }
    agent.forms.delete(versionUid);
    this.#recoveries = 0;
    this.#publish(startDownload({ appId: agent.appId, versionUid, folder }));
    try {
      await this.#throughAgent(agent, () => finalizeInstall((...args) => helper.call(...args), client, folder, language));
    } catch (err) {
      await this.#handOff(agent, helper, asEngineError(err));
      throw err;
    }
    this.#apply({ type: "accepted" });
    void this.#follow(agent, helper, versionUid, `/install/${versionUid}`);
    return { download: { ...this.#download! } };
  }

  /** Where a download into `wowFolder` puts its client, and what was there before it. Throws "not_a_folder" for a link or a file. */
  async #targetFor(wowFolder: string, clientFolder: string): Promise<DownloadTarget> {
    // The cleanup refuses a WoW folder that is a link (PartialClient), so a download never starts in one.
    await assertWowFolder(wowFolder).catch((err) => {
      throw err instanceof NotAFolder ? new EngineError(err.code, err.message) : err;
    });
    const existed = await lstat(join(wowFolder, clientFolder)).then(
      () => true,
      () => false,
    );
    return { wowFolder, clientFolder, existed, sharedExisted: await existingSharedEntries(wowFolder) };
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
    if (!downloadRunning(download)) throw new EngineError("no_download", "No WoW client download is running");
    if (download!.phase === "paused" && download!.pausedBy === "gameplay") {
      // The Agent is stopped already (or being stopped): the pause only becomes the player's.
      this.#apply({ type: "paused", by: "player" });
      await this.#pausing;
      log({ pause: "paused", client: download!.versionUid, was: "gameplay" });
      return { download: { ...this.#download! } };
    }
    if (!downloadPausable(download)) {
      throw new EngineError("not_pausable", `The download can't be paused while it is ${download!.phase}`);
    }
    await this.#pause("player");
    log({ pause: "paused", client: download!.versionUid });
    return { download: { ...this.#download! } };
  }

  /** Pause a pausable download for the player or for gameplay: stop the Agent, keep the files. Never throws. */
  async #pause(by: "player" | "gameplay"): Promise<void> {
    const { appId } = this.#download!;
    // First, so the progress read under way can't hand off when the Agent goes.
    this.#follows++;
    this.#apply({ type: "paused", by });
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
   * install.resume would. A player's pause stays. Answers at once; the
   * pause or the resume goes on behind it, and #follow pauses a download
   * that only reaches "preparing" or "downloading" later.
   */
  gameplay(report: GameplayReport): { download: InstallDownload | null } {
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
      void this.#pause("gameplay");
    } else if (!gameplayHolds(this.#gameplay) && download?.phase === "paused" && download.pausedBy === "gameplay") {
      void this.#resumeForGameplay();
    }
    return this.downloadState();
  }

  /** Steam's rule holds the download now, and the player didn't choose to download through this game. */
  #gameplayPauses(): boolean {
    return gameplayHolds(this.#gameplay) && !this.#downloadsThroughGame && downloadPausable(this.#download);
  }

  /** No game holds a download paused for gameplay any more: resume it as install.resume does. Never throws. */
  async #resumeForGameplay(): Promise<void> {
    const { appId, versionUid } = this.#download!;
    try {
      await this.#startResume(appId, versionUid, "gameplay");
      log({ gameplay: "resumed", client: versionUid });
    } catch (err) {
      log({ gameplay: "resume_failed", client: versionUid, code: asEngineError(err).code });
    }
  }

  /** Stop the Agent for a pause, keeping the files. Never throws: the download is paused either way. */
  async #stopForPause(appId: number): Promise<void> {
    const agent = this.#agent;
    this.#agent = null;
    try {
      if (agent?.helper) await agent.helper.stop();
      else await this.deps.runner.stop(await this.#compatData(appId));
    } catch (err) {
      // DEVICE: runner.stop ends everything in the prefix; a later resume finds it busy if anything stayed.
      log({ pause: "stop", code: err instanceof EngineError ? err.code : "unknown" });
    }
  }

  /**
   * install.resume (contracts.ts): start the Agent helper again (or use
   * the one the player started in the download's prefix), ask Blizzard's
   * update to carry the client on (`POST /update`, spike #366), then follow
   * `GET /update/<uid>` as the download was followed. A helper that can't
   * start for a reason of WoWDeck's side leaves it paused; anything the
   * Agent answers unexpectedly ends it in the handoff (ADR 0022).
   */
  async resume(): Promise<{ download: InstallDownload }> {
    const download = this.#download;
    if (!downloadRunning(download)) throw new EngineError("no_download", "No WoW client download is running");
    if (download!.phase !== "paused") throw new EngineError("not_paused", `The download isn't paused: it is ${download!.phase}`);
    const { appId, versionUid } = download!;
    // The player chose to download now: a game running now doesn't pause it again until no game runs.
    if (gameplayHolds(this.#gameplay)) this.#downloadsThroughGame = true;
    await this.#startResume(appId, versionUid, "player");
    return { download: { ...this.#download! } };
  }

  /** Resume the paused download for `by`; a helper start that fails for a reason of WoWDeck's side leaves it paused for `by` again. */
  async #startResume(appId: number, versionUid: string, by: "player" | "gameplay"): Promise<void> {
    const running = this.#agent;
    if (running && (running.appId !== appId || !running.helper)) throw new EngineError("busy", "The Agent helper runs for another Battle.net");
    this.#apply({ type: "resumed" });
    this.#recoveries = 0;
    const resuming = this.#resume(appId, versionUid, by);
    this.#resuming = resuming;
    try {
      await resuming;
    } finally {
      if (this.#resuming === resuming) this.#resuming = null;
    }
  }

  /**
   * The resume's Agent work: start the helper, `POST /update`, then follow.
   * A cancel that comes meanwhile (#follows bumped) owns the cleanup: the
   * resume then neither hands off nor waits paused again, and answers
   * "cancelled".
   */
  async #resume(appId: number, versionUid: string, by: "player" | "gameplay"): Promise<void> {
    const follow = this.#follows;
    const cancelled = () => follow !== this.#follows;
    const cancelledError = () => new EngineError("cancelled", "The download was cancelled");
    await this.#pausing;
    let agent: RunningAgent;
    try {
      agent = await this.#startAgentFor(appId);
    } catch (err) {
      if (cancelled()) throw cancelledError();
      const error = asEngineError(err);
      if (isHandoffCode(error)) {
        await this.#handOff(null, null, error);
      } else {
        this.#apply({ type: "paused", by });
        log({ resume: "failed", code: error.code });
      }
      throw err;
    }
    if (cancelled()) throw cancelledError();
    const helper = agent.helper!;
    try {
      await this.#askUpdate(agent, versionUid);
    } catch (err) {
      if (cancelled()) throw cancelledError();
      await this.#handOff(agent, helper, asEngineError(err));
      throw err;
    }
    if (cancelled()) throw cancelledError();
    log({ resume: "resumed", client: versionUid });
    void this.#follow(agent, helper, versionUid, `/update/${versionUid}`);
  }

  /** The download's Agent helper: a fresh one, or the one running in its prefix. Another prefix's is "busy". */
  async #startAgentFor(appId: number): Promise<RunningAgent> {
    const running = this.#agent;
    if (running) {
      if (running.appId === appId && running.helper) return running;
      throw new EngineError("busy", "The Agent helper runs for another Battle.net");
    }
    const agent: RunningAgent = { appId, helper: null, forms: new Map() };
    this.#agent = agent;
    try {
      agent.helper = await AgentHelper.start(this.deps, await this.#compatData(appId));
    } catch (err) {
      if (this.#agent === agent) this.#agent = null;
      throw err;
    }
    return agent;
  }

  /** Ask Blizzard's update to carry the client on (`POST /update`, spike #366); never the install call again. */
  async #askUpdate(agent: RunningAgent, versionUid: string): Promise<void> {
    const helper = agent.helper!;
    const update = await this.#throughAgent(agent, () => helper.call("POST", "/update", updateRequest(versionUid)));
    readUpdateStarted(update, versionUid);
  }

  /**
   * Recovery (ClientDownload "lost", #392): the Agent helper or the Agent
   * was lost while it downloads. Stop what is left of it (the files stay),
   * wait RECOVERY_WAIT_MS, start the helper again and send `POST /update`,
   * as install.resume does, then follow `/update/<uid>`. Another loss on
   * the way tries again, up to RECOVERIES in a row, then hands off with
   * "agent_lost". Any other Agent answer hands off; a helper that can't
   * start for a reason of WoWDeck's side leaves it paused. A cancel that
   * comes meanwhile (#follows bumped) owns the cleanup. Never throws.
   */
  async #recover(agent: RunningAgent | null, helper: AgentHelper | null, versionUid: string, lost: EngineError): Promise<void> {
    const recovering = this.#recovering(agent, helper, versionUid, lost).catch((err) => {
      log({ recover: "failed", code: asEngineError(err).code });
    });
    this.#resuming = recovering;
    await recovering;
    if (this.#resuming === recovering) this.#resuming = null;
  }

  async #recovering(agent: RunningAgent | null, helper: AgentHelper | null, versionUid: string, lost: EngineError): Promise<void> {
    const follow = this.#follows;
    const cancelled = () => follow !== this.#follows;
    const { appId } = this.#download!;
    this.#apply({ type: "lost" });
    let error = lost;
    let current: RunningAgent | null = agent;
    let currentHelper: AgentHelper | null = helper;
    for (;;) {
      if (++this.#recoveries > RECOVERIES) {
        log({ recover: "gave_up", client: versionUid, code: error.code });
        await this.#handOff(current, currentHelper, new EngineError("agent_lost", "The Agent kept stopping during the download"));
        return;
      }
      log({ recover: "lost", client: versionUid, code: error.code, attempt: this.#recoveries });
      await this.#stopLost(appId, current, currentHelper);
      if (cancelled()) return;
      await this.deps.wait(RECOVERY_WAIT_MS);
      if (cancelled()) return;
      let started: RunningAgent;
      try {
        started = await this.#startAgentFor(appId);
      } catch (err) {
        if (cancelled()) return;
        const failure = asEngineError(err);
        if (downloadRecoverable(this.#download, failure)) {
          [error, current, currentHelper] = [failure, null, null];
          continue;
        }
        if (isHandoffCode(failure)) {
          await this.#handOff(null, null, failure);
        } else {
          this.#apply({ type: "paused", by: "agent", error: failure });
          log({ recover: "paused", client: versionUid, code: failure.code });
        }
        return;
      }
      if (cancelled()) return;
      try {
        await this.#askUpdate(started, versionUid);
      } catch (err) {
        if (cancelled()) return;
        const failure = asEngineError(err);
        if (downloadRecoverable(this.#download, failure)) {
          [error, current, currentHelper] = [failure, started, started.helper];
          continue;
        }
        await this.#handOff(started, started.helper, failure);
        return;
      }
      if (cancelled()) return;
      log({ recover: "resumed", client: versionUid, attempt: this.#recoveries });
      void this.#follow(started, started.helper!, versionUid, `/update/${versionUid}`);
      return;
    }
  }

  /** Stop what is left of a lost Agent, keeping the files: its helper, or everything in the download's prefix. Never throws. */
  async #stopLost(appId: number, agent: RunningAgent | null, helper: AgentHelper | null): Promise<void> {
    try {
      if (helper) await helper.stop();
      else await this.deps.runner.stop(await this.#compatData(appId));
    } catch (err) {
      // A start then finds the prefix busy, which leaves the download paused.
      log({ recover: "stop", code: err instanceof EngineError ? err.code : "unknown" });
    } finally {
      if (agent && this.#agent === agent) this.#agent = null;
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
    if (!downloadRunning(download)) throw new EngineError("no_download", "No WoW client download is running");
    if (!downloadCancellable(download)) {
      throw new EngineError("not_cancellable", `The download can't be cancelled while it is ${download!.phase}`);
    }
    const { appId, versionUid } = download!;
    // First, so the progress read or the resume under way stops reading and never hands off when the Agent goes.
    this.#follows++;
    this.#apply({ type: "cancelled" });
    await this.#pausing;
    await this.#resuming?.catch(() => {});
    const agent = this.#agent?.appId === appId ? this.#agent : null;
    if (download!.phase === "paused" && !agent?.helper) await this.#stopAndRemove(null, null, false);
    else await this.#stopAndRemove(agent, agent?.helper ?? null);
    this.#apply({ type: "cleaned" });
    log({ cancel: "cancelled", client: versionUid });
    return { download: { ...this.#download! } };
  }

  /**
   * Read the Agent's progress from its operation (`/install/<uid>`, or
   * `/update/<uid>` once resumed) until it reports the download done, then
   * check the client is playable. A lost Agent while it downloads is
   * recovered (#recover); any other failure ends it in the handoff
   * (ADR 0022: never retried). A pause ends the reading: what was being
   * read when the Agent stopped is dropped, never handed off.
   */
  async #follow(agent: RunningAgent, helper: AgentHelper, versionUid: string, operation: string): Promise<void> {
    const follow = this.#follows;
    const paused = () => follow !== this.#follows;
    try {
      while (downloadProgressing(this.#download)) {
        if (this.#gameplayPauses()) {
          // A game runs and Steam's setting holds downloads: pause for it; the pause ends this reading.
          log({ gameplay: "paused", client: versionUid });
          void this.#pause("gameplay");
          return;
        }
        await this.deps.wait(PROGRESS_POLL_MS);
        if (paused()) return;
        const answer = await this.#throughAgent(agent, () => helper.call("GET", operation));
        if (paused()) return;
        this.#apply({ type: "progress", progress: readAgentProgress(answer) });
        this.#recoveries = 0;
      }
      if (this.#download?.phase === "checking") await this.#checkPlayable(agent, helper, versionUid);
    } catch (err) {
      if (paused()) return;
      const error = asEngineError(err);
      if (downloadRecoverable(this.#download, error)) await this.#recover(agent, helper, versionUid, error);
      else await this.#handOff(agent, helper, error);
      return;
    }
    if (this.#download?.phase === "registering") await this.#register();
  }

  /**
   * The registration (ClientDownload "registering"): Find WoW's detection
   * on the WoW folder, linked to the download's shortcut, then "finished".
   * Never throws and never hands off: the client is downloaded and
   * playable, so a registration that fails only leaves it unregistered,
   * for Find WoW installations to pick up.
   */
  async #register(): Promise<void> {
    const { appId } = this.#download!;
    const { wowFolder, clientFolder } = this.#target!;
    let installationId: string | null = null;
    try {
      installationId = await this.deps.register({ appId, folder: wowFolder, clientFolder });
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
  async #checkPlayable(agent: RunningAgent, helper: AgentHelper, versionUid: string): Promise<void> {
    const read = async (): Promise<DownloadEvent> => {
      const answer = await this.#throughAgent(agent, () => helper.call("GET", `/game/${versionUid}`));
      return { type: "checked", playable: readGamePlayable(answer, versionUid) };
    };
    this.#apply(await read());
    if (this.#download?.phase !== "repairing") return;
    const update = await this.#throughAgent(agent, () => helper.call("POST", "/update", updateRequest(versionUid)));
    readUpdateStarted(update, versionUid);
    for (let poll = 0; poll < REPAIR_POLLS; poll++) {
      await this.deps.wait(PROGRESS_POLL_MS);
      this.#apply(await read());
      if (this.#download?.phase !== "repairing") return;
    }
    throw new EngineError("not_playable", "The downloaded client stayed unplayable after Blizzard's repair");
  }

  /**
   * ADR 0022: the Agent answered something unexpected. Stop, clean up and
   * end in the handoff, which names Battle.net's shortcut (the download's
   * appId) for the player to install from. Battle.net and its shortcut stay.
   */
  async #handOff(agent: RunningAgent | null, helper: AgentHelper | null, error: EngineError): Promise<void> {
    this.#apply({ type: "failed", error });
    await this.#stopAndRemove(agent, helper);
    this.#apply({ type: "cleaned" });
  }

  /**
   * The one cleanup step (ClientDownload "stopping"), shared by the handoff
   * and #391's cancel: stop the Agent, then remove the partial client.
   * In that order, because the Agent refuses `/uninstall` while it has a
   * job (spike #366: error 2410) and would keep writing the files. The
   * files stay when the Agent can't be shown stopped (nothing may be left
   * in the prefix), or when the client folder was there before the download.
   * PartialClient holds the rule for Battle.net's shared root files. Never
   * throws: the download ends either way. With no helper (a resume whose
   * helper didn't start), everything in the download's prefix is ended,
   * unless `stop` is false (a cancel while paused: the pause stopped the
   * Agent already), which only checks that nothing runs there.
   */
  async #stopAndRemove(agent: RunningAgent | null, helper: AgentHelper | null, stop = true): Promise<void> {
    const target = this.#target!;
    let compatData: string | null = helper?.compatData ?? null;
    try {
      if (helper) await helper.stop();
      else {
        compatData = await this.#compatData(this.#download!.appId);
        if (stop) await this.deps.runner.stop(compatData);
      }
    } catch (err) {
      log({ cleanup: "stop", code: err instanceof EngineError ? err.code : "unknown" });
    } finally {
      if (agent && this.#agent === agent) this.#agent = null;
    }
    const left = compatData === null ? null : await this.deps.runner.processes(compatData).catch(() => null);
    if (left === null || left.length > 0) {
      log({ cleanup: "kept", reason: "agent_running" });
      return;
    }
    if (target.existed) {
      log({ cleanup: "kept", reason: "client_existed" });
      return;
    }
    try {
      const { removed } = await removePartialClient(target.wowFolder, target.clientFolder, target.sharedExisted);
      log({ cleanup: "removed", entries: removed });
    } catch (err) {
      if (err instanceof NotAFolder) {
        // Swapped for a link since install.download checked it: everything under it is the link's target.
        log({ cleanup: "kept", reason: err.code });
        return;
      }
      log({ cleanup: "failed", code: (err as NodeJS.ErrnoException).code ?? "unknown" });
    }
  }

  #apply(event: DownloadEvent): void {
    const download = this.#download!;
    const next = nextDownload(download, event);
    if (next.phase !== download.phase) log({ download: next.phase, client: next.versionUid, code: next.error?.code });
    this.#publish(next);
  }

  /**
   * The one place the download state changes: every view hears of it, and
   * a new phase, or a pause that changed hands, is saved for an engine
   * restart (never a progress read).
   */
  #publish(download: InstallDownload): void {
    const before = this.#download;
    this.#download = download;
    if (before?.phase !== download.phase || before?.pausedBy !== download.pausedBy) {
      this.deps.saved.save(savedDownload(download, this.#target!.existed, this.#target!.sharedExisted));
    }
    this.deps.download({ ...download });
  }

  /** One call through the running helper; a helper that ended is gone for good, so it is cleared and a new start can run. */
  async #throughAgent<T>(agent: RunningAgent, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (err) {
      if (agent.helper?.ended && this.#agent === agent) {
        this.#agent = null;
        await agent.helper.shutDown().catch(() => {});
      }
      throw err;
    }
  }

  /** install.agentStop (contracts.ts). */
  async agentStop(): Promise<{ appId: number | null }> {
    const agent = this.#agent;
    if (!agent?.helper) return { appId: null };
    // A paused download holds no helper: one the player started meanwhile may stop.
    if (downloadRunning(this.#download) && this.#download!.phase !== "paused") {
      throw new EngineError("download_running", "WoWDeck's download runs through the Agent");
    }
    try {
      await agent.helper.stop();
    } finally {
      this.#agent = null;
    }
    return { appId: agent.appId };
  }

  #refuseToStart(appId: number): void {
    if (!isShortcutAppId(appId)) throw new EngineError("invalid_request", "Not a Steam shortcut appid");
    if (this.deps.playOwner === "droiddeck") {
      throw new EngineError("not_on_droiddeck", "DroidDeck sets up Battle.net itself");
    }
    if (this.#busy) throw new EngineError("busy", "A prefix is already being made");
  }

  async #compatData(appId: number): Promise<string> {
    const compatRoot = await this.deps.compatRoot();
    if (!compatRoot) throw new EngineError("steam_missing", "No Steam folder was found");
    return join(compatRoot, String(appId));
  }

  /** The shortcut's compat data folder, which must not exist yet. */
  async #freshCompatData(appId: number): Promise<string> {
    const compatData = await this.#compatData(appId);
    if (await lstat(compatData).then(() => true, () => false)) {
      throw new EngineError("prefix_exists", "This shortcut already has a prefix");
    }
    return compatData;
  }

  async #createPrefix(appId: number): Promise<{ appId: number }> {
    const compatData = await this.#freshCompatData(appId);
    try {
      await this.#step(appId, "prefix", () => this.#makePrefix(compatData));
    } catch (err) {
      // Proton may have written part of a prefix, which Steam would reuse.
      await rm(compatData, { recursive: true, force: true });
      throw err instanceof StepFailure ? err.cause : err;
    }
    this.deps.prefixes.add(appId);
    return { appId };
  }

  /** Run one step between its "running" and its "done" or "failed" progress. */
  async #step<T>(appId: number, step: InstallStep, work: () => Promise<T>): Promise<T> {
    if (this.#job) this.#job.step = step;
    this.deps.progress({ appId, step, status: "running" });
    try {
      const result = await work();
      log({ step, appId, outcome: "done" });
      this.deps.progress({ appId, step, status: "done" });
      return result;
    } catch (err) {
      const cause = err instanceof EngineError ? err : new EngineError(`${step}_failed`, `The ${step} step failed`);
      log({ step, appId, outcome: cause.code });
      this.deps.progress({ appId, step, status: "failed" });
      throw new StepFailure(step, cause);
    }
  }

  async #setup(appId: number, compatData: string, lang: string): Promise<InstallSetupCompletion> {
    let setupRun: Promise<RunOutcome> | null = null;
    try {
      await this.#step(appId, "shortcut", async () => {
        if (!(await this.deps.shortcuts.find(appId))) {
          throw new EngineError("shortcut_missing", "Steam didn't save the Battle.net shortcut");
        }
      });
      await this.#step(appId, "prefix", () => this.#makePrefix(compatData));
      const installer = join(compatData, INSTALLER_DIR, "Battle.net-Setup.exe");
      await this.#step(appId, "installer", async () => {
        await mkdir(join(compatData, INSTALLER_DIR), { recursive: true });
        await this.deps.fetchInstaller(installer);
      });
      await this.#step(appId, "setup", async () => {
        setupRun = this.deps.runner
          .run({
            compatData,
            verb: "run",
            headless: true,
            command: [installer, `--lang=${lang}`, `--installpath=${BATTLE_NET_WINDOWS}`],
          })
          .catch(() => ({ status: "exited", code: -1 }) as RunOutcome);
        await this.#awaitSetup(compatData, setupRun);
      });
      await this.#step(appId, "stop", async () => {
        await this.deps.runner.stop(compatData);
        const ended = setupRun ? await this.#ended(setupRun) : true;
        if (!ended || (await this.deps.runner.processes(compatData)).length > 0) {
          throw new EngineError("stop_failed", "Battle.net kept running after setup");
        }
      });
      await rm(join(compatData, INSTALLER_DIR), { recursive: true, force: true });
    } catch (err) {
      const failure = err instanceof StepFailure ? err.cause : new EngineError("setup_failed", "Battle.net setup failed");
      // Stop what setup started, then take away the half-made prefix: nothing stays registered.
      await this.deps.runner.stop(compatData).catch(() => {});
      // Bounded: a process stop missed must not keep the job, and the next setup, waiting forever.
      const run = setupRun as Promise<RunOutcome> | null;
      if (run) await this.#ended(run);
      await rm(compatData, { recursive: true, force: true }).catch(() => {});
      return { appId, error: { code: failure.code, message: failure.message } };
    }
    this.deps.prefixes.add(appId);
    return { appId, error: null };
  }

  /**
   * Wait until setup starts Battle.net (its last act), or ends by itself.
   * Battle.net must be in its folder either way.
   */
  async #awaitSetup(compatData: string, run: Promise<RunOutcome>): Promise<void> {
    let ended: RunOutcome | null = null;
    void run.then((outcome) => (ended = outcome));
    for (let poll = 0; poll < SETUP_POLLS; poll++) {
      if (poll > 0) await this.deps.wait(SETUP_POLL_MS);
      // Set by the run's callback; TypeScript can't see that.
      const finished = ended as RunOutcome | null;
      if (finished) {
        this.#throwIfNotStarted(finished);
        // Spike #366 (kaptan): setup never ended by itself; its run returned
        // only once the Battle.net it started was killed. So a run that ends
        // here, before the engine stopped anything, must end cleanly: a
        // non-zero exit is a failed setup even when the launcher is on disk.
        // The stop step's exit code is never judged: that run was killed.
        if (finished.status === "exited" && finished.code !== 0) {
          throw new EngineError("setup_failed", `Battle.net setup exited with code ${finished.code}`);
        }
        break;
      }
      const processes = await this.deps.runner.processes(compatData);
      if (processes.some((command) => RUNNING_BATTLE_NET.test(command))) break;
      if (poll === SETUP_POLLS - 1) throw new EngineError("setup_timeout", "Battle.net setup didn't finish in time");
    }
    const installed = await stat(join(compatData, ...BATTLE_NET_DIR, LAUNCHER)).then((s) => s.isFile(), () => false);
    if (!installed) throw new EngineError("setup_failed", "Battle.net setup ended without installing Battle.net");
  }

  /**
   * Whether a stopped run returned within STOP_POLLS × STOP_POLL_MS. The
   * runner's stop has already asked and then killed everything it found;
   * a run still waiting after that waits on a process it never found.
   */
  async #ended(run: Promise<RunOutcome>): Promise<boolean> {
    let ended = false;
    void run.then(() => (ended = true));
    for (let poll = 0; poll < STOP_POLLS && !ended; poll++) await this.deps.wait(STOP_POLL_MS);
    return ended;
  }

  #throwIfNotStarted(outcome: RunOutcome): void {
    if (outcome.status === "runtime_missing") {
      throw new EngineError("runtime_missing", "Steam Linux Runtime 4 is not installed or cannot run here");
    }
    if (outcome.status === "proton_missing") {
      throw new EngineError("proton_missing", "Proton Experimental is not installed");
    }
    if (outcome.status === "gamescope_missing") {
      throw new EngineError("gamescope_missing", "gamescope was not found");
    }
  }

  async #makePrefix(compatData: string): Promise<void> {
    let outcome;
    try {
      // Steam makes this folder at a shortcut's first launch; before that it
      // doesn't exist, and Proton fails on its `pfx.lock`.
      await mkdir(compatData, { recursive: true });
      outcome = await this.deps.runner.run({ compatData, verb: "waitforexitandrun", command: ["cmd.exe", "/c", "ver"] });
    } catch {
      throw new EngineError("prefix_failed", "Proton could not be started");
    }
    if (outcome.status !== "exited") this.#throwIfNotStarted(outcome);
    if (outcome.status === "exited" && outcome.code !== 0) {
      throw new EngineError("prefix_failed", `Proton exited with code ${outcome.code}`);
    }
    const made = await stat(join(compatData, "pfx", "drive_c")).then((s) => s.isDirectory(), () => false);
    if (!made) throw new EngineError("prefix_failed", "Proton left no prefix");
  }
}
