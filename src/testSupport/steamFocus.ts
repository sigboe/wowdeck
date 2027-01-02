/**
 * Steam's focus navigation as WoWDeck reads it (docs/ui/device-notes.md
 * §8.4j), for tests: the panel and each dialog or menu is a tree, the last
 * one opened is in front, and the window they are in is active or not.
 * While it isn't, Steam has picked an entry but shows no focus and the page
 * keeps its `activeElement` (DEVICE kaptan 2027-01-01, #568).
 */
export interface SteamFocus {
  /** What `getFocusNavController` from @decky/ui returns. */
  controller: unknown;
  /**
   * Put a tree with `html` in front. `pick` selects the entry Steam picks;
   * without it Steam has picked none.
   */
  open(id: string, html: string, pick?: string): HTMLElement;
  /** Take the tree in front away; the one under it is in front again. */
  close(): void;
  /** Steam's window loses or gets its focus. */
  setActive(active: boolean): void;
  /** As after a Steam update: no focus class, and no picked entry to read. */
  loseMarks(): void;
  /** The element with Steam's focus ring; null when the player sees none. */
  ring(): Element | null;
}

export function createSteamFocus(doc: Document): SteamFocus {
  interface Tree {
    m_ID: string;
    m_Root: { m_element: HTMLElement };
    picked: HTMLElement | null;
    GetLastFocusedNode(): { m_element: HTMLElement } | undefined;
  }
  const trees: Tree[] = [];
  const front = (): Tree | undefined => trees[trees.length - 1];
  const context = {
    get m_LastActiveFocusNavTree() {
      return front();
    },
  };
  let active = true;
  let marks = true;
  const paint = () => {
    for (const el of doc.querySelectorAll(".gpfocus")) el.classList.remove("gpfocus");
    if (active && marks) front()?.picked?.classList.add("gpfocus");
  };
  doc.addEventListener("focusin", (event) => {
    const el = event.target as HTMLElement;
    const tree = trees.find((t) => t.m_Root.m_element.contains(el));
    if (tree) tree.picked = el;
    active = true;
    paint();
  });
  return {
    controller: {
      get m_ActiveContext() {
        return active ? context : undefined;
      },
      m_LastActiveContext: context,
      GetActiveNavTree: () => (active ? front() : undefined),
    },
    open(id, html, pick) {
      const root = doc.createElement("div");
      root.innerHTML = html;
      doc.body.append(root);
      const tree: Tree = {
        m_ID: id,
        m_Root: { m_element: root },
        picked: pick === undefined ? null : root.querySelector<HTMLElement>(pick),
        GetLastFocusedNode: () => (marks && tree.picked ? { m_element: tree.picked } : undefined),
      };
      trees.push(tree);
      paint();
      return root;
    },
    close() {
      trees.pop()?.m_Root.m_element.remove();
      paint();
    },
    setActive(now) {
      active = now;
      paint();
    },
    loseMarks() {
      marks = false;
      paint();
    },
    ring: () => doc.querySelector(".gpfocus"),
  };
}
