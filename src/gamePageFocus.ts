import { appDetailsClasses, getFocusNavController } from "@decky/ui";
import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { steamPlayClasses } from "./components/WowPlayButton";
import { FOCUSABLE_INSIDE } from "./focusMemory";

/**
 * Keeps the player's focus on Steam's game page when what had it goes: one
 * of WoWDeck's buttons or boxes, or the Play button it redraws. Without
 * this, focus falls to nothing and Down skips the addons box (DEVICE kaptan
 * 2026-12-04), or Steam puts it on its Activity tab (DEVICE kaptan
 * 2026-12-31, #560). Rules and evidence: docs/ui/design-language.md S34 and
 * docs/ui/device-notes.md §8.4h.
 */

const BUTTON = ".wowdeck-page-box-button";

/**
 * Steam's container around the Play bar and the sections under it, which
 * hold `inside`. Without Steam's class for it, what WoWDeck's section was
 * put in.
 */
export function gamePageContainer(inside: Element): Element | null {
  const name = appDetailsClasses?.InnerContainer;
  return (
    (name && inside.closest(`.${CSS.escape(name)}`)) ||
    (inside.closest(".wowdeck-game-section")?.parentElement ?? null)
  );
}

/** The document the controller is in; undefined when Steam doesn't say. */
function controllerDocument(): Document | undefined {
  try {
    return getFocusNavController?.()?.GetActiveNavTree?.()?.m_Root?.m_element?.ownerDocument;
  } catch {
    return undefined;
  }
}

/**
 * The element in `page` the player is on. Null when they are elsewhere on
 * Steam's page, or in another window such as the Quick Access menu: the page
 * keeps its `activeElement` behind that one.
 */
function playersFocus(page: Element): Element | null {
  const doc = page.ownerDocument;
  if ((controllerDocument() ?? doc) !== doc) return null;
  // Steam marks the element itself: `activeElement` can be <body> (§8.4c).
  const focused = doc.querySelector(".gpfocus") ?? doc.activeElement;
  return page.contains(focused) ? focused : null;
}

/**
 * Call before a change to the game page that holds `inside`, and the result
 * once the change is drawn. If the element the player was on went with it,
 * focus goes to what is left, in this order: a button of the same box, the
 * addons box's first button, Steam's Play button, the page's first focus
 * stop. Focus that came from no box of ours starts at Play. Wherever Steam
 * put focus meanwhile doesn't count; an element that stayed keeps its focus.
 */
export function keepFocusOnPage(inside: Element): () => void {
  const page = gamePageContainer(inside);
  return page ? keepFocus(page, () => (page.isConnected ? page : null)) : () => {};
}

/**
 * `keepFocusOnPage` for a change that has Steam draw all of `page` anew:
 * `redrawn` finds the container of the page that came in its place.
 */
export function keepFocus(page: Element, redrawn: () => Element | null): () => void {
  const focused = playersFocus(page);
  if (!focused) return () => {};
  const box = focused.closest(".wowdeck-page-box");
  return () => {
    const now = focused.isConnected ? null : redrawn();
    if (!now) return;
    const play = steamPlayClasses()?.PlayButton;
    const next =
      (box?.isConnected && box.querySelector(BUTTON)) ||
      (box && now.querySelector(`.wowdeck-addons-box ${BUTTON}`)) ||
      (play && now.getElementsByClassName(play)[0]) ||
      now.querySelector(FOCUSABLE_INSIDE);
    (next as HTMLElement | null)?.focus();
  };
}

/** `keepFocusOnPage` for the component going; `inside` is any element it draws. */
export function useKeepFocusOnPage(inside: RefObject<Element | null>): void {
  // React runs a layout effect's cleanup before it takes the elements off
  // the page, and before the cleanup of the components inside, where Steam's
  // Focusable leaves Steam's navigation. The other effect's runs after.
  const gone = useRef<() => void>(undefined);
  useLayoutEffect(() => {
    const here = inside.current;
    return () => {
      gone.current = here ? keepFocusOnPage(here) : undefined;
    };
  }, []);
  useEffect(() => () => gone.current?.(), []);
}
