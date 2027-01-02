import { useEffect, useSyncExternalStore } from "react";
import { ButtonItem, Field, Navigation, PanelSection, PanelSectionRow } from "@decky/ui";
import type { UpdateChannel } from "../../backend/src/api/contracts";
import { recoveryStore } from "../recoveryScreen";
import { RECOVERY_RELEASES_PAGE, recoveryRow } from "../recoveryStore";
import { STEAM } from "../steamTheme";

const CHANNELS: readonly UpdateChannel[] = ["stable", "beta"];

/**
 * The Recovery screen's update section, under Retry (GLOSSARY: Recovery
 * screen): the newest Stable and Beta builds, each installable over this
 * one through Decky's prompt, and the releases page. It checks when it
 * appears; a row is disabled only while a build is being prepared.
 */
function RecoverySection() {
  const state = useSyncExternalStore(recoveryStore.subscribe, recoveryStore.get);
  useEffect(() => {
    void recoveryStore.ensureChecked();
  }, []);
  return (
    <PanelSection title="Install a working build">
      {CHANNELS.map((channel) => {
        const row = recoveryRow(state, channel);
        return (
          <PanelSectionRow key={channel}>
            {row.button === null ? (
              <Field focusable label={row.label} description={row.description} />
            ) : (
              <ButtonItem
                layout="below"
                label={row.label}
                description={row.description}
                disabled={row.disabled}
                onClick={() => void recoveryStore.install(channel)}
              >
                {row.button}
              </ButtonItem>
            )}
          </PanelSectionRow>
        );
      })}
      {state.error !== null && (
        <PanelSectionRow>
          <Field focusable label={<span style={{ color: STEAM.danger }}>{state.error}</span>} />
        </PanelSectionRow>
      )}
      <PanelSectionRow>
        <ButtonItem
          layout="below"
          onClick={() => Navigation.NavigateToExternalWeb(RECOVERY_RELEASES_PAGE)}
        >
          Open releases page
        </ButtonItem>
      </PanelSectionRow>
    </PanelSection>
  );
}

/**
 * The Recovery screen (GLOSSARY): Retry, and below it a way out of a build
 * whose engine can't start that never calls the engine.
 */
export function RecoveryScreen() {
  return (
    <>
      <PanelSection>
        <PanelSectionRow>
          <Field
            label="WoWDeck Addon Manager couldn't start"
            description="Try again. If it keeps happening, install a working build below."
          />
        </PanelSectionRow>
        <PanelSectionRow>
          <ButtonItem layout="below" onClick={() => window.location.reload()}>
            Retry
          </ButtonItem>
        </PanelSectionRow>
      </PanelSection>
      <RecoverySection />
    </>
  );
}
