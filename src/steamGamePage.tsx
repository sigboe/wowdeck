import { afterPatch, findInReactTree } from "@decky/ui";
import { routerHook } from "@decky/api";
import { useSyncExternalStore } from "react";
import type { InstallDownload } from "../backend/src/api/contracts";
import { InstallProgressBox, type DownloadControlProps } from "./components/InstallProgress";
import { WowGameSection } from "./components/WowGameSection";
import { installDownload } from "./installDownload";
import { downloadInProgress } from "./installRun";
import {
  isShownLinkedGame,
  linkedGamesStore,
  steamPagesShown,
  type LinkedGamesState,
} from "./linkedGames";
import { settingsStore } from "./settings";
import type { SettingsState } from "./settingsStore";
import { createSteamLaunchSwitch, type AttachLaunch } from "./steamLaunchPatch";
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
  const downloadHere =
    download?.appId === appId && (download.phase === "handoff" || downloadInProgress(download));
  return {
    addons: isShownLinkedGame(appId, settings, linked),
    download: steamPagesShown(settings, linked) && downloadHere,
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

export function patchGamePage(): () => void {
  let active = true;
  // Steam's Play button gets WoWDeck's only while Options says so (#286).
  const launchSwitch = createSteamLaunchSwitch();
  const withSection = createPlaySectionWrapper((appId) =>
    active ? (
      <WowGamePageSection key={SECTION_KEY} appId={appId} attachLaunch={launchSwitch.attach} />
    ) : null,
  );
  const renderPatches = new Map<object, ReturnType<typeof afterPatch>>();
  const patch = routerHook.addPatch(GAME_PAGE_ROUTE, (tree: any) => {
    try {
      const routeProps = findInReactTree(tree, (x: any) => x?.renderFunc);
      if (!routeProps) {
        warnOnce("no renderFunc");
        return tree;
      }
      if (renderPatches.has(routeProps)) {
        return tree;
      }
      const handler = (_args: unknown[], ret: any) => {
        try {
          if (!active) return ret;
          // The provider whose child is the page.
          const provider = findInReactTree(
            ret,
            (x: any) => x?.props?.children?.props?.overview && "value" in (x?.props ?? {}),
          );
          if (!provider) {
            warnOnce("no Play section provider");
          } else if (!isFunctionComponent(provider.props.value)) {
            warnOnce("Play section is not a function component");
          } else {
            provider.props.value = withSection(provider.props.value);
          }
        } catch (err) {
          warnOnce("patch step failed", err);
        }
        return ret;
      };
      renderPatches.set(routeProps, afterPatch(routeProps, "renderFunc", handler));
    } catch (err) {
      warnOnce("patch failed", err);
    }
    return tree;
  });
  return () => {
    active = false;
    routerHook.removePatch(GAME_PAGE_ROUTE, patch);
    for (const installed of renderPatches.values()) installed.unpatch();
    renderPatches.clear();
    launchSwitch.dispose();
  };
}
/* eslint-enable @typescript-eslint/no-explicit-any */
