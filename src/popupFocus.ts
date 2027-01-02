import { showContextMenu as steamShowContextMenu, showModal as steamShowModal } from "@decky/ui";
import { FOCUSABLE_INSIDE } from "./focusMemory";
import { giveFocus, steamFront, type SteamFront } from "./playersFocus";

/**
 * Dialogs and menus that start with something focused. Opened over a dialog
 * that came from the panel, Steam often leaves its window inactive, so the
 * new popup has an entry picked and no focus (#568; rule F11 in
 * docs/ui/focus.md, evidence in docs/ui/device-notes.md §8.4j). WoWDeck
 * opens all its dialogs and menus with the two functions below.
 */

/** Time between two looks. A timer, not a frame of some window (guide G7). */
const LOOK_MS = 50;
/** How long after an opening focus is put right. */
const GIVE_UP_MS = 2000;
/** Steam's name for the tree of a dialog or a menu starts with this. */
const POPUP = "ModalDialogOverlay";

let watch: ReturnType<typeof setTimeout> | undefined;

/** Where a popup without focus starts: what Steam picked, else its chosen entry, else its first. */
function startOf({ root, picked }: SteamFront): HTMLElement | undefined {
  if (picked && root.contains(picked)) return picked;
  const stops = [...root.querySelectorAll<HTMLElement>(FOCUSABLE_INSIDE)].filter(
    // Steam's groups can carry the same marks as the controls inside them.
    (stop) => !stop.querySelector(FOCUSABLE_INSIDE),
  );
  return stops.find((stop) => stop.matches('[aria-selected="true"]')) ?? stops[0];
}

/**
 * Call right before a dialog or a menu opens that Steam or Decky shows by
 * itself: a `Dropdown`'s menu (`onMenuWillOpen`) or `openFilePicker`. If
 * nothing has focus once it is there, it gets focus, also when its first
 * control comes up to two seconds later. What already has focus keeps it.
 */
export function focusNextPopup(): void {
  clearTimeout(watch);
  const under = steamFront();
  if (!under) return;
  const helped = new Set([under.root]);
  let unfocused: HTMLElement | null = null;
  const look = (left: number) => {
    watch = setTimeout(() => {
      const front = steamFront();
      const popup = front?.id.startsWith(POPUP) && !front.focused ? front : null;
      // Twice in a row: Steam has nothing focused for a moment while it opens one.
      if (popup && popup.root === unfocused && !helped.has(popup.root)) {
        const start = startOf(popup);
        if (start) {
          helped.add(popup.root);
          giveFocus(start);
        }
      }
      unfocused = popup?.root ?? null;
      if (left > 1) look(left - 1);
    }, LOOK_MS);
  };
  look(GIVE_UP_MS / LOOK_MS);
}

/** Steam's `showModal`, for a dialog that starts with focus. */
export const showModal: typeof steamShowModal = (...args) => {
  focusNextPopup();
  return steamShowModal(...args);
};

/** Steam's `showContextMenu`, for a menu that starts with focus. */
export const showContextMenu: typeof steamShowContextMenu = (...args) => {
  focusNextPopup();
  return steamShowContextMenu(...args);
};
