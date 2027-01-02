import { useSyncExternalStore, type ReactNode } from "react";
import { FaCheck, FaTimes } from "react-icons/fa";
import { showModal } from "../popupFocus";
import { useNow } from "../useNow";
import { ButtonItem, ConfirmModal, Field, PanelSectionRow } from "@decky/ui";
import type { Addon } from "../types";
import { engine } from "../engineLink";
import { addonSession } from "../session";
import { errorText } from "../errors";
import { STEAM, descriptionStyle } from "../steamTheme";
import { Warning, WarningLine } from "./Warning";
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
  ForeverWowCraftShared,
} from "../../backend/src/api/contracts";
import { formatWhen } from "../text";
import { openDestinationDetails, sourceDetailsResult } from "./addonMenu";

/** The scanner's folder before it was renamed on 29 Sep 2026. */
const OLD_SCANNER = "ForeverCraftScanner";
/** The Scanner view's focus memory (S21). */
const FWC_VIEW = browseFocusView("fwc");
/** Focus-memory key of the Replace button, for the confirmation's return (S36). */
const FWC_REPLACE = "replace-old-scanner";
/** Focus-memory key of the Install or Update button. */
const FWC_ACTION = "scanner-action";
/** Focus-memory key of the Details button, where closing Details returns (S36). */
const FWC_DETAILS = "scanner-details";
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
  source_timeout: "ForeverWowCraft didn't answer. Check your connection, or try again later.",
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

/** A count with its noun and a thousands separator ("3,450 item prices"). */
const count = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** How a house line's mark reads: the words beside it carry the meaning, the colour backs them up (S38). */
type Mark = "done" | "quiet" | "failed";
const MARK_COLOR: Record<Mark, string> = {
  done: STEAM.positive,
  quiet: STEAM.textMuted,
  failed: STEAM.danger,
};

/**
 * One auction house on one compact line: a coloured mark, its name, and
 * what came of it at the right. Lines replace a row per house, so the view
 * shows a house once per list in a fraction of the height (owner, PR #479).
 */
function HouseLine({ mark, name, note }: { mark: Mark; name: string; note: string }) {
  const Glyph = mark === "failed" ? FaTimes : FaCheck;
  return (
    <div
      data-house-line={mark}
      style={{ ...descriptionStyle, display: "flex", alignItems: "center", gap: "6px" }}
    >
      <Glyph
        aria-hidden
        style={{ color: MARK_COLOR[mark], flex: "none", width: "10px", height: "10px" }}
      />
      <span
        style={{
          color: STEAM.text,
          flex: "1 1 auto",
          minWidth: 0,
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
        }}
      >
        {name}
      </span>
      <span style={{ flex: "none" }}>{note}</span>
    </div>
  );
}

/** The lines under a row's summary: a little room above, as Steam's description lines have. */
const Lines = ({ children }: { children: ReactNode }) => (
  <div style={{ marginTop: "4px", display: "flex", flexDirection: "column", gap: "2px" }}>
    {children}
  </div>
);

/**
 * How to use the scanner in game, after the upstream helper's "Setting up"
 * and "In game: recording prices" (v1.8.12). Shown for a Forever
 * installation, installed or not: it says what the scanner brings.
 */
function InGame() {
  return (
    <PanelSectionRow>
      <Field
        focusable
        {...focusTarget(FWC_VIEW, "in-game")}
        label="In game"
        description={
          <span style={descriptionStyle}>
            Type /fwc for the cheapest route to level each profession, less what your characters
            already have. You don't need to scan to get routes. At the auction house, the Save
            Prices button lights up when there's something to save: click it and WoWDeck shares the
            prices within seconds. It's optional, and keeps prices current for everyone. If the game
            was running when the scanner was installed, log out to the character screen and back in.
          </span>
        }
      />
    </PanelSectionRow>
  );
}

/** The Shared row's description: what this installation gave the project so far. */
export function sharedSummary(shared: ForeverWowCraftShared): string {
  if (!shared.scans && !shared.places) {
    return "Nothing yet. Click Save Prices at the auction house to share your first scan.";
  }
  const parts = [];
  if (shared.scans) {
    parts.push(
      `${count(shared.scans, "auction house scan")} with ${count(shared.prices, "item price")}`,
    );
  }
  if (shared.places) {
    parts.push(count(shared.places, "merchant or trainer", "merchants and trainers"));
  }
  return `${parts.join(", and ")}. Every player's routes are priced from scans like yours.`;
}

/**
 * The routes WoWDeck fetched into the Plans library: when it last looked,
 * then one line per auction house with when its routes were fetched (a
 * green mark while the last look worked), and the last problem as a
 * warning, shown here only (no toast, no dot).
 */
function Routes({ routes }: { routes: ForeverWowCraftRoutes }) {
  const now = useNow();
  return (
    <PanelSectionRow>
      <Field
        focusable
        {...focusTarget(FWC_VIEW, "routes")}
        label="Routes"
        description={
          <>
            <span style={descriptionStyle}>{routesSummary(routes, now)}</span>
            {routes.houses.length > 0 && (
              <Lines>
                {routes.houses.map((house) => (
                  <HouseLine
                    key={house.key}
                    mark={routes.problem ? "quiet" : "done"}
                    name={`${house.realm} ${house.faction}`}
                    note={house.fetchedAt === null ? "Kept" : formatWhen(house.fetchedAt, now)}
                  />
                ))}
              </Lines>
            )}
            {routes.problem && (
              <Warning heading={PROBLEM_TEXT[routes.problem.kind]}>
                <WarningLine
                  text={`${sentenceWhen(routes.problem.at, now)}. Your last routes stay in the game.${
                    routes.problem.kind === "update"
                      ? " Update WoWDeck to get new ones."
                      : " WoWDeck tries again on its own."
                  }`}
                />
              </Warning>
            )}
          </>
        }
      />
    </PanelSectionRow>
  );
}

/** A house's last scan on its line: the mark, and the words that carry it. */
export function scanLine(
  house: ForeverWowCraftScansHouse,
  now: number,
): { mark: Mark; note: string } {
  switch (house.outcome) {
    case "taken":
      return { mark: "done", note: formatWhen(house.at, now) };
    case "notNeeded":
      return { mark: "quiet", note: "Not needed" };
    case "refused":
      return { mark: "failed", note: "Not taken" };
  }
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
 * What the player has shared with ForeverWowCraft, in one row (owner, PR
 * #479): the totals WoWDeck counted (the pipe says nothing of how others
 * used them, so this is the player's own part), one line per auction house
 * with what came of its last scan (sent, not needed because someone
 * scanned it recently, or not taken), and a scan waiting to be retried as
 * a warning, shown here only (no toast, no dot).
 */
function Shared({ scans }: { scans: ForeverWowCraftScans }) {
  const now = useNow();
  const waiting = scans.waiting && WAITING_TEXT[scans.waiting.reason];
  return (
    <PanelSectionRow>
      <Field
        focusable
        {...focusTarget(FWC_VIEW, "shared")}
        label="What you've shared"
        description={
          <>
            <span style={descriptionStyle}>{sharedSummary(scans.shared)}</span>
            {scans.houses.length > 0 && (
              <Lines>
                {scans.houses.map((house) => (
                  <HouseLine
                    key={`${house.realm}|${house.faction}`}
                    name={house.faction ? `${house.realm} ${house.faction}` : house.realm}
                    {...scanLine(house, now)}
                  />
                ))}
              </Lines>
            )}
            {scans.waiting && waiting && (
              <Warning heading={waiting.label}>
                <WarningLine text={`${sentenceWhen(scans.waiting.since, now)}. ${waiting.next}`} />
              </Warning>
            )}
          </>
        }
      />
    </PanelSectionRow>
  );
}

/**
 * The Scanner view: whether the ForeverWowCraftScanner addon is installed in
 * the active installation, its version and a waiting update, with install
 * or update, how to use it in game, then the routes WoWDeck fetched and
 * what the player has shared. A non-Forever installation,
 * or none at all, says so.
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
      <PanelSectionRow>
        {/* The scanner's Details, installed or not: the project's README and its releases (#510). */}
        <FocusSlot view={FWC_VIEW} id={FWC_DETAILS}>
          <ButtonItem
            layout="below"
            onClick={() =>
              openDestinationDetails(
                scanner,
                sourceDetailsResult(
                  PROVIDER_ID.ForeverWowCraft,
                  FWC_SCANNER_ID,
                  "ForeverWowCraftScanner",
                ),
                installationId,
              )
            }
          >
            Details
          </ButtonItem>
        </FocusSlot>
      </PanelSectionRow>
      {workError && (
        <PanelSectionRow>
          <Field focusable {...focusTarget(FWC_VIEW, "work-error")} label={workError} />
        </PanelSectionRow>
      )}
      <InGame />
      {scanner && data.routes && <Routes routes={data.routes} />}
      {scanner && data.scans && <Shared scans={data.scans} />}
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
