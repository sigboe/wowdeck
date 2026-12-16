import { useSyncExternalStore } from "react";
import { useNow } from "../useNow";
import { ButtonItem, ConfirmModal, Field, PanelSectionRow, showModal } from "@decky/ui";
import type { Addon } from "../types";
import { engine } from "../engineLink";
import { addonSession } from "../session";
import { errorText } from "../errors";
import { descriptionStyle } from "../steamTheme";
import { fwcModule, fwcScannerWork, useFwcState } from "../fwcReads";
import { browseFocusView, holdBrowseSessionForModal } from "../browseSessionState";
import { rememberedFocus, requestFocus } from "../focusMemory";
import { openPanel } from "../openPanel";
import { FocusSlot, focusTarget } from "./FocusSlot";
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
/** The Scanner view's focus memory (S21). */
const FWC_VIEW = browseFocusView("fwc");
/** Focus-memory key of the Replace button, for the confirmation's return (S36). */
const FWC_REPLACE = "replace-old-scanner";
/** Focus-memory key of the Install or Update button. */
const FWC_ACTION = "scanner-action";
/** Focus-memory key of the scanner row, where focus goes once its button is gone. */
const FWC_SCANNER = "scanner";

/**
 * Scanner work (install, update, replace) for an installation, in module
 * scope: the confirmation unmounts the panel (G4, P6), so the work and its
 * failure live in the installation's scanner work. Busy while it runs; a
 * failure kept as "<couldnt>. <why>" (C01); the state read again after.
 * The addon session owns work it didn't start: switching waits for it, and
 * My Addons reads its list again when it settles. `failed`: why an answer
 * is a failure, or null when it isn't one.
 */
function runScannerWork<T>(
  installationId: string,
  couldnt: string,
  call: () => Promise<T>,
  failed: (answer: T) => string | null = () => null,
): void {
  const work = fwcScannerWork(installationId);
  work.patch({ busy: true, error: undefined });
  let done = false;
  void addonSession
    .installElsewhere(installationId, call)
    .then((answer) => {
      const why = failed(answer);
      if (why !== null) work.patch({ error: `${couldnt}. ${why}` });
      else done = true;
    })
    .catch((e) => {
      work.patch({ error: `${couldnt}. ${errorText(e)}` });
    })
    .finally(() => {
      work.patch({ busy: false });
      fwcModule.changed();
      // Done, the state read again has no button to run it from: focus on
      // it would land on nothing (DEVICE 2026-12-15). A failure keeps the
      // button, and focus stays there.
      const from = rememberedFocus(FWC_VIEW);
      if (done && (from === FWC_ACTION || from === FWC_REPLACE)) {
        requestFocus(FWC_VIEW, FWC_SCANNER);
      }
    });
}

/** Replace the old-name scanner (foreverwowcraft.replaceOldScanner). */
function replaceOldScanner(installationId: string): void {
  runScannerWork(installationId, `Couldn't replace ${OLD_SCANNER}`, () =>
    engine.rpc("foreverwowcraft.replaceOldScanner", { installationId }),
  );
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
        requestFocus(FWC_VIEW, FWC_REPLACE);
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
          {...focusTarget(FWC_VIEW, "routes")}
          label="Routes"
          description={<span style={descriptionStyle}>{routesSummary(routes, now)}</span>}
        />
      </PanelSectionRow>
      {routes.houses.map((house) => (
        <PanelSectionRow key={house.key}>
          <Field
            focusable
            {...focusTarget(FWC_VIEW, `routes:${house.key}`)}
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
            {...focusTarget(FWC_VIEW, "routes-problem")}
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
          {...focusTarget(FWC_VIEW, "scans")}
          label="Scans"
          description={<span style={descriptionStyle}>{scansSummary(scans, now)}</span>}
        />
      </PanelSectionRow>
      {scans.houses.map((house) => (
        <PanelSectionRow key={`${house.realm}|${house.faction}`}>
          <Field
            focusable
            {...focusTarget(FWC_VIEW, `scans:${house.realm}|${house.faction}`)}
            label={house.faction ? `${house.realm} ${house.faction}` : house.realm}
            description={<span style={descriptionStyle}>{scanOutcome(house, now)}</span>}
          />
        </PanelSectionRow>
      ))}
      {scans.waiting && waiting && (
        <PanelSectionRow>
          <Field
            focusable
            {...focusTarget(FWC_VIEW, "scans-waiting")}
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
  const run = () =>
    runScannerWork(
      installationId,
      `Couldn't ${scanner ? "update" : "install"} the scanner`,
      () =>
        scanner
          ? engine.rpc("addons.update", { addonId: scanner.id })
          : engine.rpc("addons.install", {
              providerId: PROVIDER_ID.ForeverWowCraft,
              externalId: FWC_SCANNER_ID,
              installationId,
            }),
      ({ operation }) =>
        operation.status === "failed"
          ? (FAILURE_TEXT[operation.errorCode ?? ""] ?? "Try again.")
          : null,
    );
  return (
    <>
      {old && (
        <>
          <PanelSectionRow>
            <Field
              focusable
              {...focusTarget(FWC_VIEW, "old-scanner")}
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
            <FocusSlot view={FWC_VIEW} id={FWC_REPLACE}>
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
          {...focusTarget(FWC_VIEW, FWC_SCANNER)}
          label="ForeverWowCraftScanner"
          description={<span style={descriptionStyle}>{scannerDescription(scanner)}</span>}
        />
      </PanelSectionRow>
      {action && (
        <PanelSectionRow>
          <FocusSlot view={FWC_VIEW} id={FWC_ACTION}>
            <ButtonItem layout="below" disabled={busy} onClick={run}>
              {busy ? (scanner ? "Updating…" : "Installing…") : action}
            </ButtonItem>
          </FocusSlot>
        </PanelSectionRow>
      )}
      {workError && (
        <PanelSectionRow>
          <Field focusable {...focusTarget(FWC_VIEW, "work-error")} label={workError} />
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
