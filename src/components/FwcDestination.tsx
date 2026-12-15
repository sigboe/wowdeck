import { useEffect, useState, useSyncExternalStore } from "react";
import { ButtonItem, ConfirmModal, Field, PanelSectionRow, showModal } from "@decky/ui";
import type { Addon } from "../types";
import { engine } from "../engineLink";
import { addonSession } from "../session";
import { errorText } from "../errors";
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
  ForeverWowCraftScans,
  ForeverWowCraftScansHouse,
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

/** A failed install or update's code (OperationResult.errorCode), as the player reads why. */
const FAILURE_TEXT: Record<string, string> = {
  digest_mismatch:
    "The download didn't match the file ForeverWowCraft published, so nothing changed. Try again later.",
};

/** "Couldn't install the scanner. <why>" (C01); "Try again." when there's no why. */
export function scannerFailure(verb: "install" | "update", why = "Try again."): string {
  return `Couldn't ${verb} the scanner. ${why}`;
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

/** The time now, moved on every 30 s so "5 minutes ago" stays true. */
function useNow(): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** "5 minutes ago" with a capital, to open a sentence. */
const sentenceWhen = (at: number, now: number) =>
  formatWhen(at, now).replace(/^./, (c) => c.toUpperCase());

/**
 * The routes WoWDeck fetched into the Plans library: when it last looked,
 * each auction house with when its routes were fetched, and the last
 * problem, shown here only (no toast, no dot).
 */
function Routes({ routes }: { routes: ForeverWowCraftRoutes }) {
  const now = useNow();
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
                {`${sentenceWhen(routes.problem.at, now)}. Your last routes stay in the game.`}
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

/** What came of a house's last scan, as the player reads it. */
export function scanOutcome(house: ForeverWowCraftScansHouse, now: number): string {
  const when = formatWhen(house.at, now);
  switch (house.outcome) {
    case "taken":
      return `Sent ${when}`;
    case "notNeeded":
      return `Not needed ${when}. Someone scanned it recently`;
    case "refused":
      return `Not taken ${when}`;
  }
}

/** The Scans row's description: when WoWDeck last sent a scan, or that it hasn't yet. */
export function scansSummary(scans: ForeverWowCraftScans, now: number): string {
  if (!scans.houses.length) {
    return "None sent yet. Save prices in game to send them";
  }
  return `Last scan ${formatWhen(Math.max(...scans.houses.map((h) => h.at)), now)}`;
}

/** A scan waiting to be sent, as the player reads it: what happened, and what happens next. */
const WAITING_TEXT: Record<
  NonNullable<ForeverWowCraftScans["waiting"]>["reason"],
  { label: string; next: string }
> = {
  unreachable: {
    label: "Couldn't reach ForeverWowCraft",
    next: "Your scan waits. WoWDeck tries again on its own.",
  },
  refused: {
    label: "ForeverWowCraft didn't take a scan",
    next: "WoWDeck tries again on its own.",
  },
  tooSoon: {
    label: "ForeverWowCraft asked WoWDeck to wait",
    next: "Your scan goes with your next save in game.",
  },
};

/**
 * The scans WoWDeck sent to ForeverWowCraft: when it last sent one, each
 * auction house with what came of its last scan, and a scan waiting to be
 * retried, shown here only (no toast, no dot).
 */
function Scans({ scans }: { scans: ForeverWowCraftScans }) {
  const now = useNow();
  const waiting = scans.waiting && WAITING_TEXT[scans.waiting.reason];
  return (
    <>
      <PanelSectionRow>
        <Field
          focusable
          label="Scans"
          description={<span style={descriptionStyle}>{scansSummary(scans, now)}</span>}
        />
      </PanelSectionRow>
      {scans.houses.map((house) => (
        <PanelSectionRow key={`${house.realm}|${house.faction}`}>
          <Field
            focusable
            label={house.faction ? `${house.realm} ${house.faction}` : house.realm}
            description={<span style={descriptionStyle}>{scanOutcome(house, now)}</span>}
          />
        </PanelSectionRow>
      ))}
      {scans.waiting && waiting && (
        <PanelSectionRow>
          <Field
            focusable
            label={waiting.label}
            description={
              <span style={descriptionStyle}>
                {`${sentenceWhen(scans.waiting.since, now)}. ${waiting.next}`}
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
 * or update, then the routes WoWDeck fetched for it and the scans it sent. A non-Forever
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
  const verb = scanner ? "update" : "install";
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
          work.patch({ error: scannerFailure(verb, FAILURE_TEXT[operation.errorCode ?? ""]) });
        }
      })
      .catch((e) => {
        work.patch({ error: scannerFailure(verb, errorText(e)) });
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
      {scanner && data.scans && <Scans scans={data.scans} />}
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
