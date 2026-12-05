import { DialogButtonPrimary, Field, PanelSection, PanelSectionRow, Spinner } from "@decky/ui";
import { useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { FaSearchLocation } from "react-icons/fa";
import { descriptionStyle, inlineSpinnerStyle } from "../steamTheme";
import { QAM_VIEW } from "../qamState";
import type { AddonSession } from "../addonSession";
import type { AddWowFolderDeps } from "../addWowFolder";
import { FocusRow, focusTarget, useRefocusWhenLost } from "./FocusSlot";
import { rememberedFocus, requestFocus, restoreFocus } from "../focusMemory";
import { RowChevron } from "./RowGlyph";
import { busyIcon } from "./settings/common";
import { runAddWowFolder } from "./addWowFolderUi";
import { installWow as defaultInstallWow, MACHINE_KEY, type InstallWowStore } from "../installWow";
import { installDownload as defaultDownload, type InstallDownloadStore } from "../installDownload";
import { downloadInProgress } from "../installRun";
import { INSTALL_WOW_ROW, openInstallWowModal } from "./InstallWowModal";
import { InstallProgress, type InstallProgressProps } from "./InstallProgress";
import { useResource } from "../useResource";
import {
  cardsGettingReady as defaultGettingReady,
  type CardsGettingReadyStore,
} from "../cardsGettingReady";
import { gettingReadyText } from "../steamLaunch";
import wowdeckLogo from "../assets/wowdeck-logo.webp";

interface Props {
  installationCount: number;
  detecting: boolean;
  result: string | null;
  onDetect: () => void;
  /** Adds the picked folder's installations and reads the lists again. */
  session: Pick<AddonSession, "addInstallation">;
  restoreRows?: boolean;
  /** Swaps Add WoW folder's collaborators (tests). */
  addFolderDeps?: Partial<AddWowFolderDeps>;
  /**
   * Install WoW's wizard store and the modal's show, the client download's
   * store and its progress block's Steam seams; the plugin's own unless a
   * test passes them.
   */
  installWow?: Parameters<typeof openInstallWowModal>[0] & {
    wizard: InstallWowStore;
    download?: InstallDownloadStore;
  } & Pick<InstallProgressProps, "openBattleNet" | "confirmCancel">;
  /** The adopted cards getting ready; the plugin's own unless a test passes one. */
  gettingReady?: CardsGettingReadyStore;
}

/** One line per adopted card whose Battle.net is getting ready (#422). */
function GettingReadyRows({ store }: { store: CardsGettingReadyStore }) {
  const cards = useSyncExternalStore(store.subscribe, store.get, store.get);
  return cards.map((card) => (
    <PanelSectionRow key={card.appId}>
      <div role="status" style={descriptionStyle}>
        <Spinner style={inlineSpinnerStyle} />
        {gettingReadyText(card.name)}
      </div>
    </PanelSectionRow>
  ));
}

/** One of Set up WoW's rows (focus keys in QAM_VIEW.installed): Install WoW and the download's rows under its key, Find WoW installations, Add WoW folder. */
const setupWowRow = (key: string) =>
  key === INSTALL_WOW_ROW.key ||
  key.startsWith(`${INSTALL_WOW_ROW.key}.`) ||
  key === "findWow" ||
  key === "addWowFolder";

/**
 * Where focus lands when Set up WoW opens: the row it was on, when that is
 * one of the widget's; otherwise its first row, Install WoW when offered,
 * else Find WoW installations. Install WoW shows once its availability is
 * read, so the request waits for it (requestFocus keeps it pending).
 * DEVICE kaptan 2026-12-05: restoring only the remembered row focused
 * nothing on the first open after a plugin reload (none remembered) and on
 * an open whose remembered row was an addon row that is gone.
 */
function useOpeningFocus(enabled: boolean, notOffered: boolean): void {
  const view = QAM_VIEW.installed;
  useEffect(() => {
    if (!enabled) return;
    const key = rememberedFocus(view);
    if (key !== undefined && setupWowRow(key)) restoreFocus(view);
    else requestFocus(view, INSTALL_WOW_ROW.key);
    // Once per mount: later changes of `enabled` must not pull focus.
  }, [view]);
  useEffect(() => {
    // Install WoW won't show: the first row is Find WoW installations.
    if (enabled && notOffered && rememberedFocus(view) === INSTALL_WOW_ROW.key) {
      requestFocus(view, "findWow");
    }
  }, [notOffered]);
}

/**
 * Set up WoW's illustration (#417), the owner's WoWDeck logo: above Install
 * WoW, at the top of the section, the way Steam's game page shows its hero
 * art above Install. 300 × 97 CSS px, bleeding to both edges of the 300 px
 * QAM panel (16 px past the rows' 268 px column on each side, the inset
 * `PanelSectionRow` gives its rows); drawn at 3× (900 × 291) for sharpness.
 * Decorative: no alt text, never focusable.
 */
const SETUP_WOW_ILLUSTRATION: ReactNode = (
  <img
    src={wowdeckLogo}
    alt=""
    style={{
      display: "block",
      width: "calc(100% + 32px)",
      margin: "0 -16px",
      aspectRatio: "300 / 97",
    }}
  />
);

/**
 * Set up WoW, where a player without an installation lands: Install WoW
 * first, as Steam's primary button (owner, 2026-12-05: Steam's game page
 * puts its blue Install under the hero art), then Find WoW installations
 * and Add WoW folder as the rows Options shows (the same flows). While
 * Install WoW's client download is under way its progress takes Install
 * WoW's place (and its focus), with Pause, Resume and Cancel as rows; once
 * the download registered its installation the widget gives way to My
 * Addons. While an adopted card's Battle.net is getting ready (#422) the
 * widget says so, also above My Addons when the card's installation is
 * already listed, and goes once it is ready.
 */
export function FindWowWidget({
  installationCount,
  detecting,
  result,
  onDetect,
  session,
  restoreRows = true,
  addFolderDeps,
  installWow = { wizard: defaultInstallWow },
  gettingReady = defaultGettingReady,
}: Props) {
  const shown = installationCount === 0;
  const readying = useSyncExternalStore(
    gettingReady.subscribe,
    () => gettingReady.get().length > 0,
    () => gettingReady.get().length > 0,
  );
  useEffect(() => void gettingReady.load(), [gettingReady]);
  const availability = useResource(installWow.wizard.availability, shown ? MACHINE_KEY : null);
  const offered = availability.data;
  useOpeningFocus(restoreRows && shown, offered === false || availability.error !== null);
  const downloads = installWow.download ?? defaultDownload;
  const { download, read, readError, busy } = useSyncExternalStore(
    downloads.subscribe,
    downloads.get,
    // Server-rendered in tests: the same snapshot.
    downloads.get,
  );
  useEffect(() => {
    if (shown) void downloads.load();
  }, [shown, downloads]);
  const running = downloadInProgress(download);
  // The progress swaps rows in and out (a button greys while its call is
  // out, Install WoW comes back after a cancel): focus left on nothing
  // goes back to the remembered row.
  const anchor = useRef<HTMLDivElement>(null);
  useRefocusWhenLost(QAM_VIEW.installed, anchor, `${download?.phase}/${busy}`);
  if (!shown) {
    // The card's installation is listed already: only the card getting ready shows.
    return readying ? (
      <PanelSection>
        <GettingReadyRows store={gettingReady} />
      </PanelSection>
    ) : null;
  }
  return (
    <div ref={anchor}>
      <PanelSection title="Set up WoW">
        {SETUP_WOW_ILLUSTRATION}
        {offered === true && !running && (
          <PanelSectionRow>
            {/*
              ButtonItem layout="below" (S16) in its parts, because
              ButtonItem draws Steam's plain button: a Field that doesn't
              light up itself (highlightOnFocus false; the button does),
              with the button below at full width. INFERRED from
              @decky/ui's ButtonItem props, not yet measured on a device.
            */}
            <Field
              description={
                <span style={descriptionStyle}>Sets up Battle.net and downloads the game</span>
              }
              childrenLayout="below"
              childrenContainerWidth="max"
              highlightOnFocus={false}
            >
              <DialogButtonPrimary
                onClick={() => openInstallWowModal(installWow)}
                {...focusTarget(INSTALL_WOW_ROW.view, INSTALL_WOW_ROW.key)}
              >
                Install WoW
              </DialogButtonPrimary>
            </Field>
          </PanelSectionRow>
        )}
        <InstallProgress
          store={downloads}
          openBattleNet={installWow.openBattleNet}
          confirmCancel={installWow.confirmCancel}
          focus={INSTALL_WOW_ROW}
        />
        {read === "failed" && (
          <PanelSectionRow>
            <div role="alert" style={descriptionStyle}>
              <b>Couldn't check the WoW download</b>
              <br />
              {readError}
            </div>
          </PanelSectionRow>
        )}
        {read === "failed" && (
          <FocusRow view={QAM_VIEW.installed} id="installWow.read">
            <Field focusable label="Try again" onClick={() => void downloads.load()} />
          </FocusRow>
        )}
        {/* Options' rows (InstallationsSection), with this view's focus keys. */}
        <FocusRow view={QAM_VIEW.installed} id="findWow">
          <Field
            focusable
            label="Find WoW installations"
            description={
              <span style={descriptionStyle}>
                Find your WoW installation to start managing addons. Looks in Steam, Lutris and
                other game folders.
              </span>
            }
            onClick={() => !detecting && onDetect()}
          >
            {busyIcon(detecting, <FaSearchLocation />)}
          </Field>
        </FocusRow>
        {result && (
          <PanelSectionRow>
            <div role="status" style={descriptionStyle}>
              {result}
            </div>
          </PanelSectionRow>
        )}
        <GettingReadyRows store={gettingReady} />
        <FocusRow view={QAM_VIEW.installed} id="addWowFolder">
          <Field
            focusable
            label="Add WoW folder"
            description={
              <span style={descriptionStyle}>
                The World of Warcraft folder, or a version folder such as _retail_
              </span>
            }
            onClick={() =>
              void runAddWowFolder(QAM_VIEW.installed, "addWowFolder", [], session, addFolderDeps)
            }
            onOKActionDescription="Choose folder"
          >
            <RowChevron />
          </Field>
        </FocusRow>
      </PanelSection>
    </div>
  );
}
