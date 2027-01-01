import { appDetailsClasses } from "@decky/ui";
import { steamPlayClasses } from "./components/WowPlayButton";

/** Steam's container around a game page's Play bar and the sections under it. */
export function gamePageContainer(inside: Element): Element | null {
  const name = appDetailsClasses?.InnerContainer;
  return name ? inside.closest(`.${CSS.escape(name)}`) : null;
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
    const lost = !doc.activeElement || doc.activeElement === doc.body;
    const css = steamPlayClasses();
    if (!lost || !css || !page.isConnected) return;
    (page.getElementsByClassName(css.PlayButton)[0] as HTMLElement | undefined)?.focus();
  };
}
