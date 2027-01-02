import { showContextMenu as steamShowContextMenu, showModal as steamShowModal } from "@decky/ui";
import { FOCUSABLE_INSIDE } from "./focusMemory";
import { lookAgain } from "./lookAgain";
import { giveFocus, steamFront, type SteamFront } from "./playersFocus";

/**
 * Dialogs and menus that start with something focused. Opened over a dialog
 * that came from the panel, Steam often leaves its window inactive, so the
 * new popup has an entry picked and no focus (#568; rule F11 in
 * docs/ui/focus.md, evidence in docs/ui/device-notes.md §8.4j). WoWDeck
 * opens all its dialogs and menus with the two functions below.
 */

/** Steam's name for the tree of a dialog or a menu starts with this. */
const POPUP = "ModalDialogOverlay";

/** Ends the looks for the last opening. */
let stopLooking = () => {};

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
  stopLooking();
  const under = steamFront();
  if (!under) return;
  const helped = new Set([under.root]);
  let unfocused: HTMLElement | null = null;
  stopLooking = lookAgain(() => {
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
    // Another popup can follow this one.
    return false;
  });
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
