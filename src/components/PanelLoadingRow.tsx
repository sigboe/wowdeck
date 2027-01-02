import { useRef } from "react";
import { Field, PanelSectionRow } from "@decky/ui";
import { useFocusWhenOnNothing } from "../firstFocus";
import { RowSpinner } from "./RowGlyph";

/**
 * "Loading…" in the panel until the installations are read (#539). It is a
 * focus stop and takes focus while the player is on nothing: with no focus
 * in the panel, their first press went to Decky's Back button (DEVICE,
 * kaptan, 2027-01-02, #554). It isn't in the focus memory, and Steam leaves
 * the player on nothing when it goes, so the view that follows starts on its
 * own row. `onFocus` tells the panel that view has to.
 */
export function PanelLoadingRow({ onFocus }: { onFocus?: () => void }) {
  const ref = useRef<HTMLDivElement | null>(null);
  useFocusWhenOnNothing(() => ref.current);
  return (
    <PanelSectionRow>
      <div role="status">
        <Field focusable ref={ref} label="Loading…" onGamepadFocus={onFocus}>
          <RowSpinner />
        </Field>
      </div>
    </PanelSectionRow>
  );
}
