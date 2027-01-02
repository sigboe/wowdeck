import { Focusable, MenuItem } from "@decky/ui";
import { useState, useSyncExternalStore, type ReactNode } from "react";
import { FaBoxOpen, FaChevronDown } from "react-icons/fa";
import type { InstallDownload, LaunchClient, LaunchState } from "../../backend/src/api/contracts";
import type { InstallDownloadStore } from "../installDownload";
import { settingsStore, steamLaunchMenuOn } from "../settings";
import type { SettingsState } from "../settingsStore";
import {
  isShownLinkedGame,
  linkedGamesStore,
  steamPagesDownload,
  type LinkedGamesState,
} from "../linkedGames";
import {
  gettingReadyText,
  INSERT_CARD,
  INSTALLING,
  launchControl,
  playButtonView,
  playFromPulse,
} from "../steamLaunch";
import {
  launchIconKey,
  setSteamStreamingClient,
  steamLaunch,
  steamLaunchIcon,
  steamLaunchState,
} from "../steamLaunchActions";
import {
  inertPlayButton,
  patchPlayButton,
  replaceLocalPlayRow,
  steamEvent,
  type PlayButtonClasses,
} from "../steamPlayButton";
import { SteamChevronDown, SteamMenuCheck } from "../steamIcons";
import { PLAY_CHECK, PLAY_CHECK_CSS, PLAY_FROM_ATTENTION, playFromPulseCss } from "../sharedStyles";
import { pluginToast, toastError } from "../toast";
import { steamLookup } from "../steamLookup";
import { useResource } from "../useResource";
import { createWarnOnce } from "../warnOnce";

/**
 * Steam's Play button CSS module, as its source names the classes: found by
 * these keys on the webpack client, from Decky 4's `appActionButtonClasses`
 * on the Vite client (steamLookup.ts). G13: INFERRED on webpack, LIVE on
 * Vite (Steam Deck 2026-11-22, which maps all but `CheckContainer`); missing
 * required keys leave Steam's button (docs/ui/device-notes.md §8.4e).
 */
const CLASS_KEYS = [
  "PlayButtonContainer",
  "PlayButton",
  "ButtonChild",
  "HasRemoteText",
  "ShowingStreaming",
  "ButtonText",
  "ButtonRemoteText",
  "StreamingSelector",
  "StreamingContextMenuItem",
  "StreamingTargetLabel",
] as const;
export type SteamPlayClasses = Record<(typeof CLASS_KEYS)[number], string> & {
  /** The menu check's box; Decky 4's table doesn't name it, and `PLAY_CHECK` stands in. */
  CheckContainer?: string;
};

let classes: SteamPlayClasses | null | undefined;
/** Steam's Play button classes, or null when this Steam has no such module. */
export function steamPlayClasses(): SteamPlayClasses | null {
  if (classes === undefined) {
    classes = steamLookup.findClasses(CLASS_KEYS, "appActionButtonClasses") ?? null;
  }
  return classes;
}

export function buttonClasses(css: SteamPlayClasses): PlayButtonClasses {
  return {
    container: css.PlayButtonContainer,
    playButton: css.PlayButton,
    hasRemoteText: css.HasRemoteText,
    showingStreaming: css.ShowingStreaming,
    buttonText: css.ButtonText,
    buttonRemoteText: css.ButtonRemoteText,
  };
}

/** One warning per session: Steam's Play button stays as Steam drew it. */
export const warnPlayButton = createWarnOnce("WoW client choice not shown on Steam's Play button");

export const warnNoPlayClasses = () => warnPlayButton("no Play button classes");

/** The selected target's icon; WoWDeck's glyph when it is missing or unreadable. */
function TargetIcon({ appId, targetId }: { appId: number; targetId: string }) {
  const src = useResource(steamLaunchIcon, launchIconKey(appId, targetId)).data;
  return <TargetImage key={src ?? ""} src={src} />;
}

/** One icon source; a fresh mount per source, so a new icon gets its own `onError`. */
function TargetImage({ src }: { src: string | null }) {
  const [failed, setFailed] = useState(false);
  // An <svg>, not an <img>: Steam's Play button sizes and spaces its icon
  // with `.PlayButton svg` (24 px, 16 px before the label; LIVE 2026-11-18).
  return src && !failed ? (
    <svg viewBox="0 0 24 24" aria-hidden>
      <image href={src} width={24} height={24} onError={() => setFailed(true)} />
    </svg>
  ) : (
    <FaBoxOpen aria-hidden />
  );
}

/** The download store as Play reads it: the plugin's one, or a test's. */
export type PlayDownload = Pick<InstallDownloadStore, "get" | "subscribe">;

/**
 * Install WoW's client download runs in app `appId`'s shortcut and Steam's
 * pages show WoWDeck (#414): from its start until it finishes, is
 * cancelled or ends in the handoff, linked or not. A new Battle.net
 * shortcut is linked only once its download finishes.
 */
export function installingIn(
  appId: number,
  settings: SettingsState,
  linked: LinkedGamesState,
  download: InstallDownload | null,
): boolean {
  const shown = steamPagesDownload(settings, linked, download);
  // The handoff shows on the page and the tile, not on Play.
  return shown?.appId === appId && shown.running;
}

/**
 * Play on app `appId`'s page is WoWDeck's right now: a linked game, or the
 * shortcut a client download runs in (`installingIn`).
 */
export function isPlayPatched(appId: number, download: PlayDownload): boolean {
  return (
    isShownLinkedGame(appId) ||
    installingIn(appId, settingsStore.get(), linkedGamesStore.get(), download.get().download)
  );
}

/**
 * WoWDeck draws something other than Steam's Play for this launch state.
 * `remote`: a stream target is selected.
 */
export function changesPlay(
  page: Awaited<ReturnType<typeof steamLaunch.page>> | null,
  { installing, remote }: { installing: boolean; remote: boolean },
): boolean {
  return Boolean(page?.state || installing || (!remote && (page?.gettingReady || page?.cardOut)));
}

/** A client download runs in this shortcut while Options' "Play starts WoW" is on. */
function useInstalling(appId: number, download: PlayDownload): boolean {
  const settings = useSyncExternalStore(settingsStore.subscribe, settingsStore.get);
  const linked = useSyncExternalStore(linkedGamesStore.subscribe, linkedGamesStore.get);
  const current = useSyncExternalStore(download.subscribe, () => download.get().download);
  return steamLaunchMenuOn(settings) && installingIn(appId, settings, linked, current);
}

/**
 * Remember the first "Play from…" press, by controller, touch or mouse:
 * the pulse stops as the engine stores it, and for good.
 */
function notePlayFromOpened(): void {
  if (settingsStore.get().settings.playFromMenuOpened) return;
  // No toast: the player asked for the menu, not a save. A failed write
  // only means the pulse shows again next time.
  settingsStore.write({ playFromMenuOpened: true }).catch((error: unknown) => {
    console.warn("[wowdeck] couldn't note the first Play from… press", error);
  });
}

/**
 * This shortcut's launch state, read only on a linked page while Options'
 * "Play starts WoW" is on. Off, a button the patch couldn't
 * remount stops reading and draws Steam's own tree.
 */
function useLaunchState(appId: number) {
  const settings = useSyncExternalStore(settingsStore.subscribe, settingsStore.get);
  const linked = useSyncExternalStore(linkedGamesStore.subscribe, linkedGamesStore.get);
  const read = steamLaunchMenuOn(settings) && isShownLinkedGame(appId, settings, linked);
  return useResource(steamLaunchState, read ? String(appId) : null);
}

/**
 * Steam's Play button (`tree`, its own render output) on a page with
 * launch state: the chevron always shows, and Play names and starts the
 * selected target (patchPlayButton). While a client download runs in the
 * shortcut, Play reads "Installing…" and does nothing; without launch
 * state (a new shortcut, not linked yet) that is Steam's own button
 * (inertPlayButton). While a card shortcut's card is out, Play reads
 * "Insert card" over the card's name, and a press says which card to
 * insert and starts nothing (#420); a stream target keeps Steam's Play,
 * which streams from a PC that may hold the card. While an adopted card's
 * Battle.net is getting ready, Play reads "Getting <card> ready…" and a
 * press says so and starts nothing (#422): Proton is re-syncing the card's
 * prefix, which Play would only wait on. Any other page, a failed read or
 * an unexpected shape gets Steam's button untouched.
 */
export function WowPlayButton({
  appId,
  tree,
  download,
  remote,
  steamEntryRunning,
  openMenu,
}: {
  appId: number;
  tree: ReactNode;
  download: PlayDownload;
  /** A stream target is selected. */
  remote: boolean;
  /** Steam is starting or running the entry (Battle.net), not necessarily WoW. */
  steamEntryRunning: boolean;
  /** Opens Steam's "Play from…" menu with our rows, fixed to this launch state. */
  openMenu: (event: unknown, state: LaunchState) => void;
}) {
  const installing = useInstalling(appId, download);
  const settings = useSyncExternalStore(settingsStore.subscribe, settingsStore.get);
  const page = useLaunchState(appId).data;
  const data = page?.state ?? null;
  const css = steamPlayClasses();
  if (!css) {
    // Any other page keeps Steam's button anyway, so there is nothing to warn of.
    if (changesPlay(page, { installing, remote })) warnNoPlayClasses();
    return tree;
  }
  if (!data && page?.gettingReady && !remote) {
    const text = gettingReadyText(page.gettingReady.name);
    const inert = inertPlayButton(tree, buttonClasses(css), text, {
      onPress: () => pluginToast(text, "Play works once it's done. This can take several minutes."),
    });
    if (!inert) warnPlayButton("unexpected Play button");
    return inert ?? tree;
  }
  if (!data && page?.cardOut && !remote) {
    const { name } = page.cardOut;
    const inert = inertPlayButton(tree, buttonClasses(css), INSERT_CARD, {
      secondLine: name,
      onPress: () => pluginToast(`Insert ${name} to play`),
    });
    if (!inert) warnPlayButton("unexpected Play button");
    return inert ?? tree;
  }
  if (!data) {
    if (!installing) return tree;
    const inert = inertPlayButton(tree, buttonClasses(css), INSTALLING);
    if (!inert) warnPlayButton("unexpected Play button");
    return inert ?? tree;
  }
  const { target } = data;

  const start = async () => {
    const view = launchControl(data, steamLaunch.canStartSteam(), steamEntryRunning);
    if (view?.reason) {
      pluginToast(`Couldn't launch ${target.shortName}`, view.reason);
      return;
    }
    try {
      await steamLaunch.start(appId);
    } catch (caught) {
      toastError(`Couldn't launch ${target.shortName}`, caught);
    } finally {
      steamLaunchState.invalidate((key) => key === String(appId));
    }
  };

  const openPlayFrom = (event: unknown) => {
    openMenu(event, data);
    notePlayFromOpened();
  };

  const patched = patchPlayButton(tree, {
    classes: buttonClasses(css),
    ...playButtonView(data, { remote, steamEntryRunning, installing }),
    icon: <TargetIcon key={target.id} appId={appId} targetId={target.id} />,
    shortName: target.shortName,
    // Steam's own chevron markup, for a page where Steam draws none.
    chevron: (
      <Focusable
        key="wowdeck-play-from"
        className={`${css.StreamingSelector} ${css.ButtonChild}`}
        noFocusRing
        aria-label="Play from…"
        onActivate={openPlayFrom}
        onClick={openPlayFrom}
      >
        <SteamChevronDown fallback={<FaChevronDown aria-hidden />} />
      </Focusable>
    ),
    onChevron: openPlayFrom,
    ...(playFromPulse(settings, installing) && {
      attention: { className: PLAY_FROM_ATTENTION, css: playFromPulseCss(css.StreamingSelector) },
    }),
    onPlay:
      target.kind === "wow"
        ? (event) => {
            const e = steamEvent(event);
            e.stopPropagation();
            e.preventDefault();
            void start();
          }
        : undefined,
  });
  if (!patched) warnPlayButton("unexpected Play button");
  return patched ?? tree;
}

/** WoWDeck's rows in the "Play from…" menu, live while it is open. */
function WowPlayRows({
  appId,
  initial,
  localClientId,
  localSelected,
}: {
  appId: number;
  initial: LaunchState;
  localClientId: unknown;
  localSelected: boolean;
}) {
  const { data, refresh } = useLaunchState(appId);
  const state = data?.state ?? initial;
  const css = steamPlayClasses();
  // An unmapped class can read "" (docs/ui/device-notes.md §8.4f).
  const steamBox = css?.CheckContainer || null;

  // Picking only chooses what Play starts: My Addons keeps its installation.
  const pick = async (client: LaunchClient) => {
    setSteamStreamingClient(appId, localClientId);
    try {
      await steamLaunch.select(appId, client.id);
    } catch (caught) {
      toastError(`Couldn't choose ${client.shortName}`, caught);
    } finally {
      await refresh();
    }
  };

  return (
    <>
      {state.clients.map((client) => (
        <MenuItem
          key={`wowdeck-${client.id}`}
          {...{ className: css?.StreamingContextMenuItem }}
          onSelected={() => void pick(client)}
        >
          <span className={steamBox ?? PLAY_CHECK}>
            {localSelected && client.id === state.target.id && <SteamMenuCheck />}
          </span>
          <span className={css?.StreamingTargetLabel}>{client.name}</span>
        </MenuItem>
      ))}
      {!steamBox && <style>{PLAY_CHECK_CSS}</style>}
    </>
  );
}

/**
 * Steam's "Play from…" menu (`steamMenu` renders Steam's own) with its
 * "Play on this Steam Deck" row replaced by Battle.net and a row each for
 * Retail, Classic and Forever. Stream rows stay Steam's. Picking a row only selects it, as
 * Steam's rows do, and points Steam's Play back at this device.
 *
 * The menu itself is built once, from the launch state when the chevron
 * was pressed, as Steam builds its own. Live updates stay inside
 * `WowPlayRows`, so Steam's menu component never updates while open:
 * other plugins patch that component's updates (SteamGridDB adds "Change
 * Artwork..." to any menu of Steam's class that updates).
 */
export function WowPlayMenu({
  appId,
  state,
  steamMenu,
  localSelected,
}: {
  appId: number;
  /** The launch state when the menu opened. */
  state: LaunchState;
  steamMenu: () => ReactNode;
  /** Steam's Play targets this device rather than a stream. */
  localSelected: boolean;
}) {
  // Steam's menu first and unconditionally: it may use hooks.
  const menu = steamMenu();
  const patched = replaceLocalPlayRow(menu, (localClientId) => [
    <WowPlayRows
      key="wowdeck-play-rows"
      appId={appId}
      initial={state}
      localClientId={localClientId}
      localSelected={localSelected}
    />,
  ]);
  if (!patched) warnPlayButton("unexpected Play from menu");
  return patched ?? menu;
}
