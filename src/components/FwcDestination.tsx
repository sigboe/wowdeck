import { useSyncExternalStore } from "react";
import { ButtonItem, ConfirmModal, Field, PanelSectionRow, showModal } from "@decky/ui";
import type { Addon } from "../types";
import { engine } from "../engineLink";
import { addonSession } from "../session";
import { backendErrorMessage, errorText } from "../errors";
import { descriptionStyle } from "../steamTheme";
import { fwcModule, fwcScannerWork, useFwcState } from "../fwcReads";
import { browseFocusView, holdBrowseSessionForModal } from "../browseSessionState";
import { requestFocus } from "../focusMemory";
import { openPanel } from "../openPanel";
import { FocusSlot } from "./FocusSlot";
import { FWC_SCANNER_ID, PROVIDER_ID } from "../../backend/src/api/providers";

/** The scanner's folder before it was renamed on 29 Sep 2026. */
const OLD_SCANNER = "ForeverCraftScanner";
/** Focus-memory key of the Replace button, for the confirmation's return (S36). */
const FWC_REPLACE = "replace-old-scanner";

/**
 * Replace the old-name scanner (foreverwowcraft.replaceOldScanner). Module
 * scope: the confirmation unmounts the panel (G4, P6), so the work and its
 * failure live in the installation's scanner work.
 */
function replaceOldScanner(installationId: string): void {
  const work = fwcScannerWork(installationId);
  work.patch({ busy: true, error: undefined });
  void addonSession
    .installElsewhere(installationId, () =>
      engine.rpc("foreverwowcraft.replaceOldScanner", { installationId }),
    )
    .catch((e) => {
      work.patch({ error: `Couldn't replace ${OLD_SCANNER}. ${errorText(e)}` });
    })
    .finally(() => {
      work.patch({ busy: false });
      fwcModule.changed();
    });
}

/** Ask before replacing: what happens, and that WoW must be closed. */
function confirmReplace(installationId: string): void {
  const releaseHold = holdBrowseSessionForModal();
  showModal(
    <ConfirmModal
      strTitle={`Replace ${OLD_SCANNER}?`}
      strDescription={`WoWDeck backs up WTF, removes ${OLD_SCANNER}, installs ForeverWowCraftScanner and carries each account's saved scans over to the new name. Close World of Warcraft first.`}
      strOKButtonText="Replace"
      strCancelButtonText="Cancel"
      onOK={() => replaceOldScanner(installationId)}
    />,
    window,
    {
      bHideMainWindowForPopouts: false,
      fnOnClose: () => {
        requestFocus(browseFocusView("fwc"), FWC_REPLACE);
        openPanel("browse");
        releaseHold();
      },
    },
  );
}

/** The scanner row's description: its version, and a waiting update. */
export function scannerDescription(scanner: Addon | null): string {
  if (!scanner) {
    return "Not installed";
  }
  const version = scanner.version ? `Version ${scanner.version}` : "Installed";
  return scanner.updateAvailable && scanner.availableVersion
    ? `${version} · ${scanner.availableVersion} is ready to install`
    : version;
}

/**
 * The Scanner view: whether the ForeverWowCraftScanner addon is installed in
 * the active installation, its version and a waiting update, with install
 * or update. A non-Forever installation, or none at all, says so.
 */
function Scanner({ installationId }: { installationId: string | null }) {
  const { data, error } = useFwcState(installationId);
  const work = fwcScannerWork(installationId ?? "");
  const { busy, error: workError } = useSyncExternalStore(work.subscribe, work.get);

  // Loading, then a failed read as an error, never as "not installed" (A2, A9).
  if (!data) {
    return (
      <PanelSectionRow>
        <Field focusable label={error ?? "Reading the scanner…"} />
      </PanelSectionRow>
    );
  }
  if (data.client === "noForever") {
    return (
      <PanelSectionRow>
        <Field
          focusable
          label="No World of Warcraft: Forever installation"
          description={
            <span style={descriptionStyle}>
              The scanner works only with World of Warcraft: Forever
            </span>
          }
        />
      </PanelSectionRow>
    );
  }
  if (data.client === "otherClient" || !installationId) {
    return (
      <PanelSectionRow>
        <Field
          focusable
          label="The scanner is for World of Warcraft: Forever"
          description={
            <span style={descriptionStyle}>Pick your Forever installation to install it</span>
          }
        />
      </PanelSectionRow>
    );
  }

  const scanner = data.scanner;
  const old = data.oldScanner;
  // With the old name on disk, Replace installs the scanner: Install would leave two running.
  const action = !scanner ? (old ? null : "Install") : scanner.updateAvailable ? "Update" : null;
  const run = () => {
    work.patch({ busy: true, error: undefined });
    // The addon session owns an install it didn't start: switching waits for
    // it, and My Addons reads its list again when it settles.
    void addonSession
      .installElsewhere(installationId, () =>
        scanner
          ? engine.rpc("addons.update", { addonId: scanner.id })
          : engine.rpc("addons.install", {
              providerId: PROVIDER_ID.ForeverWowCraft,
              externalId: FWC_SCANNER_ID,
              installationId,
            }),
      )
      .then(({ operation }) => {
        if (operation.status === "failed") {
          work.patch({
            error: `Couldn't ${scanner ? "update" : "install"} the scanner. Try again.`,
          });
        }
      })
      .catch((e) => {
        backendErrorMessage(e);
        work.patch({ error: `Couldn't ${scanner ? "update" : "install"} the scanner. Try again.` });
      })
      .finally(() => {
        work.patch({ busy: false });
        fwcModule.changed();
      });
  };
  return (
    <>
      {old && (
        <>
          <PanelSectionRow>
            <Field
              focusable
              label={`${OLD_SCANNER}, the scanner's old name`}
              description={
                <span style={descriptionStyle}>
                  {old.version ? `Version ${old.version}. ` : ""}Two scanners would both run.
                  Replace it, and its saved scans carry over.
                </span>
              }
            />
          </PanelSectionRow>
          <PanelSectionRow>
            <FocusSlot view={browseFocusView("fwc")} id={FWC_REPLACE}>
              <ButtonItem
                layout="below"
                disabled={busy}
                onClick={() => confirmReplace(installationId)}
              >
                {busy ? "Working…" : "Replace"}
              </ButtonItem>
            </FocusSlot>
          </PanelSectionRow>
        </>
      )}
      <PanelSectionRow>
        <Field
          focusable
          label="ForeverWowCraftScanner"
          description={<span style={descriptionStyle}>{scannerDescription(scanner)}</span>}
        />
      </PanelSectionRow>
      {action && (
        <PanelSectionRow>
          <ButtonItem layout="below" disabled={busy} onClick={run}>
            {busy ? (scanner ? "Updating…" : "Installing…") : action}
          </ButtonItem>
        </PanelSectionRow>
      )}
      {workError && (
        <PanelSectionRow>
          <Field focusable label={workError} />
        </PanelSectionRow>
      )}
    </>
  );
}

/**
 * The ForeverWowCraft destination (GLOSSARY), listed after the
 * TradeSkillMaster destination while its source is on. One view, Scanner,
 * so its title row has no pill bar.
 */
export function FwcDestination({ installationId }: { installationId: string | null }) {
  return (
    <>
      <div className="wowdeck-pane-bar">
        <PanelSectionRow>
          <div className="wowdeck-pane-title">
            <span>ForeverWowCraft</span>
          </div>
        </PanelSectionRow>
      </div>
      <Scanner key={installationId ?? ""} installationId={installationId} />
    </>
  );
}
