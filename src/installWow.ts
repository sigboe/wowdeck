/**
 * Install WoW's wizard (GLOSSARY: Install WoW): whether it is offered here,
 * the WoW clients it can download, and where the player is in it.
 *
 * Everything lives in module scope, so it survives the QAM panel unmounting
 * under the modal (G4, P6); the modal and the Find WoW widget read it.
 */

import type {
  ArtworkSlot,
  BlizzardRegion,
  CardRefusal,
  ExistingBattleNet,
  InstallableClient,
  SetupCard,
  ShortcutBranding,
  WowFolderChoice,
} from "../backend/src/api/contracts";
import { battleNetShortcut, type ShortcutRequest, type ShortcutResult } from "./battleNetShortcut";
import { blizzardLocale, blizzardRegion } from "./blizzardLocale";
import { systemClock, type Clock } from "./clock";
import { engine, type EventRouter } from "./engineLink";
import { backendErrorMessage } from "./errors";
import { pluginToast } from "./toast";
import { createInstallRun, type InstallAgain } from "./installRun";
import { shortcutArtwork } from "./shortcutArtwork";
import { createKeyedResource, type KeyedResource } from "./keyedResource";
import type { Rpc } from "./services/envelope";
import { steamLocale, type SteamLocaleSource } from "./steamLocale";

/** A branding and set as one key: the branding page's rows and `artworkPreview`. */
export const brandingKey = (choice: ShortcutBranding): string => `${choice.branding}/${choice.set}`;

/** The key of a set's art in `slot` for `artworkPreview`. */
export const previewKey = (choice: ShortcutBranding, slot: ArtworkSlot): string =>
  `${brandingKey(choice)}/${slot}`;

/** The one key of each read here: there is one machine. */
export const MACHINE_KEY = "machine";

/**
 * The wizard's pages before Start, in order. "battleNet" shows only while
 * a Battle.net is already here and the location isn't a card (`steps`): a
 * card always gets its own Battle.net (ADR 0025). "branding" shows only
 * when Start creates a shortcut (a new Battle.net, or a card's found one):
 * an existing Battle.net keeps the player's name. The step counter ("1 of
 * 3") counts the pages shown. Pages after Start (the run, the started
 * download) follow the run (installRun.ts) and aren't counted.
 */
export const WIZARD_STEPS = ["client", "location", "battleNet", "branding", "start"] as const;
export type WizardStep = (typeof WIZARD_STEPS)[number];

/**
 * The Battle.net Start goes on with: one already here (its shortcut and
 * Steam's name for it), a card's own that this machine has no shortcut for
 * (`found`: Start creates one under the marker's branding, and the engine
 * adopts the card's Battle.net into it), or a new one.
 */
export type BattleNetChoice =
  | { kind: "existing"; appId: number; name: string }
  | { kind: "found"; branding: ShortcutBranding }
  | { kind: "new" };

export interface WizardState {
  step: WizardStep;
  /** The client the player chose (its version UID); null keeps the first listed. */
  client: string | null;
  /**
   * The Battle.net the player chose: an existing one's appid, or "new";
   * null keeps the first existing one that can take the client.
   */
  battleNet: number | "new" | null;
  /** The WoW folder the player chose; null keeps the default. */
  wowFolder: WowFolderChoice | null;
  /** The branding the player chose for a new shortcut; null keeps the preselection (`branding`). */
  branding: ShortcutBranding | null;
  /** Why the player's last Custom pick was refused, in a player's words; null when it wasn't. */
  refusal: string | null;
}

const FIRST_PAGE: WizardState = {
  step: "client",
  client: null,
  battleNet: null,
  wowFolder: null,
  branding: null,
  refusal: null,
};

/** Why the engine refused a Custom pick (install.checkWowFolder), in a player's words (C05). */
const FOLDER_REFUSALS: Record<string, string> = {
  in_prefix: "That folder belongs to a game in Steam. Choose another one.",
  not_a_folder: "That's a link or a file. Choose a folder.",
};

/** Why the client list couldn't be read, in a player's words (C05, C06). */
const CLIENT_LIST_REASONS: Record<string, string> = {
  versions_unreachable: "Blizzard's servers didn't answer. Check your connection and try again.",
};

/** Why the room a client needs couldn't be read, in a player's words (C05, C06). */
const CLIENT_SIZE_REASONS: Record<string, string> = {
  patch_unreachable: "Blizzard's servers didn't answer. Check your connection and try again.",
  patch_unexpected: "Blizzard's answer wasn't what WoWDeck expects. Try again later.",
};

/**
 * Whether a WoW folder has room for the chosen client: "reading" while the
 * figure isn't known (also after a failed read), "short" when its drive has
 * less free space than the client needs up to, else "enough" (also when the
 * free space can't be read: the Agent checks again).
 */
export type Room = "reading" | "short" | "enough";

/** The locale and region Install WoW sets up in, from Steam's language and country (#406). */
export interface RunLocale {
  lang: string;
  region: BlizzardRegion;
}

/** A failed engine answer: its code picks the player's words. */
class EngineRefusal extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface InstallWowDeps {
  rpc: Rpc;
  /** The engine's events: the install run's changes. */
  events: Pick<EventRouter, "on">;
  clock: Clock;
  /** A new Battle.net's Steam shortcut, which Start creates before the run (battleNetShortcut, ADR 0021). */
  shortcut: {
    create(request: ShortcutRequest): Promise<ShortcutResult>;
    remove(appId: number): void;
  };
  /** Start Battle.net's shortcut through Steam (the handoff); false when Steam couldn't. */
  openBattleNet: (appId: number) => boolean;
  /** Give the shortcut Install WoW made its branding set's art (shortcutArtwork); never fails. */
  fillArtwork: (appId: number, branding: ShortcutBranding) => Promise<unknown>;
  /** What Steam says about the player's language and country. */
  steam: SteamLocaleSource;
  /** Tell the player something the wizard's pages don't show (pluginToast). */
  toast: (title: string, body?: string) => void;
}

export function createInstallWow({
  rpc,
  events,
  clock,
  shortcut,
  openBattleNet,
  fillArtwork,
  steam,
  toast,
}: InstallWowDeps) {
  /** Never on DroidDeck; a failed read reads as not offered. */
  const availability: KeyedResource<boolean> = createKeyedResource<boolean>({
    read: () => readInstallWowAvailable(rpc),
    errorText: () => "",
    clock,
    // The machine doesn't change while the plugin runs.
    revalidateOnReturn: false,
  });

  /** The clients still live on Blizzard's patch service, in the engine's order. */
  const clients: KeyedResource<InstallableClient[]> = createKeyedResource<InstallableClient[]>({
    async read() {
      const { result, error } = await rpc("install.clients", {});
      if (error) throw new EngineRefusal(error.code, error.message);
      if (!result) throw new Error("No answer");
      return result.clients;
    },
    errorText: (e) =>
      (e instanceof EngineRefusal && CLIENT_LIST_REASONS[e.code]) || backendErrorMessage(e),
    clock,
    // Read once per wizard: `reset` forgets the list, so the next one reads it again.
    revalidateOnReturn: false,
  });

  /**
   * The WoW folders the location page offers, in the engine's order, by
   * the client's version UID: a card's comes with the engine's answer for
   * its Battle.net and that client (#442).
   */
  const wowFolders: KeyedResource<WowFolderChoice[]> = createKeyedResource<WowFolderChoice[]>({
    async read(versionUid) {
      const { result, error } = await rpc("install.wowFolders", { versionUid });
      if (error) throw new EngineRefusal(error.code, error.message);
      if (!result) throw new Error("No answer");
      return result.choices;
    },
    errorText: backendErrorMessage,
    clock,
    revalidateOnReturn: false,
  });

  /** The room each client needs up to, in bytes (ClientSize), by version UID. */
  const clientSize: KeyedResource<number> = createKeyedResource<number>({
    async read(versionUid) {
      const { result, error } = await rpc("install.clientSize", { versionUid });
      if (error) throw new EngineRefusal(error.code, error.message);
      if (!result) throw new Error("No answer");
      return result.size.needsUpTo;
    },
    errorText: (e) =>
      (e instanceof EngineRefusal && CLIENT_SIZE_REASONS[e.code]) || backendErrorMessage(e),
    clock,
    revalidateOnReturn: false,
  });

  /**
   * The branding page's art of a set, as a data URL, by `previewKey`: the
   * same pinned images the shortcut gets (install.artwork). Data only,
   * shown as an image (AGENTS.md rule 6).
   */
  const artworkPreview: KeyedResource<string> = createKeyedResource<string>({
    async read(key) {
      const [branding, set, slot] = key.split("/") as [
        ShortcutBranding["branding"],
        ShortcutBranding["set"],
        ArtworkSlot,
      ];
      const { result, error } = await rpc("install.artwork", { branding: { branding, set }, slot });
      if (error) throw new EngineRefusal(error.code, error.message);
      if (!result) throw new Error("No answer");
      const { format, base64 } = result.image;
      return `data:image/${format === "jpg" ? "jpeg" : "png"};base64,${base64}`;
    },
    errorText: backendErrorMessage,
    clock,
    revalidateOnReturn: false,
  });

  /**
   * The Battle.nets already on this machine, a card's own left out by the
   * engine: Start's Battle.net path is known once they are. With none,
   * Start sets up a new one; with some, the Battle.net page offers them.
   */
  const battleNets: KeyedResource<ExistingBattleNet[]> = createKeyedResource<ExistingBattleNet[]>({
    async read() {
      const { result, error } = await rpc("install.battleNets", {});
      if (error) throw new EngineRefusal(error.code, error.message);
      if (!result) throw new Error("No answer");
      return result.battleNets;
    },
    errorText: backendErrorMessage,
    clock,
    revalidateOnReturn: false,
  });

  /**
   * The locale and region Start sets up in, inferred from Steam: no page
   * asks. Never fails: what Steam doesn't say reads as English and us.
   */
  async function readLocale(): Promise<RunLocale> {
    const { language, country } = await steam.read();
    return { lang: blizzardLocale(language), region: blizzardRegion(country) };
  }
  const locale: KeyedResource<RunLocale> = createKeyedResource<RunLocale>({
    read: readLocale,
    errorText: backendErrorMessage,
    clock,
    revalidateOnReturn: false,
  });

  /** What Start does; it outlives the modal and the wizard's reset. */
  const run = createInstallRun({
    rpc,
    events,
    shortcut,
    artwork: fillArtwork,
    toast,
  });

  let state: WizardState = FIRST_PAGE;
  const listeners = new Set<() => void>();
  function set(next: WizardState): void {
    state = next;
    listeners.forEach((listener) => listener());
  }

  /**
   * The client the wizard goes on with: the player's choice, or the first
   * listed (also when the chosen one left the list). Null while the list
   * isn't known or is empty.
   */
  function chosenClient(): InstallableClient | null {
    const listed = clients.get(MACHINE_KEY).data;
    if (!listed?.length) return null;
    return listed.find((c) => c.versionUid === state.client) ?? listed[0]!;
  }

  /** Whether `choice` has room for the chosen client (Room). */
  function room(choice: WowFolderChoice): Room {
    const needs = clientSize.get(chosenClient()?.versionUid ?? null).data;
    if (needs === null) return "reading";
    return choice.freeBytes !== null && choice.freeBytes < needs ? "short" : "enough";
  }

  /** The folder Start would use, once it has room for the chosen client and can take it. */
  function startFolder(): WowFolderChoice | null {
    const choice = chosenWowFolder();
    return choice && room(choice) === "enough" && !refusal(choice) ? choice : null;
  }

  /** The WoW folders offered for the chosen client; null while they aren't known. */
  function offeredWowFolders(): WowFolderChoice[] | null {
    return wowFolders.get(chosenClient()?.versionUid ?? null).data;
  }

  /**
   * The folder the wizard goes on with, as the engine last answered for
   * it: the player's choice, or the default (else the first offered).
   */
  function chosenWowFolder(): WowFolderChoice | null {
    const offered = offeredWowFolders();
    if (!state.wowFolder) return offered?.find((c) => c.kind === "default") ?? offered?.[0] ?? null;
    return offered?.find((c) => c.folder === state.wowFolder!.folder) ?? state.wowFolder;
  }

  /**
   * Why `choice`, a WoW folder on a card, can't take the chosen client, as
   * the engine answered (CardBattleNetChoice, #442): its Battle.net already
   * has the client, or can't be used. Null when it can, and for any other
   * folder.
   */
  function refusal(choice: WowFolderChoice): CardRefusal | null {
    return choice.battleNet?.refused ?? null;
  }

  /** The Battle.nets the Battle.net page offers: the engine never lists a card's own, which only its card uses. */
  function machineBattleNets(): ExistingBattleNet[] | null {
    return battleNets.get(MACHINE_KEY).data;
  }

  /**
   * Whether `battleNet` already has the chosen client. A Battle.net holds
   * one copy of each, and its Agent refuses a second (#406), so it can't
   * take the download.
   */
  function hasClient(battleNet: ExistingBattleNet): boolean {
    const client = chosenClient();
    return client !== null && battleNet.clients.includes(client.versionUid);
  }

  /**
   * The Battle.net Start goes on with: on a card (ADR 0025), the one the
   * engine answered for the card (#442): its own, its own to adopt, or a
   * new one on it; elsewhere the player's choice, else the first existing
   * one without the chosen client, else a new one. Null while WoWDeck
   * doesn't know which Battle.nets are here.
   */
  function battleNetChoice(folder = chosenWowFolder()): BattleNetChoice | null {
    if (setupCard(folder)) {
      const onCard = folder!.battleNet;
      if (onCard?.kind === "own")
        return { kind: "existing", appId: onCard.appId, name: onCard.name };
      if (onCard?.kind === "found") return { kind: "found", branding: onCard.branding };
      return onCard ? { kind: "new" } : null;
    }
    const here = machineBattleNets();
    if (!here) return null;
    if (state.battleNet === "new") return { kind: "new" };
    const usable = here.filter((battleNet) => !hasClient(battleNet));
    const chosen = usable.find((b) => b.appId === state.battleNet) ?? usable[0];
    return chosen ? { kind: "existing", appId: chosen.appId, name: chosen.name } : { kind: "new" };
  }

  /**
   * The pages shown, in order, with `folder` the location: the Battle.net
   * page only while a Battle.net is here and the location isn't a card.
   */
  function steps(folder = chosenWowFolder()): WizardStep[] {
    const offered = (machineBattleNets()?.length ?? 0) > 0 && !setupCard(folder);
    const named = battleNetChoice(folder)?.kind !== "existing";
    return WIZARD_STEPS.filter(
      (step) => (step !== "battleNet" || offered) && (step !== "branding" || named),
    );
  }

  /**
   * The branding Start creates a new shortcut under: the player's pick,
   * else a card's found Battle.net's (its marker's), else the one the
   * engine preselects for the client (install.clients). Null while the
   * client isn't known.
   */
  function brandingChoice(): ShortcutBranding | null {
    if (state.branding) return state.branding;
    const battleNet = battleNetChoice();
    if (battleNet?.kind === "found") return battleNet.branding;
    return chosenClient()?.branding ?? null;
  }

  /** The page after `step`, with `folder` the location. */
  function after(step: WizardStep, folder?: WowFolderChoice | null): WizardStep {
    const shown = steps(folder);
    return (
      WIZARD_STEPS.slice(WIZARD_STEPS.indexOf(step) + 1).find((s) => shown.includes(s)) ?? "start"
    );
  }

  /** Start can run: the client, a WoW folder with room, the Battle.net and the locale are known. */
  function canStart(): boolean {
    return (
      state.step === "start" &&
      chosenClient() !== null &&
      startFolder() !== null &&
      battleNetChoice() !== null &&
      locale.get(MACHINE_KEY).data !== null
    );
  }

  const api = {
    availability,
    clients,
    wowFolders,
    clientSize,
    battleNets,
    artworkPreview,
    locale,
    run,
    room,
    refusal,
    machineBattleNets,
    canStart,
    /** The card the chosen location is on (ADR 0025); null for internal storage. */
    card: (): SetupCard | null => setupCard(chosenWowFolder()),
    openBattleNet,
    steps,
    hasClient,
    battleNet: battleNetChoice,

    /** The wizard opens: show what the engine runs, if anything (installRun's attach). */
    attach: (): Promise<void> => run.attach(),

    /**
     * Start: the engine's run (installRun) through the chosen Battle.net,
     * or a new shortcut named after the branding the engine preselects for
     * the client (install.clients; a card's found Battle.net: its marker's),
     * in which the engine sets one up or adopts the card's. Does nothing
     * until `canStart`.
     */
    async start(): Promise<void> {
      const client = chosenClient();
      const folder = startFolder();
      const inferred = locale.get(MACHINE_KEY).data;
      const battleNet = battleNetChoice();
      if (!canStart() || !client || !folder || !inferred || !battleNet) return;
      await run.start({
        versionUid: client.versionUid,
        folder: folder.folder,
        clientName: client.name,
        branding: brandingChoice() ?? client.branding,
        lang: inferred.lang,
        region: inferred.region,
        battleNet: battleNet.kind === "existing" ? battleNet.appId : null,
        adopts: battleNet.kind === "found",
        card: setupCard(folder),
      });
    },

    /** Try again after a start without a connection (#577): the same install again (installRun's tryAgain). */
    tryAgain: (install: InstallAgain): Promise<void> => run.tryAgain(install, readLocale),

    /** Where the player is (`useSyncExternalStore`). */
    get: (): WizardState => state,

    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    client: chosenClient,

    /**
     * A on a client: choose it and go on to the next page. Another client
     * forgets the branding picked for the earlier one.
     */
    chooseClient(versionUid: string): void {
      const branding = versionUid === chosenClient()?.versionUid ? state.branding : null;
      set({ ...state, step: after("client"), client: versionUid, branding });
    },

    /** The branding a new shortcut gets: the player's pick, else the preselection. */
    branding: brandingChoice,

    /** A on a branding and artwork set: choose it and go on to Start. */
    chooseBranding(choice: ShortcutBranding): void {
      set({ ...state, step: after("branding"), branding: choice });
    },

    /** Whether Next can take this page's checked choice (`next`). */
    canNext(): boolean {
      switch (state.step) {
        case "client":
          return chosenClient() !== null;
        case "location": {
          const folder = chosenWowFolder();
          return folder !== null && room(folder) === "enough" && !refusal(folder);
        }
        case "battleNet":
          return battleNetChoice() !== null;
        case "branding":
          return brandingChoice() !== null;
        case "start":
          return canStart();
      }
    },

    /** Next: take this page's checked choice, as A on its row does; on the start page, Start. */
    async next(): Promise<void> {
      if (!api.canNext()) return;
      switch (state.step) {
        case "client":
          api.chooseClient(chosenClient()!.versionUid);
          return;
        case "location":
          api.chooseWowFolder(chosenWowFolder()!);
          return;
        case "battleNet": {
          const battleNet = battleNetChoice()!;
          api.chooseBattleNet(battleNet.kind === "existing" ? battleNet.appId : "new");
          return;
        }
        case "branding":
          api.chooseBranding(brandingChoice()!);
          return;
        case "start":
          await api.start();
      }
    },

    /**
     * The WoW folder the wizard goes on with: the player's choice, or the
     * default folder (else the first offered). Null while the choices
     * aren't known and the player chose none.
     */
    wowFolder: chosenWowFolder,

    /**
     * A on a WoW folder: choose it and go on to the next page, once the
     * room the client needs is known and the folder has it, and the engine
     * doesn't refuse its card's Battle.net (`refusal`); otherwise nothing
     * happens.
     */
    chooseWowFolder(choice: WowFolderChoice): void {
      if (room(choice) !== "enough" || refusal(choice)) return;
      set({ ...state, step: after("location", choice), wowFolder: choice, refusal: null });
    },

    /**
     * A on a Battle.net: an existing one's appid, or "new". Choose it and
     * go on to Start; an existing one that already has the chosen client
     * can't be chosen, and nothing happens.
     */
    chooseBattleNet(choice: number | "new"): void {
      if (choice !== "new") {
        const existing = machineBattleNets()?.find((b) => b.appId === choice);
        if (!existing || hasClient(existing)) return;
      }
      // The next page follows this choice: a new Battle.net gets the branding page.
      state = { ...state, battleNet: choice };
      set({ ...state, step: after("battleNet") });
    },

    /**
     * Custom: check the folder the player picked. One the engine accepts
     * becomes the choice (the page stays, showing its free space); a
     * refused one keeps the earlier choice and says why.
     */
    async pickWowFolder(folder: string): Promise<void> {
      let choice: WowFolderChoice;
      try {
        const versionUid = chosenClient()?.versionUid;
        const { result, error } = await rpc("install.checkWowFolder", {
          folder,
          ...(versionUid ? { versionUid } : {}),
        });
        if (error) throw new EngineRefusal(error.code, error.message);
        if (!result) throw new Error("No answer");
        choice = result.choice;
      } catch (e) {
        const reason =
          (e instanceof EngineRefusal && FOLDER_REFUSALS[e.code]) || "Couldn't check that folder";
        set({ ...state, refusal: reason });
        return;
      }
      set({ ...state, wowFolder: choice, refusal: null });
    },

    /**
     * B: one page back. False on the first page, where B leaves the wizard
     * (the caller closes it).
     */
    back(): boolean {
      const shown = steps();
      const at = shown.indexOf(state.step);
      if (at <= 0) return false;
      // A refused Start is said on the start page only.
      run.reset();
      set({ ...state, step: shown[at - 1]! });
      return true;
    },

    /**
     * Leave the wizard: the next one starts on the first page and reads
     * everything again. A run under way carries on (G4).
     */
    reset(): void {
      clients.forget(MACHINE_KEY);
      wowFolders.retainOnly([]);
      battleNets.forget(MACHINE_KEY);
      locale.forget(MACHINE_KEY);
      clientSize.retainOnly([]);
      artworkPreview.retainOnly([]);
      run.reset();
      set(FIRST_PAGE);
    },
  };
  return api;
}

export type InstallWowStore = ReturnType<typeof createInstallWow>;

/**
 * The card a WoW folder choice is on (ADR 0025): a card's offered folder,
 * or a Custom pick on a card; null for internal storage.
 */
function setupCard(choice: WowFolderChoice | null): SetupCard | null {
  return choice?.card !== undefined ? { folder: choice.folder, name: choice.card } : null;
}

/**
 * Whether Install WoW is offered on this machine: never on DroidDeck. A
 * failed read hides it too, since nothing could be set up then.
 */
export async function readInstallWowAvailable(rpc: Rpc): Promise<boolean> {
  try {
    return (await rpc("install.available", {})).available;
  } catch {
    return false;
  }
}

export const installWow = createInstallWow({
  rpc: engine.rpc,
  events: engine.events,
  clock: systemClock,
  shortcut: battleNetShortcut,
  openBattleNet: (appId) => battleNetShortcut.start(appId),
  fillArtwork: (appId, branding) => shortcutArtwork.fill(appId, branding),
  steam: steamLocale,
  toast: pluginToast,
});
