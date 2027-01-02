import { LaunchIcons, type LaunchIconRead } from "./wow/launch/LaunchIcons";
import { InstallationDetector } from "./wow/installation/InstallationDetector";
import { LaunchService, type LaunchWorld } from "./wow/launch/LaunchService";
import { localLaunchWorld } from "./wow/launch/LaunchProcesses";
import { installCards } from "./wow/install/InstallCards";
import { InstallWow } from "./wow/install/InstallWow";
import { heldClients } from "./wow/install/LeftClients";
import { WowFolders, type WowFoldersDeps } from "./wow/install/WowFolders";
import { CARD_DEVICES, cardName } from "./wow/cards/CardName";
import { Cards } from "./wow/cards/Cards";
import { Presence, type PresenceOptions } from "./wow/cards/Presence";
import { localPrefixRunner, localRunnerHost, steamClientFolder, type PrefixRunner } from "./wow/install/PrefixRunner";
import { resolveLaunchEntry } from "./wow/launch/LaunchEntries";
import { LinkedGameList } from "./wow/installation/LinkedGames";
import { detectPlayOwner } from "./wow/launch/PlayOwner";
/**
 * The engine's assembly: every service the RPC handlers use, wired from one
 * configuration, and the startup that runs before the first request.
 *
 * main.ts maps the environment to an EngineConfig (configFromEnv) and runs
 * it. Tests build the same engine in-process with their own folders,
 * network client and clock, and call methods through the contract.
 */

import { statfs } from "./wow/fs/disk";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MethodMap, MethodName, OperationResult } from "./api/contracts";
import { JsonlServer } from "./bridge/jsonl";
import { createStateStore, type SettingsChange } from "./wow/storage/StateStore";
import type { StageFs } from "./wow/fs/StageFs";
import { NetworkClient } from "./wow/net/network";
import { ArtworkDownloads } from "./wow/install/ArtworkDownloads";
import { ClientSizes } from "./wow/install/ClientSize";
import { patchStatus } from "./wow/install/PatchVersions";
import { ProviderRegistry } from "./wow/providers/provider-registry";
import { WowUpHubProvider } from "./wow/providers/wowup-hub/WowUpHubProvider";
import { TukUiAddonProvider } from "./wow/providers/tukui/TukUiAddonProvider";
import { CurseForgeProvider } from "./wow/providers/curseforge/CurseForgeProvider";
import { GitHubProvider } from "./wow/providers/github/GitHubProvider";
import { ForeverWowCraftProvider } from "./wow/fwc/ForeverWowCraftProvider";
import { ForeverWowCraft } from "./wow/fwc/ForeverWowCraft";
import { ForeverWowCraftHelper } from "./wow/fwc/Helper";
import { FWC_PLANS_FOLDER, PlansLibrary } from "./wow/fwc/plansLibrary";
import { Site } from "./wow/fwc/site";
import { DEFAULT_FWC_PIPE, Pipe } from "./wow/fwc/pipe";
import { systemClock } from "./wow/utils/clock";
import { PROVIDER_ID } from "./api/providers";
import { WowInterfaceProvider } from "./wow/providers/wowinterface/WowInterfaceProvider";
import { ZipProvider } from "./wow/providers/zip/ZipProvider";
import { ShortcutReadBack } from "./wow/install/ShortcutReadBack";
import { fetchBattleNetSetup } from "./wow/install/BattleNetInstaller";
import { FileProvider } from "./wow/providers/file/FileProvider";
import { CurseForgeAuthService } from "./wow/providers/curseforge/CurseForgeKeyAuth";
import { TradeSkillMasterData } from "./wow/tsm/TradeSkillMasterData";
import { TradeSkillMasterLedgerReader } from "./wow/tsm/Ledger";
import { GameTextures } from "./wow/textures/GameTextures";
import { watchLedger, type LedgerWatchOptions } from "./wow/tsm/LedgerWatch";
import { TradeSkillMasterAuth, TradeSkillMasterProvider } from "./wow/tsm/TradeSkillMasterAuth";
import { DownloadService } from "./wow/downloads/DownloadService";
import { AddonService, type ServiceEvents } from "./wow/addons/AddonService";
import { InstallationService } from "./wow/installation/InstallationService";
import { AvailabilityFollowUp } from "./wow/installation/AvailabilityFollowUp";
import { watchMounts, type MountWatchOptions } from "./wow/installation/MountWatch";
import { CardAdopt } from "./wow/install/CardAdopt";
import { Catalogue } from "./wow/catalogue/Catalogue";
import { getGameTypeForClientType } from "./wow/utils/gametype";
import { RecentErrorsBuffer } from "./diagnostics/RecentErrors";
import { UpdateToastGate } from "./wow/notifications/UpdateToastGate";
import { AddonUpdates } from "./wow/addons/AddonUpdates";
import { PluginUpdateCheck } from "./wow/notifications/PluginUpdateCheck";
import { UpdateStager } from "./wow/plugin/UpdateStager";
import { PrBuildList } from "./wow/plugin/PrBuildList";
import { PrBuildFollow } from "./wow/plugin/PrBuildFollow";
import { WtfBackupService } from "./wow/wtf/WtfBackupService";
import { WtfJobRunner, type WtfJobTarget } from "./wow/wtf/WtfJobRunner";
import { WtfStartupRecovery } from "./wow/wtf/WtfStartupRecovery";
import { flavorKeyFor, wtfPathFor } from "./wow/wtf/WtfPaths";
import { About } from "./about/About";
import type { HandlerDeps } from "./api/handlers/deps";
import { handlerTable } from "./api/handlers";

/** Where the engine reaches out. Unset optional ones fall back to each service's own default. */
export interface EngineUrls {
  /** The WowUp Hub's API and its addon pages share one host. */
  hub: string;
  /**
   * WoWDeck's own update check. Must end in `/releases/latest`: the Beta
   * channel lists the releases beside it, and PR state comes from the repo.
   */
  releases: string;
  /**
   * The PR builds list CI publishes on GitHub Pages from the `pr-builds`
   * branch (ADR 0010, docs/development.md "PR builds"); each build's zip
   * must be served from the same host.
   */
  prBuilds: string;
  /** TukUI's catalogue (api.tukui.org when unset). */
  tukui?: string;
  /** CurseForge's API (the provider's own default when unset). */
  curseForge?: string;
  /** The raw base FUNDING.yml and SUPPORTERS.md are fetched from (About's default when unset). */
  about?: string;
  /**
   * The ForeverWowCraft site the routes come from (DEFAULT_FWC_SITE when
   * unset). Set only by tests and device test runs, never by the UI.
   */
  fwcSite?: string;
  /**
   * The ForeverWowCraft pipe scans go to (DEFAULT_FWC_PIPE when unset). Set
   * only by tests and device test runs, pointed at a mock pipe; never by the
   * UI.
   */
  fwcPipe?: string;
}

/** The ForeverWowCraft site (upstream settings.SITE_URL). */
export const DEFAULT_FWC_SITE = "https://foreverwowcraft.com";

export interface EngineConfig {
  backendVersion: string;
  /** The plugin's own data folder: state, downloads, previews, default WTF backups. */
  dataDir: string;
  /** The home installation detection scans. */
  homeDir: string;
  urls: EngineUrls;
  /**
   * The bundled CurseForge key (main.py reads the packaged resource;
   * docs/curseforge-api-key.md). Absent in forks and dev builds: a
   * supported state, not an error (CurseForgeAuthService).
   */
  bundledCurseForgeKey?: string;
  /** The installed plugin's folder (main.py passes it); null outside Decky. */
  pluginDir: string | null;
  /** The plugin version Decky reports, recorded in WTF backups. */
  pluginVersion?: string;
  network: NetworkClient;
  now: () => number;
  /** The protocol stream (stdout by default). */
  out?: (line: string) => void;
  /** Process observation and launch asks; this machine's when unset (tests pass fake processes). */
  launchWorld?: LaunchWorld;
  /** Every process Install WoW starts; this machine's Steam Linux Runtime and Proton when unset. */
  prefixRunner?: PrefixRunner;
  /** How Install WoW waits between its polls; real timers unless tests advance a fake clock. */
  installWait?: (ms: number) => Promise<void>;
  /** How Install WoW reads a drive's filesystem and free space; statfs unless tests stand in a card formatted for Linux. */
  driveStats?: WowFoldersDeps["statfs"];
  /** Bounded launch artwork file reads; real filesystem unless overridden in tests. */
  launchIconRead?: LaunchIconRead;
  /** Atomic launch artwork publication; overridable for filesystem failure tests. */
  launchIconRename?: (from: string, to: string) => Promise<void>;
  /** Ledger watcher timers and process observation, overridable in fixture tests. */
  ledgerWatch?: LedgerWatchOptions;
  /** How a folder is checked and how long a drive gets to answer (Presence); overridable in fixture tests. */
  availability?: Pick<PresenceOptions, "isDirectory" | "timeoutMs" | "clock" | "devices">;
  /**
   * The removable media folder (/run/media when unset), its directory watch
   * and timers, overridable in fixture tests. Find WoW looks for cards in
   * it, and a mount or unmount there reads every installation's
   * availability again (installations.changed).
   */
  removableMedia?: MountWatchOptions;
  /** The filesystem state writes go through; the real one except in fault-injection tests. */
  fs?: StageFs;
  /**
   * The root DroidDeck's store launcher is looked for under (PlayOwner):
   * `/` when unset, a temporary folder in tests. Nothing else reads it.
   */
  systemRoot?: string;
}

export const DEFAULT_URLS: EngineUrls = {
  hub: "https://hub.wowup.io",
  releases: "https://api.github.com/repos/sigboe/wowdeck/releases/latest",
  prBuilds: "https://sigboe.github.io/wowdeck/index.json",
};

/** The configuration the environment describes (main.py and the integration tests set these). */
export function configFromEnv(env: Record<string, string | undefined>, backendVersion: string): EngineConfig {
  return {
    backendVersion,
    dataDir: env.WOWDECK_DATA_DIR ?? join(tmpdir(), "wowdeck"),
    homeDir: env.HOME ?? "/home/deck",
    urls: {
      hub: env.WOWDECK_HUB_URL ?? DEFAULT_URLS.hub,
      releases: env.WOWDECK_RELEASES_URL ?? DEFAULT_URLS.releases,
      prBuilds: env.WOWDECK_PR_BUILDS_URL ?? DEFAULT_URLS.prBuilds,
      tukui: env.WOWDECK_TUKUI_URL,
      curseForge: env.WOWDECK_CF_URL,
      about: env.WOWDECK_ABOUT_URL,
      fwcSite: env.WOWDECK_FWC_SITE_URL,
      fwcPipe: env.WOWDECK_FWC_PIPE_URL,
    },
    bundledCurseForgeKey: env.WOWDECK_BUNDLED_CURSEFORGE_API_KEY?.trim() || undefined,
    pluginDir: env.WOWDECK_PLUGIN_DIR ?? null,
    pluginVersion: env.DECKY_PLUGIN_VERSION,
    network: new NetworkClient(),
    now: Date.now,
  };
}

export interface Engine {
  server: JsonlServer;
  /** What the handlers were registered with. */
  deps: HandlerDeps;
  /** Call a method in-process, as the bridge would (JsonlServer.call). */
  call<K extends MethodName>(method: K, params: MethodMap[K]["params"]): Promise<MethodMap[K]["result"]>;
  /** Answer requests from `input` (stdin by default) until it closes. */
  serve(input?: AsyncIterable<Uint8Array>): Promise<void>;
}

/** The wired engine with nothing started: no scan, no recovery, no network. */
export function assembleEngine(config: EngineConfig): Engine & { start(): Promise<void> } {
  const { backendVersion, dataDir, homeDir, urls, network, now } = config;
  const server = new JsonlServer(config.out);
  const store = createStateStore(dataDir, config.fs);
  /**
   * The optional GitHub token (Options › Addon sources › GitHub), read live: a token saved
   * later in the session is picked up by the next request. The GitHub addon
   * source, the WoWDeck update check, its staging and About all share it.
   */
  const githubToken = (): string | undefined => store.settings.githubAccessToken ?? undefined;

  const registry = new ProviderRegistry();
  registry.register(new WowUpHubProvider(urls.hub, urls.hub, network));
  registry.register(new TukUiAddonProvider(network, urls.tukui));
  const curseForgeAuth = new CurseForgeAuthService(config.bundledCurseForgeKey, () => store.settings.curseApiKey ?? undefined);
  const curseForgeProvider = new CurseForgeProvider(
    network,
    () => curseForgeAuth.activeKey(),
    urls.curseForge,
    (key, err) => curseForgeAuth.recordNormalOutcome(key, err),
  );
  registry.register(curseForgeProvider);
  registry.register(new GitHubProvider(network, githubToken));
  // WoWDeck's kept ForeverWowCraft files, per installation: the Plans library is made from them.
  const fwcRoot = join(dataDir, "foreverwowcraft");
  const plansLibrary = new PlansLibrary(fwcRoot, () => installationService.list());
  // What WoWDeck names itself to ForeverWowCraft's pipe and site and to GitHub for its scanner.
  const fwcUserAgent = `WoWDeck/${config.pluginVersion ?? backendVersion} (Steam Deck)`;
  registry.register(
    new ForeverWowCraftProvider(network, githubToken, () => store.settings.foreverWowCraftConsentAt !== null, fwcUserAgent, plansLibrary),
  );
  registry.register(new WowInterfaceProvider(network));
  registry.register(new ZipProvider());
  registry.register(new FileProvider());
  const tsmAuth = new TradeSkillMasterAuth(dataDir, registry, undefined, undefined, network);
  const tsmProvider = new TradeSkillMasterProvider(tsmAuth);
  registry.register(tsmProvider);
  registry.attachStore(store);

  const recentErrors = new RecentErrorsBuffer();
  const addonEvents: ServiceEvents = {
    addonsChanged: (addonIds) => {
      server.emit("addons.changed", { addonIds });
      // Addon install/update/remove/ignore state changes only need a
      // cheap, local-only regen (no network) — safe to run on every
      // addon-state change regardless of which installation it touched.
      // See CompanionSyncCoordinator's own doc comment for why this is
      // always the cheap path, never the network-refreshing one.
      void companionCoordinator.regenerate();
    },
    operationResult: (result: OperationResult) => {
      // Surface recent failures in diagnostics — result.error is
      // already a short, pre-sanitized message (see AddonService's
      // existing error handling), never raw request/response bodies or
      // secrets. Not emitted on the wire: each action's own answer
      // carries its result.
      if (result.status === "failed" && result.error) {
        recentErrors.record(result.addonId ? `addon:${result.addonId}` : "addons.operation", result.error);
      }
    },
  };
  // What is there now, and on which card: the one answer the installations, the scans, the downloads and Play share.
  const presence = new Presence({ ...config.availability, homeDir, removableMedia: config.removableMedia?.root });
  // Removing an installation is a guarded turn of the addon gate. Its
  // found Steam games go with it, so Steam's pages hear the linked games too.
  const installationService: InstallationService = new InstallationService(
    store,
    (installationId, removeEntry): Promise<void> => service.removeInstallation(installationId, removeEntry),
    () => {
      addonEvents.addonsChanged([]);
      server.emit("linkedGames.changed", linkedGames.get());
    },
    presence,
    () => installWow.unfinishedClients(),
  );
  const service: AddonService = new AddonService(
    store,
    registry,
    new DownloadService(network, join(dataDir, "downloads")),
    addonEvents,
    installationService,
    // Previews unpack into the plugin's own data dir (like downloads), not
    // tmp: a big archive on the Deck must not land on a RAM-backed tmpfs.
    join(dataDir, "inspect"),
  );
  const tsmData = new TradeSkillMasterData(tsmAuth, tsmProvider, installationService, dataDir, (change) => server.emit("tradeskillmaster.changed", change));
  // ForeverWowCraft's helper part: the routes, while the source is on (GLOSSARY: Plans library).
  const fwcSending = `WoWDeck ${config.pluginVersion ?? backendVersion} (Steam Deck)`;
  const fwcOn = () => !!registry.usable(PROVIDER_ID.ForeverWowCraft);
  const fwcHelper = new ForeverWowCraftHelper({
    site: new Site(network, (urls.fwcSite ?? DEFAULT_FWC_SITE).replace(/\/+$/, ""), fwcUserAgent),
    // The one pipe for every Forever installation: one identity, registered at the first upload.
    pipe: new Pipe({
      network,
      base: (urls.fwcPipe ?? DEFAULT_FWC_PIPE).replace(/\/+$/, ""),
      userAgent: fwcUserAgent,
      helper: fwcSending,
      identityFile: join(fwcRoot, "identity.json"),
      sourceOn: fwcOn,
      now,
    }),
    helper: fwcSending,
    root: fwcRoot,
    clock: systemClock,
    now,
    on: fwcOn,
    installations: () => installationService.list(),
    reachable: async (installation) => (await installationService.availabilityOf(installation)) === "available",
    changed: () => server.emit("foreverwowcraft.changed", {}),
    watch: { watchDirectory: config.ledgerWatch?.watchDirectory, gameRunning: config.ledgerWatch?.gameRunning },
  });
  registry.enabledListeners.add(() => fwcHelper.sync());
  service.onFoldersChanged = (id, folders) => {
    tsmData.foldersChanged(id, folders);
    // A Plans library just installed gets the routes now, not at the next look.
    if (folders.includes(FWC_PLANS_FOLDER)) fwcHelper.soon();
  };
  const catalogue = new Catalogue(registry);
  const addonUpdates = new AddonUpdates(service, registry, store, {
    autoUpdated: (result) => server.emit("addons.autoUpdated", { result }),
    updateAllProgress: (progress) => server.emit("addons.updateAllProgress", progress),
    checking: (state) => server.emit("addons.checking", state),
    checkProgress: (progress) => server.emit("addons.checkProgress", progress),
  });
  const companionCoordinator = addonUpdates.companion;
  const updateToastGate = new UpdateToastGate(store, addonUpdates);

  // Reactions, wired here so the handlers only map params to calls.
  // A source that came or went only changes local state, and eligibility
  // (AddonUpdates.eligibleFor) reads provider.enabled live: a cheap
  // regen, no network call. Its addons, in every installation, now read
  // "Source off" or offer their updates again; no ids would mean "can't
  // say which", so a source without addons sends nothing.
  const sourceChanged = (name: string): void => {
    void companionCoordinator.regenerate();
    const addonIds = store.addons.all().filter((addon) => addon.providerName === name).map((addon) => addon.id);
    if (addonIds.length > 0) server.emit("addons.changed", { addonIds });
  };
  registry.enabledListeners.add(sourceChanged);
  store.settingsListeners.add(async ({ before, after }) => {
    if (after.curseApiKey === before.curseApiKey) return;
    // A newly configured (or removed) API key changes provider defaults.
    registry.refreshDefaults();
    // Re-validate and record the authoritative verdict, independent of
    // whatever Options' own pre-save providers.testApiKey check already
    // showed: this runs right after the new value is persisted (see
    // CurseForgeAuthService.setUserCheckResult on why that matters).
    if (after.curseApiKey) {
      await curseForgeAuth.recheck((key) => curseForgeProvider.testApiKey(key), after.curseApiKey);
    }
    sourceChanged(PROVIDER_ID.Curse);
  });
  // The fetched files (FUNDING.yml, SUPPORTERS.md) refresh only when the
  // update check below asks GitHub (ADR-0005), with the same optional
  // token, which FetchedFile sends to GitHub hosts only.
  const about = new About({
    pluginDir: config.pluginDir,
    dataDir,
    net: network,
    rawBaseUrl: urls.about,
    tokenProvider: githubToken,
  });
  const prBuilds = new PrBuildList(network, urls.prBuilds);
  // The PR channel's source (GLOSSARY: PR channel). A PR's own state comes from
  // the repo's API, unauthenticated: the repo is public, and no token ever
  // reaches a PR build's check.
  const prBuildFollow = new PrBuildFollow(prBuilds, network, urls.releases.replace(/\/releases\/latest$/, ""));
  const pluginUpdate = new PluginUpdateCheck(
    network,
    backendVersion,
    urls.releases,
    githubToken,
    // The once-a-day cap and the failure backoff live in settings, so a
    // restart inside the interval answers from the stored answer instead of
    // asking GitHub again, and a restarted engine still honours a backoff
    // window opened before it. The same store holds the toast gate's
    // shown-version mark (toastPending), so the once-per-release-version
    // promise survives engine restarts too.
    {
      read: () => store.settings.lastPluginUpdate,
      write: (snapshot) => store.updateSettings({ lastPluginUpdate: snapshot }),
      readBackoff: () => store.settings.pluginUpdateBackoff,
      writeBackoff: (backoff) => store.updateSettings({ pluginUpdateBackoff: backoff }),
      readToastShown: () => store.settings.pluginUpdateToastShownFor,
      writeToastShown: (version) => store.updateSettings({ pluginUpdateToastShownFor: version }),
      readLastRunVersion: () => store.settings.pluginUpdateLastRunVersion,
      writeLastRunVersion: (version) => store.updateSettings({ pluginUpdateLastRunVersion: version }),
      readStagedVersion: () => store.settings.pluginUpdateStagedVersion,
      writeStagedVersion: (version) => store.updateSettings({ pluginUpdateStagedVersion: version }),
      readChannel: () => store.settings.pluginUpdateChannel,
      writeChannel: (channel) => store.updateSettings({ pluginUpdateChannel: channel }),
      readPrChannel: () => store.settings.pluginUpdatePrChannel,
      writePrChannel: (pr) => store.updateSettings({ pluginUpdatePrChannel: pr }),
      readMoveToStableAfterRelease: () => store.settings.pluginMoveToStableAfterRelease,
    },
    { now, onGitHubAsk: () => void about.refresh(), prChannel: prBuildFollow },
  );
  const updateStager = new UpdateStager(
    network,
    pluginUpdate,
    githubToken,
    undefined,
    (event) => server.emit("system.downloadProgress", event),
    prBuilds,
  );

  const wtfService = new WtfBackupService({
    backupRoot: () => {
      const custom = store.settings.wtfBackupDir;
      return custom ? { path: custom, custom: true } : { path: join(dataDir, "wtf-backups"), custom: false };
    },
    pluginVersion: () => config.pluginVersion,
    deviceId: () => store.deviceId(),
    keepSnapshots: () => store.settings.wtfKeepSnapshots,
    now,
  });
  const wtfJobs = new WtfJobRunner(
    wtfService,
    {
      progress: (payload) => server.emit("wtf.progress", payload),
      completed: (payload) => {
        server.emit("wtf.completed", payload);
        // A recovery this job held off runs now (WtfStartupRecovery).
        void wtfRecovery.jobEnded().catch((err) => console.error(`[wtf] recovery after a job failed: ${String(err)}`));
      },
      failed: (code, message) => recentErrors.record("wtf", `${code}: ${message}`),
    },
    now,
  );
  function wtfJobTarget(installationId: string): WtfJobTarget {
    const installation = installationService.require(installationId);
    return {
      installationId: installation.id,
      flavor: flavorKeyFor(installation.location, getGameTypeForClientType(installation.clientType)),
      wtfPath: wtfPathFor(installation.location),
    };
  }
  // Heal what an interrupted backup or restore left behind (engine killed
  // mid-job, power loss, sleep): at startup, or when a folder that was out then is back.
  const wtfRecovery = new WtfStartupRecovery({
    recover: async (installation) => {
      if (wtfService.busy) return false;
      const { restoredPreviousWtf } = await wtfService.recover(wtfJobTarget(installation.id));
      if (restoredPreviousWtf) {
        console.error(`[wtf] restored the previous WTF folder of ${installation.displayName} after an interrupted restore`);
        recentErrors.record("wtf", "recovered: an interrupted restore was rolled back");
      }
      return true;
    },
    reachable: (installations) => installationService.reachable(installations),
    busy: () => wtfService.busy,
  });

  // A card out or back (GLOSSARY: Unavailable installation): the list
  // announced, and the work a returning folder makes up for, each only when
  // it was skipped while the folder was out. The WTF recovery goes first: it
  // starts in the same step as the flip, so a WTF job waits for it.
  const availabilityFollowUp = new AvailabilityFollowUp({
    listed: () => installationService.listed(),
    announce: (installations) => server.emit("installations.changed", { installations }),
    catchUp: async (installation) => {
      await wtfRecovery.resume(installation);
      await addonUpdates.resume(installation.id);
      await companionCoordinator.resume(installation.id);
    },
  });
  installationService.availabilityListeners.add((installation, availability) =>
    availabilityFollowUp.flipped(installation, availability));

  const steam = new InstallationDetector({ homeDir });
  // Checked once: DroidDeck doesn't come or go within an engine's session.
  const playOwner = detectPlayOwner(config.systemRoot ?? "/");
  const linkedGames = new LinkedGameList(
    store,
    () => installationService.list(),
    (games) => server.emit("linkedGames.changed", games),
    () => steam.steamShortcutAppIds(),
    playOwner,
  );
  const shortcutReadBack = new ShortcutReadBack(() => steam.steamHomes());
  const prefixRunner = config.prefixRunner ?? localPrefixRunner(localRunnerHost(homeDir, steam));
  // The card module (ADR 0025): every card question is asked here, and every card record kept here.
  const cards = new Cards({
    store,
    presence,
    cardName: (mount) => cardName(mount, CARD_DEVICES),
    runner: prefixRunner,
    shortcuts: shortcutReadBack,
    heldClients: (appId) => heldClients(store.installWowLeftClients(), appId),
    gettingReadyChanged: (list) => server.emit("install.cardsGettingReady", { cards: list }),
  });
  const launchIcons = new LaunchIcons(
    dataDir, config.launchIconRead, config.launchIconRename, (change) => server.emit("launch.iconChanged", change),
    async (prefix) => (await presence.folder(prefix)) === "available",
  );
  installationService.foundListeners.add(() => launchIcons.retryMissing());
  const launch = new LaunchService(
    // Only a linked game's page launches through WoWDeck (Show in Steam on).
    async (appId, preferredId) => linkedGames.isLinked(appId)
      ? resolveLaunchEntry(
        appId, await installationService.listed(), steam, launchIcons, presence, preferredId ?? store.settings.steamLaunchTargets[appId],
      )
      : null,
    config.launchWorld ?? localLaunchWorld(homeDir, () => steam.steamHomes(), undefined, (path) => presence.canonical(path)),
    (completion) => server.emit("launch.completed", completion),
    playOwner,
    // Only a linked game's page says which card to insert, as only its page launches.
    async (appId) => (linkedGames.isLinked(appId) ? cards.out(appId) : null),
  );
  const wowFolders = new WowFolders({ homeDir, playOwner, statfs: config.driveStats ?? statfs, cards });
  // Adopt (ADR 0021, 0025): a card set up on another machine gets its shortcut here.
  const cardAdopt = new CardAdopt({
    playOwner,
    cards,
    link: async (appId, wowFolder) => {
      await installationService.link(homeDir, { appId, folder: wowFolder });
      server.emit("installations.changed", { installations: await installationService.listed() });
    },
    prefixes: { add: (appId) => store.addInstallWowPrefix(appId) },
    replaced: (from, to) => void installWow.learn({ type: "replaced", from, to }),
  });
  const installWow: InstallWow = new InstallWow({
    runner: prefixRunner,
    // Steam keeps a shortcut's prefix in its own folder's library.
    compatRoot: async () => {
      const client = await steamClientFolder(steam);
      return client && join(client, "steamapps", "compatdata");
    },
    prefixes: { add: (appId) => store.addInstallWowPrefix(appId), has: (appId) => store.installWowPrefixes().includes(appId) },
    // Every card question is the card module's (#442), an install run's adopt of a card's own Battle.net too.
    cards: installCards(cards, wowFolders, cardAdopt),
    download: (event) => server.emit("install.download", event),
    run: (event) => server.emit("install.run", event),
    // Find WoW's own detection (foundListeners: linked games, update checks), then the list for My Addons.
    register: async (download) => {
      const installation = await installationService.register(homeDir, download);
      server.emit("installations.changed", { installations: await installationService.listed() });
      return installation && installation.id;
    },
    installations: {
      lists: (client) => installationService.lists(client),
      forget: async (client) => {
        if (await installationService.forget(client)) {
          server.emit("installations.changed", { installations: await installationService.listed() });
        }
      },
    },
    shortcuts: shortcutReadBack,
    steamShortcuts: () => steam.steamShortcuts(),
    fetchInstaller: (destination) => fetchBattleNetSetup(destination),
    wait: config.installWait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
    playOwner,
    homeDir,
    patchStatus: (product, timeoutMs) => patchStatus(network, product, timeoutMs),
    saved: { load: () => store.installWowDownload(), save: (saved) => store.setInstallWowDownload(saved) },
    leftClients: { load: () => store.installWowLeftClients(), save: (clients) => store.setInstallWowLeftClients(clients) },
    interrupted: { load: () => store.installWowInterrupted(), save: (clients) => store.setInstallWowInterrupted(clients) },
    savedRun: { load: () => store.installWowRun(), save: (run) => store.setInstallWowRun(run) },
  });
  const clientSizes = new ClientSizes({ network, playOwner });
  const artwork = new ArtworkDownloads({ network, playOwner, shortcuts: shortcutReadBack });
  // Every record holder of a path on a card hears where a card moved (#430), the client download too.
  cards.moveListeners.add((moves) => store.moveInstallWowFolders([...moves]));
  cards.moveListeners.add((moves) => installationService.move([...moves]));
  cards.markListeners.add((card) => installationService.marked(card));
  cards.moveListeners.add((moves) => installWow.learn({ type: "moved", moves }));
  const deps: HandlerDeps = {
    installWow,
    wowFolders,
    cardAdopt,
    cards,
    clientSizes,
    artwork,
    launch,
    shortcutReadBack,
    linkedGames,
    fwc: new ForeverWowCraft({
      store,
      registry,
      installations: installationService,
      addons: service,
      changed: () => server.emit("foreverwowcraft.changed", {}),
      gameStatus: () => wtfService.gameStatus(),
      backupWtf: (installation) => wtfService.createBackup(wtfJobTarget(installation.id), { kind: "auto" }),
      routes: (installationId) => fwcHelper.routes(installationId),
      scans: (installationId) => fwcHelper.scans(installationId),
      identity: { has: () => fwcHelper.hasIdentity(), forget: () => fwcHelper.forgetIdentity() },
    }),
    tsmAuth,
    tsmData,
    tsmLedger: new TradeSkillMasterLedgerReader({ gameRunning: config.ledgerWatch?.gameRunning, now }),
    gameTextures: new GameTextures(),
    backendVersion,
    homeDir,
    store,
    registry,
    service,
    catalogue,
    installationService,
    companionCoordinator,
    addonUpdates,
    updateToastGate,
    pluginUpdate,
    updateStager,
    prBuilds,
    curseForgeAuth,
    curseForgeProvider,
    wtfService,
    wtfJobs,
    wtfJobTarget,
    wtfRecovery,
    recentErrors,
    about,
  };
  server.handle(handlerTable(deps));

  /**
   * Detect, then recover, before the first request is served. Neither step
   * is fatal. There is no unconditional update refresh here: "plugin loads"
   * is owned by the frontend's own notifications.checkUpdateToast, which
   * is rate-limited to once a day.
   */
  async function start(): Promise<void> {
    void tsmAuth.restore();
    // Install WoW's download an earlier engine saved: in place before the
    // first request, its Agent work carried on in the background. Never throws.
    await installWow.restore().catch(() => {
      console.error(JSON.stringify({ component: "install", restore: "failed" }));
    });
    // A card relabelled while no engine ran follows it before anything reads its records; then an adopted
    // card's setup an earlier engine left going runs again, in the background. Never throws.
    await cards.start();
    // One health check at startup, not on every screen open; fire and
    // forget so a slow CurseForge never delays the first answer. The
    // bundled key reads "unvalidated" (a real, reportable state) until
    // this resolves.
    void curseForgeAuth.recheck((key) => curseForgeProvider.testApiKey(key));
    // Discovery also refreshes Steam attachments while the QAM is closed. It never opts into updates.
    try {
      await installationService.scan(homeDir);
      // Forget added and removed games deleted from Steam since the last run.
      await linkedGames.forgetDeleted();
    } catch {
      console.error(JSON.stringify({ component: "installation-detection", reason: "startup-scan-failed" }));
    }
    // From here on, a detection or a manual add may bring an installation
    // with no update metadata yet: check every installation, fire-and-forget
    // so the answer isn't held up by every installation's provider calls.
    // The startup scan above starts no check (see this function's comment).
    installationService.foundListeners.add(() => void addonUpdates.checkAll());
    // The frontend reads the linked games once the engine serves; later
    // scans tell it what changed.
    installationService.foundListeners.add(() => linkedGames.scanned());
    // With ForeverWowCraft on, the helper looks at the site now and on its schedule,
    // and watches every Forever installation's saved files, the ones found later too.
    fwcHelper.sync();
    installationService.foundListeners.add(() => fwcHelper.sync());
    // Heal what an interrupted backup or restore left behind, in every
    // installation just found whose folder can be reached: an unavailable
    // one's waits until its folder is back (wtfRecovery).
    try {
      const swept = await wtfService.sweepPartials();
      await wtfRecovery.atStartup(installationService.list());
      if (swept > 0) {
        console.error(`[wtf] removed ${swept} unfinished backup file(s)`);
      }
    } catch (err) {
      console.error(`[wtf] startup recovery failed: ${String(err)}`);
    }
  }

  async function serve(input?: AsyncIterable<Uint8Array>): Promise<void> {
    let watched: { id: string; location: string; close(): void } | undefined;
    function watchSelection(): void {
      const active = installationService.ensureSelection();
      if (watched && active?.id === watched.id && active.location === watched.location) return;
      watched?.close();
      watched = active ? {
        id: active.id,
        location: active.location,
        close: watchLedger(active, () => server.emit("tradeskillmaster.ledgerChanged", {
          installationId: active.id,
        }), {
          ...config.ledgerWatch,
          // The availability check, bounded by a timeout: a dead mount never blocks the poll.
          // Asked of the list's entry now: it may have learned its card, or moved with it, since the watch began.
          reachable: async () => {
            const current = installationService.list().find((i) => i.id === active.id && i.location === active.location);
            return current !== undefined && (await installationService.availabilityOf(current)) === "available";
          },
        }),
      } : undefined;
    }
    const afterSettings = ({ before, after }: SettingsChange) => {
      if (before.selectedInstallationId !== after.selectedInstallationId) watchSelection();
    };
    store.settingsListeners.add(afterSettings);
    installationService.foundListeners.add(watchSelection);
    // A drive mounted or unmounted: read every installation's availability
    // again, and wait for what a flip starts: the announcement and the work
    // a returning folder makes up for.
    const closeMounts = watchMounts(async () => {
      // A recorded card at a new mount path: its installations move before their availability is read.
      await cards.follow().catch(() => {
        console.error(JSON.stringify({ component: "install", cardMove: "failed" }));
      });
      // A client download waiting for its card resumes now, not at the next gameplay report (#438).
      installWow.learn({ type: "mounts" });
      const scanned = await installationService.recheck().catch(() => false);
      if (scanned) server.emit("installations.changed", { installations: await installationService.listed() });
      await availabilityFollowUp.settled();
      // A card set up on another machine came in: the frontend adopts it (ADR 0021, 0025).
      const adoptable = await cardAdopt.adoptable().catch(() => ({ cards: [] }));
      if (adoptable.cards.length > 0) server.emit("install.adoptable", adoptable);
      // Its shortcut still points at the old path: the frontend rewrites it.
      const moved = await cards.moved().catch(() => ({ cards: [] }));
      if (moved.cards.length > 0) server.emit("install.cardsMoved", moved);
    }, config.removableMedia);
    // A drive that was too slow to count as there answered after all, also while the engine started: everything above looks again.
    const stopLate = presence.onLate(closeMounts.again);
    // A card mounted while the engine started, before the watch began, made no event: the download looks once (#438).
    void closeMounts.ready.then(() => installWow.learn({ type: "mounts" }));
    try {
      watchSelection();
      await server.run(input);
    } finally {
      store.settingsListeners.delete(afterSettings);
      installationService.foundListeners.delete(watchSelection);
      stopLate();
      watched?.close();
      closeMounts();
    }
  }

  return {
    server,
    deps,
    call: (method, params) => server.call(method, params),
    serve,
    start,
  };
}

/** The assembled engine after startup (detect, then recover), ready to serve. */
export async function startEngine(config: EngineConfig): Promise<Engine> {
  const { start, ...engine } = assembleEngine(config);
  await start();
  return engine;
}

/** Start the engine, then serve `input` (stdin by default) until it closes. */
export async function runEngine(config: EngineConfig, input?: AsyncIterable<Uint8Array>): Promise<void> {
  const engine = await startEngine(config);
  await engine.serve(input);
}
