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

/** One of Steam's navigation trees: the panel, a dialog or a menu. Any part can be missing. */
interface NavTree {
  m_ID?: string;
  m_Root?: { m_element?: HTMLElement | null };
  GetLastFocusedNode?(): { m_element?: HTMLElement | null } | null | undefined;
}

/** What the player's next press goes to: the panel, a dialog or a menu. */
export interface SteamFront {
  /** Steam's name for it, such as "QuickAccess-NA" or "ModalDialogOverlay_Modal_5". */
  id: string;
  root: HTMLElement;
  /** Whether anything in it has Steam's focus. */
  focused: boolean;
  /** The element Steam has picked in it, also while nothing has focus. */
  picked: HTMLElement | null;
}

/**
 * Steam's own focus state; null when it can't be read. While Steam's window
 * isn't active nothing has focus, and neither `activeElement` nor
 * `playersFocus` tells: the page still names the element of the dialog
 * underneath (DEVICE kaptan, 2027-01-01, #568).
 */
export function steamFront(): SteamFront | null {
  try {
    const nav = getFocusNavController?.();
    if (typeof nav?.GetActiveNavTree !== "function") return null;
    const active: NavTree | undefined = nav.GetActiveNavTree();
    const context = nav.m_ActiveContext ?? nav.m_LastActiveContext;
    const tree: NavTree | undefined =
      context?.m_LastActiveFocusNavTree ?? context?.m_LastActiveNavTree ?? active;
    const root = tree?.m_Root?.m_element;
    if (!root) return null;
    const picked = tree.GetLastFocusedNode?.()?.m_element ?? null;
    return {
      id: tree.m_ID ?? "",
      root,
      focused:
        !!active &&
        (!!picked ||
          !!root.querySelector(".gpfocus") ||
          root.contains(root.ownerDocument.activeElement)),
      picked,
    };
  } catch {
    return null;
  }
}

/**
 * Focus `element`, and with it Steam's window: that follows the page's focus
 * events, which an element the page already counts as focused doesn't send.
 */
export function giveFocus(element: HTMLElement): void {
  if (element.ownerDocument.activeElement === element) element.blur();
  element.focus();
}
