import {
  DialogBody,
  DialogButton,
  DialogControlsSection,
  DialogControlsSectionHeader,
  DialogFooter,
  DialogHeader,
  Field,
  Focusable,
  ModalRoot,
  showModal,
  Spinner,
} from "@decky/ui";
import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import { FaCheck } from "react-icons/fa";
import type { WowFolderChoice } from "../../backend/src/api/contracts";
import { registerFocusElement, rememberFocus, requestFocus } from "../focusMemory";
import {
  installWow as defaultWizard,
  MACHINE_KEY,
  WIZARD_STEPS,
  type InstallWowStore,
  type Room,
  type WizardStep,
} from "../installWow";
import { QAM_VIEW } from "../qamState";
import { wowdeckSharedStyleCss } from "../sharedStyles";
import { STEAM, STEAM_FONT, descriptionStyle } from "../steamTheme";
import { formatBytes } from "../text";
import { useResource } from "../useResource";
import { openFolderPicker } from "./addWowFolderUi";
import { FactLine } from "./FactLine";
import { RowGlyph } from "./RowGlyph";
import { ScrollBuffer } from "./ScrollBuffer";

/** Find WoW's button that opens the wizard; focus goes back to it on close (S36). */
export const INSTALL_WOW_ROW = { view: QAM_VIEW.installed, key: "installWow" } as const;

/** The client rows' focus memory: B from the next page lands on the chosen client (S21). */
export const CLIENT_ROWS = "installWow.client";

const counterStyle = { color: STEAM.textMuted, fontSize: STEAM_FONT.body, fontWeight: "normal" };
const checkStyle = { width: "16px", color: STEAM.positive };

/**
 * The client page: the WoW clients still live, the chosen one (the first
 * until the player picks) checked and focused. A on a client chooses it and
 * moves on.
 */
function ClientPage({ wizard }: { wizard: InstallWowStore }) {
  const { data, error, refresh } = useResource(wizard.clients, MACHINE_KEY);
  const chosen = wizard.client();
  // Steam's preferredFocus counts only when the modal opens, not when B
  // brings this page back (DEVICE kaptan 2026-12-03), so focus it here.
  const chosenUid = chosen?.versionUid;
  useEffect(() => {
    if (chosenUid) requestFocus(CLIENT_ROWS, chosenUid);
  }, [chosenUid !== undefined]);

  if (!data && error) {
    return (
      <DialogControlsSection>
        <Field
          focusable
          label="Couldn't load the WoW clients"
          description={<span style={descriptionStyle}>{error}</span>}
        />
        <Field
          label="Try again"
          focusable
          highlightOnFocus
          preferredFocus
          onClick={() => void refresh()}
        />
      </DialogControlsSection>
    );
  }

  if (!data) {
    return (
      <DialogControlsSection>
        <Field label="Loading WoW clients…" focusable>
          <RowGlyph>
            <Spinner style={{ width: "1em" }} />
          </RowGlyph>
        </Field>
      </DialogControlsSection>
    );
  }

  if (data.length === 0) {
    return (
      <DialogControlsSection>
        <Field
          focusable
          label="No WoW client can be installed right now"
          description={<span style={descriptionStyle}>Blizzard offers none at the moment</span>}
        />
      </DialogControlsSection>
    );
  }

  return (
    <DialogControlsSection>
      <DialogControlsSectionHeader>WoW client</DialogControlsSectionHeader>
      {data.map((client) => (
        <div key={client.versionUid} data-client={client.versionUid}>
          <Field
            label={client.name}
            focusable
            highlightOnFocus
            preferredFocus={client.versionUid === chosenUid}
            ref={(el: HTMLDivElement | null) =>
              registerFocusElement(CLIENT_ROWS, client.versionUid, el)
            }
            onClick={() => wizard.chooseClient(client.versionUid)}
            onOKActionDescription="Next"
          >
            {client.versionUid === chosenUid && (
              <RowGlyph>
                <FaCheck style={checkStyle} />
              </RowGlyph>
            )}
          </Field>
        </div>
      ))}
    </DialogControlsSection>
  );
}

/** The location page's rows' focus memory, by WoW folder (and CUSTOM_ROW). */
export const FOLDER_ROWS = "installWow.wowFolder";
const CUSTOM_ROW = "custom";

/**
 * What a WoW folder row says under its path: the room the client needs up
 * to (rounded up, so it never reads lower) once known, and the free space
 * on its drive; "Only" when that is too little.
 */
function spaceFacts(choice: WowFolderChoice, needs: number | null, room: Room): string[] {
  const free =
    choice.freeBytes === null
      ? "Free space unknown"
      : `${room === "short" ? "Only " : ""}${formatBytes(choice.freeBytes)} free`;
  return needs === null ? [free] : [`Needs up to ${formatBytes(needs, "up")}`, free];
}

const greyStyle = { color: STEAM.textDisabled };

/**
 * Above the folders: the room the client needs is still being read, or its
 * read failed (why, and Try again). No folder can be chosen meanwhile.
 */
function ClientSizeStatus({ wizard }: { wizard: InstallWowStore }) {
  const client = wizard.client();
  const { data, error, refresh } = useResource(wizard.clientSize, client?.versionUid ?? null);
  if (!client || data !== null) return null;
  if (error) {
    return (
      <>
        <Field
          focusable
          label={`Couldn't read how much room ${client.name} needs`}
          description={<span style={descriptionStyle}>{error}</span>}
        />
        <Field label="Try again" focusable highlightOnFocus onClick={() => void refresh()} />
      </>
    );
  }
  return (
    <Field label={`Reading how much room ${client.name} needs…`} focusable>
      <RowGlyph>
        <Spinner style={{ width: "1em" }} />
      </RowGlyph>
    </Field>
  );
}

/**
 * The location page: the WoW folders the engine offers (the default
 * preselected, then Linux-formatted cards), the player's own pick, and
 * Custom, which opens Add WoW folder's picker. Each row shows its drive's
 * free space. A on a folder chooses it and moves on; a refused pick says
 * why on the Custom row and keeps the earlier choice.
 */
function LocationPage({ wizard }: { wizard: InstallWowStore }) {
  const { data, error, refresh } = useResource(wizard.wowFolders, MACHINE_KEY);
  const needs = useResource(wizard.clientSize, wizard.client()?.versionUid ?? null).data;
  const { refusal } = useSyncExternalStore(wizard.subscribe, wizard.get);
  const chosen = wizard.wowFolder();
  const chosenFolder = chosen?.folder;
  // As on the client page: B from the next page brings this one back.
  useEffect(() => {
    if (chosenFolder) requestFocus(FOLDER_ROWS, chosenFolder);
  }, [chosenFolder !== undefined]);

  const pickCustom = async () => {
    const picked = await openFolderPicker();
    if (picked !== null) await wizard.pickWowFolder(picked);
    const now = wizard.get();
    requestFocus(
      FOLDER_ROWS,
      picked !== null && !now.refusal && now.wowFolder ? now.wowFolder.folder : CUSTOM_ROW,
    );
  };

  const offered = data ?? [];
  const rows =
    chosen && !offered.some((c) => c.folder === chosen.folder) ? [...offered, chosen] : offered;

  return (
    <DialogControlsSection>
      <DialogControlsSectionHeader>WoW folder</DialogControlsSectionHeader>
      <ClientSizeStatus wizard={wizard} />
      {!data && error && (
        <>
          <Field
            focusable
            label="Couldn't read where WoW can go"
            description={<span style={descriptionStyle}>{error}</span>}
          />
          <Field label="Try again" focusable highlightOnFocus onClick={() => void refresh()} />
        </>
      )}
      {!data && !error && (
        <Field label="Loading where WoW can go…" focusable>
          <RowGlyph>
            <Spinner style={{ width: "1em" }} />
          </RowGlyph>
        </Field>
      )}
      {rows.map((choice) => {
        const room = wizard.room(choice);
        // Greyed out like a switched-off row (S23), but still focusable so
        // its reason can be reached (G3); A does nothing on it, and it
        // carries no check even when it is the default (DEVICE kaptan
        // 2026-12-03: a checked grey row read as chosen).
        const grey = room === "short";
        return (
          <div key={choice.folder} data-wow-folder={choice.folder} data-room={room}>
            <Field
              label={grey ? <span style={greyStyle}>{choice.folder}</span> : choice.folder}
              description={
                <FactLine
                  facts={spaceFacts(choice, needs, room)}
                  style={grey ? { ...descriptionStyle, ...greyStyle } : descriptionStyle}
                />
              }
              focusable
              highlightOnFocus
              preferredFocus={choice.folder === chosenFolder}
              ref={(el: HTMLDivElement | null) =>
                registerFocusElement(FOLDER_ROWS, choice.folder, el)
              }
              onClick={() => wizard.chooseWowFolder(choice)}
              {...(room === "enough" ? { onOKActionDescription: "Next" } : {})}
            >
              {choice.folder === chosenFolder && !grey && (
                <RowGlyph>
                  <FaCheck style={checkStyle} />
                </RowGlyph>
              )}
            </Field>
          </div>
        );
      })}
      <div data-wow-folder={CUSTOM_ROW}>
        <Field
          label="Custom"
          description={<span style={descriptionStyle}>{refusal ?? "Choose a folder"}</span>}
          focusable
          highlightOnFocus
          ref={(el: HTMLDivElement | null) => registerFocusElement(FOLDER_ROWS, CUSTOM_ROW, el)}
          onClick={() => void pickCustom()}
          onOKActionDescription="Choose"
        />
      </div>
    </DialogControlsSection>
  );
}

/** Stands in for the start page until it is built (#403, #404). */
function StartPage({ wizard }: { wizard: InstallWowStore }) {
  return (
    <DialogControlsSection>
      <DialogControlsSectionHeader>Start</DialogControlsSectionHeader>
      <Field
        focusable
        label={wizard.client()?.name ?? "WoW"}
        description={
          <span style={descriptionStyle}>
            {wizard.wowFolder()?.folder ?? ""}. Starting the download isn't ready yet
          </span>
        }
      />
    </DialogControlsSection>
  );
}

const PAGES: Partial<Record<WizardStep, (p: { wizard: InstallWowStore }) => ReactNode>> = {
  client: ClientPage,
  location: LocationPage,
  start: StartPage,
};

/**
 * Install WoW: one page per step under a step counter. A goes forward; B
 * goes one page back, and on the first page closes the wizard. Its state
 * lives in the wizard store (installWow.ts), so it outlives the QAM panel
 * the modal unmounts (G4).
 *
 * Steam's ModalRoot closes the modal after running its onCancel, whatever
 * that does (DEVICE kaptan 2026-12-03: B on page 2 closed the wizard). So
 * past the first page, B is taken before it reaches ModalRoot: by the page
 * and by the footer button, whose onCancelButton Steam's nav tree runs first.
 */
export function InstallWowModal({
  wizard = defaultWizard,
  closeModal,
}: {
  wizard?: InstallWowStore;
  closeModal: () => void;
}) {
  const { step } = useSyncExternalStore(wizard.subscribe, wizard.get);
  const at = WIZARD_STEPS.indexOf(step);
  const back = () => {
    if (!wizard.back()) closeModal();
  };
  const backOnB =
    at > 0 ? { onCancelButton: back, onCancelActionDescription: "Back" } : ({} as const);
  const Page = PAGES[step];

  return (
    <ModalRoot onCancel={closeModal} closeModal={closeModal} bAllowFullSize>
      <DialogHeader>
        <div
          style={{
            display: "flex",
            width: "100%",
            justifyContent: "space-between",
            alignItems: "baseline",
          }}
        >
          <span>Install WoW</span>
          <span style={counterStyle}>
            {at + 1} of {WIZARD_STEPS.length}
          </span>
        </div>
      </DialogHeader>
      <DialogBody>
        {/* The shared CSS: the scroll buffer and FactLine's wrapping (S33). */}
        <style>{wowdeckSharedStyleCss()}</style>
        <ScrollBuffer>
          <Focusable {...backOnB}>{Page && <Page wizard={wizard} />}</Focusable>
        </ScrollBuffer>
      </DialogBody>
      <DialogFooter>
        <DialogButton {...backOnB} onClick={back}>
          {at === 0 ? "Cancel" : "Back"}
        </DialogButton>
      </DialogFooter>
    </ModalRoot>
  );
}

type Show = (element: ReactNode) => { Close: () => void };

/**
 * Open Install WoW from Find WoW's button. The modal unmounts the QAM panel
 * (G4); closing it starts the next wizard afresh and puts focus back on the
 * button (S36). `show` swaps Steam's showModal in tests.
 */
export function openInstallWowModal({
  wizard = defaultWizard,
  show = (element) =>
    showModal(element, window, { strTitle: "Install WoW", bHideMainWindowForPopouts: false }),
}: { wizard?: InstallWowStore; show?: Show } = {}): void {
  rememberFocus(INSTALL_WOW_ROW.view, INSTALL_WOW_ROW.key);
  wizard.reset();
  let closed = false;
  // ModalRoot may call both onCancel and closeModal for one B.
  const close = () => {
    if (closed) return;
    closed = true;
    modal.Close();
    wizard.reset();
    requestFocus(INSTALL_WOW_ROW.view, INSTALL_WOW_ROW.key);
  };
  const modal = show(<InstallWowModal wizard={wizard} closeModal={close} />);
}
