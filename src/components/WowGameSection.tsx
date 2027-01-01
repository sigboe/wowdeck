import { useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { settingsStore, steamLaunchMenuOn } from "../settings";
import { openPanel } from "../openPanel";
import { addonSession } from "../session";
import { steamUpdates } from "../steamUpdates";
import { steamLaunchState } from "../steamLaunchActions";
import { isFocusLost, keepFocusOnPage, useAsItGoes } from "../steamPlayFocus";
import { useResource } from "../useResource";
import { gamePageBoxView } from "../gamePageBox";
import { checkProgress } from "../checkProgress";
import { STEAM_PAGE_BOX_CSS } from "../sharedStyles";
import { BoxLine, SteamPageBox } from "./SteamPageBox";
import type { AttachLaunch } from "../steamLaunchPatch";

/**
 * WoWDeck's boxes on the linked WoW entry's game page in Steam's library
 * (BEYOND-05, #252), right under Steam's Play bar where Steam puts its own
 * feedback box (steamGamePage.tsx). On the page of the shortcut Install WoW
 * downloads through, the download's box comes first (`children`, #413); a
 * new shortcut with nothing linked shows it alone (`addons` off). The addons box shows the updates
 * waiting across every installation (gamePageBox.ts) with one action, Update
 * all or Check for updates, and My Addons (our QAM panel). A second box
 * shows only when the launch status can't be read, with Retry.
 *
 * It renders while our QAM panel is closed, so its state lives in module
 * scope: the summary in steamUpdates.ts (shared with the home badge), the
 * Update all run in the addon session (shared with My Addons, so either
 * surface shows its progress and neither starts a second run). Appearing
 * shows the last counts at once and, when the option is on, checks in the
 * background at most every 15 minutes.
 */
export function WowGameSection({
  appId,
  attachLaunch,
  addons = true,
  children,
}: {
  appId: number;
  attachLaunch: AttachLaunch;
  /** The addons boxes, on a linked game; off on a download's new shortcut (#413). */
  addons?: boolean;
  /** Boxes above the addons box: the client download's (#413). */
  children?: ReactNode;
}) {
  const anchor = useRef<HTMLDivElement>(null);
  const hasBoxAbove = Boolean(children);
  useEffect(() => {
    // WoWDeck's Play is a linked game's, and the download's shortcut's
    // while it runs (#414): the switch redraws Play as either appears.
    return (addons || hasBoxAbove) && anchor.current
      ? attachLaunch(anchor.current, appId)
      : undefined;
  }, [appId, attachLaunch, addons, hasBoxAbove]);

  // Focus in the section when all of it goes (WoWDeck unloads, a new
  // shortcut's download ends) moves to Steam's Play button.
  useAsItGoes(anchor, keepFocusOnPage);

  return (
    <div ref={anchor} className="wowdeck-game-section">
      <style>{STEAM_PAGE_BOX_CSS}</style>
      {hasBoxAbove && <PassingBox>{children}</PassingBox>}
      {addons && <AddonBoxes appId={appId} />}
    </div>
  );
}

/**
 * A box that goes while the section stays: the download's, the launch
 * status's. Focus on it would then fall to nothing, and Down skip the addons
 * box (DEVICE kaptan 2026-12-04), or land on Steam's Activity tab. So it
 * goes to the addons box's first button, wherever Steam has put it.
 */
function PassingBox({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  // A focused button may go before its box does (the handoff has no Cancel),
  // and removing it doesn't always fire focusout (FocusSlot.tsx): while
  // nothing has focus, the box that had it last counts.
  const hadFocus = useRef(false);
  useAsItGoes(box, (here) => {
    const doc = here.ownerDocument;
    const focused = here.contains(doc.activeElement) || (hadFocus.current && isFocusLost(doc));
    const section = here.closest(".wowdeck-game-section");
    return () => {
      // Gone as well when WoWDeck unloads: `keepFocusOnPage` has the focus then.
      if (!focused || !section?.isConnected) return;
      section.querySelector<HTMLElement>(".wowdeck-addons-box .wowdeck-page-box-button")?.focus();
    };
  });
  return (
    <div
      ref={box}
      onFocus={() => (hadFocus.current = true)}
      onBlur={(e) => {
        // No instanceof: Steam's windows each have their own Node (G7).
        const to = e.relatedTarget as Node | null;
        if (to && !e.currentTarget.contains(to)) hadFocus.current = false;
      }}
    >
      {children}
    </div>
  );
}

/** The addons box, and the launch box while the launch status can't be read. */
function AddonBoxes({ appId }: { appId: number }) {
  // "Choose the WoW version from Play" off: no launch read, no launch box.
  const launchMenu = useSyncExternalStore(settingsStore.subscribe, () =>
    steamLaunchMenuOn(settingsStore.get()),
  );
  const launch = useResource(steamLaunchState, launchMenu ? String(appId) : null);
  const { summary, checking, checkedAt } = useSyncExternalStore(
    steamUpdates.subscribe,
    steamUpdates.get,
  );
  const run = useSyncExternalStore(addonSession.subscribe, () => addonSession.get().updatingAll);
  // Where a running check is, whichever surface started it (#398).
  const progress = useSyncExternalStore(checkProgress.subscribe, () => checkProgress.get().line);

  useEffect(() => {
    steamUpdates.onSurfaceShown();
  }, []);

  const view = gamePageBoxView({ summary, checking, checkedAt, now: Date.now(), run, progress });
  const act =
    view.action.label === "Update all"
      ? () => void addonSession.actions.updateAll("all")
      : () => void steamUpdates.checkNow({ toast: true });

  return (
    <>
      <SteamPageBox
        className="wowdeck-addons-box"
        spinner={view.spinner}
        line1={<BoxLine parts={view.line1} />}
        line2={view.line2}
        percent={view.percent}
        buttons={[
          { ...view.action, onActivate: act },
          { label: "My Addons", onActivate: () => openPanel("installed") },
        ]}
      />
      {launch.error && (
        <PassingBox>
          <SteamPageBox
            line1={<span className="wowdeck-page-box-error">{launch.error}</span>}
            line2="Choosing the WoW version from Play needs it"
            buttons={[
              {
                label: "Retry",
                primary: true,
                inert: launch.loading,
                onActivate: () => void launch.refresh(),
              },
            ]}
          />
        </PassingBox>
      )}
    </>
  );
}
