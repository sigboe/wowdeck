/**
 * Install WoW, engine side (GLOSSARY: Install WoW). It answers the
 * `install.*` methods of Battle.nets, clients and the install run; each
 * step starts its processes only through the prefix runner (ADR 0020). It
 * owns the steps the install run (InstallRun) sequences: Battle.net's
 * setup, the Agent helper's lifecycle and the install form; the client
 * download itself is ClientDownloadRunner's, which reaches the helper
 * through this.
 */

import { lstat, mkdir, rm, stat } from "../fs/disk";
import { join } from "node:path";
import type {
  BlizzardRegion,
  ShortcutBranding,
  ExistingBattleNet,
  InstallableClient,
  InstallDownload,
  InstallRunRequest,
  InstallRunState,
  InstallStep,
  SetupProgress,
  SavedShortcut,
} from "../../api/contracts";
import { EngineError } from "../../bridge/jsonl";
import type { CardBattleNet } from "../cards/CardBattleNet";
import { cardBattleNetChoice } from "../cards/CardChoice";
import type { CardBattleNetOn, MountedCard } from "../cards/Cards";
import { installableWowClient, installableWowClients } from "../clients";
import { installedProducts } from "../launch/BattleNetInstalls";
import { AgentHelper } from "./AgentHelper";
import { type ClientDownloadDeps, ClientDownloadRunner, type OutsideFact, type RunningAgent, type UnfinishedClient } from "./ClientDownloadRunner";
import type { InstallCards } from "./InstallCards";
import { BATTLE_NET_DIR, installableClient, log, refuseOnDroidDeck } from "./InstallCommon";
import { type InstallForm, readInstallForm } from "./InstallForm";
import { InstallRun, type InstallRunDeps, type RunSetup } from "./InstallRun";
import { PatchServiceUnreachable, type PatchStatus } from "./PatchVersions";
import type { RunOutcome } from "./PrefixRunner";
import { makePrefix, throwIfNotStarted } from "./ProtonPrefix";
import { isShortcutBranding, preselectedBranding } from "./Brandings";
import { readSetupProgress } from "./SetupProgress";
import { isFolder, isShortcutAppId } from "./Shapes";

export interface InstallWowDeps extends ClientDownloadDeps {
  /** The prefixes Install WoW made or the player chose (ADR 0020: the engine runs Blizzard's programs only in those). */
  prefixes: { add(appId: number): void; has(appId: number): boolean };
  /** The install run changed (`install.run`); absent: no one hears of it. */
  run?: (event: InstallRunState) => void;
  /** The install run under way, saved for an engine restart (StateStore `installWowRun`); absent: kept in memory. */
  savedRun?: InstallRunDeps["saved"];
  /** The shortcut read-back (ShortcutReadBack). */
  shortcuts: { find(appId: number): Promise<SavedShortcut | null> };
  /** Every Steam user's shortcuts, as Find WoW reads them (InstallationDetector.steamShortcuts). */
  steamShortcuts: () => Promise<{ appId: number; name?: string }[]>;
  /** Save Blizzard's installer at this path (BattleNetInstaller); throws an EngineError. */
  fetchInstaller: (destination: string) => Promise<void>;
  /**
   * The card module as Install WoW asks it (InstallCards, ADR 0025): each
   * card Battle.net's shortcut's card, its marker and whether it is in, the
   * card a WoW folder is on and which Battle.net it installs through, and
   * adopting a card's own. Absent: no card is offered, set up or adopted.
   */
  cards?: InstallCards;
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

/** How a Battle.net setup ended: null when Battle.net is ready, else the failed step's error. */
type SetupEnd = EngineError | null;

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
  /** A Battle.net setup is running: Install WoW makes one prefix at a time. */
  #busy = false;
  /** The one Agent helper: starting (helper null) or running. */
  #agent: RunningAgent | null = null;
  /**
   * By prefix (its compat data folder), the clearing away of the last
   * helper that ended there by itself (#throughAgent). It ends what runs in
   * the prefix and takes the mailbox: the next start there waits for it, or
   * it would lose its own helper and mailbox to it. Another prefix's start
   * doesn't wait: on a card that stopped answering the clearing can hang.
   */
  #clearing = new Map<string, Promise<void>>();
  /** WoWDeck's one client download, through this Agent helper. */
  #downloads: ClientDownloadRunner;
  /** Hears the running setup's steps: the install run that runs it, if any. */
  #setupSteps: ((step: InstallStep) => void) | null = null;
  /** Hears Battle.net's install progress during the running setup's "setup" step, if a run listens. */
  #setupProgress: ((progress: SetupProgress) => void) | null = null;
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
        setUp: (appId, setup, onStep, onProgress) => this.#setUpForRun(appId, setup, onStep, onProgress),
        register: (appId) => this.#register(appId),
        agentStart: (appId) => this.#agentStart(appId),
        form: (versionUid, folder, region) => this.#form(versionUid, folder, region),
        download: (versionUid, folder, language) => this.#downloads.download(versionUid, folder, language),
        agentStop: () => this.#agentStop(),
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
    const on = await this.#battleNetAt(request.folder);
    if (!on) {
      const existing = request.setup ? undefined : (await this.#battleNetsHere()).find((b) => b.appId === request.battleNet);
      // A card's own Battle.net is its card's WoW folders' only (ADR 0025).
      if (existing?.onCard) throw new EngineError("card_battle_net", "A card's own Battle.net installs only onto its card");
      if (existing?.clients.includes(request.versionUid)) throw hasClient();
      return { adopts: false };
    }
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

  /** The Battle.net WoW folder `folder` installs through when it is on a card (Cards.battleNetOn); null for any other folder. */
  async #battleNetAt(folder: string): Promise<CardBattleNetOn | null> {
    const cards = this.deps.cards;
    const card = cards ? await cards.cardAt(folder) : null;
    return cards && card ? cards.battleNetOn(card) : null;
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
      const cards = this.deps.cards;
      const card = cards?.of(shortcut.appId) ?? null;
      // A card Battle.net is offered while its card is in; its shortcut has no prefix of its own in compatdata (ADR 0025).
      const onCard = cards && card ? await cards.inserted(shortcut.appId) : null;
      if (card && !onCard) {
        log({ check: "cardBattleNet", outcome: "not_in" });
        continue;
      }
      const compatData = card?.battleNet.prefix ?? join(compatRoot, String(shortcut.appId));
      if (await stat(join(compatData, ...BATTLE_NET_DIR)).then((s) => s.isDirectory(), () => false)) {
        const products = await installedProducts(join(compatData, "pfx"));
        // A cancelled client the Agent still lists is not the Battle.net's: Start's Agent step forgets it first (LeftClients).
        const left = this.#downloads.leftClients(shortcut.appId);
        const clients = products.filter((uid) => installableWowClient(uid) !== undefined && !left.includes(uid));
        found.set(shortcut.appId, { appId: shortcut.appId, name: shortcut.name ?? "", clients, onCard: onCard !== null });
      }
    }
    return [...found.values()];
  }

  /**
   * The install run's Battle.net (RunSteps.register): register its prefix,
   * so the Agent helper may run there (ADR 0020), while its prefix holds
   * Battle.net: the existing one the player chose, a card's own, or the
   * one the run just set up.
   */
  async #register(appId: number): Promise<void> {
    if (!(await this.#battleNetsHere()).some((battleNet) => battleNet.appId === appId)) {
      throw new EngineError("no_battle_net", "This shortcut's prefix holds no Battle.net");
    }
    this.deps.prefixes.add(appId);
    log({ battleNet: "registered", appId });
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
        branding: preselectedBranding(client.versionUid),
      })),
    };
  }

  /** install.launcher (contracts.ts). */
  async launcher(appId: number, card?: unknown): Promise<{ exe: string; startDir: string; launchOptions: string }> {
    if (!isShortcutAppId(appId)) throw new EngineError("invalid_request", "Not a Steam shortcut appid");
    if (card !== undefined) return (await this.#card(card)).battleNet.launcher;
    const startDir = join(await this.#compatData(appId), ...BATTLE_NET_DIR);
    return { exe: join(startDir, LAUNCHER), startDir, launchOptions: "" };
  }

  /**
   * The card a new card Battle.net's shortcut for WoW folder `folder`
   * points into: an adoptable card's whose prefix the user can write
   * (Cards.adoptableAt), else the card the folder is on, the one
   * install.wowFolders offers or the player picked (WowFolders.card).
   * Throws "not_a_card" for any other folder, and for an adoptable card's
   * the user can't write: the card a folder is on counts any
   * Linux-formatted card, which would point a shortcut into a prefix
   * Proton can't write.
   */
  async #card(folder: unknown): Promise<MountedCard & { folder: string }> {
    const cards = this.deps.cards;
    const adoptable = cards && isFolder(folder) ? await cards.adoptableAt(folder) : null;
    const card = cards && isFolder(folder) && adoptable !== "not_writable" ? (adoptable ?? (await cards.cardAt(folder))) : null;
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

  /**
   * The install run's setup step (RunSteps.setUp): Battle.net's setup, its
   * steps told to `onStep`, waited for; throws the refusal or the failed
   * step's error. `onProgress` hears Battle.net's install progress.
   */
  async #setUpForRun(
    appId: number,
    setup: RunSetup,
    onStep: (step: InstallStep) => void,
    onProgress?: (progress: SetupProgress) => void,
  ): Promise<void> {
    if (setup.card && (await this.#ownForRun(appId, setup.card.folder, onStep))) return;
    const error = await this.#runSetup(appId, setup, onStep, onProgress);
    if (error) throw error;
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
    const cards = this.deps.cards;
    const on = await this.#battleNetAt(folder);
    if (!cards || !on) return false;
    if (on.kind === "found") {
      await cards.adopt(appId, on.card.folder);
    } else if (on.kind === "own" && on.appId === appId) {
      this.deps.prefixes.add(appId);
    } else {
      return false;
    }
    onStep("prefix");
    await cards.ready(appId);
    log({ run: on.kind === "found" ? "adopted" : "own", appId });
    return true;
  }

  /**
   * Battle.net's setup for shortcut `appId`, the run's one at a time
   * (`#busy`); answers null once Battle.net is ready, or the failed step's
   * error once the setup removed its prefix. `again`: an earlier engine's
   * setup of this Battle.net was cut short, so whatever it left running in
   * the prefix is stopped and its prefix removed first. `onStep` hears each
   * setup step as it begins. Throws the refusal of a setup that can't
   * begin: "busy", "steam_missing", "not_a_card" or "prefix_exists".
   */
  async #runSetup(
    appId: number,
    setup: RunSetup,
    onStep: (step: InstallStep) => void,
    onProgress?: (progress: SetupProgress) => void,
  ): Promise<SetupEnd> {
    if (this.#busy) throw new EngineError("busy", "A prefix is already being made");
    this.#busy = true;
    try {
      const onCard = setup.card ? await this.#card(setup.card.folder) : null;
      if (setup.again) await this.#discardPrefix(onCard?.battleNet.prefix ?? (await this.#compatData(appId)), null);
      const compatData = await this.#freshCompatData(appId, onCard?.battleNet ?? null);
      const target = onCard && { card: onCard, wowFolder: onCard.folder, branding: setup.branding };
      this.#setupSteps = onStep;
      this.#setupProgress = onProgress ?? null;
      return await this.#setup(appId, compatData, setup.lang, setup.region, target);
    } finally {
      this.#setupSteps = null;
      this.#setupProgress = null;
      this.#busy = false;
    }
  }

  /**
   * The install run's Agent step (RunSteps.agentStart): a fresh Agent
   * helper in the registered prefix of shortcut `appId`, which first has
   * the Agent forget what a cancel or a handoff left (#436). An Agent that
   * holds on to one is started once more, and "forget_held" when it still
   * does (ClientDownloadRunner.startForgetting, #447).
   */
  async #agentStart(appId: number): Promise<void> {
    // ADR 0020: Blizzard's programs run only in a prefix Install WoW made or the player chose.
    if (!this.deps.prefixes.has(appId)) throw new EngineError("unknown_prefix", "Install WoW didn't make this prefix");
    if (this.#busy) throw new EngineError("busy", "A Battle.net setup is running");
    if (this.#agent) throw new EngineError("busy", "The Agent helper already runs");
    await this.#downloads.startForgetting(
      appId,
      () => this.#startAgent(appId),
      () => this.#agentStop(),
    );
  }

  /** The install run's form step (RunSteps.form): one read through the running helper, never retried (ADR 0022). */
  async #form(versionUid: string, folder: string, region: BlizzardRegion): Promise<{ form: InstallForm }> {
    const client = installableClient(versionUid);
    const agent = this.#agent;
    if (!agent?.helper) throw new EngineError("agent_not_running", "The Agent helper isn't running");
    const helper = agent.helper;
    const form = await this.#throughAgent(agent, () => readInstallForm((...args) => helper.call(...args), client, folder, region));
    agent.forms.set(versionUid, { folder, region });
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
      await this.#clearing.get(await this.#compatData(appId));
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

  /** The clients scans leave out (ClientDownloadRunner.unfinishedClients). */
  unfinishedClients(): Promise<UnfinishedClient[]> {
    return this.#downloads.unfinishedClients();
  }

  /**
   * An outside fact for the client download (ClientDownloadRunner.learn,
   * #438): install.gameplay's report, a drive mounted or unmounted, a card
   * at a new mount path (Cards.follow, #430), or one with a new shortcut
   * (CardAdopt).
   */
  learn(fact: OutsideFact): { download: InstallDownload | null } {
    return this.#downloads.learn(fact);
  }

  /** install.downloadState (contracts.ts). */
  downloadState(): { download: InstallDownload | null } {
    return this.#downloads.downloadState();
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
        const clearing = agent.helper.shutDown().catch(() => {});
        this.#clearing.set(agent.helper.compatData, clearing);
        await clearing;
      }
      throw err;
    }
  }

  /** The install run's stop of the Agent helper after a failure (RunSteps.agentStop); refused while a download runs through it. */
  async #agentStop(): Promise<void> {
    const agent = this.#agent;
    if (!agent?.helper) return;
    if (this.#downloads.holdsAgent()) {
      throw new EngineError("download_running", "WoWDeck's download runs through the Agent");
    }
    try {
      await agent.helper.stop();
    } finally {
      this.#agent = null;
    }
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

  /** Run one setup step, told to the run as it begins; its failure says which step it was. */
  async #step<T>(appId: number, step: InstallStep, work: () => Promise<T>): Promise<T> {
    this.#setupSteps?.(step);
    try {
      const result = await work();
      log({ step, appId, outcome: "done" });
      return result;
    } catch (err) {
      const cause = err instanceof EngineError ? err : new EngineError(`${step}_failed`, `The ${step} step failed`);
      log({ step, appId, outcome: cause.code });
      throw new StepFailure(step, cause);
    }
  }

  async #setup(
    appId: number,
    compatData: string,
    lang: string,
    region: BlizzardRegion | null,
    onCard: { card: MountedCard; wowFolder: string; branding: ShortcutBranding } | null,
  ): Promise<SetupEnd> {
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
        await makePrefix(this.deps.runner, compatData);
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
      return failure;
    }
    this.deps.prefixes.add(appId);
    return null;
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
   * Battle.net must be in its folder either way. Each poll also reads
   * Battle.net's install progress from the Agent's log (SetupProgress.ts)
   * for the run to show.
   */
  async #awaitSetup(compatData: string, run: Promise<RunOutcome>): Promise<void> {
    let ended: RunOutcome | null = null;
    void run.then((outcome) => (ended = outcome));
    for (let poll = 0; poll < SETUP_POLLS; poll++) {
      if (poll > 0) await this.deps.wait(SETUP_POLL_MS);
      // Set by the run's callback; TypeScript can't see that.
      const finished = ended as RunOutcome | null;
      if (finished) {
        throwIfNotStarted(finished);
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
      if (this.#setupProgress) {
        const progress = await readSetupProgress(compatData);
        if (progress) this.#setupProgress(progress);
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
}
