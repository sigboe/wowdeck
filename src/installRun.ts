/**
 * Install WoW's run after Start (GLOSSARY: Install WoW, Install run).
 *
 * The engine runs the whole install from one call (`install.run`): for a
 * new Battle.net it sets Battle.net up first, then it registers the
 * Battle.net, starts the Agent helper, reads the install form, picks the
 * client's language and starts the client download, and publishes where it
 * is (`install.run`). This view draws that state; a failure past the setup
 * is the client download's handoff, which the engine keeps and every view
 * shows. An existing Battle.net's shortcut is left as the player made it
 * (ADR 0021): no Steam call touches it.
 *
 * What only Steam's client can do stays here (ADR 0021). For a new
 * Battle.net, Start creates its shortcut under the branding the player
 * chose on the wizard's branding page before the run, and removes it when
 * the run reports the setup failed, or never took it, also when that
 * report came while the frontend reloaded. Once the engine started the
 * download, the shortcut gets that branding's set's art (shortcutArtwork,
 * `dress`); on a card, the card's marker records it.
 *
 * The view lives in module scope, outside the modal, so closing the modal
 * doesn't stop it (G4, P6). Nothing here waits on its own (A10). A
 * reopened wizard reads where things are from the engine
 * (`install.runState`, `install.downloadState`), never from a copy of its
 * own. The client's name and the branding are the engine's run's; before
 * the engine answers, the name is the chosen client's from install.clients.
 */

import type {
  BlizzardRegion,
  CardRefusal,
  InstallDownload,
  InstallRunState,
  InstallRunStep,
  NewBattleNet,
  SetupCard,
  SetupProgress,
  ShortcutBranding,
} from "../backend/src/api/contracts";
import { brandingName } from "../backend/src/wow/install/Brandings";
import type { ShortcutRequest, ShortcutResult } from "./battleNetShortcut";
import type { EventRouter } from "./engineLink";
import { clientName as nameOf, handoffText } from "./installDownloadView";
import { backendErrorMessage, errorText } from "./errors";
import type { Rpc } from "./services/envelope";

export type InstallRunView =
  | { phase: "idle" }
  /** Reading the engine's state as the wizard opens: a run or a download may be under way. */
  | { phase: "checking" }
  /**
   * The run is on `step`, for the client `versionUid`, named `clientName`.
   * `newBattleNet`: the run sets up a new Battle.net, rather than using one
   * already here; `adopts`: it adopts a card's own into the new shortcut
   * instead, so only the shortcut and getting it ready come first.
   * `onCard`: the run sets up or uses a card's own Battle.net (ADR 0025),
   * so the run page warns about lending the card. `setupProgress`:
   * Battle.net's own install progress on the "setup" step; null elsewhere
   * and until the engine reads one.
   */
  | {
      phase: "running";
      step: InstallRunStep;
      versionUid: string;
      newBattleNet: boolean;
      adopts: boolean;
      clientName: string;
      onCard: boolean;
      setupProgress: SetupProgress | null;
    }
  /**
   * The engine downloads `versionUid` and follows it now. `appId`: the
   * Battle.net shortcut it downloads through, whose game page shows the
   * download; null for a download the wizard found running. `branded`:
   * the new shortcut and its branding; null when the run made none (an
   * existing Battle.net, or a download the wizard found running).
   * `onCard`: the run set up or used a card's own Battle.net (ADR 0025),
   * so the page warns about lending the card; false for internal storage,
   * another existing Battle.net or a download the wizard found running.
   */
  | {
      phase: "started";
      versionUid: string;
      appId: number | null;
      branded: BrandedShortcut | null;
      onCard: boolean;
    }
  /**
   * Battle.net's setup failed, with the setup's reason. The engine removed
   * its prefix and this view its shortcut; Try again starts the same run
   * over.
   */
  | { phase: "setupFailed"; reason: string }
  /**
   * The Agent helper, the form or the download handed off (ADR 0022):
   * Battle.net in shortcut `appId` stays, for the player to install WoW in.
   * `again`: the install to start again instead, when the start failed for
   * want of a connection (#577); `reason` is then why the last Try again
   * started nothing, in the player's words.
   */
  | { phase: "handoff"; appId: number; again: InstallAgain | null; reason: string | null }
  /** Another WoWDeck download, of `versionUid`, already runs: Start started nothing. */
  | { phase: "refused"; versionUid: string }
  /**
   * The engine didn't take the run, or its run started nothing (InstallRunEnd
   * "unstarted"): `reason`, in the player's words. Start can run again.
   */
  | { phase: "unstarted"; reason: string };

/** The install Try again starts again: a download's client and WoW folder, through its Battle.net's shortcut. */
export type InstallAgain = Pick<InstallDownload, "appId" | "versionUid" | "folder">;

/**
 * What a run downloads: the client `versionUid` into the WoW folder
 * `folder` (which the engine creates when it isn't there yet), in the
 * locale and region from Steam (blizzardLocale.ts). The client downloads
 * in English when its install form doesn't offer the locale. `battleNet`:
 * the appid of the existing Battle.net to download through, which keeps
 * its own language and region; null sets up a new one.
 */
export interface RunRequest {
  versionUid: string;
  /** The client's name, as install.clients gives it: the run's pages name it until the engine's run does. */
  clientName: string;
  folder: string;
  /** The branding a new Battle.net's shortcut is created under; an existing one keeps its own. */
  branding: ShortcutBranding;
  lang: string;
  region: BlizzardRegion | null;
  battleNet: number | null;
  /**
   * The card's own Battle.net, which this machine has no shortcut for,
   * goes into the new shortcut (#442): the engine adopts it rather than
   * setting one up.
   */
  adopts: boolean;
  /**
   * The card the WoW folder is on (ADR 0025): a new Battle.net goes on it,
   * and `battleNet` is then the card's own when it has one; null for
   * internal storage.
   */
  card: SetupCard | null;
}

/** A shortcut Install WoW made, and the branding (name and artwork set) it settled on. */
export interface BrandedShortcut {
  appId: number;
  branding: ShortcutBranding;
}

export interface InstallRunDeps {
  rpc: Rpc;
  /** The engine's run changes (`install.run`). */
  events: Pick<EventRouter, "on">;
  /** A new Battle.net's Steam shortcut (battleNetShortcut): only Steam's client makes and removes it (ADR 0021). */
  shortcut: {
    create(request: ShortcutRequest): Promise<ShortcutResult>;
    remove(appId: number): void;
  };
  /** Set the art of `branding`'s set on shortcut `appId` (shortcutArtwork); a slot that fails keeps Steam's default. */
  artwork: (appId: number, branding: ShortcutBranding) => Promise<unknown>;
  /** Tell the player something the run's pages don't show (pluginToast). */
  toast: (title: string, body?: string) => void;
}

/** What a failed setup's code means to a player (C01, C05, C06). */
const SETUP_REASONS: Record<string, string> = {
  shortcut_missing: "Steam didn't keep the Battle.net shortcut.",
  busy: "Another Battle.net setup is already running.",
  steam_missing: "Couldn't find Steam's folder.",
  prefix_exists: "Steam already has files for this shortcut.",
  runtime_missing:
    "Steam Linux Runtime 4 isn't installed. Install it from your Steam library, then try again.",
  proton_missing:
    "Proton Experimental isn't installed. Install it from your Steam library, then try again.",
  prefix_failed: "Couldn't prepare Windows files for Battle.net.",
  installer_failed: "Couldn't download Blizzard's installer. Check your connection and try again.",
  installer_refused: "Blizzard's installer wasn't offered from Blizzard's own site.",
  gamescope_missing: "Couldn't find gamescope to run Blizzard's installer in.",
  setup_failed: "Blizzard's installer didn't finish.",
  setup_timeout: "Blizzard's installer didn't finish.",
  stop_failed: "Battle.net didn't close after setup.",
  not_adoptable: "Couldn't add the Battle.net on the card to Steam.",
};

/**
 * Why a location's Battle.net can't take the client named `client`
 * (CardRefusal, #442), as its row on the location page says it and the
 * start page repeats it when the engine refuses the run (C05).
 */
export function refusalText(refused: CardRefusal, client: string | undefined): string {
  switch (refused) {
    case "has_client":
      return `Already has ${client ?? "this WoW client"}`;
    case "not_writable":
      return "Its Battle.net belongs to another user";
    case "unknown_battle_net":
      return "Has a Battle.net WoWDeck didn't set up";
  }
}

function isCardRefusal(code: string): code is CardRefusal {
  return code === "has_client" || code === "not_writable" || code === "unknown_battle_net";
}

/** Why the engine didn't take a run of `client`, in a player's words (C05, C06); null for a reason the engine words itself. */
function runRefusal(code: string, client: string, again: boolean): string | null {
  if (again && isCardRefusal(code)) return refusalText(code, client);
  if (code === "card_battle_net") {
    return "The card's Battle.net changed. Go back and choose the location again.";
  }
  if (!isCardRefusal(code)) return null;
  return `${refusalText(code, client)}. Go back and choose another location.`;
}

/** Why the engine's run started nothing (InstallRunEnd "unstarted"), in a player's words (C05, C06); `again`: beside Try again, not Start. */
function unstartedReason(error: { code: string; message: string } | null, again: boolean): string {
  if (error?.code === "forget_held") {
    // #447: the Agent still held a cancelled client after two starts; its next start completes the removal.
    return `Battle.net is still removing an earlier download. ${
      again ? "Try again in a moment." : "Press Start to try again."
    }`;
  }
  return backendErrorMessage(error?.message ?? "");
}

function setupReason(error: { code: string; message: string } | null): string {
  if (!error) return SETUP_REASONS.setup_failed!;
  return SETUP_REASONS[error.code] ?? backendErrorMessage(error.message);
}

/** A Settled answer's error, kept whole so its code picks what the run shows. */
class RunRefusal extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** The answer of a Settled call: its result, or a RunRefusal. */
function settled<T>({
  result,
  error,
}: {
  result: T | null;
  error: { code: string; message: string } | null;
}): T {
  if (error) throw new RunRefusal(error.code, error.message);
  if (!result) throw new Error("No answer");
  return result;
}

/**
 * The request that starts `run` over (Try again), with a new shortcut
 * under the branding its own was created under; null for a run through an
 * existing Battle.net, whose setup can't fail.
 */
function retryOf(run: InstallRunState): RunRequest | null {
  if (!run.branding) return null;
  return {
    versionUid: run.versionUid,
    clientName: run.clientName,
    folder: run.folder,
    branding: run.branding,
    lang: run.lang,
    region: run.region,
    battleNet: null,
    adopts: run.adopts,
    card: run.card,
  };
}

export function createInstallRun({ rpc, events, shortcut, artwork, toast }: InstallRunDeps) {
  let view: InstallRunView = { phase: "idle" };
  /** The run the last Start or the followed run went for, so Try again starts it over. */
  let last: RunRequest | null = null;
  /** The install Try again runs now (`tryAgain`): one that starts nothing goes back to the handoff's page. */
  let again: InstallAgain | null = null;
  /**
   * The engine's run this view draws, until it ends; `heard`: an event
   * came, so install.run's answer, which may arrive after it, is older.
   */
  let following: { heard: boolean } | null = null;
  const listeners = new Set<() => void>();

  /** A new Battle.net's shortcut that never got its Battle.net goes: only Steam's client removes it (ADR 0021). */
  function removeUnused(run: InstallRunState): void {
    if (run.newBattleNet && (run.ended === "setupFailed" || run.ended === "refused")) {
      shortcut.remove(run.appId);
    }
  }

  events.on("install.run", (run) => {
    removeUnused(run);
    if (!following) return;
    following.heard = true;
    void show(run);
  });
  // A run the engine restored can end while the frontend reloads, unheard: its end is the engine's last run.
  void rpc("install.runState", {}).then(
    ({ run }) => run && removeUnused(run),
    () => undefined,
  );

  function set(next: InstallRunView): void {
    view = next;
    listeners.forEach((listener) => listener());
  }

  /** The download WoWDeck runs now, read from the engine; null when none runs or the read fails. */
  async function runningDownload(): Promise<InstallDownload | null> {
    try {
      const { download } = await rpc("install.downloadState", {});
      return download?.running ? download : null;
    } catch {
      return null;
    }
  }

  /** The engine's run under way; null when none runs or the read fails. */
  async function engineRun(): Promise<InstallRunState | null> {
    try {
      const { run } = await rpc("install.runState", {});
      return run && run.ended === null ? run : null;
    } catch {
      return null;
    }
  }

  /**
   * Draw the engine's run (InstallRunState): its step while it runs, the
   * started download (a new shortcut's branding settled), the setup's
   * failure, the start page's refusal or why the run started nothing, or
   * the client download's handoff.
   */
  async function show(run: InstallRunState): Promise<void> {
    const { versionUid } = run;
    if (run.ended === null) {
      set({
        phase: "running",
        step: run.step,
        versionUid,
        newBattleNet: run.newBattleNet,
        adopts: run.adopts,
        clientName: run.clientName,
        onCard: run.onCard,
        setupProgress: run.setupProgress ?? null,
      });
      return;
    }
    following = null;
    const tried = again?.appId === run.appId ? again : null;
    again = null;
    // A new Battle.net's shortcut was created under the branding the player chose.
    if (run.ended === "started" && run.branding) {
      set({
        phase: "started",
        versionUid,
        appId: run.appId,
        branded: { appId: run.appId, branding: run.branding },
        onCard: run.card !== null,
      });
      dress(run.appId, run.branding, run.card);
    } else if (run.ended === "started") {
      set({ phase: "started", versionUid, appId: run.appId, branded: null, onCard: run.onCard });
    } else if (run.ended === "handoff") {
      const { appId, folder } = run;
      const tryAgain = handoffText(run.error).does === "tryAgain";
      set({
        phase: "handoff",
        appId,
        again: tryAgain ? { appId, versionUid, folder } : null,
        reason: null,
      });
      // Try again runs through this shortcut as an existing Battle.net's, so its art is due now.
      if (tryAgain && run.branding) dress(appId, run.branding, run.card);
    } else if (run.ended === "setupFailed") {
      set({ phase: "setupFailed", reason: setupReason(run.error) });
    } else if (run.ended === "unstarted") {
      // The player's own cancel, from the download's view, needs no reason.
      if (run.error?.code === "cancelled") set({ phase: "idle" });
      else notStarted(unstartedReason(run.error, tried !== null), tried);
    } else {
      const other = await runningDownload();
      set({ phase: "refused", versionUid: other?.versionUid ?? versionUid });
    }
  }

  /** Nothing started, for `reason`: on the start page, or on the handoff's when Try again asked. */
  function notStarted(reason: string, tried: InstallAgain | null): void {
    if (tried) set({ phase: "handoff", appId: tried.appId, again: tried, reason });
    else set({ phase: "unstarted", reason });
  }

  /** Follow `run`, the engine's run under way. */
  async function follow(run: InstallRunState): Promise<void> {
    last = retryOf(run);
    following = { heard: false };
    await show(run);
  }

  /**
   * The engine runs the whole install (install.run) through the Battle.net
   * of shortcut `battleNet`, setting it up first with `setup`, and this
   * view follows it. When the engine doesn't take it, a run the engine has
   * under way is the one shown (busy, or this one after a lost answer);
   * the shortcut made for this one is removed unless that run is in it.
   */
  async function runInEngine(
    battleNet: number,
    {
      versionUid,
      clientName,
      folder,
      lang,
      region,
    }: Pick<RunRequest, "versionUid" | "clientName" | "folder" | "lang" | "region">,
    setup?: NewBattleNet,
  ): Promise<void> {
    const asked = { heard: false };
    following = asked;
    let answer: InstallRunState;
    try {
      answer = settled(
        await rpc("install.run", {
          versionUid,
          folder,
          lang,
          region: region ?? "us",
          battleNet,
          ...(setup ? { setup } : {}),
        }),
      ).run;
    } catch (e) {
      if (following === asked) following = null;
      const other = await engineRun();
      if (setup && other?.appId !== battleNet) shortcut.remove(battleNet);
      if (other) {
        await follow(other);
        return;
      }
      const reason =
        (e instanceof RunRefusal && runRefusal(e.code, clientName, again !== null)) ||
        backendErrorMessage(e);
      const tried = again;
      again = null;
      notStarted(reason, tried);
      return;
    }
    if (following === asked && !asked.heard) await show(answer);
  }

  async function run(request: RunRequest): Promise<void> {
    last = request;
    const { versionUid, clientName, battleNet, branding, card, adopts } = request;
    if (battleNet !== null) {
      set({
        phase: "running",
        step: "agent",
        versionUid,
        newBattleNet: false,
        adopts: false,
        clientName,
        onCard: card !== null,
        setupProgress: null,
      });
      await runInEngine(battleNet, request);
      return;
    }
    set({
      phase: "running",
      step: "shortcut",
      versionUid,
      newBattleNet: true,
      adopts,
      clientName,
      onCard: card !== null,
      setupProgress: null,
    });
    // One WoWDeck download at a time: with one under way, Start makes no shortcut.
    const other = await runningDownload();
    if (other) {
      set({ phase: "refused", versionUid: other.versionUid });
      return;
    }
    const created = await shortcut.create({
      name: brandingName(branding),
      ...(card ? { card } : {}),
    });
    if (!created.ok) {
      set({ phase: "setupFailed", reason: SETUP_REASONS.shortcut_missing! });
      return;
    }
    await runInEngine(created.shortcut.appId, request, { branding, ...(card ? { card } : {}) });
  }

  /** Whether the engine's last run started `download` through a card's own Battle.net (ADR 0025). */
  async function startedOnCard(download: InstallDownload): Promise<boolean> {
    try {
      const { run } = await rpc("install.runState", {});
      return run?.ended === "started" && run.versionUid === download.versionUid && run.onCard;
    } catch {
      return false;
    }
  }

  /** A run under way: running, or being read. */
  function busy(): boolean {
    return view.phase === "running" || view.phase === "checking";
  }

  /**
   * The new shortcut `appId` stays, its Battle.net set up: it gets its set's
   * art (#410) in the background, and a card's marker gets the branding
   * (#419), so a machine that adopts the card gives it the same look.
   * Neither touches the download or the page when it fails: the art keeps
   * Steam's default, the marker its earlier pick, and a toast says why the
   * marker didn't take it.
   */
  function dress(appId: number, branding: ShortcutBranding, card: SetupCard | null): void {
    void artwork(appId, branding).catch(() => undefined);
    if (card) {
      const couldnt = (why: string) => toast(`Couldn't save the branding on ${card.name}`, why);
      void rpc("install.cardBranding", { appId, branding }).then(
        ({ error }) => error && couldnt(errorText(error.message)),
        (e: unknown) => couldnt(errorText(e)),
      );
    }
  }

  return {
    get: (): InstallRunView => view,

    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    /** Start: the whole run, step by step; ignored while one runs. */
    async start(request: RunRequest): Promise<void> {
      if (busy()) return;
      again = null;
      await run(request);
    },

    /**
     * Try again after a start without a connection (#577): the same install
     * through the Battle.net the first one left, in the locale and region
     * from Steam, as Start reads them. Ignored while a run is under way.
     */
    async tryAgain(
      install: InstallAgain,
      locale: () => Promise<{ lang: string; region: BlizzardRegion }>,
    ): Promise<void> {
      if (busy()) return;
      again = install;
      const { appId, versionUid, folder } = install;
      const clientName = nameOf(versionUid);
      set({
        phase: "running",
        step: "agent",
        versionUid,
        newBattleNet: false,
        adopts: false,
        clientName,
        onCard: false,
        setupProgress: null,
      });
      await runInEngine(appId, { versionUid, clientName, folder, ...(await locale()) });
    },

    /** Try again after a failed setup: the same run from the start. */
    async retry(): Promise<void> {
      if (view.phase !== "setupFailed" || !last) return;
      await run(last);
    },

    /**
     * The wizard opens: take up what the engine runs. A run under way shows
     * its step; a client download under way shows the last page. Otherwise
     * the wizard starts afresh. A run this view follows already is left as
     * it is.
     */
    async attach(): Promise<void> {
      if (busy()) return;
      set({ phase: "checking" });
      const under = await engineRun();
      if (under) {
        await follow(under);
        return;
      }
      const download = await runningDownload();
      if (download) {
        set({
          phase: "started",
          versionUid: download.versionUid,
          appId: null,
          branded: null,
          onCard: await startedOnCard(download),
        });
        return;
      }
      set({ phase: "idle" });
    },

    /** Forget a run that ended; one that runs carries on. */
    reset(): void {
      if (busy()) return;
      last = null;
      again = null;
      set({ phase: "idle" });
    },
  };
}

export type InstallRun = ReturnType<typeof createInstallRun>;
