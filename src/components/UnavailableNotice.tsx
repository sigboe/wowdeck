import { RowGlyph } from "./RowGlyph";
import { type RefObject, useEffect, useRef, useState } from "react";
import { Field, PanelSection, PanelSectionRow } from "@decky/ui";
import { rememberFocus, rememberedFocus, requestFocus } from "../focusMemory";
import { useFirstFocus } from "../firstFocus";
import type { Installation } from "../types";
import { descriptionStyle } from "../steamTheme";
import { unavailableWording } from "../installationAvailability";
import { focusTarget } from "./FocusSlot";

/** The notice's focus key in its view. */
const NOTICE = "unavailableNotice";
/** Where focus goes when the list comes back and the row the player left is unknown. */
const LIST_TOP = "refresh";

/**
 * My Addons swaps its list for the notice when the active installation's
 * card goes out, and back when it returns. Steam leaves the controller on
 * nothing when the focused row is removed (PC-16), so a swap that took
 * focus with it hands focus to the notice, and back to the row the player
 * left (Refresh when unknown) once the list returns. Focus elsewhere (the
 * tab bar, Steam's sidebar) stays where it is; only the remembered row is
 * corrected. The row left is kept in focus memory, so a panel closed on
 * the notice and opened after the card is back lands on it too.
 * `anchorRef` is any element that outlives the swap (for its document).
 *
 * Returns whether the list may restore its remembered row when it mounts:
 * not after a swap, which this hook has handled.
 */
export function useUnavailableSwapFocus(
  view: string,
  anchorRef: RefObject<HTMLElement | null>,
  unavailable: boolean,
): boolean {
  const listView = `${view}.list`;
  const listRow = () => rememberedFocus(listView) ?? LIST_TOP;
  const [swapped, setSwapped] = useState(() => {
    // Opened after the card came back with the notice remembered: the list,
    // mounting below, restores the row left instead. Set before it mounts.
    if (!unavailable && rememberedFocus(view) === NOTICE) {
      rememberFocus(view, listRow());
    }
    return unavailable;
  });
  const mounted = useRef(false);
  useEffect(() => {
    const remembered = rememberedFocus(view);
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    if (unavailable) {
      setSwapped(true);
      if (remembered !== undefined && remembered !== NOTICE) {
        rememberFocus(listView, remembered);
      }
    } else if (remembered === NOTICE) {
      rememberFocus(view, listRow());
    }
    const doc = anchorRef.current?.ownerDocument;
    const win = doc?.defaultView;
    if (!doc || !win) {
      return;
    }
    // After the render that swapped them, when the new rows are registered.
    const frame = win.requestAnimationFrame(() => {
      const lost = !doc.activeElement || doc.activeElement === doc.body;
      if (lost && doc.visibilityState === "visible" && anchorRef.current?.isConnected) {
        requestFocus(view, unavailable ? NOTICE : listRow());
      }
    });
    return () => win.cancelAnimationFrame(frame);
  }, [unavailable]);
  return !swapped;
}

/**
 * My Addons in place of the list while the active installation's folder
 * can't be reached (GLOSSARY: Unavailable installation): what's missing
 * and that nothing is lost. Neither empty nor an error (A2): the list is
 * kept, out of reach. A looks again, so a card put back while the panel is
 * open shows its addons. Nothing shows for an available installation.
 */
export function UnavailableNotice({
  view,
  installation,
  restoreRows,
  onCheckAgain,
}: {
  view: string;
  installation: Pick<Installation, "availability">;
  /** Start on the notice when no row is remembered (guide S21). */
  restoreRows: boolean;
  onCheckAgain: () => void;
}) {
  useFirstFocus(view, restoreRows, NOTICE);
  const wording = unavailableWording(installation);
  if (!wording) {
    return null;
  }
  const { label, description, icon: Icon } = wording;
  return (
    <PanelSection>
      <PanelSectionRow>
        <Field
          focusable
          {...focusTarget(view, NOTICE)}
          label={label}
          description={<span style={descriptionStyle}>{description}</span>}
          onClick={onCheckAgain}
          onOKActionDescription="Check again"
        >
          <RowGlyph>
            <Icon />
          </RowGlyph>
        </Field>
      </PanelSectionRow>
    </PanelSection>
  );
}
