import { appDetailsClasses } from "@decky/ui";
import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { steamPlayClasses } from "./components/WowPlayButton";

/** Steam's container around a game page's Play bar and the sections under it. */
export function gamePageContainer(inside: Element): Element | null {
  const name = appDetailsClasses?.InnerContainer;
  return name ? inside.closest(`.${CSS.escape(name)}`) : null;
}

/** Nothing in the document has focus: what had it is gone. */
export function isFocusLost(doc: Document): boolean {
  return !doc.activeElement || doc.activeElement === doc.body;
}

/**
 * Call before something focused may leave the game page that holds
 * `inside`, and the result once it's gone: focus the page lost then goes to
 * Steam's Play button. Otherwise it falls to nothing, and Down starts from
 * nowhere (DEVICE kaptan 2026-12-04, `WowGameSection`). A page that had no
 * focus, or has gone itself, is left alone.
 */
export function keepFocusOnPage(inside: Element): () => void {
  const doc = inside.ownerDocument;
  const page = gamePageContainer(inside);
  if (!page?.contains(doc.activeElement)) return () => {};
  return () => {
    const css = steamPlayClasses();
    if (!isFocusLost(doc) || !css || !page.isConnected) return;
    (page.getElementsByClassName(css.PlayButton)[0] as HTMLElement | undefined)?.focus();
  };
}

/**
 * As the component goes, call `leaving` with `element` while it is still on
 * the page, and what that returned once it's gone. `leaving` is the first
 * render's.
 */
export function useAsItGoes(
  element: RefObject<HTMLElement | null>,
  leaving: (element: HTMLElement) => () => void,
): void {
  // React runs a layout effect's cleanup before it takes the elements off
  // the page, and the other effect's after.
  const gone = useRef<() => void>(undefined);
  useLayoutEffect(() => {
    const here = element.current;
    return () => {
      gone.current = here ? leaving(here) : undefined;
    };
  }, []);
  useEffect(() => () => gone.current?.(), []);
}
