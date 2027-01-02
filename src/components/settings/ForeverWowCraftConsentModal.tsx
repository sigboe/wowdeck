import { useEffect, useRef, useState } from "react";
import {
  DialogBody,
  DialogBodyText,
  DialogButton,
  DialogControlsSection,
  DialogControlsSectionHeader,
  DialogFooter,
  DialogHeader,
  Focusable,
  GamepadButton,
  ModalRoot,
  Navigation,
  type GamepadEvent,
} from "@decky/ui";
import { showModal } from "../../popupFocus";
import { PROVIDER_ID } from "../../../backend/src/api/providers";
import { STEAM } from "../../steamTheme";
import { directScrollHandles, registerDirectScroll } from "../../valveScroll";
import { toastError } from "../../toast";
import { requestFocus } from "../../focusMemory";
import { sourceRowKey } from "../../optionsJump";
import { openPanel } from "../../openPanel";
import { mainWindowHistory, watchExternalWebLeave } from "../../steamDom/externalWebReturn";
import { fwcModule } from "../../fwcReads";
import { VIEW } from "./common";

/** The project's own privacy page: always its latest terms (the consent has no version). */
export const FWC_PRIVACY_URL = "https://www.foreverwowcraft.com/privacy";

/**
 * Y's name in Steam's bottom bar, wherever it opens the privacy page. The
 * policy is the project's: WoWDeck sends what its helper sends, so the
 * label never reads as WoWDeck's own policy (owner, PR #479).
 */
export const FWC_PRIVACY_LABEL = "ForeverWowCraft's privacy policy";

const TITLE = "Turn on ForeverWowCraft?";
const FWC_ROW = sourceRowKey(PROVIDER_ID.ForeverWowCraft);

/**
 * What the player agrees to, in categories, shortened from the upstream
 * helper's README "What is sent" (v1.8.12). A ticket that moves the upstream
 * pin and adds a new kind of data updates this text.
 */
const SECTIONS: { label: string; items: string[] }[] = [
  {
    label: "What WoWDeck sends",
    items: [
      "Auction prices from the scans you save in game",
      "The merchants and trainers you visit, with where your character stood",
      "Recipe colours and realm names",
    ],
  },
  {
    label: "What comes back",
    items: [
      "Routes and prices for your auction houses",
      "The lists of items to scan, and when each auction house was last scanned",
    ],
  },
  {
    label: "What is never sent",
    items: ["Character names, account name, gold, bags, bank, mail, chat and guild"],
  },
];

const listStyle = { margin: "4px 0 0", paddingLeft: "20px" } as const;
const itemStyle = { padding: "2px 0" } as const;

/**
 * ForeverWowCraft's privacy page in Steam's browser. The browser closes the
 * QAM, so a dialog closes first (`close`) and, back from the page with B,
 * Options opens again on ForeverWowCraft's row (device notes §8.4g). Opened
 * by Y from the consent dialog and from the row itself.
 */
export function openFwcPrivacyPage(close: () => void = () => {}): void {
  close();
  const history = mainWindowHistory();
  if (history) {
    watchExternalWebLeave(history, (back) => {
      if (back) {
        requestFocus(VIEW, FWC_ROW);
        openPanel("settings");
      }
    });
  }
  Navigation.NavigateToExternalWeb(FWC_PRIVACY_URL);
}

/** The nearest ancestor that scrolls vertically: the dialog body's own scroller. */
function scrollerAbove(el: HTMLElement | null): HTMLElement | null {
  for (let p = el?.parentElement ?? null; p; p = p.parentElement) {
    const overflow = getComputedStyle(p).overflowY;
    if (overflow === "auto" || overflow === "scroll") {
      return p;
    }
  }
  return null;
}

interface Props {
  closeModal?: () => void;
}

/**
 * ForeverWowCraft's consent dialog, opened by turning its row in Options'
 * Helpers section on before the player has agreed. Accept stores the
 * consent and turns the source on (foreverwowcraft.acceptConsent); Cancel
 * or B leaves it off. Y opens ForeverWowCraft's privacy page.
 *
 * The body is text to read, not rows to visit (owner, PR #479): its only
 * focus targets are the footer buttons. Up and Down scroll the text when it
 * runs past the dialog (F4), as Valve's scroll regions do.
 */
export function ForeverWowCraftConsentModal({ closeModal }: Props) {
  const close = () => closeModal?.();
  const [busy, setBusy] = useState(false);
  const textRef = useRef<HTMLDivElement>(null);
  useEffect(() => registerDirectScroll(() => scrollerAbove(textRef.current)), []);
  // Up/Down from the footer: ours while the text can scroll that way, so
  // Steam rings no bell for the move it can't make (as in the Details modal).
  const onGamepadDirection = (evt: GamepadEvent): boolean => {
    const { button, is_repeat } = evt.detail;
    const direction =
      button === GamepadButton.DIR_UP ? "up" : button === GamepadButton.DIR_DOWN ? "down" : null;
    return directScrollHandles(direction, !!is_repeat, scrollerAbove(textRef.current));
  };
  // On both footer buttons, so Steam's bottom bar shows Y wherever focus is.
  const privacy = {
    onOptionsButton: () => openFwcPrivacyPage(close),
    onOptionsActionDescription: FWC_PRIVACY_LABEL,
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
        <div ref={textRef}>
          <DialogBodyText>
            ForeverWowCraft shows, in game, the cheapest route to level each profession on World of
            Warcraft: Forever, priced from the auction house scans players share. On Windows and Mac
            the project's ForeverWowCraft Helper sends your scans and fetches your routes. On the
            Deck, WoWDeck does the same job.
          </DialogBodyText>
          {SECTIONS.map((s) => (
            <DialogControlsSection key={s.label}>
              <DialogControlsSectionHeader>{s.label}</DialogControlsSectionHeader>
              <DialogBodyText>
                <ul style={listStyle}>
                  {s.items.map((item) => (
                    <li key={item} style={itemStyle}>
                      {item}
                    </li>
                  ))}
                </ul>
              </DialogBodyText>
            </DialogControlsSection>
          ))}
          <DialogBodyText>
            Turning this off stops sending. What was sent stays with the project. WoWDeck sends only
            what the Helper sends, under ForeverWowCraft's privacy policy:{" "}
            {/* Touch only: a focus stop here would pull focus out of the footer. */}
            <span
              role="link"
              style={{ color: STEAM.primary, cursor: "pointer" }}
              onClick={() => openFwcPrivacyPage(close)}
            >
              {FWC_PRIVACY_URL.replace(/^https:\/\/(www\.)?/, "")}
            </span>
          </DialogBodyText>
        </div>
      </DialogBody>
      <DialogFooter>
        <Focusable
          flow-children="row"
          className="DialogTwoColLayout _DialogColLayout"
          onGamepadDirection={onGamepadDirection as (evt: GamepadEvent) => void}
        >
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
