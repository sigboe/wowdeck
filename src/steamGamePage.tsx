import { afterPatch, findInReactTree } from "@decky/ui";
import { routerHook } from "@decky/api";
import { useSyncExternalStore } from "react";
import type { InstallDownload } from "../backend/src/api/contracts";
import { InstallProgressBox, type DownloadControlProps } from "./components/InstallProgress";
import { WowGameSection } from "./components/WowGameSection";
import { installDownload } from "./installDownload";
import {
  isShownLinkedGame,
  linkedGamesStore,
  steamPagesDownload,
  type LinkedGamesState,
} from "./linkedGames";
import { findOpenGamePage, isPlaySectionProvider, type OpenGamePage } from "./openGamePage";
import { settingsStore } from "./settings";
import type { SettingsState } from "./settingsStore";
import { createSteamLaunchSwitch, type AttachLaunch } from "./steamLaunchPatch";
import { createStore } from "./store";
import { createWarnOnce } from "./warnOnce";

/**
 * What app `appId`'s page shows of WoWDeck's section: the addons boxes on a
 * linked game (`isShownLinkedGame`), and the client download on the page of
 * the shortcut it runs in while it runs or ended in the handoff (#413). A
 * new Battle.net shortcut has nothing linked until its download finishes,
 * so its page shows the download alone. Show in Steam off hides both.
 */
export function gamePageSection(
  appId: number,
  settings: SettingsState,
  linked: LinkedGamesState,
  download: InstallDownload | null,
): { addons: boolean; download: boolean } {
  return {
    addons: isShownLinkedGame(appId, settings, linked),
    download: steamPagesDownload(settings, linked, download)?.appId === appId,
  };
}

/** The section on a game's page, when it has anything to show (`gamePageSection`). */
export function WowGamePageSection({
  appId,
  attachLaunch,
  download = installDownload,
  ...controls
}: {
  appId: number;
  attachLaunch: AttachLaunch;
  /** The download store; the plugin's own unless a test passes one. */
  download?: DownloadControlProps["store"];
} & Omit<DownloadControlProps, "store">) {
  const settings = useSyncExternalStore(settingsStore.subscribe, settingsStore.get);
  const linked = useSyncExternalStore(linkedGamesStore.subscribe, linkedGamesStore.get);
  const { download: current } = useSyncExternalStore(download.subscribe, download.get);
  const shown = gamePageSection(appId, settings, linked, current);
  if (!shown.addons && !shown.download) return null;
  return (
    <WowGameSection appId={appId} attachLaunch={attachLaunch} addons={shown.addons}>
      {shown.download && <InstallProgressBox store={download} {...controls} />}
    </WowGameSection>
  );
}

/**
 * Puts the WoW addons section on the linked game's page in Steam's library
 * (BEYOND-05), and on the page of the shortcut a client download runs in
 * (#413, `gamePageSection`), inside Steam's Play section right under the Play bar: the
 * place Steam gives its own feedback box ("Valve's testing indicates…"),
 * which a non-Steam game never shows (#252).
 *
 * How (DEVICE 2026-11-26, Steam client of that date): the app route's
 * renderFunc returns a context provider whose child is the page, and whose
 * `value` is the component that draws the Play section (Play bar, cloud
 * status, feedback slot, tabs); the page renders it through
 * `useContext`. We patch renderFunc, the pattern of protondb-decky and
 * game-glance, and hand the provider a wrapper that adds our section to
 * that component's children. The page body between them can't be patched:
 * it is a MobX observer class, which renders from an instance property
 * after its first render and so bypasses a patched prototype.
 *
 * Every step is found by the props Steam passes (`overview`, a function
 * `value`), never by minified names, and guarded: a Steam update that
 * moves things makes the section disappear, never the page break, and logs
 * once why.
 */
const GAME_PAGE_ROUTE = "/library/app/:appid";
const SECTION_KEY = "wowdeck-game-section";

const warnOnce = createWarnOnce("game page section not shown");

/* eslint-disable @typescript-eslint/no-explicit-any -- Steam's React tree is untyped */

/**
 * Put our section into the Play section's children, after Steam's leading
 * ones (Play bar and cloud status, which take the game's `overview`), or
 * replace the one an earlier render put there. False, changing nothing,
 * when the children don't start with the Play bar.
 */
export function insertAfterPlayBar(children: unknown, section: any): boolean {
  if (!Array.isArray(children) || !(children[0] as any)?.props?.overview) return false;
  const at = children.findIndex((c) => c?.key === SECTION_KEY);
  if (at >= 0) {
    children[at] = section;
    return true;
  }
  let index = 0;
  while (index < children.length && (children[index] as any)?.props?.overview) index++;
  children.splice(index, 0, section);
  return true;
}

type PlaySection = (props: any) => any;

/**
 * The Play section component with our section added, one wrapper per
 * Steam component so the provider's value keeps its identity across
 * renders. `section(appId)` returns null to add nothing.
 */
export function createPlaySectionWrapper(section: (appId: number) => any) {
  const wrappers = new WeakMap<PlaySection, PlaySection>();
  return (steam: PlaySection): PlaySection => {
    let wrapper = wrappers.get(steam);
    if (!wrapper) {
      wrapper = (props: any) => {
        // Steam's component runs as part of this one: same hooks, same order.
        const ret = steam(props);
        try {
          const appId = props?.overview?.appid;
          const added = typeof appId === "number" ? section(appId) : null;
          if (added && !insertAfterPlayBar(ret?.props?.children, added)) {
            warnOnce("no Play bar");
          }
        } catch (err) {
          warnOnce("insert failed", err);
        }
        return ret;
      };
      wrappers.set(steam, wrapper);
    }
    return wrapper;
  };
}

/** A function component (not a class) Steam provides for the Play section. */
const isFunctionComponent = (v: unknown): v is PlaySection =>
  typeof v === "function" &&
  !(v as { prototype?: { isReactComponent?: unknown } }).prototype?.isReactComponent;

/**
 * Draw WoWDeck's section on the game pages. Decky's router gives the patch to
 * pages drawn from now on, so a page that is open already, as after a reload
 * of WoWDeck, is drawn again once it has something of WoWDeck's to show
 * (#569). The returned unload takes the section off every page, and WoWDeck's
 * Play with it.
 */
export function patchGamePage(): () => void {
  // Steam's Play button gets WoWDeck's only while Options says so (#286).
  const launchSwitch = createSteamLaunchSwitch();
  /** An open page keeps its patched tree past the unload, so the section asks. */
  const plugin = createStore({ loaded: true });
  const Section = ({ appId }: { appId: number }) => {
    const { loaded } = useSyncExternalStore(plugin.subscribe, plugin.get);
    return loaded && <WowGamePageSection appId={appId} attachLaunch={launchSwitch.attach} />;
  };
  const withSection = createPlaySectionWrapper((appId) => (
    <Section key={SECTION_KEY} appId={appId} />
  ));
  /** Steam has drawn a game page under this patch: none is left from before it. */
  let drawn = false;
  let stopWaiting: (() => void) | undefined;

  /** Draw `page`, open since before the patch, again when WoWDeck has something for it. */
  function drawOpenPage(page: OpenGamePage) {
    try {
      if (drawn || !page.isOpen()) return stopWaiting?.();
      const { download } = installDownload.get();
      const shown = gamePageSection(
        page.appId,
        settingsStore.get(),
        linkedGamesStore.get(),
        download,
      );
      if (!shown.addons && !shown.download) return;
      stopWaiting?.();
      page.redraw(
        () => drawn,
        () => warnOnce("the open page can't be drawn again"),
      );
    } catch (err) {
      warnOnce("drawing the open page again failed", err);
    }
  }

  function lookForOpenPage() {
    if (!plugin.get().loaded) return;
    try {
      const page = findOpenGamePage();
      if (!page) return;
      const draw = () => drawOpenPage(page);
      const stops = [settingsStore, linkedGamesStore, installDownload].map((store) =>
        store.subscribe(draw),
      );
      stopWaiting = () => stops.forEach((stop) => stop());
      draw();
    } catch (err) {
      warnOnce("looking for the open page failed", err);
    }
  }

  let listed = false;
  const patched = new WeakSet<object>();
  const patch = routerHook.addPatch(GAME_PAGE_ROUTE, (tree: any) => {
    if (!listed) {
      listed = true;
      // Decky puts what this returns in the route list, which the redraw reads.
      queueMicrotask(lookForOpenPage);
    }
    try {
      const routeProps = findInReactTree(tree, (x: any) => x?.renderFunc);
      if (!routeProps) {
        warnOnce("no renderFunc");
        return tree;
      }
      if (patched.has(routeProps)) {
        return tree;
      }
      const handler = (_args: unknown[], ret: any) => {
        try {
          // The provider whose child is the page.
          const provider = findInReactTree(ret, (x: any) => isPlaySectionProvider(x?.props));
          if (!provider) {
            warnOnce("no Play section provider");
          } else if (!isFunctionComponent(provider.props.value)) {
            warnOnce("Play section is not a function component");
          } else {
            provider.props.value = withSection(provider.props.value);
            drawn = true;
          }
        } catch (err) {
          warnOnce("patch step failed", err);
        }
        return ret;
      };
      // Never unpatched: these props are the copy Decky made for this patch,
      // so only pages drawn under it have them, and their section asks
      // whether WoWDeck is loaded.
      afterPatch(routeProps, "renderFunc", handler);
      patched.add(routeProps);
    } catch (err) {
      warnOnce("patch failed", err);
    }
    return tree;
  });
  return () => {
    routerHook.removePatch(GAME_PAGE_ROUTE, patch);
    stopWaiting?.();
    // Before the sections go: the switch finds Steam's Play button from them.
    launchSwitch.dispose();
    plugin.set({ loaded: false });
  };
}
/* eslint-enable @typescript-eslint/no-explicit-any */
