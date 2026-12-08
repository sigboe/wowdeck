/**
 * Install WoW, engine side (GLOSSARY: Install WoW). It answers every
 * `install.*` method; each step starts its processes only through the
 * prefix runner (ADR 0020). It owns Battle.net's setup, the Agent helper's
 * lifecycle, the client list and the install form; the client download
 * itself is ClientDownloadRunner's, which reaches the helper through this.
 */

import { lstat, mkdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import {
  type BlizzardRegion,
  type ShortcutBranding,
  type AgentStatus,
  type ExistingBattleNet,
  type InstallableClient,
  type InstallDownload,
  type InstallForm,
  type InstallProgress,
  type InstallRunRequest,
  type InstallRunState,
  type InstallSetupCompletion,
  type InstallSetupJob,
  type InstallStep,
  type SavedShortcut,
} from "../../api/contracts";
import { EngineError } from "../../bridge/jsonl";
import type { CardBattleNet } from "../cards/CardBattleNet";
import { cardBattleNetChoice } from "../cards/CardChoice";
import type { Cards, MountedCard } from "../cards/Cards";
import { installableWowClient, installableWowClients } from "../clients";
import { installedProducts } from "../launch/BattleNetInstalls";
import { AgentHelper } from "./AgentHelper";
import { type ClientDownloadDeps, ClientDownloadRunner, type OutsideFact, type RunningAgent } from "./ClientDownloadRunner";
import { BATTLE_NET_DIR, installableClient, log, refuseOnDroidDeck } from "./InstallCommon";
import { readInstallForm } from "./InstallForm";
import { InstallRun, type InstallRunDeps, type RunSetup } from "./InstallRun";
import { PatchServiceUnreachable, type PatchStatus } from "./PatchVersions";
import type { RunOutcome } from "./PrefixRunner";
import { isShortcutBranding, preselectedBranding } from "./Brandings";
import { isBlizzardRegion, isFolder, isShortcutAppId, LOCALE } from "./Shapes";

export interface InstallWowDeps extends ClientDownloadDeps {
  /** The prefixes Install WoW made or the player chose (ADR 0020: the engine runs Blizzard's programs only in those). */
  prefixes: { add(appId: number): void; has(appId: number): boolean };
  progress: (event: InstallProgress) => void;
  /** The install run changed (`install.run`); absent: no one hears of it. */
  run?: (event: InstallRunState) => void;
  /** The install run under way, saved for an engine restart (StateStore `installWowRun`); absent: kept in memory. */
  savedRun?: InstallRunDeps["saved"];
  /** A Battle.net setup ended (`install.setupCompleted`). */
  completed: (event: InstallSetupCompletion) => void;
  /** The shortcut read-back (ShortcutReadBack). */
  shortcuts: { find(appId: number): Promise<SavedShortcut | null> };
  /** Every Steam user's shortcuts, as Find WoW reads them (InstallationDetector.steamShortcuts). */
  steamShortcuts: () => Promise<{ appId: number; name?: string }[]>;
  /** Save Blizzard's installer at this path (BattleNetInstaller); throws an EngineError. */
  fetchInstaller: (destination: string) => Promise<void>;
  /** A patch product live or retired on Blizzard's patch service (PatchVersions.patchStatus). */
  patchStatus: (patchProduct: string) => Promise<PatchStatus>;
  /**
   * The card a new Battle.net for WoW folder `wowFolder` goes on: the one
   * install.wowFolders offers or the player picked on a card, or an
   * adoptable card's (WowFolders.card, Cards.adoptable); null for any other
   * folder. Absent: no card is offered.
   */
  card?: (wowFolder: string) => Promise<MountedCard | null>;
  /**
   * The card WoW folder `wowFolder` is on, any folder on a card formatted
   * for Linux (WowFolders.card); null for any other folder. Absent: none is.
   */
  cardAt?: (wowFolder: string) => Promise<MountedCard | null>;
  /** The card module (ADR 0025): each card Battle.net's shortcut's card, its marker and whether it is in, and which Battle.net a card's folder installs through. Absent: none is. */
  cards?: Pick<Cards, "of" | "out" | "inserted" | "mark" | "brand" | "battleNetOn" | "ready">;
  /** Adopt the card whose WoW folder is `folder` into shortcut `appId` (CardAdopt.adopt with findWow), as an install run's setup. */
  adopt?: (appId: number, folder: string) => Promise<void>;
}


/** Battle.net's own folder inside a prefix, as setup's `--installpath` names it. */
const BATTLE_NET_WINDOWS = "C:\\Program Files (x86)\\Battle.net";
const LAUNCHER = "Battle.net Launcher.exe";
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

/** A run's refusal of a client its Battle.net already has: the Agent would refuse a second copy (#406, 2410). */
function hasClient(): EngineError {
  log({ run: "refused", reason: "has_client" });
  return new EngineError("has_client", "This Battle.net already has the client");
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

export class InstallWow {
  /** A step is running: Install WoW makes one prefix at a time. */
  #busy = false;
  #job: InstallSetupJob | null = null;
  /** The one Agent helper: starting (helper null) or running. */
  #agent: RunningAgent | null = null;
  /** WoWDeck's one client download, through this Agent helper. */
  #downloads: ClientDownloadRunner;
  /** Hears the running setup's steps: the install run that runs it, if any. */
  #setupSteps: ((step: InstallStep) => void) | null = null;
  /** Start as one operation (install.run), through this class's own steps. */
  #run: InstallRun;

  constructor(private deps: InstallWowDeps) {
    this.#downloads = new ClientDownloadRunner(deps, {
      running: () => this.#agent,
      release: (agent) => {
        if (agent && this.#agent === agent) this.#agent = null;
      },
      startFor: (appId, cutShort) => this.#startAgentFor(appId, cutShort),
      through: (agent, work) => this.#throughAgent(agent, work),
      compatData: (appId) => this.#compatData(appId),
    });
    this.#run = new InstallRun(
      {
        decide: (request) => this.#decide(request),
        setUp: (appId, setup, onStep) => this.#setUpForRun(appId, setup, onStep),
        useBattleNet: (appId) => this.useBattleNet(appId),
        agentStart: (appId) => this.agentStart(appId),
        form: (versionUid, folder, region) => this.form(versionUid, folder, region),
        download: (versionUid, folder, language) => this.download(versionUid, folder, language),
        agentStop: () => this.agentStop(),
        runningDownload: () => {
          const { download } = this.downloadState();
          return download?.running ? download : null;
        },
        downloadMark: () => this.#downloads.mark(),
        handOffUnstarted: (start, error, mark) => this.#downloads.handOffUnstarted(start, error, mark),
      },
      {
        playOwner: deps.playOwner,
        publish: (run) => deps.run?.(run),
        onCard: (appId) => this.#cardBattleNet(appId) !== null,
        ...(deps.savedRun ? { saved: deps.savedRun } : {}),
      },
    );
  }

  /** install.run (contracts.ts). */
  run(request: unknown): Promise<{ run: InstallRunState }> {
    return this.#run.start(request);
  }

  /**
   * Before a run (RunSteps.decide, #442): a WoW folder on a card goes
   * through the card's own Battle.net as the card module finds it, which
   * must be the run's, and every Battle.net refuses a client it already
   * has. No Agent call, nothing started.
   */
  async #decide(request: InstallRunRequest): Promise<{ adopts: boolean }> {
    const card = this.deps.cards ? await this.deps.cardAt?.(request.folder) : null;
    if (!card) {
      const existing = request.setup ? undefined : (await this.#battleNetsHere()).find((b) => b.appId === request.battleNet);
      // A card's own Battle.net is its card's WoW folders' only (ADR 0025).
      if (existing?.onCard) throw new EngineError("card_battle_net", "A card's own Battle.net installs only onto its card");
      if (existing?.clients.includes(request.versionUid)) throw hasClient();
      return { adopts: false };
    }
    const on = await this.deps.cards!.battleNetOn(card);
    const { refused } = cardBattleNetChoice(on, request.versionUid);
    const fits = on.kind === "own" ? !request.setup && request.battleNet === on.appId : request.setup?.card !== undefined;
    if (!fits) {
      log({ run: "refused", reason: "card_battle_net", card: on.kind });
      throw new EngineError("card_battle_net", "A WoW folder on this card installs through the card's own Battle.net");
    }
    if (refused === "has_client") throw hasClient();
    if (refused) {
      log({ run: "refused", reason: refused });
      throw new EngineError(refused, "The card's Battle.net can't be used");
    }
    return { adopts: on.kind === "found" };
  }

  /** install.runState (contracts.ts). */
  runState(): { run: InstallRunState | null } {
    return this.#run.state();
  }

  /** install.available (contracts.ts): not on DroidDeck, whose store sets up Battle.net. */
  available(): { available: boolean } {
    return { available: this.deps.playOwner !== "droiddeck" };
  }

  /**
   * install.battleNets (contracts.ts): the shortcuts whose prefix holds
   * Battle.net's folder, once each (two Steam folders can be one, linked),
   * with the installable clients each one's product.db counts installed.
   */
  async battleNets(): Promise<{ battleNets: ExistingBattleNet[] }> {
    refuseOnDroidDeck(this.deps.playOwner, "DroidDeck sets up Battle.net itself");
    // A card's own is its card's folders' only (#442): the location page names it.
    const here = await this.#battleNetsHere();
    return { battleNets: here.filter((b) => !b.onCard).map(({ onCard: _onCard, ...battleNet }) => battleNet) };
  }

  /**
   * Every Battle.net on this machine, a card's own too while its card is
   * in: the shortcuts whose prefix holds Battle.net's folder, once each
   * (two Steam folders can be one, linked), with the installable clients
   * each one's product.db counts installed.
   */
  async #battleNetsHere(): Promise<(ExistingBattleNet & { onCard: boolean })[]> {
    const compatRoot = await this.deps.compatRoot();
    if (!compatRoot) return [];
    const found = new Map<number, ExistingBattleNet & { onCard: boolean }>();
    for (const shortcut of await this.deps.steamShortcuts()) {
      if (found.has(shortcut.appId)) continue;
      const card = this.deps.cards?.of(shortcut.appId) ?? null;
      // A card Battle.net is offered while its card is in; its shortcut has no prefix of its own in compatdata (ADR 0025).
      const onCard = card ? await this.deps.cards!.inserted(shortcut.appId) : null;
      if (card && !onCard) {
        log({ check: "cardBattleNet", outcome: "not_in" });
        continue;
      }
      const compatData = card?.battleNet.prefix ?? join(compatRoot, String(shortcut.appId));
      if (await stat(join(compatData, ...BATTLE_NET_DIR)).then((s) => s.isDirectory(), () => false)) {
        const products = await installedProducts(join(compatData, "pfx"));
        const clients = products.filter((uid) => installableWowClient(uid) !== undefined);
        found.set(shortcut.appId, { appId: shortcut.appId, name: shortcut.name ?? "", clients, onCard: onCard !== null });
      }
    }
    return [...found.values()];
  }

  /**
   * install.useBattleNet (contracts.ts): register the prefix of the
   * existing Battle.net the player chose, so the Agent helper may run there
   * (ADR 0020). Only a Battle.net install.battleNets offers is registered.
   */
  async useBattleNet(appId: number): Promise<{ appId: number }> {
    if (!isShortcutAppId(appId)) throw new EngineError("invalid_request", "Not a Steam shortcut appid");
    refuseOnDroidDeck(this.deps.playOwner, "DroidDeck sets up Battle.net itself");
    if (!(await this.#battleNetsHere()).some((battleNet) => battleNet.appId === appId)) {
      throw new EngineError("no_battle_net", "This shortcut's prefix holds no Battle.net");
    }
    this.deps.prefixes.add(appId);
    log({ useBattleNet: appId });
    return { appId };
  }

  /**
   * install.clients (contracts.ts): the installable clients whose patch
   * product is live, all checked at once. One unreachable check fails the
   * whole list, so a retired client is never offered unchecked.
   */
  async clients(): Promise<{ clients: InstallableClient[] }> {
    refuseOnDroidDeck(this.deps.playOwner, "DroidDeck sets up its WoW clients itself");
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
  async launcher(appId: number, card?: unknown): Promise<{ exe: string; startDir: string; launchOptions: string }> {
    if (!isShortcutAppId(appId)) throw new EngineError("invalid_request", "Not a Steam shortcut appid");
    if (card !== undefined) return (await this.#card(card)).battleNet.launcher;
    const startDir = join(await this.#compatData(appId), ...BATTLE_NET_DIR);
    return { exe: join(startDir, LAUNCHER), startDir, launchOptions: "" };
  }

  /** The card whose offered WoW folder is `folder`; throws "not_a_card" for any other. */
  async #card(folder: unknown): Promise<MountedCard & { folder: string }> {
    const card = isFolder(folder) && this.deps.cards ? await this.deps.card?.(folder) : null;
    if (!card) throw new EngineError("not_a_card", "Not a card's WoW folder Install WoW offers");
    return { ...card, folder: folder as string };
  }

  /** install.cardBranding (contracts.ts): write the settled branding into the card's marker. */
  async cardBranding(appId: number, branding: unknown): Promise<{ appId: number }> {
    if (!isShortcutAppId(appId)) throw new EngineError("invalid_request", "Not a Steam shortcut appid");
    if (!isShortcutBranding(branding)) throw new EngineError("invalid_request", "Not a branding and one of its artwork sets");
    if (!this.deps.cards) throw new EngineError("not_a_card", "This machine set up no card Battle.net for this shortcut");
    await this.deps.cards.brand(appId, branding);
    return { appId };
  }

  /** install.setupJob (contracts.ts). */
  setupJob(): InstallSetupJob | null {
    return this.#job && { ...this.#job };
  }

  /**
   * install.setupBattleNet (contracts.ts): checks what it can at once,
   * then runs the setup as a job and answers without waiting for it.
   */
  async setupBattleNet(
    appId: number,
    lang = "enUS",
    region?: unknown,
    branding?: unknown,
    card?: unknown,
  ): Promise<{ appId: number }> {
    const { done } = await this.#beginSetup(appId, { lang, region, branding, card, again: false });
    void done.then((completion) => this.deps.completed(completion));
    return { appId };
  }

  /**
   * The install run's setup step (RunSteps.setUp): the setup job, its
   * steps told to `onStep`, waited for; throws the refusal or the failed
   * step's error.
   */
  async #setUpForRun(appId: number, setup: RunSetup, onStep: (step: InstallStep) => void): Promise<void> {
    if (setup.card && (await this.#ownForRun(appId, setup.card.folder, onStep))) return;
    const { done } = await this.#beginSetup(appId, { ...setup, card: setup.card?.folder, onStep });
    const { error } = await done;
    if (error) throw new EngineError(error.code, error.message);
  }

  /**
   * A run's setup on a card whose own Battle.net exists (#442): one found
   * by WoWDeck's marker that this machine has no shortcut for is adopted
   * into shortcut `appId`; one already shortcut `appId`'s (an earlier
   * engine's run adopted or set it up) is used as it is. Either way the
   * run waits while it gets ready on this machine ("prefix"). False when
   * the card has no Battle.net of its own: it is set up as usual.
   */
  async #ownForRun(appId: number, folder: string, onStep: (step: InstallStep) => void): Promise<boolean> {
    const card = this.deps.cards ? await this.deps.cardAt?.(folder) : null;
    const on = card ? await this.deps.cards!.battleNetOn(card) : null;
    if (on?.kind === "found") {
      if (!this.deps.adopt) throw new EngineError("not_adoptable", "No card WoWDeck can adopt holds this WoW folder");
      await this.deps.adopt(appId, on.card.folder);
    } else if (on?.kind === "own" && on.appId === appId) {
      this.deps.prefixes.add(appId);
    } else {
      return false;
    }
    onStep("prefix");
    await this.deps.cards!.ready(appId);
    log({ run: on.kind === "found" ? "adopted" : "own", appId });
    return true;
  }

  /**
   * Check a setup's request and start it as the engine's one setup job;
   * the answer is its completion. `again`: an earlier engine's setup of
   * this Battle.net was cut short, so whatever it left running in the
   * prefix is stopped and its prefix removed first. `onStep` hears each
   * setup step as it begins.
   */
  async #beginSetup(
    appId: number,
    request: {
      lang: unknown;
      region?: unknown;
      branding?: unknown;
      card?: unknown;
      again: boolean;
      onStep?: (step: InstallStep) => void;
    },
  ): Promise<{ done: Promise<InstallSetupCompletion> }> {
    const { lang, region, branding, card } = request;
    this.#refuseToStart(appId);
    if (typeof lang !== "string" || !LOCALE.test(lang)) throw new EngineError("invalid_request", "Not a Blizzard locale");
    if (region !== undefined && !isBlizzardRegion(region)) {
      throw new EngineError("invalid_request", "Not a region Install WoW sets up for");
    }
    if (branding !== undefined && !isShortcutBranding(branding)) {
      throw new EngineError("invalid_request", "Not a branding and one of its artwork sets");
    }
    this.#busy = true;
    let compatData: string;
    let onCard: (MountedCard & { folder: string }) | null = null;
    try {
      if (card !== undefined) onCard = await this.#card(card);
      if (request.again) await this.#discardPrefix(onCard?.battleNet.prefix ?? (await this.#compatData(appId)), null);
      compatData = await this.#freshCompatData(appId, onCard?.battleNet ?? null);
    } catch (err) {
      this.#busy = false;
      throw err;
    }
    this.#job = {
      appId,
      step: "shortcut",
      lang,
      region: region ?? null,
    };
    const settled = branding ?? preselectedBranding(null);
    const target = onCard && { card: onCard, wowFolder: onCard.folder, branding: settled };
    this.#setupSteps = request.onStep ?? null;
    const done = this.#setup(appId, compatData, lang, region ?? null, target).then((completion) => {
      // Free first, so a view told of the end finds no job running.
      this.#job = null;
      this.#setupSteps = null;
      this.#busy = false;
      return completion;
    });
    return { done };
  }

  /** install.agentStart (contracts.ts). */
  async agentStart(appId: number): Promise<{ appId: number }> {
    if (!isShortcutAppId(appId)) throw new EngineError("invalid_request", "Not a Steam shortcut appid");
    refuseOnDroidDeck(this.deps.playOwner, "DroidDeck runs Battle.net's Agent itself");
    // ADR 0020: Blizzard's programs run only in a prefix Install WoW made.
    if (!this.deps.prefixes.has(appId)) throw new EngineError("unknown_prefix", "Install WoW didn't make this prefix");
    if (this.#busy) throw new EngineError("busy", "A Battle.net setup is running");
    if (this.#reusable(appId)) {
      log({ agent: "reused" });
      return { appId };
    }
    if (this.#agent) throw new EngineError("busy", "The Agent helper already runs");
    await this.#downloads.startForgetting(appId, () => this.#startAgent(appId));
    return { appId };
  }

  /**
   * The running helper serves a new start for its own Battle.net (#433): a
   * frontend reload between the Agent's start and the download leaves it
   * running, with nothing to stop it. Not while it still starts, has ended,
   * or a download runs through it.
   */
  #reusable(appId: number): boolean {
    const agent = this.#agent;
    return agent?.appId === appId && agent.helper !== null && !agent.helper.ended && !this.#downloads.holdsAgent();
  }

  /** install.agentStatus (contracts.ts). */
  async agentStatus(): Promise<{ agent: AgentStatus | null }> {
    const agent = this.#agent;
    if (!agent?.helper) return { agent: null };
    const helper = agent.helper;
    return { agent: await this.#throughAgent(agent, () => helper.status(agent.appId)) };
  }

  /** install.form (contracts.ts): one read per call, never retried (ADR 0022); the caller re-reads while `estimating`. */
  async form(versionUid: string, folder: string, region?: unknown): Promise<{ form: InstallForm }> {
    refuseOnDroidDeck(this.deps.playOwner, "DroidDeck sets up its WoW clients itself");
    if (!isFolder(folder)) throw new EngineError("invalid_request", "Not an absolute folder");
    if (region !== undefined && !isBlizzardRegion(region)) {
      throw new EngineError("invalid_request", "Not a region Install WoW sets up for");
    }
    const client = installableClient(versionUid);
    const agent = this.#agent;
    if (!agent?.helper) throw new EngineError("agent_not_running", "The Agent helper isn't running");
    const helper = agent.helper;
    const read = { folder, region: region ?? null };
    const form = await this.#throughAgent(agent, () =>
      readInstallForm((...args) => helper.call(...args), client, folder, read.region),
    );
    agent.forms.set(versionUid, read);
    log({ form: versionUid, needsUpTo: form.needsUpTo, estimating: form.estimating });
    return { form };
  }

  /** The download's Agent helper: a fresh one, or the one running in its prefix. Another prefix's is "busy". */
  async #startAgentFor(appId: number, cutShort?: () => boolean): Promise<RunningAgent> {
    const running = this.#agent;
    if (running) {
      if (running.appId === appId && running.helper) return running;
      throw new EngineError("busy", "The Agent helper runs for another Battle.net");
    }
    return this.#startAgent(appId, cutShort);
  }

  /**
   * Start a fresh Agent helper in appId's prefix: it is the running one while
   * it starts, and stays so once it runs. `cutShort` ends the start early
   * (AgentHelper.start).
   */
  async #startAgent(appId: number, cutShort?: () => boolean): Promise<RunningAgent> {
    const card = this.#cardBattleNet(appId);
    const agent: RunningAgent = { appId, card, helper: null, forms: new Map() };
    this.#agent = agent;
    try {
      agent.helper = await AgentHelper.start(this.deps, await this.#compatData(appId), card !== null, cutShort);
    } catch (err) {
      if (this.#agent === agent) this.#agent = null;
      throw err;
    }
    return agent;
  }

  /**
   * Engine start: carry on the download an earlier engine saved
   * (ClientDownloadRunner.restore, #393), then the install run it had under
   * way before the download (InstallRun.restore).
   */
  async restore(): Promise<void> {
    await this.#downloads.restore();
    this.#run.restore();
  }

  /**
   * An outside fact for the client download (ClientDownloadRunner.learn,
   * #438): install.gameplay's report, a drive mounted or unmounted, or a
   * card at a new mount path (Cards.follow, #430).
   */
  learn(fact: OutsideFact): { download: InstallDownload | null } {
    return this.#downloads.learn(fact);
  }

  /** install.downloadState (contracts.ts). */
  downloadState(): { download: InstallDownload | null } {
    return this.#downloads.downloadState();
  }

  /** install.download (contracts.ts). */
  download(versionUid: string, folder: string, language = "enUS"): Promise<{ download: InstallDownload }> {
    return this.#downloads.download(versionUid, folder, language);
  }

  /** install.pause (contracts.ts). */
  pause(): Promise<{ download: InstallDownload }> {
    return this.#downloads.pause();
  }

  /** install.resume (contracts.ts). */
  resume(): Promise<{ download: InstallDownload }> {
    return this.#downloads.resume();
  }

  /** install.cancel (contracts.ts). */
  cancel(): Promise<{ download: InstallDownload }> {
    return this.#downloads.cancel();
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
    if (this.#downloads.holdsAgent()) {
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
    refuseOnDroidDeck(this.deps.playOwner, "DroidDeck sets up Battle.net itself");
    if (this.#busy) throw new EngineError("busy", "A prefix is already being made");
  }

  /** The card Battle.net shortcut `appId` is; null for one on internal storage. */
  #cardBattleNet(appId: number): CardBattleNet | null {
    return this.deps.cards?.of(appId)?.battleNet ?? null;
  }

  async #compatData(appId: number): Promise<string> {
    const card = this.#cardBattleNet(appId);
    if (card) return card.prefix;
    const compatRoot = await this.deps.compatRoot();
    if (!compatRoot) throw new EngineError("steam_missing", "No Steam folder was found");
    return join(compatRoot, String(appId));
  }

  /** The shortcut's compat data folder (the card Battle.net's, when given), which must not exist yet. */
  async #freshCompatData(appId: number, card: CardBattleNet | null = null): Promise<string> {
    const compatData = card ? card.prefix : await this.#compatData(appId);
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
    if (this.#job) {
      this.#job.step = step;
      this.#setupSteps?.(step);
    }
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

  async #setup(
    appId: number,
    compatData: string,
    lang: string,
    region: BlizzardRegion | null,
    onCard: { card: MountedCard; wowFolder: string; branding: ShortcutBranding } | null,
  ): Promise<InstallSetupCompletion> {
    const card = onCard?.card.battleNet ?? null;
    let setupRun: Promise<RunOutcome> | null = null;
    try {
      await this.#step(appId, "shortcut", async () => {
        const shortcut = await this.deps.shortcuts.find(appId);
        if (!shortcut) throw new EngineError("shortcut_missing", "Steam didn't save the Battle.net shortcut");
        // Without its launch option, Steam would start the card's Battle.net in a prefix of its own.
        if (card && shortcut.launchOptions !== card.launchOptions) {
          throw new EngineError("shortcut_missing", "Steam didn't save the shortcut's launch option for the card");
        }
      });
      await this.#step(appId, "prefix", async () => {
        await this.#makePrefix(compatData);
        if (card && onCard) await card.prepare(onCard.wowFolder);
      });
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
            command: [
              installer,
              `--lang=${lang}`,
              ...(region ? [`--region=${region.toUpperCase()}`] : []),
              `--installpath=${BATTLE_NET_WINDOWS}`,
            ],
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
      // The card's Battle.net exists now: the marker says so, and which shortcut look it wears.
      if (onCard) await this.deps.cards?.mark(appId, onCard.card, onCard.wowFolder, onCard.branding);
    } catch (err) {
      const failure = err instanceof StepFailure ? err.cause : new EngineError("setup_failed", "Battle.net setup failed");
      await this.#discardPrefix(compatData, setupRun as Promise<RunOutcome> | null);
      return { appId, error: { code: failure.code, message: failure.message } };
    }
    this.deps.prefixes.add(appId);
    return { appId, error: null };
  }

  /**
   * Stop what a setup started in `compatData`, then take away the half-made
   * prefix: nothing stays registered. Never throws.
   */
  async #discardPrefix(compatData: string, setupRun: Promise<RunOutcome> | null): Promise<void> {
    await this.deps.runner.stop(compatData).catch(() => {});
    // Bounded: a process stop missed must not keep the job, and the next setup, waiting forever.
    if (setupRun) await this.#ended(setupRun);
    await rm(compatData, { recursive: true, force: true }).catch(() => {});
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
