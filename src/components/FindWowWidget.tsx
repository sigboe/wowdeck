import { DialogButtonPrimary, Field, PanelSection, PanelSectionRow, Spinner } from "@decky/ui";
import { useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { FaSearchLocation } from "react-icons/fa";
import { descriptionStyle, inlineSpinnerStyle } from "../steamTheme";
import { QAM_VIEW } from "../qamState";
import type { AddonSession } from "../addonSession";
import type { AddWowFolderDeps } from "../addWowFolder";
import { FocusRow, focusTarget, useRefocusWhenLost, useRestoreFocus } from "./FocusSlot";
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

/**
 * Where Set up WoW's illustration goes (#417): above Install WoW, at the top
 * of the section. The owner supplies the art; until it exists nothing
 * renders here. The box it gets: 300 × 97 CSS px, bleeding to both edges of
 * the 300 px QAM panel (16 px past the rows' 268 px column on each side,
 * the inset `PanelSectionRow` gives its rows), in the 3840 × 1240 shape of
 * the hero art Steam's game page shows above its Install button.
 */
const SETUP_WOW_ILLUSTRATION: ReactNode = null;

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
  useRestoreFocus(QAM_VIEW.installed, restoreRows && shown);
  const offered = useResource(installWow.wizard.availability, shown ? MACHINE_KEY : null).data;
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
