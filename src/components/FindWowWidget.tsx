import { DialogButton, PanelSection, PanelSectionRow, Spinner } from "@decky/ui";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { descriptionStyle } from "../steamTheme";
import { QAM_VIEW } from "../qamState";
import type { AddonSession } from "../addonSession";
import type { AddWowFolderDeps } from "../addWowFolder";
import { focusTarget, useRefocusWhenLost, useRestoreFocus } from "./FocusSlot";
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
        <Spinner style={{ width: "1em", display: "inline-block", marginRight: "8px" }} />
        {gettingReadyText(card.name)}
      </div>
    </PanelSectionRow>
  ));
}

/**
 * Setup where a player first lands: detection, or Add WoW folder (the same
 * flow as Options), or Install WoW. While Install WoW's client download is
 * under way its progress takes Install WoW's place (and its focus), with
 * Pause, Resume and Cancel; once the download registered its installation
 * the widget gives way to My Addons. While an adopted card's Battle.net is
 * getting ready (#422) the widget says so, also above My Addons when the
 * card's installation is already listed, and goes once it is ready.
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
      <PanelSection title="Find WoW">
        <PanelSectionRow>
          <div style={descriptionStyle}>
            Find your WoW installation to start managing addons. Looks in Steam, Lutris and other
            game folders.
          </div>
        </PanelSectionRow>
        <PanelSectionRow>
          <DialogButton
            disabled={detecting}
            onClick={onDetect}
            {...focusTarget(QAM_VIEW.installed, "findWow")}
          >
            {detecting ? (
              <>
                <Spinner style={{ width: "1em", display: "inline-block", marginRight: "8px" }} />
                Finding WoW…
              </>
            ) : (
              "Find WoW"
            )}
          </DialogButton>
        </PanelSectionRow>
        {result && (
          <PanelSectionRow>
            <div role="status" style={descriptionStyle}>
              {result}
            </div>
          </PanelSectionRow>
        )}
        <GettingReadyRows store={gettingReady} />
        <PanelSectionRow>
          <DialogButton
            onClick={() =>
              void runAddWowFolder(QAM_VIEW.installed, "addWowFolder", [], session, addFolderDeps)
            }
            {...focusTarget(QAM_VIEW.installed, "addWowFolder")}
          >
            Add WoW folder
          </DialogButton>
        </PanelSectionRow>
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
          <PanelSectionRow>
            <DialogButton
              onClick={() => void downloads.load()}
              {...focusTarget(QAM_VIEW.installed, "installWow.read")}
            >
              Try again
            </DialogButton>
          </PanelSectionRow>
        )}
        {offered === true && !running && (
          <PanelSectionRow>
            <DialogButton
              onClick={() => openInstallWowModal(installWow)}
              {...focusTarget(INSTALL_WOW_ROW.view, INSTALL_WOW_ROW.key)}
            >
              Install WoW
            </DialogButton>
          </PanelSectionRow>
        )}
      </PanelSection>
    </div>
  );
}
