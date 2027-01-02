import type {
  Addon,
  GameType,
  Installation,
  InstallationPreferences,
  RecoveryRetryResult,
  RecoveryVerifyResult,
  StateFileRecoveryStatus,
  ReleaseChannel,
  SearchResult,
  UpdateAllProgress,
} from "./types";
import { createStore, type Store } from "./store";
import {
  createAddonActions,
  type AddonActionDeps,
  type AddonActions,
  type ListChange,
} from "./addonActions";
import { canQuickUpdate, type SessionActionId } from "./addonRow";
import { resetBrowseSessionState } from "./browseSessionState";
import { formatList } from "./search";
import { checkFailureToast, plural } from "./text";
import { isUnavailable } from "./installationAvailability";
import { retryRecoveredToast, verifiedToast } from "./recovery";

/**
 * A list the engine is asked for: not answered yet, answered at least once,
 * or its first read failed (a later failure keeps the list it has).
 */
export type ListRead = "waiting" | "read" | "failed";

/**
 * The installations and the active installation's addons, kept at module
 * scope. Opening any modal or context menu unmounts the QAM panel (guide G4;
 * DEVICE 2026-10-16: the row's Options menu too). Held in the panel, the list
 * came back empty after every menu and stayed empty while an install from
 * that menu ran (the reload waited for it), the row spinner was lost, and
 * "Show ignored" reset itself. Here the remounted panel shows the last list,
 * the rows still working and the same filters at once, then reloads. The text
 * filter is set from a modal, so it has to live here anyway.
 */
export interface AddonSessionState {
  installations: Installation[];
  /**
   * The first read of the installation list: until it is "read", an empty
   * list doesn't mean "no WoW" (#426, #539). Views ask installationsKnown.
   */
  installationList: ListRead;
  /** The engine's active installation; the addon list belongs to it. */
  selectedId: string | null;
  addons: Addon[];
  /**
   * The active installation's first addon list read: until it is "read", an
   * empty `addons` doesn't mean "no addons" (#539). "waiting" again once
   * another installation's list is put away.
   */
  addonList: ListRead;
  /** Requests reading the list right now (list or provider refresh). */
  loads: number;
  /**
   * The installations the engine's running check pass covers, whichever
   * surface started it (addons.checking, #399); empty with none running.
   */
  checkingIds: readonly string[];
  /** Find WoW survives tab changes and picker round-trips. */
  findingWow: boolean;
  findWowResult: string | null;
  /** Addon ids with an action running (update, reinstall, channel switch, …). */
  busy: Readonly<Record<string, true>>;
  /**
   * Get Addons results being installed, by `resultKey`: from before
   * the install call until the list read that shows the outcome has run.
   * Kept here so every view of a result (Results, Details, a remounted QAM)
   * shows it pending, and a second install of it is refused.
   */
  installing: Readonly<Record<string, true>>;
  /**
   * Installs started outside the session's own actions, running now
   * (count): the TradeSkillMaster panel, From a file, an imported addon
   * list, the companion offer. Installation switching waits for them like
   * it waits for a catalogue install.
   */
  installingElsewhere: number;
  /**
   * An installation switch is underway: from before its selection call until
   * its list read has settled. Catalogue installs are refused meanwhile, so
   * views show them unavailable.
   */
  switching: boolean;
  /**
   * Null, or the Update all that runs: this installation or every one
   * (WF-13), and how far the engine says it has got (#253): null while it
   * is still checking, before its first addons.updateAllProgress.
   */
  updatingAll: null | { scope: "installation" | "all"; progress: UpdateAllProgress | null };
  showIgnored: boolean;
  /** My Addons text filter (WF-06); blank shows everything. */
  filter: string;
  /**
   * Installations the engine says are recovery required (ADR 0006): an
   * addon change couldn't put its files back. Read from the engine on every
   * installation reload, so it survives view changes and plugin reloads.
   */
  recoveryRequired: Readonly<Record<string, true>>;
  /**
   * Whether the engine could read its saved state file. One it can't read
   * pauses addon changes everywhere and leaves no installation listed, so
   * the notice shows it on its own (stateFileRecoveryFor). "waiting" until
   * the engine has said: the installation list can answer first (#539).
   * "failed" when it couldn't say, which counts as readable.
   */
  stateFile: StateFileRecoveryStatus | { status: "waiting" | "failed" };
  /** The engine marked the shown list unverified: stored records, not checked against the folders. */
  addonsUnverified: boolean;
}

/** Why the saved state file can't be read and what to do, or null when it was read. */
export function stateFileRecoveryFor(
  state: AddonSessionState,
): { reason: string; nextStep: string } | null {
  const { stateFile } = state;
  return stateFile.status === "unreadable"
    ? { reason: stateFile.reason, nextStep: stateFile.nextStep }
    : null;
}

/**
 * What the engine has said about installations (#539): "some" are listed,
 * there are "none", it hasn't answered yet ("waiting"), or it "failed" to
 * say. A state file it can't read lists none too, and counts as failed.
 */
export function installationsKnown(
  state: Pick<AddonSessionState, "installations" | "installationList" | "stateFile">,
): "waiting" | "failed" | "none" | "some" {
  if (state.installations.length > 0) return "some";
  if (state.stateFile.status === "unreadable") return "failed";
  if (state.installationList !== "read") return state.installationList;
  return state.stateFile.status === "waiting" ? "waiting" : "none";
}

/**
 * The active installation when its folder can't be reached right now
 * (GLOSSARY: Unavailable installation), else null. My Addons explains it
 * instead of showing a list.
 */
export function unavailableActive(state: AddonSessionState): Installation | null {
  const active = state.installations.find((i) => i.id === state.selectedId);
  return active && isUnavailable(active) ? active : null;
}

/**
 * My Addons' refresh shows busy: a list read is running, or a check pass
 * that covers the active installation, also one the Steam page or the
 * daily check started (#399).
 */
export function listRefreshing(state: AddonSessionState): boolean {
  return (
    state.loads > 0 || (state.selectedId !== null && state.checkingIds.includes(state.selectedId))
  );
}

/** The active installation when it is recovery required, else null. */
export function recoveryNeededFor(state: AddonSessionState): Installation | null {
  const id = state.selectedId;
  return (id && state.recoveryRequired[id] && state.installations.find((i) => i.id === id)) || null;
}

export type AddonSessionDeps = Pick<
  AddonActionDeps,
  "rpc" | "toast" | "toastError" | "autoUpdateOn" | "afterUpdateAll"
> & {
  /**
   * Find WoW installations: give each card its shortcut, also one the
   * player removed (cardAdopt.findWow); answers the names added. Never throws.
   */
  findCards?: () => Promise<string[]>;
};

export interface AddonSession extends Pick<Store<AddonSessionState>, "get" | "subscribe"> {
  /**
   * Every addon action. Each applies the addon the engine returns; the list
   * is read again, once, when the last running action needs it.
   */
  actions: AddonActions;
  /**
   * Run a row action that needs no UI, by id: the engine call, its toast
   * and the row's busy flag. The actions that open something first —
   * Details, Folders, the channel menu, Find source, Remove's confirmation —
   * stay with the view, which sends everything else here.
   */
  run(addon: Addon, action: SessionActionId): void;
  /**
   * The engine's "addons changed" event. A change an action is making is left
   * to that action (the engine announces it before it answers), and so is
   * one during an installation removal; any other change reads the list
   * again, after the running actions end.
   */
  addonsChanged(addonIds: readonly string[]): void;
  /**
   * The engine's "installations changed" event: an installation's folder
   * came or went (a card out or back). Every picker and row shows the new
   * list; when the active installation flipped, its addon list is read
   * again (or put away while it's out), and the recovery status too.
   */
  installationsChanged(installations: Installation[]): void;
  /** The engine's addons.updateAllProgress; ignored with no Update all running. */
  updateAllProgress(progress: UpdateAllProgress): void;
  /**
   * The engine's addons.checking: a check pass started or ended, whichever
   * surface asked for it. One that covered the active installation reads
   * its list again when it ends, so updates it found show here too.
   */
  checkingChanged(state: { running: boolean; installationIds: readonly string[] }): void;
  /**
   * The engine died: a check pass it ran never reports its end. The list
   * isn't read again, since that alone would start a new engine; actions
   * under way fail with their own requests.
   */
  engineExited(): void;
  setFilter(filter: string): void;
  setShowIgnored(showIgnored: boolean): void;
  /** Re-read the installations; the engine says which one is active. */
  reloadInstallations(): Promise<void>;
  /** Re-read the active installation's addons (no provider calls). */
  reloadAddons(): Promise<void>;
  /**
   * My Addons' Check for updates: re-scan folders and ask the providers for
   * new releases in every installation, the selected one first, as the
   * Steam page's check does (#399, owner 2026-12-07); see rescanInstallation.
   */
  /** "unavailable": the folder is still out of reach, so only the installation list was read again. */
  refreshFromProviders(): Promise<"refreshed" | "recovery" | "unavailable">;
  reloadAll(): Promise<void>;
  findWow(): Promise<void>;
  /**
   * Change one installation's preferences — Auto updates, Hide and Unhide
   * (`installations.update`). Reads the installations again, so every
   * picker shows the engine's answer; the caller gets it back to show.
   */
  updateInstallation(
    installationId: string,
    changes: InstallationPreferences,
  ): Promise<Installation>;
  /** Remove one installation (`installations.remove`; its files stay). Reads both lists again. */
  removeInstallation(installationId: string): Promise<void>;
  /**
   * Add a picked folder's installations (`installations.add`, Add WoW
   * folder and its Add installation modal). Reads both lists again and
   * answers with every installation the folder holds, as the engine does.
   */
  addInstallation(params: {
    path: string;
    displayName?: string;
    clientType?: GameType;
  }): Promise<Installation[]>;
  /**
   * Re-scan one installation: folders and providers, the same path as the
   * My Addons refresh. A recovery-required installation is not asked — the
   * engine refuses it there — and answers "recovery" instead: the recovery
   * state is what shows, never a refusal toasted as an error. One whose
   * folder can't be reached only reads the installation list again, and
   * answers "unavailable" while it still can't.
   */
  rescanInstallation(installationId: string): Promise<"refreshed" | "recovery" | "unavailable">;
  /**
   * An install the session's own actions didn't start (the
   * TradeSkillMaster panel, From a file, an imported addon list, the
   * companion offer): the caller's call runs under the session, which
   * holds installation switching for it, reads the recovery state again
   * when the answer says recovery, and reads the shown list again once it
   * settles. `install` makes the engine call; its result handling and
   * toasts stay with the caller.
   */
  installElsewhere<T>(installationId: string, install: () => Promise<T>): Promise<T>;
  /**
   * Make another installation the active one. The kept addon list and the
   * Get Addons results belong to the previous one, so both are reset.
   */
  selectInstallation(id: string): Promise<void>;
  /**
   * Retry recovery in one installation (ADR 0006, #108). The engine checks
   * and decides; this reads the recovery status and the list again, toasts
   * a recovery, and hands back the engine's answer for the details view
   * (null when the call itself failed, toasted).
   */
  retryRecovery(installationId: string): Promise<RecoveryRetryResult | null>;
  /**
   * Verify recovery in one installation after a manual repair (#109), the
   * same way: the engine checks and decides, this reads the status and
   * list again, toasts a verified repair and hands back the answer (null
   * when the call itself failed, toasted).
   */
  verifyRecovery(installationId: string): Promise<RecoveryVerifyResult | null>;
}

/** No addon list is read for the active installation: what the session starts with, and every switch goes back to. */
const NO_ADDONS_READ: Pick<AddonSessionState, "addons" | "addonList" | "addonsUnverified"> = {
  addons: [],
  addonList: "waiting",
  addonsUnverified: false,
};

export function createAddonSession(deps: AddonSessionDeps): AddonSession {
  const store = createStore<AddonSessionState>({
    installations: [],
    installationList: "waiting",
    selectedId: null,
    ...NO_ADDONS_READ,
    loads: 0,
    checkingIds: [],
    findingWow: false,
    findWowResult: null,
    busy: {},
    installing: {},
    installingElsewhere: 0,
    switching: false,
    updatingAll: null,
    showIgnored: false,
    filter: "",
    recoveryRequired: {},
    stateFile: { status: "waiting" },
  });
  const { rpc, toast, toastError } = deps;

  /** One list read, counted so overlapping reads keep the spinner until the last ends. */
  const trackLoad = async <T>(read: () => Promise<T>): Promise<T> => {
    store.patch({ loads: store.get().loads + 1 });
    try {
      return await read();
    } finally {
      store.patch({ loads: store.get().loads - 1 });
    }
  };

  // Orders list reads against rows an action applied: a read that started
  // before the apply answers with the row as it was, and must not bring it back.
  let clock = 0;
  const appliedAt = new Map<string, number>();

  // Actions running per addon: a row is busy while any runs on it, and until
  // the change the last one made is on screen.
  const runningOn = new Map<string, number>();
  const idle = (ids: readonly string[]) => {
    const busy = { ...store.get().busy };
    for (const id of ids) {
      if (!runningOn.get(id)) {
        delete busy[id];
      }
    }
    return busy;
  };

  /**
   * One list read. `release`: rows whose action waited for it, idle in the
   * same render as their new state. Such a read shows on those rows, not on
   * the list's refresh button.
   */
  const readAddons = async (release: readonly string[] = []) => {
    const installationId = store.get().selectedId;
    if (!installationId || unavailableActive(store.get())) {
      // No installation, or one whose folder can't be reached: nothing to
      // ask the engine, and a list read would only find the folders gone.
      store.patch({ ...NO_ADDONS_READ, busy: idle(release) });
      return;
    }
    if (store.get().addonList === "failed") {
      store.patch({ addonList: "waiting" });
    }
    try {
      const started = ++clock;
      const list = () => rpc("addons.list", { installationId });
      const { addons: read, unverified } = await (release.length ? list() : trackLoad(list));
      if (store.get().selectedId !== installationId) return;
      const shown = new Map(store.get().addons.map((a) => [a.id, a]));
      const addons = read.map((a) =>
        (appliedAt.get(a.id) ?? 0) > started ? (shown.get(a.id) ?? a) : a,
      );
      const { recoveryRequired } = store.get();
      store.patch({
        addons,
        addonList: "read",
        busy: idle(release),
        addonsUnverified: unverified === true,
        // The list answers for the installation it named: unverified means recovery required there.
        ...(unverified && {
          recoveryRequired: { ...recoveryRequired, [installationId]: true as const },
        }),
      });
    } catch (e) {
      if (store.get().selectedId !== installationId) return;
      const unread = store.get().addonList !== "read";
      store.patch({ busy: idle(release), ...(unread && { addonList: "failed" }) });
      // The last list stays on screen; the toast says it may be stale.
      toastError("Couldn't load addons", e);
    }
  };
  const reloadAddons = () => readAddons();

  // Recovery status reads running: a first one has failed only once the last of them has.
  let recoveryReads = 0;

  /** The engine's recovery status; one that can't be read keeps the last. */
  const reloadRecovery = async () => {
    recoveryReads++;
    // With the list read, what it shows stays until the engine answers.
    if (store.get().stateFile.status === "failed" && store.get().installationList !== "read") {
      store.patch({ stateFile: { status: "waiting" } });
    }
    try {
      const { installations, stateFile } = await rpc("installations.recoveryStatus");
      const recoveryRequired: Record<string, true> = {};
      for (const i of installations) {
        if (i.status === "recoveryRequired") {
          recoveryRequired[i.installationId] = true;
        }
      }
      // An engine from before the state-file status doesn't send it.
      store.patch({ recoveryRequired, stateFile: stateFile ?? { status: "readable" } });
    } catch {
      // engine not ready
      if (recoveryReads === 1 && store.get().stateFile.status === "waiting") {
        store.patch({ stateFile: { status: "failed" } });
      }
    } finally {
      recoveryReads--;
    }
  };

  /**
   * After the engine refused a call: a recovery-required installation reads
   * the recovery status again, an unavailable one (its folder out of reach)
   * the installation list, so the notice or the Unavailable message shows
   * without waiting for a reload.
   */
  const afterRefusal = async (e: unknown) => {
    const code = (e as { code?: unknown } | null)?.code;
    if (code === "recovery_required") {
      await reloadRecovery();
    } else if (code === "installation_unavailable") {
      await reloadInstallations();
    }
  };

  /**
   * Counts what makes an installation list on its way out of date: an
   * `installations.changed` event and a switch. Its reader asks again rather
   * than drop it: the event's list comes from a read of its own, which can
   * be older than the change this read is for, and a switch brings no list.
   */
  let listOutdated = 0;
  // Installation list reads running: a first read has failed only once the last of them has.
  let listReads = 0;

  /**
   * Show an installation list. When another installation is active now, the
   * old one's addons and Get Addons results go in the same render; answers
   * whether that happened: the new one's addons are still to be read.
   */
  const showInstallations = (installations: Installation[], selectedId: string | null) => {
    const before = store.get().selectedId;
    const switched = before !== null && before !== selectedId;
    store.patch({
      installations,
      installationList: "read",
      selectedId,
      ...(switched && NO_ADDONS_READ),
    });
    if (switched) resetBrowseSessionState();
    return switched;
  };

  /** Read the installations; answers as showInstallations. */
  const readInstallations = async (): Promise<boolean> => {
    void reloadRecovery();
    listReads++;
    if (store.get().installationList === "failed") {
      store.patch({ installationList: "waiting" });
    }
    try {
      let asked: number;
      let installations: Installation[];
      do {
        asked = listOutdated;
        ({ installations } = await rpc("installations.list"));
      } while (asked !== listOutdated);
      // The engine is the single source of truth for the active
      // installation; never derived from list order.
      return showInstallations(installations, installations.find((i) => i.selected)?.id ?? null);
    } catch {
      // engine not ready
      if (listReads === 1 && store.get().installationList !== "read") {
        store.patch({ installationList: "failed" });
      }
      return false;
    } finally {
      listReads--;
    }
  };

  const reloadInstallations = async () => {
    if (await readInstallations()) listChanged();
  };

  // Actions running, whether the list must be read when the last ends, and
  // the rows waiting for that read.
  let running = 0;
  let reloadWanted = false;
  let awaitingRead: string[] = [];
  // Resolves when that read has landed: an action ends with its change on screen.
  let readLanded: { promise: Promise<void>; resolve: () => void } | null = null;
  const landed = () => {
    if (!readLanded) {
      let resolve!: () => void;
      const promise = new Promise<void>((r) => (resolve = r));
      readLanded = { promise, resolve };
    }
    return readLanded.promise;
  };

  const begin = (addonId?: string) => {
    running++;
    if (addonId) {
      runningOn.set(addonId, (runningOn.get(addonId) ?? 0) + 1);
      store.patch({ busy: { ...store.get().busy, [addonId]: true } });
    }
  };

  const settle = (change: ListChange, addonId?: string): Promise<void> | undefined => {
    running--;
    let onScreen: Promise<void> | undefined;
    const ended = addonId ? [addonId] : [];
    if (addonId) {
      runningOn.set(addonId, runningOn.get(addonId)! - 1);
    }
    const { addons } = store.get();
    if (change === null) {
      if (ended.length) {
        store.patch({ busy: idle(ended) });
      }
    } else if (change !== "reload" && addons.some((a) => a.id === change.id)) {
      appliedAt.set(change.id, ++clock);
      store.patch({
        addons: addons.map((a) => (a.id === change.id ? change : a)),
        busy: idle(ended),
      });
    } else {
      // Only a list read shows this change: the row stays busy until it lands.
      reloadWanted = true;
      awaitingRead.push(...ended);
      onScreen = landed();
    }
    if (running === 0 && reloadWanted) {
      reloadWanted = false;
      const release = awaitingRead;
      const done = readLanded;
      awaitingRead = [];
      readLanded = null;
      void readAddons(release).then(() => done?.resolve());
    }
    return onScreen;
  };

  // An action that leaves (or meets) recovery required reads the status
  // again, so the notice appears without waiting for a reload.
  const watchedRpc = (async (...args: Parameters<typeof rpc>) => {
    try {
      const result: unknown = await rpc(...args);
      if (mentionsRecovery(result)) {
        await reloadRecovery();
      }
      return result;
    } catch (e) {
      await afterRefusal(e);
      throw e;
    }
  }) as typeof rpc;

  const shared = createAddonActions({
    ...deps,
    rpc: watchedRpc,
    // None: the engine refuses the call, and the action says it couldn't.
    installationId: () => store.get().selectedId ?? "",
    setUpdatingAll: (scope) => store.patch({ updatingAll: scope && { scope, progress: null } }),
    begin,
    settled: settle,
  });

  // Pending installs stay apart from `running`: the list read an install
  // waits for is scheduled by `running` alone, so it never waits on them.
  const setInstalling = (key: string, pending: boolean) => {
    const installing = { ...store.get().installing };
    if (pending) {
      installing[key] = true;
    } else {
      delete installing[key];
    }
    store.patch({ installing });
  };
  const actions: AddonActions = {
    ...shared,
    /**
     * One Update all at a time, from any view (#252): the engine's progress
     * event names no run, so a second run would mix its counts into the
     * first's bar. A press while one runs starts nothing and is not queued.
     */
    async updateAll(scope) {
      if (store.get().updatingAll) {
        return;
      }
      await shared.updateAll(scope);
    },
    /**
     * One install per result at a time, whichever view or release channel
     * asks: a repeat while it is pending sends nothing and is not queued.
     */
    async install(result: SearchResult, channel?: ReleaseChannel) {
      const key = resultKey(result);
      // During a switch the result may belong to the previous installation:
      // refused, not queued.
      if (store.get().switching || store.get().installing[key]) {
        return;
      }
      setInstalling(key, true);
      try {
        // Resolves after its list read, whether that read succeeded or not.
        await shared.install(result, channel);
      } finally {
        setInstalling(key, false);
      }
    },
  };

  // addons.list only re-reads persisted records and scans for unmanaged
  // folders; only addons.refresh asks the providers, so only it can find a
  // new update. A recovery-required installation is not asked: the engine
  // refuses refreshes there, and the stored list is what there is.
  const rescan = async (
    installationId: string,
    everyInstallation: boolean,
  ): Promise<"refreshed" | "recovery" | "unavailable"> => {
    if (!installationId) {
      return "refreshed";
    }
    const outOfReach = () => {
      const listed = store.get().installations.find((i) => i.id === installationId);
      return listed !== undefined && isUnavailable(listed);
    };
    if (outOfReach()) {
      // Its folder was out of reach: look again, and rescan only once it's back.
      await reloadInstallations();
      if (outOfReach()) {
        if (installationId === store.get().selectedId) await readAddons();
        return "unavailable";
      }
    }
    if (store.get().recoveryRequired[installationId]) {
      // The recovery state is what shows (its notice sits above every
      // tab), never a refusal toasted as an error.
      if (installationId === store.get().selectedId) {
        await readAddons();
      }
      await reloadRecovery();
      return "recovery";
    }
    try {
      const { addons, failures } = await trackLoad(() =>
        rpc("addons.refresh", { installationId, ...(everyInstallation && { everyInstallation }) }),
      );
      if (installationId === store.get().selectedId) {
        store.patch({ addons, addonList: "read" });
      }
      if (failures.length > 0) {
        // Which source, and why, in every installation the check covered (#398).
        toast(...checkFailureToast(failures));
      }
    } catch (e) {
      if ((e as { code?: unknown } | null)?.code === "recovery_required") {
        await reloadRecovery();
        if (installationId === store.get().selectedId) await readAddons();
        return "recovery";
      }
      toastError("Couldn't check for updates", e);
    }
    return "refreshed";
  };

  const rescanInstallation = (installationId: string) => rescan(installationId, false);

  const reloadAll = async () => {
    await readInstallations();
    await reloadAddons();
  };

  // Removals the engine hasn't answered yet. It announces a removal's change
  // before it answers, while the removed installation may still be the
  // selected one: that change is left to the removal, which reads both lists
  // once the engine has picked the next active installation (#342). A
  // refused removal reads the list itself for a change it held back.
  let removing = 0;
  let heldBack = false;

  /** The engine changed the shown list: read it again, after the running actions and removals. */
  const listChanged = () => {
    if (removing > 0) {
      heldBack = true;
      return;
    }
    if (running > 0) {
      reloadWanted = true;
    } else {
      void reloadAddons();
    }
  };

  return {
    get: store.get,
    subscribe: store.subscribe,
    actions,
    run(addon, action) {
      switch (action) {
        case "update":
          void actions.update(addon);
          return;
        case "reinstall":
          void actions.reinstall(addon);
          return;
        case "rollback":
          void actions.rollback(addon);
          return;
        case "pauseAuto":
          void actions.setAutoUpdatePaused(addon, true);
          return;
        case "resumeAuto":
          void actions.setAutoUpdatePaused(addon, false);
          return;
        case "ignore":
          void actions.setIgnored(addon, true);
          return;
        case "unignore":
          void actions.setIgnored(addon, false);
          return;
      }
    },
    setFilter: (filter) => store.patch({ filter: filter.trim() }),
    setShowIgnored: (showIgnored) => store.patch({ showIgnored }),
    reloadInstallations,
    reloadAddons,
    installationsChanged(installations) {
      listOutdated++;
      const before = store.get();
      const selectedId = installations.find((i) => i.selected)?.id ?? before.selectedId;
      showInstallations(installations, selectedId);
      const after = store.get();
      if (
        before.selectedId === selectedId &&
        Boolean(unavailableActive(before)) === Boolean(unavailableActive(after))
      ) {
        return;
      }
      void reloadRecovery();
      // Out: the list is put away. Back: the list the player left, read again.
      if (running > 0) {
        reloadWanted = true;
      } else {
        void reloadAddons();
      }
    },
    updateAllProgress(progress) {
      const { updatingAll } = store.get();
      if (updatingAll) {
        store.patch({ updatingAll: { ...updatingAll, progress } });
      }
    },
    addonsChanged(addonIds) {
      const { busy } = store.get();
      // No ids: the engine can't say which (an installation changed).
      if (addonIds.length > 0 && addonIds.every((id) => busy[id])) {
        return;
      }
      listChanged();
    },
    checkingChanged({ running: passRunning, installationIds }) {
      store.patch({ checkingIds: passRunning ? installationIds : [] });
      const { selectedId } = store.get();
      if (!passRunning && selectedId !== null && installationIds.includes(selectedId)) {
        listChanged();
      }
    },
    engineExited: () => store.patch({ checkingIds: [] }),
    refreshFromProviders: () => rescan(store.get().selectedId ?? "", true),
    async updateInstallation(installationId, changes) {
      const { installation } = await rpc("installations.update", {
        installationId,
        ...changes,
      });
      await reloadInstallations();
      return installation;
    },
    async removeInstallation(installationId) {
      removing++;
      try {
        await rpc("installations.remove", { installationId });
      } catch (e) {
        if (--removing === 0 && heldBack) {
          heldBack = false;
          void reloadAddons();
        }
        throw e;
      }
      if (--removing === 0) {
        heldBack = false;
      }
      // The engine picks the next active installation when this one was it.
      await reloadAll();
    },
    async addInstallation(params) {
      const { installations } = await rpc("installations.add", params);
      await reloadAll();
      return installations;
    },
    rescanInstallation,
    async installElsewhere(installationId, install) {
      store.patch({ installingElsewhere: store.get().installingElsewhere + 1 });
      try {
        const result = await install();
        if (mentionsRecovery(result)) {
          await reloadRecovery();
        }
        return result;
      } catch (e) {
        await afterRefusal(e);
        throw e;
      } finally {
        // The shown list is read again once the install has settled,
        // whether its own addons.changed event landed mid-install or not.
        if (installationId === store.get().selectedId) {
          await readAddons();
        }
        store.patch({ installingElsewhere: store.get().installingElsewhere - 1 });
      }
    },
    async findWow() {
      if (store.get().findingWow) {
        return;
      }
      store.patch({ findingWow: true, findWowResult: null });
      try {
        // A card's removed shortcut comes back first, so detection links its installations to the new one.
        const added = (await deps.findCards?.()) ?? [];
        const { installations, restored } = await rpc("installations.detect");
        // Removed installations come back only from here: say so, so Remove doesn't look broken.
        const result = `Found ${plural(installations.length, "installation")}${restored > 0 ? `, including ${restored} you removed` : ""}`;
        store.patch({ findWowResult: result });
        if (added.length) toast(result, `Added ${formatList(added)} to your library`);
        else toast(result);
        await reloadAll();
      } catch (e) {
        store.patch({
          findWowResult: "Couldn't find WoW. Try again, or add its folder.",
        });
        toastError("Couldn't find installations", e);
      } finally {
        store.patch({ findingWow: false });
      }
    },
    reloadAll,
    async retryRecovery(installationId) {
      let result: RecoveryRetryResult;
      try {
        result = await rpc("installations.retryRecovery", { installationId });
      } catch (e) {
        toastError("Couldn't retry recovery", e);
        return null;
      }
      await reloadRecovery();
      if (result.status === "recovered") {
        const name =
          store.get().installations.find((i) => i.id === installationId)?.displayName ??
          "The installation";
        const { title, body } = retryRecoveredToast(name, result);
        toast(title, body);
      }
      if (result.restored.length > 0 && installationId === store.get().selectedId) {
        await reloadAddons();
      }
      return result;
    },
    async verifyRecovery(installationId) {
      let result: RecoveryVerifyResult;
      try {
        result = await rpc("installations.verifyRecovery", { installationId });
      } catch (e) {
        toastError("Couldn't verify recovery", e);
        return null;
      }
      await reloadRecovery();
      if (result.status === "verified") {
        const name =
          store.get().installations.find((i) => i.id === installationId)?.displayName ??
          "The installation";
        const { title, body } = verifiedToast(name, result);
        toast(title, body);
      }
      if (result.verified.length > 0 && installationId === store.get().selectedId) {
        await reloadAddons();
      }
      return result;
    },
    async selectInstallation(id) {
      // Also guards a selector opened before an install started: refused,
      // with no selection RPC, and not replayed later.
      if (store.get().switching || installationSwitchBlocked(store.get())) {
        return;
      }
      // Synchronous, so no install slips in between.
      store.patch({ switching: true });
      try {
        // The engine's selection first, so the two never disagree.
        const { installation } = await rpc("installations.select", { installationId: id });
        listOutdated++;
        // Its availability as of now, so the list read below knows whether its folder is there.
        store.patch({
          selectedId: id,
          ...NO_ADDONS_READ,
          installations: store
            .get()
            .installations.map((i) => (i.id === id && installation ? installation : i)),
        });
        // Get Addons results depend on the installation's game version.
        resetBrowseSessionState();
        await reloadAddons();
      } catch (e) {
        toastError("Couldn't switch installation", e);
        // Part of the switch: it ends once this attempt has settled.
        await reloadInstallations();
      } finally {
        store.patch({ switching: false });
      }
    },
  };
}

/**
 * Whether an action's answer says an operation is (or was refused as)
 * recovery required, a dependency or library it ran included
 * (`followUps`, #110).
 */
function mentionsRecovery(result: unknown): boolean {
  const { operation, operations } = (result ?? {}) as { operation?: unknown; operations?: unknown };
  const required = (op: unknown): boolean => {
    const { recoveryRequired, followUps } = (op ?? {}) as {
      recoveryRequired?: unknown;
      followUps?: unknown;
    };
    return recoveryRequired === true || (Array.isArray(followUps) && followUps.some(required));
  };
  return [operation, ...(Array.isArray(operations) ? operations : [])].some(required);
}

/** A catalogue result's identity: provider and external addon ID. */
export interface ResultRef {
  providerId: string;
  externalId: string;
}

/**
 * The result's key among rows and pending installs. The release channel is
 * only a choice for an install, not part of the identity.
 */
export function resultKey(result: ResultRef): string {
  return `${result.providerId}:${result.externalId}`;
}

/**
 * Why installation selectors are off right now, or null when switching is
 * allowed. A pending catalogue install settles on the installation whose list
 * the session shows, and so does an install started elsewhere (the
 * TradeSkillMaster panel, a file, an imported list, the companion), so
 * switching waits for every one to settle. Derived from the installs alone:
 * it never lifts any other restriction.
 */
export function installationSwitchBlocked(
  state: Pick<AddonSessionState, "installing" | "installingElsewhere">,
): string | null {
  return Object.keys(state.installing).length > 0 || state.installingElsewhere > 0
    ? "Wait for addon installs to finish."
    : null;
}

/** The result is being installed (from any view). */
export function isInstallPending(
  state: Pick<AddonSessionState, "installing">,
  result: ResultRef,
): boolean {
  return !!state.installing[resultKey(result)];
}

/**
 * What every view of a Get Addons result shows, read from the session's
 * current state: the installed addon it stands for, its tags, what X does,
 * and whether it is working (installing, or its installed addon busy), when
 * X and the release channel menu are unavailable.
 */
export function catalogueResult(
  state: Pick<AddonSessionState, "addons" | "busy" | "installing">,
  result: ResultRef,
) {
  const installed = installedAddonFor(state.addons, result);
  return {
    installed,
    tags: resultTags(installed),
    installLabel: resultInstallLabel(installed),
    pending: isInstallPending(state, result) || (!!installed && !!state.busy[installed.id]),
  };
}

/** The installed addon a provider result stands for, matched by provider and id. */
export function installedAddonFor(addons: readonly Addon[], result: ResultRef): Addon | null {
  return (
    addons.find((a) => a.providerId === result.providerId && a.externalId === result.externalId) ??
    null
  );
}

/** Get Addons' status tags for a result: whether it is installed, and recently updated. */
export function resultTags(installed: Addon | null): string[] {
  if (!installed) {
    return [];
  }
  return [
    canQuickUpdate(installed) ? "Update available" : "Installed",
    ...(installed.newlyUpdated ? ["Updated"] : []),
  ];
}

/**
 * What X does on a Get Addons result; null when it does nothing: installed,
 * nothing to update, and not reinstallable (a direct link, a source turned off).
 */
export function resultInstallLabel(
  installed: Addon | null,
  installationCount = 1,
): "Install" | "Find WoW install" | "Reinstall" | "Update" | null {
  if (installationCount === 0) {
    return "Find WoW install";
  }
  if (!installed) {
    return "Install";
  }
  if (canQuickUpdate(installed)) {
    return "Update";
  }
  return installed.canReinstall ? "Reinstall" : null;
}
