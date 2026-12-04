import { ConfirmModal, DialogButton, Field, PanelSectionRow, showModal, Spinner } from "@decky/ui";
import {
  useEffect,
  useState,
  useSyncExternalStore,
  type ComponentType,
  type ReactNode,
} from "react";
import { battleNetShortcut } from "../battleNetShortcut";
import { installDownload as defaultStore, type InstallDownloadStore } from "../installDownload";
import { downloadProgressView, type DownloadProgressView } from "../installDownloadView";
import { downloadInProgress } from "../installRun";
import { rememberedFocus, rememberFocus } from "../focusMemory";
import { descriptionStyle, STEAM } from "../steamTheme";
import { FactLine } from "./FactLine";
import { FocusSlot, focusTarget } from "./FocusSlot";
import { ProgressRow } from "./ProgressRow";

/** What Cancel's confirmation says (A8: it deletes the partial client). */
export interface CancelConfirmText {
  title: string;
  description: string;
}

/** Show Cancel's confirmation; `onOK` cancels. Steam's ConfirmModal unless a test passes one. */
export type ConfirmCancel = (text: CancelConfirmText, onOK: () => void) => void;

const confirmWithSteam: ConfirmCancel = ({ title, description }, onOK) => {
  showModal(
    <ConfirmModal
      strTitle={title}
      strDescription={description}
      strOKButtonText="Cancel download"
      strCancelButtonText="Keep download"
      onOK={onOK}
    />,
    window,
    { bHideMainWindowForPopouts: false },
  );
};

/** ADR 0022's handoff, in the words the wizard's handoff page uses. */
export const HANDOFF_TITLE = "Couldn't start the download";
export const HANDOFF_TEXT = "Open Battle.net and install World of Warcraft there.";

export interface InstallProgressProps {
  /** The download store; the plugin's own unless a test passes one. */
  store?: InstallDownloadStore;
  /** Start Battle.net's shortcut through Steam (the handoff's button); false when Steam couldn't. */
  openBattleNet?: (appId: number) => boolean;
  confirmCancel?: ConfirmCancel;
  /**
   * Focus memory (S21): the block's first row takes `key` in `view`, so focus
   * that was on the row the block replaces lands on it; the buttons take
   * `key` with a suffix. None: no focus memory (a surface outside the QAM).
   */
  focus?: { view: string; key: string };
  /** The row each part sits in: Steam's QAM row unless the surface has its own. */
  Row?: ComponentType<{ children?: ReactNode }>;
}

const statusStyle = {
  display: "flex",
  justifyContent: "flex-end",
  alignItems: "center",
  gap: "6px",
  height: "22px",
  color: STEAM.primary,
  fontSize: "13px",
  fontWeight: 700,
  textTransform: "uppercase",
} as const;

/**
 * Install WoW's client download where the player is (#373): its phase in
 * player words, the bar with bytes, rate and time left while it
 * downloads, who paused it, and Pause, Resume and Cancel. A download that
 * ended in the handoff (ADR 0022) shows the handoff's message with Open
 * Battle.net instead, for as long as the engine reports it. Nothing shows
 * once it finished or was cancelled, or while none ever started. It reads
 * the one download store (installDownload.ts) and keeps no state of its
 * own beyond whether Steam refused to open Battle.net.
 */
export function InstallProgress({
  store = defaultStore,
  openBattleNet = (appId) => battleNetShortcut.start(appId),
  confirmCancel = confirmWithSteam,
  focus,
  Row = PanelSectionRow,
}: InstallProgressProps) {
  const { download, busy, refusal } = useSyncExternalStore(store.subscribe, store.get, store.get);
  const [openRefused, setOpenRefused] = useState(false);
  const handoff = download?.phase === "handoff";
  const view = downloadInProgress(download) ? downloadProgressView(download) : null;
  // A button that goes with the phase takes focus memory with it: the row
  // left in its place takes it, so focus doesn't fall to nothing (S21).
  const shownKeys = handoff ? [".openBattleNet"] : view ? buttonKeys(view) : [];
  useEffect(() => {
    if (!focus) return;
    const remembered = rememberedFocus(focus.view);
    const prefix = `${focus.key}.`;
    if (!remembered?.startsWith(prefix)) return;
    if (shownKeys.includes(remembered.slice(focus.key.length))) return;
    rememberFocus(focus.view, handoff ? `${focus.key}.openBattleNet` : focus.key);
  }, [focus?.view, focus?.key, shownKeys.join()]);
  const target = (suffix: string) => (focus ? focusTarget(focus.view, focus.key + suffix) : {});
  const slot = (children: ReactNode) =>
    focus ? (
      <FocusSlot view={focus.view} id={focus.key}>
        {children}
      </FocusSlot>
    ) : (
      children
    );

  if (handoff) {
    return (
      <>
        <Row>
          <div role="status" style={descriptionStyle}>
            <b>{HANDOFF_TITLE}</b>
            <br />
            {HANDOFF_TEXT}
          </div>
        </Row>
        <Row>
          <DialogButton
            onClick={() => setOpenRefused(!openBattleNet(download.appId))}
            {...target(".openBattleNet")}
          >
            Open Battle.net
          </DialogButton>
        </Row>
        {openRefused && (
          <Row>
            <div role="alert" style={descriptionStyle}>
              Couldn't open Battle.net. Start it from your library.
            </div>
          </Row>
        )}
      </>
    );
  }
  if (!view) return null;

  const description = view.note ? (
    <span style={descriptionStyle}>{view.note}</span>
  ) : view.facts.length > 0 ? (
    <FactLine facts={view.facts} style={descriptionStyle} />
  ) : undefined;
  const toggle = view.canResume ? "resume" : view.canPause ? "pause" : "resuming";
  const cancel = () => {
    if (focus) rememberFocus(focus.view, focus.key);
    confirmCancel(
      {
        title: "Cancel the download?",
        description: `WoWDeck stops downloading ${view.client} and deletes what it downloaded. Battle.net stays installed.`,
      },
      () => void store.cancel(),
    );
  };

  return (
    <>
      <Row>
        {slot(
          view.percent !== null ? (
            <ProgressRow
              focusable
              label={view.client}
              description={description}
              nProgress={view.percent}
              sOperationText={view.status}
              bottomSeparator="none"
            />
          ) : (
            <Field
              focusable
              label={view.client}
              description={description}
              childrenLayout="below"
              childrenContainerWidth="max"
              bottomSeparator="none"
            >
              <div style={statusStyle}>
                <Spinner style={{ width: "1em", flex: "none" }} />
                {view.status}
              </div>
            </Field>
          ),
        )}
      </Row>
      {shownKeys.includes(".toggle") && (
        <Row>
          <DialogButton
            disabled={busy !== null || toggle === "resuming"}
            onClick={() => {
              if (toggle === "resume") void store.resume();
              else if (toggle === "pause") void store.pause();
            }}
            {...target(".toggle")}
          >
            {busy === "pause" ? "Pausing…" : busy === "resume" ? "Resuming…" : TOGGLE[toggle]}
          </DialogButton>
        </Row>
      )}
      {shownKeys.includes(".cancel") && (
        <Row>
          <DialogButton disabled={busy !== null} onClick={cancel} {...target(".cancel")}>
            {busy === "cancel" ? "Cancelling…" : "Cancel"}
          </DialogButton>
        </Row>
      )}
      {refusal && (
        <Row>
          <div role="alert" style={descriptionStyle}>
            <b>Couldn't {refusal.action} the download</b>
            <br />
            {refusal.reason}
          </div>
        </Row>
      )}
    </>
  );
}

const TOGGLE = { pause: "Pause", resume: "Resume", resuming: "Resuming…" } as const;

/**
 * The buttons a phase shows, by focus key suffix. Resuming keeps the
 * toggle, greyed: the player just pressed it, and focus stays on it
 * (DEVICE kaptan 2026-12-04: it vanished and focus fell to nothing).
 */
function buttonKeys(view: DownloadProgressView): string[] {
  return [
    ...(view.canPause || view.canResume || view.resuming ? [".toggle"] : []),
    ...(view.canCancel ? [".cancel"] : []),
  ];
}
