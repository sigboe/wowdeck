import { useState } from "react";
import {
  DialogBody,
  DialogBodyText,
  DialogButton,
  DialogControlsSection,
  DialogFooter,
  DialogHeader,
  Field,
  Focusable,
  ModalRoot,
  Navigation,
  showModal,
} from "@decky/ui";
import { PROVIDER_ID } from "../../../backend/src/api/providers";
import { descriptionStyle } from "../../steamTheme";
import { wowupModalStyleCss } from "../../sharedStyles";
import { toastError } from "../../toast";
import { requestFocus } from "../../focusMemory";
import { sourceRowKey } from "../../optionsJump";
import { openPanel } from "../../openPanel";
import { mainWindowHistory, watchExternalWebLeave } from "../../steamDom/externalWebReturn";
import { fwcModule } from "../../fwcReads";
import { ScrollBuffer } from "../ScrollBuffer";
import { RowChevron } from "../RowGlyph";
import { VIEW } from "./common";

/** The project's own privacy page: always its latest terms (the consent has no version). */
export const FWC_PRIVACY_URL = "https://www.foreverwowcraft.com/privacy";

const TITLE = "Turn on ForeverWowCraft?";
const FWC_ROW = sourceRowKey(PROVIDER_ID.ForeverWowCraft);

/**
 * What the player agrees to, in categories, shortened from the upstream
 * helper's README "What is sent" (v1.8.12). A ticket that moves the upstream
 * pin and adds a new kind of data updates this text.
 */
const SECTIONS: { label: string; text: string }[] = [
  {
    label: "What WoWDeck sends",
    text: "Auction prices from scans you saved in game, the merchants and trainers you visited with where your character stood, recipe colours and realm names.",
  },
  {
    label: "What comes back",
    text: "Routes, prices, the lists of items to scan, and when each auction house was last scanned.",
  },
  {
    label: "What is never sent",
    text: "Character names, account name, gold, bags, bank, mail, chat and guild.",
  },
];

/**
 * The privacy page in Steam's browser. The browser closes the QAM, so the
 * dialog closes first and, back from the page with B, Options opens again on
 * ForeverWowCraft's row (device notes §8.4g).
 */
function openPrivacyPage(close: () => void): void {
  close();
  const history = mainWindowHistory();
  if (history) {
    watchExternalWebLeave(history, (back) => {
      if (back) {
        openPanel("settings");
      }
    });
  }
  Navigation.NavigateToExternalWeb(FWC_PRIVACY_URL);
}

interface Props {
  closeModal?: () => void;
}

/**
 * ForeverWowCraft's consent dialog, opened by turning its row in Options'
 * Helpers section on before the player has agreed. Accept stores the
 * consent and turns the source on (foreverwowcraft.acceptConsent); Cancel
 * or B leaves it off. Y opens the privacy page, wherever focus is.
 */
export function ForeverWowCraftConsentModal({ closeModal }: Props) {
  const close = () => closeModal?.();
  const [busy, setBusy] = useState(false);
  // On every focus target, so Steam's bottom bar shows Y wherever focus is.
  const privacy = {
    onOptionsButton: () => openPrivacyPage(close),
    onOptionsActionDescription: "Privacy page",
  };
  const accept = async () => {
    if (busy) {
      return;
    }
    setBusy(true);
    try {
      await fwcModule.acceptConsent();
      close();
    } catch (e) {
      toastError("Couldn't turn on ForeverWowCraft", e);
      setBusy(false);
    }
  };
  return (
    <ModalRoot onCancel={close} closeModal={close} bAllowFullSize>
      <DialogHeader>{TITLE}</DialogHeader>
      <DialogBody>
        <style>{wowupModalStyleCss()}</style>
        <ScrollBuffer>
          <DialogBodyText>
            ForeverWowCraft shows, in game, the cheapest route to level each profession on World of
            Warcraft: Forever, priced from the auction house scans players share. WoWDeck shares
            yours with the project and brings its routes to your game.
          </DialogBodyText>
          <DialogControlsSection>
            {/* Focusable, so the D-pad scrolls through all of it (F4). */}
            {SECTIONS.map((s) => (
              <Field
                key={s.label}
                focusable
                label={s.label}
                description={<span style={descriptionStyle}>{s.text}</span>}
                {...privacy}
              />
            ))}
            <Field
              focusable
              label="Turning this off stops sending. What was sent stays with the project."
              {...privacy}
            />
            <Field
              focusable
              label="Privacy page"
              description={<span style={descriptionStyle}>{FWC_PRIVACY_URL}</span>}
              onClick={() => openPrivacyPage(close)}
              {...privacy}
            >
              <RowChevron />
            </Field>
          </DialogControlsSection>
        </ScrollBuffer>
      </DialogBody>
      <DialogFooter>
        <Focusable flow-children="row" className="DialogTwoColLayout _DialogColLayout">
          <DialogButton disabled={busy} onClick={() => void accept()} {...privacy}>
            Accept
          </DialogButton>
          <DialogButton onClick={close} {...privacy}>
            Cancel
          </DialogButton>
        </Focusable>
      </DialogFooter>
    </ModalRoot>
  );
}

/**
 * Open the consent dialog. Closing it, accepted or not, puts focus back on
 * ForeverWowCraft's row (S36).
 */
export function openForeverWowCraftConsent(): void {
  const close = () => {
    modalResult.Close();
    requestFocus(VIEW, FWC_ROW);
  };
  const modalResult = showModal(<ForeverWowCraftConsentModal closeModal={close} />, window, {
    strTitle: TITLE,
    bHideMainWindowForPopouts: false,
  });
}

/**
 * Turning ForeverWowCraft's row on: with consent already given, a plain
 * switch; before, the consent dialog, which turns it on itself on Accept.
 */
export async function turnOnForeverWowCraft(setEnabled: () => Promise<void>): Promise<void> {
  if (await fwcModule.consented()) {
    await setEnabled();
  } else {
    openForeverWowCraftConsent();
  }
}
