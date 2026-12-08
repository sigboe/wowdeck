/**
 * Install WoW's run after Start (GLOSSARY: Install WoW, Install run).
 *
 * With an existing Battle.net, the engine runs the whole install from one
 * call (`install.run`): it registers the Battle.net, starts the Agent
 * helper, reads the install form, picks the client's language and starts
 * the client download, and publishes where it is (`install.run`). This view
 * only draws that state; a failure is the client download's handoff, which
 * the engine keeps and every view shows. An existing Battle.net's shortcut
 * is left as the player made it (ADR 0021): no Steam call touches it.
 *
 * A new Battle.net is still sequenced here: set it up (battleNetSetup),
 * then start the Agent helper in its prefix, read the client's install
 * form for the WoW folder and start the client download
 * (`install.download`), until that path runs through the engine too. Its
 * shortcut is created under the branding the client preselects
 * (Brandings.ts). Once the engine took the download, the branding page
 * lets the player pick another branding or set; that pick settles the
 * shortcut's branding (`settle`), and the shortcut gets that set's art
 * (shortcutArtwork); on a card, the card's marker records it.
 *
 * The run lives in module scope, outside the modal, so closing the modal
 * doesn't stop it (G4, P6). Each step is one engine call or job; nothing
 * here waits on its own (A10). A reopened wizard reads where things are
 * from the engine (`install.runState`, `install.downloadState`,
 * `install.setupJob`), never from a copy of its own.
 */

import {
  AGENT_HANDOFF_CODES,
  type BlizzardRegion,
  type InstallDownload,
  type InstallRunState,
  type InstallRunStep,
  type SetupCard,
  type SetupDownload,
  type ShortcutBranding,
} from "../backend/src/api/contracts";
import { brandingName, preselectedBranding } from "../backend/src/wow/install/Brandings";
import type { BattleNetSetup, BattleNetSetupView } from "./battleNetSetup";
import { clientLanguage, ENGLISH } from "./blizzardLocale";
import type { EventRouter } from "./engineLink";
import { backendErrorMessage, errorText } from "./errors";
import type { Rpc } from "./services/envelope";

/** The run's steps in order (InstallRunStep); "battleNet" is the setup job's own steps, while this view runs them. */
export type RunStep = "battleNet" | InstallRunStep;

export type InstallRunView =
  | { phase: "idle" }
  /** Reading the engine's state as the wizard opens: a run or a download may be under way. */
  | { phase: "checking" }
  /**
   * The run is on `step`, for the client `versionUid` (null: a re-attached
   * setup with no download to go on with). `newBattleNet`: the run sets up
   * a new Battle.net, rather than using one already here. `clientName`:
   * the client's name as the engine's run gives it; null when the run
   * isn't the engine's.
   */
  | {
      phase: "running";
      step: RunStep;
      versionUid: string | null;
      newBattleNet: boolean;
      clientName: string | null;
    }
  /**
   * The engine downloads `versionUid` through the new Battle.net of
   * shortcut `appId`, created under `preselected`: the branding page.
   * `renaming`: the player picked another branding, and Steam is saving
   * the shortcut's new name. `card`: the card the Battle.net is on (ADR
   * 0025), whose name a rename may add; null for internal storage.
   */
  | {
      phase: "branding";
      versionUid: string;
      appId: number;
      preselected: ShortcutBranding;
      renaming: boolean;
      card: SetupCard | null;
    }
  /**
   * The engine downloads `versionUid` and follows it now. `branded`: the
   * new shortcut and the branding it settled on; null when the run made
   * none (an existing Battle.net, or a download the wizard found running).
   * `keptName`: the name the shortcut kept because Steam didn't rename it,
   * said once on the last page; null when nothing went wrong. `onCard`:
   * the run set up or used a card's own Battle.net (ADR 0025), so the last
   * page warns about lending the card; false for internal storage, another
   * existing Battle.net or a download the wizard found running.
   */
  | {
      phase: "started";
      versionUid: string;
      branded: BrandedShortcut | null;
      keptName: string | null;
      onCard: boolean;
    }
  /**
   * Battle.net's setup failed, with the setup's reason. The setup already
   * removed its prefix and shortcut; Try again starts the same run over.
   */
  | { phase: "setupFailed"; reason: string }
  /**
   * The Agent helper, the form or the download handed off (ADR 0022):
   * Battle.net in shortcut `appId` stays, for the player to install WoW in.
   */
  | { phase: "handoff"; appId: number }
  /** Another WoWDeck download, of `versionUid`, already runs: Start started nothing. */
  | { phase: "refused"; versionUid: string }
  /** The engine didn't take the run (`reason`, in the player's words): Start started nothing. */
  | { phase: "unstarted"; reason: string };

/**
 * What a run sets up and downloads: the client download (the client's
 * version UID and the WoW folder, which the engine creates when it isn't
 * there yet; null for a re-attached setup started without one), and the
 * locale and region Battle.net and the client get (blizzardLocale.ts). The
 * client downloads in English when its install form doesn't offer the
 * locale. `battleNet`: the appid of the existing Battle.net to download
 * through, which keeps its own language and region; null sets up a new one.
 */
export interface RunRequest {
  download: SetupDownload | null;
  /** The branding a new Battle.net's shortcut is created under; an existing one keeps its own. */
  branding: ShortcutBranding;
  lang: string;
  region: BlizzardRegion | null;
  battleNet: number | null;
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
  setup: BattleNetSetup;
  /**
   * Rename shortcut `appId` through Steam and wait for Steam to save it
   * (battleNetShortcut); a card's shortcut has the card's name after it.
   * False when it didn't.
   */
  rename: (appId: number, name: string, card?: SetupCard) => Promise<boolean>;
  /** Set the art of `branding`'s set on shortcut `appId` (shortcutArtwork); a slot that fails keeps Steam's default. */
  artwork: (appId: number, branding: ShortcutBranding) => Promise<unknown>;
  /** Tell the player something the run's pages don't show (pluginToast). */
  toast: (title: string, body?: string) => void;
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

export function createInstallRun({ rpc, events, setup, rename, artwork, toast }: InstallRunDeps) {
  let view: InstallRunView = { phase: "idle" };
  /** The download the last run went for, so Try again starts it over. */
  let last: RunRequest | null = null;
  /**
   * The engine's run this view draws, until it ends; `heard`: an event
   * came, so install.run's answer, which may arrive after it, is older.
   */
  let following: { heard: boolean } | null = null;
  const listeners = new Set<() => void>();

  events.on("install.run", (run) => {
    if (!following) return;
    following.heard = true;
    void show(run);
  });

  function set(next: InstallRunView): void {
    view = next;
    listeners.forEach((listener) => listener());
  }

  /** The setup's end: ready with its shortcut, or failed with the reason it shows. */
  function setupEnded(): Promise<BattleNetSetupView> {
    return new Promise((resolve) => {
      let unsubscribe = () => {};
      const check = () => {
        const now = setup.get();
        if (now.phase !== "ready" && now.phase !== "failed") return;
        unsubscribe();
        resolve(now);
      };
      unsubscribe = setup.subscribe(check);
      check();
    });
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

  /**
   * Once Battle.net's setup ended: on to the Agent helper, the form and the
   * download. With no request (a setup started without one) Battle.net is
   * ready but nothing downloads, so the player installs WoW there.
   */
  async function afterSetup(request: RunRequest): Promise<void> {
    const ended = await setupEnded();
    if (ended.phase === "failed") {
      set({ phase: "setupFailed", reason: ended.reason });
      return;
    }
    if (ended.phase !== "ready") return;
    const { appId } = ended;
    if (!request.download) {
      set({ phase: "handoff", appId });
      return;
    }
    await downloadThrough(appId, request.download, request);
  }

  /**
   * Download through the new Battle.net of shortcut `appId`, once its setup
   * is ready: its Agent helper, the form, then the download. Whatever fails
   * then ends in the handoff to it.
   */
  async function downloadThrough(
    appId: number,
    wanted: SetupDownload,
    request: RunRequest,
  ): Promise<void> {
    const { versionUid, folder } = wanted;
    const { region } = request;
    const running = (step: RunStep): InstallRunView => ({
      phase: "running",
      step,
      versionUid,
      newBattleNet: true,
      clientName: null,
    });
    let helperStarted = false;
    let downloadAsked = false;
    try {
      set(running("agent"));
      settled(await rpc("install.agentStart", { appId }));
      helperStarted = true;
      set(running("form"));
      const { form } = settled(
        await rpc("install.form", { versionUid, folder, ...(region ? { region } : {}) }),
      );
      set(running("download"));
      downloadAsked = true;
      const language = clientLanguage(request.lang, form.languages);
      const started = settled(await rpc("install.download", { versionUid, folder, language }));
      set({
        phase: "branding",
        versionUid: started.download.versionUid,
        appId,
        preselected: request.branding,
        renaming: false,
        card: request.card,
      });
    } catch (e) {
      // A download that handed off stopped its helper already; any other
      // failure leaves it running, and Battle.net's own Agent needs the
      // prefix quiet.
      const handedOff = downloadAsked && e instanceof RunRefusal && isHandoff(e.code);
      if (helperStarted && !handedOff) {
        await rpc("install.agentStop", {}).catch(() => undefined);
      }
      if (e instanceof RunRefusal && e.code === "download_running") {
        const other = await runningDownload();
        set({ phase: "refused", versionUid: other?.versionUid ?? versionUid });
        return;
      }
      // ADR 0022: whatever failed past the setup, Battle.net is there to install WoW in.
      set({ phase: "handoff", appId });
    }
  }

  /**
   * Draw the engine's run (InstallRunState): its step while it runs, then
   * the last page once the download started, the start page's refusal, or
   * the client download's handoff.
   */
  async function show(run: InstallRunState): Promise<void> {
    const { versionUid } = run;
    if (run.ended === null) {
      set({
        phase: "running",
        step: run.step,
        versionUid,
        newBattleNet: false,
        clientName: run.clientName,
      });
      return;
    }
    following = null;
    if (run.ended === "started") {
      set({ phase: "started", versionUid, branded: null, keptName: null, onCard: run.onCard });
    } else if (run.ended === "handoff") {
      set({ phase: "handoff", appId: run.appId });
    } else {
      const other = await runningDownload();
      set({ phase: "refused", versionUid: other?.versionUid ?? versionUid });
    }
  }

  /**
   * Start through an existing Battle.net: the engine runs the whole
   * install (install.run) and this view follows it. An engine that already
   * runs one shows that one instead.
   */
  async function runInEngine(
    battleNet: number,
    { versionUid, folder }: SetupDownload,
    { lang, region }: RunRequest,
  ): Promise<void> {
    set({ phase: "running", step: "agent", versionUid, newBattleNet: false, clientName: null });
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
        }),
      ).run;
    } catch (e) {
      if (following === asked) following = null;
      if (e instanceof RunRefusal && e.code === "busy" && (await followEngineRun())) return;
      set({ phase: "unstarted", reason: backendErrorMessage(e) });
      return;
    }
    if (following === asked && !asked.heard) await show(answer);
  }

  /** Follow the run the engine has under way, if any; false when none runs. */
  async function followEngineRun(): Promise<boolean> {
    let run: InstallRunState | null;
    try {
      ({ run } = await rpc("install.runState", {}));
    } catch {
      return false;
    }
    if (!run || run.ended !== null) return false;
    following = { heard: false };
    await show(run);
    return true;
  }

  async function run(request: RunRequest): Promise<void> {
    last = request;
    const versionUid = request.download?.versionUid ?? null;
    const existing = request.battleNet;
    set(
      existing === null
        ? { phase: "running", step: "battleNet", versionUid, newBattleNet: true, clientName: null }
        : { phase: "running", step: "agent", versionUid, newBattleNet: false, clientName: null },
    );
    const { download, lang, region } = request;
    if (existing !== null) {
      // Start always carries a download; with none there is nothing to do in a Battle.net already set up.
      if (download) await runInEngine(existing, download, request);
      else set({ phase: "handoff", appId: existing });
      return;
    }
    // One WoWDeck download at a time: with one under way, Start starts nothing.
    const other = await runningDownload();
    if (other) {
      set({ phase: "refused", versionUid: other.versionUid });
      return;
    }
    await setup.start({
      branding: request.branding,
      lang,
      ...(region ? { region } : {}),
      ...(download ? { download } : {}),
      ...(request.card ? { card: request.card } : {}),
    });
    await afterSetup(request);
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

  /** A run under way: running, being read, or waiting on the branding page. */
  function busy(): boolean {
    return view.phase === "running" || view.phase === "checking" || view.phase === "branding";
  }

  /**
   * The new shortcut's branding is settled: the last page, while the
   * shortcut gets its set's art (#410) in the background, and a card's
   * marker gets the branding (#419), so a machine that adopts the card
   * gives it the same look. Neither touches the download or the page when
   * it fails: the art keeps Steam's default, the marker its earlier pick,
   * and a toast says why the marker didn't take it.
   */
  function settle(
    versionUid: string,
    branded: BrandedShortcut,
    keptName: string | null,
    card: SetupCard | null,
  ): void {
    set({ phase: "started", versionUid, branded, keptName, onCard: card !== null });
    void artwork(branded.appId, branded.branding).catch(() => undefined);
    if (card) {
      const couldnt = (why: string) => toast(`Couldn't save the branding on ${card.name}`, why);
      void rpc("install.cardBranding", { appId: branded.appId, branding: branded.branding }).then(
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
      await run(request);
    },

    /** Try again after a failed setup: the same run from the start. */
    async retry(): Promise<void> {
      if (view.phase !== "setupFailed" || !last) return;
      await run(last);
    },

    /**
     * The wizard opens: take up what the engine runs. A client download
     * under way shows the last page; a Battle.net setup under way shows
     * its step, and the run goes on with the download the setup job
     * carries once it is ready. Otherwise the wizard starts afresh. A run
     * this view drives itself is left as it is.
     */
    async attach(): Promise<void> {
      if (busy()) return;
      set({ phase: "checking" });
      if (await followEngineRun()) return;
      const download = await runningDownload();
      if (download) {
        set({
          phase: "started",
          versionUid: download.versionUid,
          branded: null,
          keptName: null,
          onCard: await startedOnCard(download),
        });
        return;
      }
      const job = await setup.attach();
      if (!job) {
        set({ phase: "idle" });
        return;
      }
      // The language and region the setup was started in, so the run downloads in them.
      last = {
        download: job.download,
        // The setup carries the branding its shortcut was created under.
        branding: job.branding ?? preselectedBranding(job.download?.versionUid ?? null),
        lang: job.lang || ENGLISH,
        region: job.region,
        battleNet: null,
        card: job.card,
      };
      set({
        phase: "running",
        step: "battleNet",
        versionUid: job.download?.versionUid ?? null,
        newBattleNet: true,
        clientName: null,
      });
      await afterSetup(last);
    },

    /**
     * A on a branding page row: settle on `choice`. Another branding's name
     * renames the shortcut first, and waits for Steam to save it; one Steam
     * doesn't rename keeps the preselection, which the last page says. The
     * other set of the same branding keeps the name: no Steam call.
     */
    async chooseBranding(choice: ShortcutBranding): Promise<void> {
      if (view.phase !== "branding" || view.renaming) return;
      const { versionUid, appId, preselected, card } = view;
      const name = brandingName(choice);
      if (name === brandingName(preselected)) {
        settle(versionUid, { appId, branding: choice }, null, card);
        return;
      }
      set({ ...view, renaming: true });
      const renamed = await rename(appId, name, card ?? undefined);
      if (renamed) settle(versionUid, { appId, branding: choice }, null, card);
      else settle(versionUid, { appId, branding: preselected }, brandingName(preselected), card);
    },

    /** B on the branding page: keep the preselection. */
    keepBranding(): void {
      if (view.phase !== "branding" || view.renaming) return;
      settle(view.versionUid, { appId: view.appId, branding: view.preselected }, null, view.card);
    },

    /** Forget a run that ended; one that runs, or waits for its branding, carries on. */
    reset(): void {
      if (busy()) return;
      last = null;
      set({ phase: "idle" });
    },
  };
}

function isHandoff(code: string): boolean {
  return (AGENT_HANDOFF_CODES as readonly string[]).includes(code);
}

export type InstallRun = ReturnType<typeof createInstallRun>;
