import { getReactRoot } from "@decky/ui";
import { gamePageContainer, keepFocus } from "./gamePageFocus";

/**
 * The game page Steam has open, found in its React tree, and a way to have
 * Steam draw it again (#569). Decky's router changes the route list when a
 * patch comes, but not the page that is open. What was measured of this on a
 * device, and what is read from code only: docs/ui/device-notes.md §8.4h.
 */

interface Fiber {
  return?: Fiber | null;
  child?: Fiber | null;
  sibling?: Fiber | null;
  type?: unknown;
  stateNode?: unknown;
  memoizedProps?: unknown;
}

interface Redrawable {
  forceUpdate(drawn: () => void): void;
}

const isRedrawable = (node: unknown): node is Redrawable =>
  typeof (node as Partial<Redrawable> | null)?.forceUpdate === "function";

/** The props of the context provider in a game page that hands the page its Play section. */
export interface PlaySectionProviderProps {
  value: unknown;
  children: { props: { overview: { appid?: unknown } } };
}

export function isPlaySectionProvider(props: unknown): props is PlaySectionProviderProps {
  const p = props as Partial<PlaySectionProviderProps> | null | undefined;
  return !!p?.children?.props?.overview && "value" in p;
}

/** The first fiber from `top` down that matches, `top`'s siblings left out. */
function findFiber(top: Fiber, matches: (fiber: Fiber) => boolean): Fiber | undefined {
  const stack = [top];
  while (stack.length > 0) {
    const fiber = stack.pop()!;
    if (matches(fiber)) return fiber;
    if (fiber !== top && fiber.sibling) stack.push(fiber.sibling);
    if (fiber.child) stack.push(fiber.child);
  }
  return undefined;
}

export interface OpenGamePage {
  appId: number;
  /** Whether Steam still has this page, as it was drawn then. */
  isOpen(): boolean;
  /**
   * Have Steam draw the page again, from the route up: the page mounts anew,
   * with the patches Decky has now. Redraws one component above the page
   * after the other until `drawn`, since which one holds the routes isn't
   * marked. Calls `failed` when none of them did it. Focus that was on the
   * page is on its Play button after.
   */
  redraw(drawn: () => boolean, failed: () => void): void;
}

/** The game page that is open now, if any. */
export function findOpenGamePage(): OpenGamePage | undefined {
  const container = window.document.getElementById("root");
  const root = container ? (getReactRoot(container) as Fiber | undefined) : undefined;
  if (!root) return undefined;
  const current = (root.stateNode as { current?: Fiber } | null)?.current ?? root;
  const provider = findFiber(current, (fiber) => isPlaySectionProvider(fiber.memoizedProps));
  if (!provider) return undefined;
  const { appid } = (provider.memoizedProps as PlaySectionProviderProps).children.props.overview;
  const element = findFiber(provider, (fiber) => typeof fiber.type === "string")?.stateNode as
    Element | undefined;
  if (typeof appid !== "number" || !element) return undefined;

  return {
    appId: appid,
    isOpen: () => element.isConnected,
    redraw(drawn, failed) {
      const above: Redrawable[] = [];
      for (let fiber = provider.return; fiber; fiber = fiber.return) {
        if (isRedrawable(fiber.stateNode)) above.push(fiber.stateNode);
      }
      const restoreFocus = keepFocus(element, () => {
        const section = element.ownerDocument.querySelector(".wowdeck-game-section");
        return section && gamePageContainer(section);
      });
      const next = () => {
        if (drawn()) return restoreFocus();
        const component = above.shift();
        if (component) component.forceUpdate(next);
        else failed();
      };
      next();
    },
  };
}
