import type { ReactNode } from "react";
import { PanelSection, PanelSectionRow, Spinner } from "@decky/ui";
import { installationsKnown, stateFileRecoveryFor, type AddonSessionState } from "../addonSession";
import { descriptionStyle, inlineSpinnerStyle } from "../steamTheme";
import { RecoveryScreen } from "./RecoverySection";

/**
 * A panel tab that needs the installations (Set up, My Addons, Get Addons):
 * its content once the engine has said which there are, until then that it
 * is loading, and the Recovery screen when they can't be read (#539). An
 * unreadable state file shows nothing here: its notice is above every tab
 * (RecoveryNotice).
 */
export function InstallationsGate({
  state,
  asked,
  children,
}: {
  state: AddonSessionState;
  /** This panel has asked for the installations. Before that a failure is the plugin load's own read, and this one decides. */
  asked: boolean;
  children: ReactNode;
}) {
  const known = installationsKnown(state);
  if (known === "some" || known === "none") {
    return children;
  }
  if (stateFileRecoveryFor(state)) {
    return null;
  }
  if (known === "failed" && asked) {
    return <RecoveryScreen />;
  }
  return (
    <PanelSection>
      <PanelSectionRow>
        {/* No focus stop: it goes away, and would leave focus on nothing. */}
        <div role="status" style={descriptionStyle}>
          <Spinner style={inlineSpinnerStyle} />
          Loading…
        </div>
      </PanelSectionRow>
    </PanelSection>
  );
}
