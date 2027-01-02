import type { ReactNode } from "react";
import { PanelSection } from "@decky/ui";
import { installationsKnown, stateFileRecoveryFor, type AddonSessionState } from "../addonSession";
import { PanelLoadingRow } from "./PanelLoadingRow";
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
  onLoadingFocus,
  children,
}: {
  state: AddonSessionState;
  /** This panel has asked for the installations. Before that a failure is the plugin load's own read, and this one decides. */
  asked: boolean;
  /** The player waits on the loading line, so the content has to start with focus. */
  onLoadingFocus?: () => void;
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
      <PanelLoadingRow onFocus={onLoadingFocus} />
    </PanelSection>
  );
}
