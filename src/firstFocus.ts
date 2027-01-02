import { useEffect, useRef } from "react";
import {
  PENDING_RESTORE_MS,
  readyFocus,
  rememberFocus,
  rememberedFocus,
  rememberRows,
} from "./focusMemory";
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
 * Focus the control `find` gives once the player is on nothing; a player who
 * is on something by then, such as the tab bar, stays there. A control that
 * isn't ready, or a panel Steam hasn't given the controller yet, is looked at
 * again for PENDING_RESTORE_MS, as long as `wanted`. Returns the cancel.
 */
export function focusWhenOnNothing(
  find: () => HTMLElement | null,
  wanted: () => boolean = () => true,
  playerOn: typeof playerIsOn = playerIsOn,
  onFocus: () => void = () => {},
): () => void {
  let timer: ReturnType<typeof setTimeout>;
  const look = (left: number) => {
    timer = setTimeout(() => {
      if (!wanted()) return;
      const row = find();
      const on = row ? playerOn(row) : "elsewhere";
      if (row && on === null) {
        onFocus();
        giveFocus(row);
      } else if (on === "elsewhere" && left > 1) {
        look(left - 1);
      }
    }, LOOK_MS);
  };
  look(PENDING_RESTORE_MS / LOOK_MS);
  return () => clearTimeout(timer);
}

/** The same for `key`'s control in `view`, which is then the remembered one. */
function focusRowWhenOnNothing(
  view: string,
  key: string,
  wanted: () => boolean,
  playerOn?: typeof playerIsOn,
): () => void {
  return focusWhenOnNothing(
    () => readyFocus(view, key) as HTMLElement | null,
    wanted,
    playerOn,
    () => rememberFocus(view, key),
  );
}

/**
 * Where a view starts while none of its rows is remembered, as after a
 * plugin load (#554): on `first`, the key of its first control that can be
 * used. Null while the view can't tell yet. `enabled` counts as it was when
 * the view mounted.
 */
export function useFirstFocus(view: string, enabled: boolean, first: string | null): void {
  const wanted = useRef(enabled);
  useEffect(() => {
    if (!wanted.current || first === null) return;
    return focusRowWhenOnNothing(view, first, () => rememberedFocus(view) === undefined);
  }, [view, first]);
}

/** `playerIsOn`; a closed panel or one under a dialog doesn't take the controller. */
const playerIsOnShown = (row: HTMLElement) =>
  row.ownerDocument.visibilityState === "visible" ? playerIsOn(row) : "elsewhere";

/**
 * Keep the player on a list whose remembered row is removed (#538): focus
 * goes to the row that took its place, or to `noRows` with none left
 * (rememberRows). `rows` are the keys shown, in order, and null while the
 * list isn't read; `exists` tells a removed row from a hidden one. Goes
 * before `useRestoreFocus`, which then finds the right row when the panel is
 * built again. `enabled` as there: false leaves focus alone on mount.
 */
export function useRemovedRowFocus(
  view: string,
  enabled: boolean,
  rows: readonly string[] | null,
  exists: (key: string) => boolean,
  noRows: string | null,
): void {
  const mayFocus = useRef(enabled);
  // Kept across list reads: a second read mustn't stop the look for the first.
  const cancel = useRef(() => {});
  useEffect(() => {
    if (!rows || noRows === null) return;
    const next = rememberRows(view, rows, exists, noRows);
    if (next !== null && mayFocus.current) {
      cancel.current();
      cancel.current = focusRowWhenOnNothing(
        view,
        next,
        () => rememberedFocus(view) === next,
        playerIsOnShown,
      );
    }
  });
  useEffect(() => {
    mayFocus.current = true;
    return () => cancel.current();
  }, [view]);
}
