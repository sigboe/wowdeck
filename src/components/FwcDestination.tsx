import { useEffect, useState, useSyncExternalStore } from "react";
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
import type {
  ForeverWowCraftProblem,
  ForeverWowCraftRoutes,
} from "../../backend/src/api/contracts";
import { formatWhen } from "../text";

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

/** What went wrong in the last look for routes, as the player reads it. */
const PROBLEM_TEXT: Record<ForeverWowCraftProblem, string> = {
  reach: "Couldn't reach ForeverWowCraft's site",
  update: "ForeverWowCraft's routes need a newer WoWDeck",
  unusable: "Couldn't use what ForeverWowCraft's site sent",
};

/** The Routes row's description: when WoWDeck last looked, or why there are none. */
export function routesSummary(routes: ForeverWowCraftRoutes, now: number): string {
  if (routes.lookedAt === null) {
    return routes.houses.length ? "Kept from before" : "Not fetched yet";
  }
  return routes.houses.length
    ? `Looked for new routes ${formatWhen(routes.lookedAt, now)}`
    : "None of your auction houses has routes yet";
}

/**
 * The routes WoWDeck fetched into the Plans library: when it last looked,
 * each auction house with when its routes were fetched, and the last
 * problem, shown here only (no toast, no dot).
 */
function Routes({ routes }: { routes: ForeverWowCraftRoutes }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return (
    <>
      <PanelSectionRow>
        <Field
          focusable
          label="Routes"
          description={<span style={descriptionStyle}>{routesSummary(routes, now)}</span>}
        />
      </PanelSectionRow>
      {routes.houses.map((house) => (
        <PanelSectionRow key={house.key}>
          <Field
            focusable
            label={`${house.realm} ${house.faction}`}
            description={
              <span style={descriptionStyle}>
                {house.fetchedAt === null
                  ? "Fetched"
                  : `Fetched ${formatWhen(house.fetchedAt, now)}`}
              </span>
            }
          />
        </PanelSectionRow>
      ))}
      {routes.problem && (
        <PanelSectionRow>
          <Field
            focusable
            label={PROBLEM_TEXT[routes.problem.kind]}
            description={
              <span style={descriptionStyle}>
                {`${formatWhen(routes.problem.at, now).replace(/^./, (c) => c.toUpperCase())}. Your last routes stay in the game.`}
                {routes.problem.kind === "update"
                  ? " Update WoWDeck to get new ones."
                  : " WoWDeck tries again on its own."}
              </span>
            }
          />
        </PanelSectionRow>
      )}
    </>
  );
}

/**
 * The Scanner view: whether the ForeverWowCraftScanner addon is installed in
 * the active installation, its version and a waiting update, with install
 * or update, then the routes WoWDeck fetched for it. A non-Forever
 * installation, or none at all, says so.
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
      {scanner && data.routes && <Routes routes={data.routes} />}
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
