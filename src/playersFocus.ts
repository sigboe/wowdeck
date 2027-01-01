import { getFocusNavController } from "@decky/ui";

/** The document the controller is in; undefined when Steam doesn't say. */
function controllerDocument(): Document | undefined {
  try {
    return getFocusNavController?.()?.GetActiveNavTree?.()?.m_Root?.m_element?.ownerDocument;
  } catch {
    return undefined;
  }
}

/**
 * The element in `doc` the player is on; null when they are on nothing.
 * "elsewhere" when the controller is in another window, such as the Quick
 * Access menu: `doc` keeps its `activeElement` behind that one.
 */
export function playersFocus(doc: Document): Element | null | "elsewhere" {
  if ((controllerDocument() ?? doc) !== doc) return "elsewhere";
  // Steam marks the element itself: `activeElement` can be <body> while the
  // player is on a button (docs/ui/device-notes.md §8.4c).
  const focused = doc.querySelector(".gpfocus") ?? doc.activeElement;
  return focused === doc.body ? null : focused;
}
