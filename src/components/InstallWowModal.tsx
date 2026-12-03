import {
  DialogBody,
  DialogButton,
  DialogControlsSection,
  DialogControlsSectionHeader,
  DialogFooter,
  DialogHeader,
  Field,
  ModalRoot,
  showModal,
  Spinner,
} from "@decky/ui";
import { useSyncExternalStore, type ReactNode } from "react";
import { FaCheck } from "react-icons/fa";
import { rememberFocus, requestFocus } from "../focusMemory";
import {
  installWow as defaultWizard,
  MACHINE_KEY,
  WIZARD_STEPS,
  type InstallWowStore,
  type WizardStep,
} from "../installWow";
import { QAM_VIEW } from "../qamState";
import { wowupModalStyleCss } from "../sharedStyles";
import { STEAM, STEAM_FONT, descriptionStyle } from "../steamTheme";
import { useResource } from "../useResource";
import { RowGlyph } from "./RowGlyph";
import { ScrollBuffer } from "./ScrollBuffer";

/** Find WoW's button that opens the wizard; focus goes back to it on close (S36). */
export const INSTALL_WOW_ROW = { view: QAM_VIEW.installed, key: "installWow" } as const;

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
            preferredFocus={client.versionUid === chosen?.versionUid}
            onClick={() => wizard.chooseClient(client.versionUid)}
            onOKActionDescription="Next"
          >
            {client.versionUid === chosen?.versionUid && (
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

/** Stands in for the location page until it is built (#402). */
function LocationPage({ wizard }: { wizard: InstallWowStore }) {
  return (
    <DialogControlsSection>
      <DialogControlsSectionHeader>Location</DialogControlsSectionHeader>
      <Field
        focusable
        label={wizard.client()?.name ?? "WoW"}
        description={<span style={descriptionStyle}>Choosing where it goes isn't ready yet</span>}
      />
    </DialogControlsSection>
  );
}

const PAGES: Partial<Record<WizardStep, (p: { wizard: InstallWowStore }) => ReactNode>> = {
  client: ClientPage,
  location: LocationPage,
};

/**
 * Install WoW: one page per step under a step counter. A goes forward; B
 * goes one page back, and on the first page closes the wizard. Its state
 * lives in the wizard store (installWow.ts), so it outlives the QAM panel
 * the modal unmounts (G4).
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
  const Page = PAGES[step];

  return (
    <ModalRoot onCancel={back} closeModal={closeModal} bAllowFullSize>
      <DialogHeader>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
          <span>Install WoW</span>
          <span style={counterStyle}>
            {at + 1} of {WIZARD_STEPS.length}
          </span>
        </div>
      </DialogHeader>
      <DialogBody>
        <style>{wowupModalStyleCss()}</style>
        <ScrollBuffer>{Page && <Page wizard={wizard} />}</ScrollBuffer>
      </DialogBody>
      <DialogFooter>
        <DialogButton onClick={back}>{at === 0 ? "Cancel" : "Back"}</DialogButton>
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
  const close = () => {
    modal.Close();
    wizard.reset();
    requestFocus(INSTALL_WOW_ROW.view, INSTALL_WOW_ROW.key);
  };
  const modal = show(<InstallWowModal wizard={wizard} closeModal={close} />);
}
