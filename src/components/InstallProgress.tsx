import { ConfirmModal, Field, PanelSectionRow, showModal, Spinner } from "@decky/ui";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { FaPause, FaPlay } from "react-icons/fa";
import { battleNetShortcut } from "../battleNetShortcut";
import { installDownload as defaultStore, type InstallDownloadStore } from "../installDownload";
import { clientName, downloadBoxView, downloadView } from "../installDownloadView";
import { rememberedFocus, rememberFocus } from "../focusMemory";
import { descriptionStyle, STEAM, STEAM_FONT } from "../steamTheme";
import { FactLine } from "./FactLine";
import { FocusRow, FocusSlot } from "./FocusSlot";
import { ProgressRow } from "./ProgressRow";
import { busyIcon } from "./settings/common";
import { BoxLine, SteamPageBox } from "./SteamPageBox";

/** What Cancel's confirmation says (A8: it deletes the partial client). */
export interface CancelConfirmText {
  title: string;
  description: string;
}

/** Show Cancel's confirmation; `onOK` cancels. Steam's ConfirmModal unless a test passes one. */
export type ConfirmCancel = (text: CancelConfirmText, onOK: () => void) => void;

/**
 * Steam's footer focuses the button `focusButton` names: "secondary" is
 * Keep download, so a stray A deletes nothing (S12). @decky/ui doesn't
 * type it (DEVICE kaptan 2026-12-04: read from Steam's ConfirmModal, and
 * the dialog opened on Keep download). Missing in a later Steam: the
 * dialog opens on Cancel download, as before.
 */
const FOCUS_KEEP = { focusButton: "secondary" } as Record<string, unknown>;

const confirmWithSteam: ConfirmCancel = ({ title, description }, onOK) => {
  showModal(
    <ConfirmModal
      strTitle={title}
      strDescription={description}
      strOKButtonText="Cancel download"
      strCancelButtonText="Keep download"
      bDestructiveWarning
      {...FOCUS_KEEP}
      onOK={onOK}
    />,
    window,
    { bHideMainWindowForPopouts: false },
  );
};

export interface DownloadControlProps {
  /** The download store; the plugin's own unless a test passes one. */
  store?: InstallDownloadStore;
  /** Start Battle.net's shortcut through Steam (the handoff's button); false when Steam couldn't. */
  openBattleNet?: (appId: number) => boolean;
  confirmCancel?: ConfirmCancel;
}

/**
 * What every surface of the download does with it: the store's state, and
 * Pause, Resume, a confirmed Cancel (A8: it deletes the partial client)
 * and the handoff's Open Battle.net. The only state of its own is whether
 * Steam refused to open Battle.net.
 */
function useDownloadControls({
  store = defaultStore,
  openBattleNet = (appId) => battleNetShortcut.start(appId),
  confirmCancel = confirmWithSteam,
}: DownloadControlProps) {
  const state = useSyncExternalStore(store.subscribe, store.get, store.get);
  const [openRefused, setOpenRefused] = useState(false);
  const { download } = state;
  return {
    ...state,
    openRefused,
    openBattleNet() {
      if (download) setOpenRefused(!openBattleNet(download.appId));
    },
    pause: () => void store.pause(),
    resume: () => void store.resume(),
    /** Confirm, then cancel; `onConfirmed` runs first (Keep download runs nothing). */
    cancel(client: string, onConfirmed?: () => void) {
      confirmCancel(
        {
          title: "Cancel the download?",
          description: `WoWDeck stops downloading ${client} and deletes what it downloaded. Battle.net stays installed.`,
        },
        () => {
          onConfirmed?.();
          void store.cancel();
        },
      );
    },
  };
}

export interface InstallProgressProps extends DownloadControlProps {
  /**
   * Focus memory (S21): the block's first row takes `key` in `view`, so focus
   * that was on the row the block replaces lands on it; the action rows take
   * `key` with a suffix. None: no focus memory (a surface outside the QAM).
   */
  focus?: { view: string; key: string };
}

/** The phase beside the spinner, in the look of the bar's own status line, on Steam's type scale (S20). */
const statusStyle = {
  display: "flex",
  justifyContent: "flex-end",
  alignItems: "center",
  gap: "6px",
  height: "22px",
  color: STEAM.primary,
  fontSize: STEAM_FONT.small,
  fontWeight: 700,
  textTransform: "uppercase",
} as const;

/**
 * Install WoW's client download where the player is (#373): its phase in
 * player words, the bar with bytes, rate and time left while it
 * downloads, who paused it, and Pause, Resume and Cancel as QAM rows
 * (S9, #417). A download that ended in the handoff (ADR 0022) shows the
 * handoff's message with an Open Battle.net row instead, for as long as
 * the engine reports it. Nothing shows once it finished or was cancelled,
 * or while none ever started. It reads
 * the one download store (installDownload.ts) and keeps no state of its
 * own beyond whether Steam refused to open Battle.net.
 */
export function InstallProgress({ focus, ...props }: InstallProgressProps) {
  const controls = useDownloadControls(props);
  const view = downloadView(controls, "qam");
  // A button that goes with the state takes focus memory with it: the row
  // left in its place takes it, so focus doesn't fall to nothing (S21).
  const shownKeys = view ? view.buttons.map((b) => `.${b.slot}`) : [];
  useEffect(() => {
    if (!focus) return;
    const remembered = rememberedFocus(focus.view);
    const prefix = `${focus.key}.`;
    if (!remembered?.startsWith(prefix)) return;
    if (shownKeys.includes(remembered.slice(focus.key.length))) return;
    rememberFocus(focus.view, view?.kind === "handoff" ? `${focus.key}.openBattleNet` : focus.key);
  }, [focus?.view, focus?.key, shownKeys.join()]);
  // An action row: Options' row shape, in focus memory under `key` + suffix.
  const row = (suffix: string, children: ReactNode) =>
    focus ? (
      <FocusRow key={suffix} view={focus.view} id={focus.key + suffix}>
        {children}
      </FocusRow>
    ) : (
      <PanelSectionRow key={suffix}>{children}</PanelSectionRow>
    );
  const slot = (children: ReactNode) =>
    focus ? (
      <FocusSlot view={focus.view} id={focus.key}>
        {children}
      </FocusSlot>
    ) : (
      children
    );

  if (!view) return null;
  if (view.kind === "handoff") {
    const { handoff } = view;
    return (
      <>
        <PanelSectionRow>
          <div role="status" style={descriptionStyle}>
            <b>{handoff.title}</b>
            <br />
            {handoff.text}
          </div>
        </PanelSectionRow>
        {row(
          ".openBattleNet",
          <Field focusable label={handoff.button} onClick={controls.openBattleNet} />,
        )}
        {handoff.refused && (
          <PanelSectionRow>
            <div role="alert" style={descriptionStyle}>
              {handoff.refused}
            </div>
          </PanelSectionRow>
        )}
      </>
    );
  }

  const { progress, refusal } = view;
  const description = progress.note ? (
    <span style={descriptionStyle}>{progress.note}</span>
  ) : progress.facts.length > 0 ? (
    <FactLine facts={progress.facts} style={descriptionStyle} />
  ) : undefined;
  // Keep download returns focus to Cancel (S36): focus memory still names
  // it. A confirmed cancel takes Cancel away, so focus goes to the row.
  const cancel = () =>
    controls.cancel(progress.client, () => {
      if (focus) rememberFocus(focus.view, focus.key);
    });
  const onClick = { pause: controls.pause, resume: controls.resume, cancel };

  return (
    <>
      <PanelSectionRow>
        {slot(
          progress.percent !== null ? (
            <ProgressRow
              focusable
              label={progress.client}
              description={description}
              nProgress={progress.percent}
              sOperationText={progress.status}
              bottomSeparator="none"
            />
          ) : (
            <Field
              focusable
              label={progress.client}
              description={description}
              childrenLayout="below"
              childrenContainerWidth="max"
              bottomSeparator="none"
            >
              <div style={statusStyle}>
                <Spinner style={{ width: "1em", flex: "none" }} />
                {progress.status}
              </div>
            </Field>
          ),
        )}
      </PanelSectionRow>
      {view.buttons.map((b) =>
        row(
          `.${b.slot}`,
          // The row whose call is out (or that is resuming) keeps focus with
          // Steam's spinner, as Options' Find WoW installations does while it
          // scans; A on it waits. Cancel opens a confirmation: the chevron (S39).
          <Field
            focusable
            label={b.label}
            disabled={b.faded}
            onClick={() => {
              if (!b.inert && b.does !== "openBattleNet") onClick[b.does]();
            }}
          >
            {busyIcon(
              b.working,
              b.does === "resume" ? <FaPlay /> : b.does === "pause" ? <FaPause /> : undefined,
            )}
          </Field>,
        ),
      )}
      {refusal && (
        <PanelSectionRow>
          <div role="alert" style={descriptionStyle}>
            <b>{refusal.title}</b>
            <br />
            {refusal.reason}
          </div>
        </PanelSectionRow>
      )}
    </>
  );
}

/**
 * The download as a box on Steam's game page (#413), beside the WoW addons
 * box and in its look (downloadBoxView): the same store and actions as
 * InstallProgress, drawn for the page. Nothing when there is nothing to show.
 */
export function InstallProgressBox(props: DownloadControlProps) {
  const controls = useDownloadControls(props);
  const view = downloadBoxView(controls);
  if (!view) return null;
  const client = controls.download ? clientName(controls.download.versionUid) : "WoW";
  const onActivate = {
    pause: controls.pause,
    resume: controls.resume,
    cancel: () => controls.cancel(client),
    openBattleNet: controls.openBattleNet,
  };
  return (
    <SteamPageBox
      className="wowdeck-download-box"
      spinner={view.spinner}
      line1={<BoxLine parts={view.line1} />}
      line2={view.line2}
      percent={view.percent}
      buttons={view.buttons.map((b) => ({
        label: b.label,
        primary: b.primary,
        inert: b.inert,
        onActivate: onActivate[b.does],
      }))}
    />
  );
}
