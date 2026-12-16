import { engine } from "../../engineLink";
import { RowChevron } from "../RowGlyph";
import { UpdateDot } from "../UpdateDot";
import { useSyncExternalStore } from "react";
import { ButtonItem, Field, Navigation, ToggleField } from "@decky/ui";

import type { CurseForgeAuthStatus, ProviderInfo } from "../../types";
import { toastError } from "../../toast";
import { curseForgeRowState } from "../../curseForgeAuthUi";
import { descriptionStyle } from "../../steamTheme";
import { openCurseForgeKeyModal } from "./CurseForgeKeyModal";
import { providerLabel } from "../../addonRow";
import { PROVIDER_ID } from "../../../backend/src/api/providers";
import { SettingsRow } from "./common";
import { sourceOffDescription } from "../../sourceAccess";
import { clearSourceJump, sourceJump, sourceRowKey, subscribeSourceJump } from "../../optionsJump";
import { sourcesStore } from "../../sourcesStore";

import { startTsmSignIn } from "../../tsmSignIn";
import { openPanel } from "../../openPanel";
import { tsmModule, useTsmStatus } from "../../tsmReads";
import {
  FWC_PRIVACY_LABEL,
  openFwcPrivacyPage,
  turnOnForeverWowCraft,
} from "./ForeverWowCraftConsentModal";
import { fwcModule } from "../../fwcReads";
import { useResource } from "../../useResource";

const signInBrowser = {
  open: (url: string) => Navigation.NavigateToExternalWeb(url),
  // Back to Options, where sign-in started: the QAM closed when the browser opened.
  close: () => {
    Navigation.NavigateBack();
    openPanel("settings");
  },
};

interface Props {
  /** The rows to show, in order: the section has already picked them. */
  providers: readonly ProviderInfo[];
  /** CurseForge's key status; null while loading, or in a section without CurseForge. */
  curseForgeAuth?: CurseForgeAuthStatus | null;
  /** The key modal saved or cleared a key: reload the CurseForge status. */
  onCurseForgeKeyChanged?: () => Promise<void>;
}

/**
 * One on/off row per source, shared by Options' Addon sources and Helpers
 * sections. CurseForge's row also sets up its key (curseForgeAuthUi.ts): a
 * `>` row while no key is usable, else a toggle, whose Options button (≡)
 * "API key" opens the same modal while the player's own key is in use.
 * TradeSkillMaster's toggle signs in when turned on with no account, X signs
 * out, and Sign in / Cancel sign-in buttons follow the account's state.
 * ForeverWowCraft's toggle opens its consent dialog when turned on before
 * the player has agreed, Y opens the project's privacy policy, and X
 * forgets its identity at the pipe while it has one.
 *
 * The Options jump (optionsJump.ts) marks the rows it navigated for; they
 * blink until the jump is used, focus moves on, or the section leaves.
 */
export function SourceRows({
  providers,
  curseForgeAuth = null,
  onCurseForgeKeyChanged = async () => {},
}: Props) {
  const { data: tsm } = useTsmStatus();
  const jump = useSyncExternalStore(subscribeSourceJump, sourceJump);
  // ForeverWowCraft's state (no installation): whether it has an identity at the pipe.
  const { data: fwc } = useResource(
    fwcModule.state,
    providers.some((p) => p.id === PROVIDER_ID.ForeverWowCraft) ? "" : null,
  );

  return (
    <>
      {providers.map((p) => {
        const marked = jump?.marked.has(p.id) ?? false;
        const curseRow = p.id === PROVIDER_ID.Curse ? curseForgeRowState(p, curseForgeAuth) : null;
        const openKey = () => {
          if (marked) {
            clearSourceJump();
          }
          openCurseForgeKeyModal(curseForgeAuth, onCurseForgeKeyChanged);
        };
        // Off keeps the TradeSkillMaster account; X forgets it.
        const tsmAccount = p.id === PROVIDER_ID.TradeSkillMaster && !!tsm?.account;
        // Off keeps ForeverWowCraft's identity at the pipe; X forgets it.
        const fwcIdentity = p.id === PROVIDER_ID.ForeverWowCraft && !!fwc?.identity;
        return (
          <SettingsRow
            key={p.id}
            actions={
              curseRow === "ownKeyToggle"
                ? { onOptionsButton: openKey, onOptionsActionDescription: "API key" }
                : tsmAccount
                  ? {
                      onSecondaryActionDescription: "Sign out",
                      onSecondaryButton: () => {
                        void tsmModule
                          .signOut()
                          .catch((e) => toastError("Couldn't sign out of TradeSkillMaster", e));
                      },
                    }
                  : p.id === PROVIDER_ID.ForeverWowCraft
                    ? {
                        // The project's policy, open again after consent; Y as in the dialog.
                        onOptionsButton: () => openFwcPrivacyPage(),
                        onOptionsActionDescription: FWC_PRIVACY_LABEL,
                        ...(fwcIdentity && {
                          onSecondaryActionDescription: "Forget identity",
                          onSecondaryButton: () => {
                            void fwcModule
                              .forgetIdentity()
                              .catch((e) =>
                                toastError("Couldn't forget the ForeverWowCraft identity", e),
                              );
                          },
                        }),
                      }
                    : undefined
            }
            id={sourceRowKey(p.id)}
            className={marked ? "wowdeck-source-jump" : undefined}
            // One blink for every marked row: a row that mounts later
            // starts its animation part-way through, in step with the rest.
            style={
              marked && jump ? { animationDelay: `${jump.startedAt - Date.now()}ms` } : undefined
            }
          >
            {curseRow === "keyRow" ? (
              <Field
                focusable
                label={providerLabel(p.id)}
                description={<span style={descriptionStyle}>Needs an API key</span>}
                onClick={openKey}
              >
                <RowChevron />
              </Field>
            ) : (
              <>
                {p.id === PROVIDER_ID.TradeSkillMaster && tsm?.state === "signedOut" && (
                  <div style={{ position: "relative" }}>
                    <UpdateDot color="action" />
                  </div>
                )}
                <ToggleField
                  checked={p.enabled}
                  // The account goes in the description: in the label it
                  // truncated to "TradeSkillMaster ·" (DEVICE, 2026-11-12).
                  label={providerLabel(p.id)}
                  disabled={p.requiresApiKey && !p.configured}
                  description={
                    p.requiresApiKey && !p.configured
                      ? "Needs an API key"
                      : curseRow === "ownKeyToggle"
                        ? "Using your API key"
                        : tsmAccount && !p.enabled
                          ? "Your account stays signed in while off. X signs out."
                          : fwcIdentity && !p.enabled
                            ? "Your identity at ForeverWowCraft stays while off. X forgets it."
                            : p.id === PROVIDER_ID.TradeSkillMaster && tsm?.account
                              ? `Signed in as ${tsm.account}`
                              : !p.enabled
                                ? (sourceOffDescription(p.id) ?? undefined)
                                : undefined
                  }
                  onChange={async (checked) => {
                    // The marked row was used: the attention effect has done its job.
                    if (marked) {
                      clearSourceJump();
                    }
                    // Shown at once; the store goes back to the engine's list on failure.
                    try {
                      if (
                        p.id === PROVIDER_ID.TradeSkillMaster &&
                        checked &&
                        tsm?.state !== "signedIn" &&
                        !tsm?.account
                      ) {
                        await startTsmSignIn(engine.rpc, signInBrowser);
                      } else if (p.id === PROVIDER_ID.ForeverWowCraft && checked) {
                        // The consent dialog first, until the player has agreed once.
                        await turnOnForeverWowCraft(() => sourcesStore.setEnabled(p.id, true));
                      } else {
                        await sourcesStore.setEnabled(p.id, checked);
                      }
                    } catch (e) {
                      toastError(`Couldn't change ${providerLabel(p.id)}`, e);
                    }
                  }}
                />
                {p.id === PROVIDER_ID.TradeSkillMaster && tsm?.state === "signedOut" && (
                  <ButtonItem
                    layout="below"
                    onClick={async () => {
                      try {
                        await startTsmSignIn(engine.rpc, signInBrowser);
                      } catch (e) {
                        toastError("Couldn't sign in to TradeSkillMaster", e);
                      }
                    }}
                  >
                    Sign in
                  </ButtonItem>
                )}
                {p.id === PROVIDER_ID.TradeSkillMaster && tsm?.state === "signingIn" && (
                  <ButtonItem
                    layout="below"
                    onClick={async () => {
                      try {
                        await tsmModule.cancel();
                      } catch (e) {
                        toastError("Couldn't cancel TradeSkillMaster sign-in", e);
                      }
                    }}
                  >
                    Cancel sign-in
                  </ButtonItem>
                )}
              </>
            )}
          </SettingsRow>
        );
      })}
    </>
  );
}
