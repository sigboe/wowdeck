/**
 * JSON-file persistence for engine state (addons, installations, settings).
 * Replaces WowUp's electron-store usage (AGENTS.md rule: reimplement, tiny).
 */

import { join } from "node:path";
import { mkdirSync, readFileSync, rmSync } from "../fs/disk";
import type { PluginSettings } from "../../api/contracts";
import { defaultSettings, hasLegacySteamSettings, migrateLegacySteamSettings, normalizeStoredSettings } from "./settings";
import type { RemovedInstallation, WowAddon, WowInstallation } from "../models";
import { detectedSteamGames } from "../installation/LinkedGames";
import { AddonRecords, type AddonCommitEvidence, type AddonRecordsState, normalizeCommitEvidence } from "../addons/AddonRecords";
import { realStageFs, type FsStage, type StageFs } from "../fs/StageFs";
import { UNREADABLE_STATE_MARKER } from "../addons/TransactionMarker";
import { readSavedDownload, type SavedDownload } from "../install/ClientDownload";
import { readSavedRun, type SavedRun } from "../install/InstallRun";
import { type InterruptedClient, readInterruptedClients } from "../install/InterruptedClients";
import { type LeftClient, readLeftClients } from "../install/LeftClients";
import { type FolderMove, movedPath } from "../cards/FolderMove";
import { isShortcutAppId } from "../install/Shapes";

/** One settings write: the settings before and after it. */
export interface SettingsChange {
  before: PluginSettings;
  after: PluginSettings;
}

export interface EngineState {
  installations: WowInstallation[];
  /** Installations the player removed (RemovedInstallation); absent in older files. */
  removedInstallations?: RemovedInstallation[];
  addons: WowAddon[];
  settings: PluginSettings;
  /** Commit evidence of addon transactions not yet cleaned up (AddonRecords.commit); absent in older files. */
  addonCommits?: AddonCommitEvidence[];
  /**
   * Markers of addon transactions not yet resolved (AddonTransaction), kept
   * exactly as stored: a marker this build can't read must still block, so
   * nothing here is dropped on load. Absent in older files.
   */
  addonTransactions?: unknown[];
  /** Random id of this plugin install, generated on first use. Not derived from hardware or hostname. */
  deviceId?: string;
  /**
   * The Steam shortcuts whose Proton prefix Install WoW made, or whose
   * existing Battle.net the player chose (an install run through it). ADR 0020:
   * the engine runs Blizzard's programs only in those. Absent in older
   * files and until the first one.
   */
  installWowPrefixes?: number[];
  /**
   * The WoW folders Install WoW downloaded a client into, each with the
   * Battle.net shortcut it ran in: detection searches each and links what it
   * finds to that shortcut, on every scan (InstallationDetector
   * `shortcutFolders`). Absent in older files and until the first one.
   */
  installWowFolders?: InstallWowFolder[];
  /**
   * The Battle.nets Install WoW set up on a card (ADR 0025), each shortcut
   * with the mount of the card its prefix is on and the card id in the
   * card's marker (CardMarker): that shortcut's prefix is
   * `<mount>/WoWDeck/prefix`, never `compatdata/<appid>`. Absent in older
   * files and until the first one.
   */
  installWowCards?: InstallWowCard[];
  /**
   * The adopted cards' shortcuts whose Battle.net WoWDeck is still getting
   * ready (Cards): an engine that stops mid-setup runs it again at its
   * next start. Absent when none is.
   */
  installWowCardsGettingReady?: number[];
  /**
   * Install WoW's client download while it runs or waits paused, saved on
   * every phase change so an engine restart or a reboot carries it on
   * (ClientDownload: SavedDownload). Absent when none runs.
   */
  installWowDownload?: SavedDownload;
  /**
   * The clients a cancel or a handoff removed from a WoW folder that
   * Blizzard's Agent may still hold (LeftClients): the next Agent start in
   * that Battle.net has it forget them. Absent when there are none.
   */
  installWowLeftClients?: LeftClient[];
  /**
   * The client downloads WoWDeck gave up that Blizzard's Agent still holds,
   * with the drive each went to (InterruptedClients). Absent when there are none.
   */
  installWowInterrupted?: InterruptedClient[];
  /**
   * Install WoW's install run while it runs, before its download starts
   * (InstallRun, SavedRun): an engine restart carries it on. Absent when none runs.
   */
  installWowRun?: SavedRun;
}

/** A WoW folder Install WoW downloaded into, and its Battle.net shortcut (EngineState.installWowFolders). */
export interface InstallWowFolder {
  appId: number;
  folder: string;
}

/** A card Battle.net's shortcut, the mount of its card and its card id (EngineState.installWowCards). */
export interface InstallWowCard {
  appId: number;
  mount: string;
  /** The card id in the card's marker; absent in entries from before markers. */
  cardId?: string;
  /**
   * The name WoWDeck showed for the card when it was recorded (GLOSSARY:
   * Card), so Play can name it while it is out (#420); absent in entries
   * from before names.
   */
  name?: string;
}

export class StateStore {
  #state: EngineState | null = null;

  /** The addon records; the only way to read or change them. */
  readonly addons = new AddonRecords(
    () => this.load(),
    (next, purpose) => this.#writeAddons(next, purpose),
  );

  constructor(
    private statePath: string,
    /** The filesystem addon state writes and addon transactions go through. */
    readonly fs: StageFs = realStageFs,
  ) {}

  load(): EngineState {
    if (this.#state) {
      return this.#state;
    }
    let text: string;
    try {
      text = readFileSync(this.statePath, "utf-8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        this.#state = { installations: [], addons: [], settings: defaultSettings() };
        return this.#state;
      }
      // Whatever it holds may include markers: block, and keep it as it is.
      return this.#unverifiable(`unreadable (${(err as NodeJS.ErrnoException).code ?? "error"})`);
    }
    try {
      const parsed = JSON.parse(text) as Partial<EngineState>;
      // Files from older builds carry keys nothing reads any more; drop them
      // here so the next save doesn't write them back. Settings keep only
      // known keys, each made valid (settings.ts).
      type LegacyAddon = WowAddon & { autoUpdateEnabled?: unknown };
      const installations = parsed.installations ?? [];
      // Read defensively: a throw here would read as a damaged file.
      const found = new Set(detectedSteamGames(installations).keys());
      this.#state = {
        installations,
        ...removedFrom(parsed.removedInstallations),
        addons: (parsed.addons ?? []).map(({ autoUpdateEnabled: _auto, ...addon }: LegacyAddon) => addon),
        settings: normalizeStoredSettings(migrateLegacySteamSettings(parsed.settings, found)),
        ...commitsFrom(parsed.addonCommits),
        ...transactionsFrom(parsed.addonTransactions),
        ...(typeof parsed.deviceId === "string" && parsed.deviceId ? { deviceId: parsed.deviceId } : {}),
        ...prefixesFrom(parsed.installWowPrefixes),
        ...foldersFrom(parsed.installWowFolders),
        ...cardsFrom(parsed.installWowCards),
        ...gettingReadyFrom(parsed.installWowCardsGettingReady),
        ...downloadFrom(parsed.installWowDownload),
        ...leftClientsFrom(parsed.installWowLeftClients),
        ...interruptedFrom(parsed.installWowInterrupted),
        ...runFrom(parsed.installWowRun),
      };
      // The migration runs once: its result is written now, so the next
      // load finds no old keys to migrate again.
      if (hasLegacySteamSettings(parsed.settings)) {
        this.#persistLogged(this.#state);
      }
    } catch {
      // A file that never named a marker can't have held one: start afresh,
      // as older builds did. One that did can't be read as "no markers".
      if (text.includes(`"addonTransactions"`)) {
        return this.#unverifiable("damaged");
      }
      this.#state = { installations: [], addons: [], settings: defaultSettings() };
    }
    return this.#state;
  }

  /** Why the state file is kept as it is (never written this run), or null when it was read. */
  #unverified: string | null = null;

  /**
   * A state file that exists but can't be read may hold transaction
   * markers. It isn't an absent one: this run starts from an empty state
   * holding one unreadable marker (UNREADABLE_STATE_MARKER), which names no
   * installation and so blocks every installation, and nothing is written
   * over the file, so the next run finds it as it is.
   */
  #unverifiable(reason: string): EngineState {
    console.error(`[store] state file ${reason}; kept as it is, addon changes refused`);
    this.#unverified = reason;
    this.#state = {
      installations: [],
      addons: [],
      settings: defaultSettings(),
      addonTransactions: [{ ...UNREADABLE_STATE_MARKER }],
    };
    return this.#state;
  }

  /**
   * Identifies this install (random, created once, persisted). Written into WTF backups so a restore
   * can tell "made on this device" from "made on another computer". Wiping the plugin's data creates a
   * new id, after which older own backups look foreign — the safe direction.
   */
  deviceId(): string {
    const state = this.load();
    if (!state.deviceId) {
      state.deviceId = crypto.randomUUID();
      void this.persist();
    }
    return state.deviceId;
  }

  /** The shortcuts whose prefix Install WoW made or the player chose (EngineState.installWowPrefixes). */
  installWowPrefixes(): number[] {
    return [...(this.load().installWowPrefixes ?? [])];
  }

  /** Register a prefix Install WoW made or the player chose; written at once, like the device id. */
  addInstallWowPrefix(appId: number): void {
    const state = this.load();
    if (state.installWowPrefixes?.includes(appId)) return;
    state.installWowPrefixes = [...(state.installWowPrefixes ?? []), appId];
    void this.persist();
  }

  /** The WoW folders Install WoW downloaded into (EngineState.installWowFolders). */
  installWowFolders(): InstallWowFolder[] {
    return (this.load().installWowFolders ?? []).map((entry) => ({ ...entry }));
  }

  /** Record a WoW folder Install WoW downloaded into, once per shortcut and folder; written at once, like the prefixes. */
  addInstallWowFolder(entry: InstallWowFolder): void {
    const state = this.load();
    const known = state.installWowFolders ?? [];
    if (known.some(({ appId, folder }) => appId === entry.appId && folder === entry.folder)) return;
    state.installWowFolders = [...known, { appId: entry.appId, folder: entry.folder }];
    void this.persist();
  }

  /**
   * Move the WoW folders a card took to a new mount path (Cards.follow): each
   * folder `from`, or one below it, is recorded at `to` instead, all at
   * once, so two cards that swapped paths swap their folders.
   */
  moveInstallWowFolders(moves: FolderMove[]): void {
    const state = this.load();
    if (!state.installWowFolders?.length) return;
    state.installWowFolders = state.installWowFolders.map((entry) => ({ ...entry, folder: movedPath(entry.folder, moves, (move) => move.appIds.includes(entry.appId)) ?? entry.folder }));
    void this.persist();
  }

  /** The card Battle.nets' shortcuts and their cards (EngineState.installWowCards). */
  installWowCards(): InstallWowCard[] {
    return (this.load().installWowCards ?? []).map((entry) => ({ ...entry }));
  }

  /** The card shortcut `appId` belongs to; undefined when it is no card Battle.net's. */
  installWowCard(appId: number): InstallWowCard | undefined {
    const entry = this.load().installWowCards?.find((card) => card.appId === appId);
    return entry && { ...entry };
  }

  /** Record the card a card Battle.net's shortcut belongs to (one per shortcut); written at once, like the prefixes. */
  addInstallWowCard(appId: number, mount: string, cardId: string, name: string): void {
    const state = this.load();
    const known = state.installWowCards ?? [];
    const same = (entry: InstallWowCard) =>
      entry.appId === appId && entry.mount === mount && entry.cardId === cardId && entry.name === name;
    if (known.some(same)) return;
    state.installWowCards = [...known.filter((entry) => entry.appId !== appId), { appId, mount, cardId, name }];
    void this.persist();
  }

  /** Forget shortcut `appId`'s card record (a removed shortcut Find WoW replaced); written at once, like the prefixes. */
  removeInstallWowCard(appId: number): void {
    const state = this.load();
    if (!state.installWowCards?.some((entry) => entry.appId === appId)) return;
    state.installWowCards = state.installWowCards.filter((entry) => entry.appId !== appId);
    void this.persist();
  }

  /** The adopted cards' shortcuts still getting ready (EngineState.installWowCardsGettingReady). */
  installWowCardsGettingReady(): number[] {
    return [...(this.load().installWowCardsGettingReady ?? [])];
  }

  /** Mark or clear an adopted card's shortcut as getting ready; written at once, like the prefixes. */
  setInstallWowCardGettingReady(appId: number, gettingReady: boolean): void {
    const state = this.load();
    const known = state.installWowCardsGettingReady ?? [];
    if (known.includes(appId) === gettingReady) return;
    const next = gettingReady ? [...known, appId] : known.filter((id) => id !== appId);
    if (next.length) state.installWowCardsGettingReady = next;
    else delete state.installWowCardsGettingReady;
    void this.persist();
  }

  /** Install WoW's saved client download (EngineState.installWowDownload), or null. */
  installWowDownload(): SavedDownload | null {
    const saved = this.load().installWowDownload;
    return saved ? structuredClone(saved) : null;
  }

  /**
   * Save the client download, or clear it with null; written at once
   * (write-to-temp + rename, so a crash mid-write leaves the one before).
   */
  setInstallWowDownload(saved: SavedDownload | null): void {
    const state = this.load();
    if (saved) state.installWowDownload = structuredClone(saved);
    else delete state.installWowDownload;
    void this.persist();
  }

  /** The clients the Agent may still hold (EngineState.installWowLeftClients). */
  installWowLeftClients(): LeftClient[] {
    return structuredClone(this.load().installWowLeftClients ?? []);
  }

  /** Save the clients the Agent may still hold; none clears the field. Written at once. */
  setInstallWowLeftClients(clients: LeftClient[]): void {
    const state = this.load();
    if (clients.length) state.installWowLeftClients = structuredClone(clients);
    else delete state.installWowLeftClients;
    void this.persist();
  }

  /** The downloads given up that the Agent still holds (EngineState.installWowInterrupted). */
  installWowInterrupted(): InterruptedClient[] {
    return structuredClone(this.load().installWowInterrupted ?? []);
  }

  /** Save the downloads given up that the Agent still holds; none clears the field. Written at once. */
  setInstallWowInterrupted(clients: InterruptedClient[]): void {
    const state = this.load();
    if (clients.length) state.installWowInterrupted = structuredClone(clients);
    else delete state.installWowInterrupted;
    void this.persist();
  }

  /** Install WoW's saved install run (EngineState.installWowRun), or null. */
  installWowRun(): SavedRun | null {
    const saved = this.load().installWowRun;
    return saved ? structuredClone(saved) : null;
  }

  /** Save the install run, or clear it with null; written at once. */
  setInstallWowRun(run: SavedRun | null): void {
    const state = this.load();
    if (run) state.installWowRun = structuredClone(run);
    else delete state.installWowRun;
    void this.persist();
  }

  get settings(): PluginSettings {
    return this.load().settings;
  }

  /**
   * Called after every settings write, whoever made it, with the settings
   * before and after. A listener may return a promise: saveSettings waits
   * for it, updateSettings does not.
   */
  readonly settingsListeners = new Set<(change: SettingsChange) => void | Promise<void>>();

  /**
   * Write settings; subscribers react in the background. An engine-made
   * write the file doesn't take is logged and kept in memory (persist).
   */
  updateSettings(patch: Partial<PluginSettings>): PluginSettings {
    const { settings, reactions } = this.#writeSettings(patch, (next) => this.#persistLogged(next));
    reactions.catch(() => console.error(JSON.stringify({ component: "settings", reason: "subscriber-failed" })));
    return settings;
  }

  /**
   * Write settings, then wait until every subscriber has reacted
   * (settings.set). Throws when the state file can't be written, leaving
   * memory as it was and no subscriber called: what the player saved must
   * be what a restart reads.
   */
  async saveSettings(patch: Partial<PluginSettings>): Promise<PluginSettings> {
    const { settings, reactions } = this.#writeSettings(patch, (next) => {
      try {
        this.#write(next);
      } catch (err) {
        console.error(JSON.stringify({ component: "settings", reason: "write-failed", error: String(err) }));
        throw new Error("The settings file couldn't be written");
      }
    });
    await reactions;
    return settings;
  }

  /** `persist` writes the state with the new settings; memory takes them only once it returns. */
  #writeSettings(
    patch: Partial<PluginSettings>,
    persist: (next: EngineState) => void,
  ): { settings: PluginSettings; reactions: Promise<unknown> } {
    const state = this.load();
    const before = state.settings;
    const after = { ...before, ...patch };
    persist({ ...state, settings: after });
    state.settings = after;
    const change = { before, after };
    const reactions = [...this.settingsListeners].map((listener) => {
      try {
        return Promise.resolve(listener(change));
      } catch (err) {
        return Promise.reject(err);
      }
    });
    return { settings: after, reactions: Promise.all(reactions) };
  }

  get installations(): WowInstallation[] {
    return this.load().installations;
  }

  /** Installations the player removed; empty when there are none. */
  get removedInstallations(): RemovedInstallation[] {
    return this.load().removedInstallations ?? [];
  }

  /** Write the installation list and, when given, the removed list with it in one write. */
  setInstallations(installations: WowInstallation[], removed?: RemovedInstallation[]): void {
    const state = this.load();
    state.installations = installations;
    if (removed) state.removedInstallations = removed;
    void this.persist();
  }

  /**
   * Write an addon record change: the current state with `next` in place,
   * written atomically; memory takes `next` only once the write succeeded.
   * Throws when the write fails, leaving both file and memory as they were.
   */
  #writeAddons(next: AddonRecordsState, purpose: "records" | "marker"): void {
    const state = this.load();
    this.#write({ ...state, ...next }, purpose === "marker" ? ["marker.write", "marker.replace"] : undefined);
    state.addons = next.addons;
    state.addonCommits = next.addonCommits;
    state.addonTransactions = next.addonTransactions;
  }

  #writes = 0;

  /** Write-to-temp + rename of `state`; throws on failure, removing the temp copy. */
  #write(state: EngineState, [writeStage, replaceStage]: [FsStage, FsStage] = ["state.write", "state.replace"]): void {
    const { addonCommits, addonTransactions, removedInstallations, ...rest } = state;
    // Written only when there is evidence, a marker or a removed
    // installation, so a state file without them keeps its shape.
    const stored = {
      ...rest,
      ...(removedInstallations?.length && { removedInstallations }),
      ...(addonCommits?.length && { addonCommits }),
      ...(addonTransactions?.length && { addonTransactions }),
    };
    if (this.#unverified) {
      throw new Error(`The state file is ${this.#unverified}, so it isn't replaced`);
    }
    const tmp = `${this.statePath}.tmp-${process.pid}-${(this.#writes += 1)}`;
    try {
      this.fs.writeFileSync(writeStage, tmp, JSON.stringify(stored, null, 2));
      this.fs.renameSync(replaceStage, tmp, this.statePath);
    } catch (err) {
      rmSync(tmp, { force: true });
      throw err;
    }
  }

  /**
   * Persist synchronously to the state file via write-to-temp + rename.
   *
   * The state is small (KBs) and correctness depends on durability across
   * process exits: the engine may be killed (plugin reload) at any moment
   * and a queued async write would lose the most recent mutation — e.g. the
   * selected installation. Sync writes keep the file consistent
   * with memory at all times; rename keeps each write atomic.
   *
   * Installations, the device id and engine-made settings writes go through
   * here, which logs a failed write and carries on; `settings.set`
   * (`saveSettings`) and addon record writes report theirs.
   */
  persist(): Promise<void> {
    this.#persistLogged(this.load());
    return Promise.resolve();
  }

  #persistLogged(state: EngineState): void {
    try {
      this.#write(state);
    } catch (err) {
      console.error(`[store] persist failed: ${String(err)}`);
    }
  }
}

/**
 * Stored markers, exactly as stored. Something there that isn't a list is
 * kept as one unreadable marker, so it blocks rather than reads as none.
 */
function transactionsFrom(stored: unknown): Pick<EngineState, "addonTransactions"> {
  if (stored === undefined || stored === null) {
    return {};
  }
  const markers = Array.isArray(stored) ? (stored as unknown[]) : [stored];
  return markers.length ? { addonTransactions: markers } : {};
}

/** Stored Install WoW prefixes, anything but a shortcut appid dropped; nothing when there are none. */
function prefixesFrom(stored: unknown): Pick<EngineState, "installWowPrefixes"> {
  const appIds = (Array.isArray(stored) ? stored : []).filter(
    (appId): appId is number => isShortcutAppId(appId),
  );
  return appIds.length ? { installWowPrefixes: appIds } : {};
}

/** Stored Install WoW folders, anything but an absolute folder with a shortcut appid dropped; nothing when there are none. */
function foldersFrom(stored: unknown): Pick<EngineState, "installWowFolders"> {
  const folders = (Array.isArray(stored) ? stored : []).filter(
    (entry): entry is InstallWowFolder =>
      typeof entry === "object" &&
      entry !== null &&
      isShortcutAppId(entry.appId) &&
      typeof entry.folder === "string" &&
      entry.folder.startsWith("/"),
  ).map(({ appId, folder }) => ({ appId, folder }));
  return folders.length ? { installWowFolders: folders } : {};
}

/** Stored card Battle.nets, anything but a shortcut appid with an absolute mount dropped; nothing when there are none. */
function cardsFrom(stored: unknown): Pick<EngineState, "installWowCards"> {
  const cards = (Array.isArray(stored) ? stored : []).filter(
    (entry): entry is InstallWowCard =>
      typeof entry === "object" &&
      entry !== null &&
      isShortcutAppId(entry.appId) &&
      typeof entry.mount === "string" &&
      entry.mount.startsWith("/"),
  ).map(({ appId, mount, cardId, name }) => ({
    appId,
    mount,
    ...(typeof cardId === "string" && cardId ? { cardId } : {}),
    ...(typeof name === "string" && name ? { name } : {}),
  }));
  return cards.length ? { installWowCards: cards } : {};
}

/** Stored shortcuts getting ready, anything but a shortcut appid dropped; nothing when there are none. */
function gettingReadyFrom(stored: unknown): Pick<EngineState, "installWowCardsGettingReady"> {
  const appIds = (Array.isArray(stored) ? stored : []).filter((appId): appId is number => isShortcutAppId(appId));
  return appIds.length ? { installWowCardsGettingReady: appIds } : {};
}

/** A stored client download, dropped when damaged; nothing when there is none. */
function downloadFrom(stored: unknown): Pick<EngineState, "installWowDownload"> {
  const saved = stored === undefined ? null : readSavedDownload(stored);
  return saved ? { installWowDownload: saved } : {};
}

/** A stored install run, dropped when damaged; nothing when there is none. */
function runFrom(stored: unknown): Pick<EngineState, "installWowRun"> {
  const saved = stored === undefined ? null : readSavedRun(stored);
  return saved ? { installWowRun: saved } : {};
}

/** Stored left clients, malformed entries dropped; nothing when there are none. */
function leftClientsFrom(stored: unknown): Pick<EngineState, "installWowLeftClients"> {
  const clients = readLeftClients(stored);
  return clients.length ? { installWowLeftClients: clients } : {};
}

/** Stored interrupted clients, malformed entries dropped; nothing when there are none. */
function interruptedFrom(stored: unknown): Pick<EngineState, "installWowInterrupted"> {
  const clients = readInterruptedClients(stored);
  return clients.length ? { installWowInterrupted: clients } : {};
}

/** Stored removed installations, malformed entries dropped; nothing when there are none. */
function removedFrom(stored: unknown): Pick<EngineState, "removedInstallations"> {
  const removed = (Array.isArray(stored) ? stored : []).filter(
    (entry: Partial<RemovedInstallation> | null): entry is RemovedInstallation =>
      typeof entry?.id === "string" && entry.id !== "" &&
      typeof entry.location === "string" &&
      typeof entry.displayName === "string" &&
      typeof entry.clientType === "number",
  );
  return removed.length ? { removedInstallations: removed } : {};
}

/** Stored commit evidence, malformed entries dropped; nothing when there is none. */
function commitsFrom(stored: unknown): Pick<EngineState, "addonCommits"> {
  const commits = Array.isArray(stored)
    ? stored.map(normalizeCommitEvidence).filter((c): c is AddonCommitEvidence => c !== null)
    : [];
  return commits.length ? { addonCommits: commits } : {};
}

/** The engine's store under `dataDir`; `fs` is the real filesystem except in fault-injection tests. */
export function createStateStore(dataDir: string, fs: StageFs = realStageFs): StateStore {
  mkdirSync(dataDir, { recursive: true });
  return new StateStore(join(dataDir, "state.json"), fs);
}
