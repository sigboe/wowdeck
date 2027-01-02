import { useEffect, useState, useSyncExternalStore } from "react";
import {
  DialogBody,
  DialogButton,
  DialogControlsSection,
  DialogFooter,
  DialogHeader,
  Field,
  ModalRoot,
  ToggleField,
} from "@decky/ui";
import { showModal } from "../popupFocus";
import { focusElement, focusIfReady } from "../focusMemory";
import { playersFocus } from "../playersFocus";
import { settingsStore } from "../settings";
import { FocusSlot } from "./FocusSlot";
import { ScrollBuffer } from "./ScrollBuffer";
import { descriptionStyle } from "../steamTheme";
import { wowupModalStyleCss } from "../sharedStyles";
import { previousVersionsUsageLine } from "../previousVersions";
import {
  clearPreviousVersions,
  usePreviousVersionsClearing,
  usePreviousVersionsUsage,
} from "../previousVersionsUsage";

const TITLE = "Previous versions";
/** Focus-memory view of the modal's rows. */
const VIEW = "modal.previousVersions";

/**
 * Options › Updates › Previous versions (BEYOND-02, #207): keep each
 * addon's previous version after an update, the space kept versions use,
 * and Clear. Clear is disabled while nothing is kept, and the D-pad skips it
 * then (#553).
 */
export function PreviousVersionsModal({ closeModal }: { closeModal?: () => void }) {
  const { settings } = useSyncExternalStore(settingsStore.subscribe, settingsStore.get);
  const { data: usage, error, refresh } = usePreviousVersionsUsage();
  const clearing = usePreviousVersionsClearing();
  const canClear = !clearing && !error && !!usage?.count;
  // Steam drops focus when the focused row stops being a focus stop. So Clear
  // stays one until focus has moved to the toggle, the stop above it.
  const [onClear, setOnClear] = useState(false);
  const leaveClear = onClear && !canClear && !clearing;
  useEffect(() => {
    const keep = focusElement(VIEW, "keep") as HTMLElement | null;
    if (leaveClear && keep && playersFocus(keep.ownerDocument) !== "elsewhere") {
      focusIfReady(VIEW, "keep");
    }
  }, [leaveClear]);

  return (
    <ModalRoot onCancel={closeModal} closeModal={closeModal}>
      <DialogHeader>{TITLE}</DialogHeader>
      <DialogBody>
        <style>{wowupModalStyleCss()}</style>
        <ScrollBuffer>
          <DialogControlsSection>
            <FocusSlot view={VIEW} id="keep">
              <ToggleField
                label="Keep previous versions"
                description={
                  <span style={descriptionStyle}>
                    After an update, an addon's Options menu can roll it back
                  </span>
                }
                checked={settings.keepPreviousVersions}
                onChange={(on) => void settingsStore.save({ keepPreviousVersions: on })}
              />
            </FocusSlot>
            <Field
              label="Space used"
              description={
                <span style={descriptionStyle}>
                  {error ? error : usage ? previousVersionsUsageLine(usage) : "…"}
                </span>
              }
            />
            <Field
              focusable={canClear || clearing || onClear}
              label={clearing ? "Clearing previous versions…" : "Clear previous versions"}
              disabled={!canClear}
              onClick={canClear ? () => void clearPreviousVersions() : undefined}
              onOKActionDescription={canClear ? "Clear" : undefined}
              onGamepadFocus={() => setOnClear(true)}
              onGamepadBlur={() => setOnClear(false)}
            />
            {error && (
              <Field
                focusable
                label="Try again"
                onClick={() => void refresh()}
                onOKActionDescription="Retry"
              />
            )}
          </DialogControlsSection>
        </ScrollBuffer>
      </DialogBody>
      <DialogFooter>
        <DialogButton onClick={closeModal}>Close</DialogButton>
      </DialogFooter>
    </ModalRoot>
  );
}

export function openPreviousVersionsModal(): void {
  const close = () => modalResult.Close();
  const modalResult = showModal(<PreviousVersionsModal closeModal={close} />, window, {
    strTitle: TITLE,
    bHideMainWindowForPopouts: false,
  });
}
