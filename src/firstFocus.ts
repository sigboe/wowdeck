import { useEffect, useRef } from "react";
import { PENDING_RESTORE_MS, readyFocus, rememberFocus, rememberedFocus } from "./focusMemory";
import { giveFocus, playersFocus, steamFront } from "./playersFocus";

/** Time between two looks. A timer, not a frame of some window (guide G7). */
const LOOK_MS = 50;

/** `playersFocus` for the window `row` is in, also while Steam's window isn't active. */
function playerIsOn(row: HTMLElement): Element | null | "elsewhere" {
  const front = steamFront();
  // Nothing has focus then, whatever `activeElement` says (#568).
  if (front && !front.focused) return front.root.contains(row) ? null : "elsewhere";
  return playersFocus(row.ownerDocument);
}

/**
 * Where a view starts while none of its rows is remembered, as after a
 * plugin load (#554): on `first`, the key of its first control that can be
 * used. Null while the view can't tell yet. A player who is on something by
 * then, such as the tab bar, stays there. A control that isn't ready, or a
 * panel Steam hasn't given the controller yet, is looked at again for
 * PENDING_RESTORE_MS. `enabled` counts as it was when the view mounted.
 */
export function useFirstFocus(view: string, enabled: boolean, first: string | null): void {
  const wanted = useRef(enabled);
  useEffect(() => {
    if (!wanted.current || first === null) return;
    let timer: ReturnType<typeof setTimeout>;
    const look = (left: number) => {
      timer = setTimeout(() => {
        if (rememberedFocus(view) !== undefined) return;
        const row = readyFocus(view, first) as HTMLElement | null;
        const on = row ? playerIsOn(row) : "elsewhere";
        if (row && on === null) {
          rememberFocus(view, first);
          giveFocus(row);
        } else if (on === "elsewhere" && left > 1) {
          look(left - 1);
        }
      }, LOOK_MS);
    };
    look(PENDING_RESTORE_MS / LOOK_MS);
    return () => clearTimeout(timer);
  }, [view, first]);
}
