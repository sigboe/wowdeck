import { useEffect, useRef } from "react";
import { focusElement, requestFocus } from "./focusMemory";
import { playersFocus } from "./playersFocus";

/** One focus stop, by its keys in focus memory. */
export interface PageStop {
  readonly view: string;
  readonly key: string;
}

/** What a page tells `usePageFocus` beside its stop. */
export interface PageFocus {
  /** `row`, a failed read's Try again, is about to leave the page (call before it does). */
  going(row: Element | null): void;
}

/** Whether the player is on something other than `element`; on nothing counts as not. */
function playerLeft(element: Element): boolean {
  const now = playersFocus(element.ownerDocument);
  return now === "elsewhere" || (now !== null && !element.contains(now));
}

/**
 * Focus on a dialog's page that changes while the dialog stays open, where
 * Steam's `preferredFocus` no longer counts (docs/ui/focus.md F2). `stop` is
 * where focus belongs now: a failed read's Try again, else the page's chosen
 * row or button, null while there is none. Another stop (told by its view)
 * takes focus, unless the player has left the one focus was put on. Until
 * the page has put focus somewhere, where it is was Steam's choice.
 */
export function usePageFocus(stop: PageStop | null): PageFocus {
  /** What the page last put focus on. */
  const placed = useRef<Element | null>(null);
  /** The player was on a Try again that went: wherever Steam put focus since doesn't count. */
  const handOn = useRef(false);
  const focus = useRef<PageFocus>({
    going: (row) => {
      if (row && !playerLeft(row)) handOn.current = true;
    },
  });
  useEffect(() => {
    if (!stop) return;
    if (!handOn.current && placed.current && playerLeft(placed.current)) return;
    handOn.current = false;
    if (requestFocus(stop.view, stop.key)) {
      placed.current = focusElement(stop.view, stop.key) as Element | null;
    }
  }, [stop?.view]);
  return focus.current;
}
