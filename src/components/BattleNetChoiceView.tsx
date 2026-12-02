import { DialogBodyText, DialogControlsSection, Field, Spinner } from "@decky/ui";
import { useEffect, useSyncExternalStore } from "react";
import { FaCheck } from "react-icons/fa";
import {
  battleNetChoice as defaultChoice,
  LISTING_KEY,
  type BattleNetChoiceStore,
} from "../battleNetChoice";
import { battleNetSetup as defaultSetup, type BattleNetSetup } from "../battleNetSetup";
import { STEAM, descriptionStyle } from "../steamTheme";
import { useResource } from "../useResource";
import { BattleNetSetupView } from "./BattleNetSetupView";
import { RowGlyph } from "./RowGlyph";

interface Props {
  /** The choice store; the plugin's own unless a test passes one. */
  choice?: BattleNetChoiceStore;
  /** The new-setup store; the plugin's own unless a test passes one. */
  setup?: BattleNetSetup;
}

const checkStyle = { width: "16px", color: STEAM.positive };

/**
 * Install WoW's Battle.net page body: each Battle.net already here, the
 * first preselected, and "Set up a new Battle.net" beside them, which
 * starts the new setup and shows its steps. With none here the choice is
 * skipped and the page is the new-setup path. Nothing shows on DroidDeck.
 * The wizard (#372) mounts it and reads the store's `current`.
 */
export function BattleNetChoiceView({ choice = defaultChoice, setup = defaultSetup }: Props) {
  const { data, error, refresh } = useResource(choice.listing, LISTING_KEY);
  // The pick moves the check; current() below reads it.
  useSyncExternalStore(choice.subscribe, choice.picked);
  const setupView = useSyncExternalStore(setup.subscribe, setup.get);

  useEffect(() => {
    void setup.attach();
  }, [setup]);

  if (data === "unavailable") return null;
  if (setupView.phase !== "idle" || data?.length === 0) return <BattleNetSetupView setup={setup} />;

  if (!data && error) {
    return (
      <DialogControlsSection>
        <DialogBodyText>
          <b>{error}</b>
        </DialogBodyText>
        <Field label="Try again" focusable highlightOnFocus onClick={() => void refresh()} />
      </DialogControlsSection>
    );
  }

  if (!data) {
    return (
      <DialogControlsSection>
        <Field label="Looking for Battle.net…" focusable>
          <RowGlyph>
            <Spinner style={{ width: "1em" }} />
          </RowGlyph>
        </Field>
      </DialogControlsSection>
    );
  }

  const current = choice.current();
  const chosen = current?.kind === "existing" ? current.appId : null;
  return (
    <DialogControlsSection>
      <div style={descriptionStyle}>Use the Battle.net you already have, or set up a new one.</div>
      {data.map((battleNet) => (
        <div key={battleNet.appId} data-choice="existing">
          <Field
            label={battleNet.name || "Battle.net"}
            focusable
            highlightOnFocus
            onClick={() => choice.choose(battleNet.appId)}
            onOKActionDescription="Select"
          >
            {battleNet.appId === chosen && (
              <RowGlyph>
                <FaCheck style={checkStyle} />
              </RowGlyph>
            )}
          </Field>
        </div>
      ))}
      <div data-choice="new">
        <Field
          label="Set up a new Battle.net"
          description={
            <span style={descriptionStyle}>Installs another Battle.net from Blizzard.</span>
          }
          focusable
          highlightOnFocus
          onClick={() => void choice.startNew()}
          onOKActionDescription="Set up"
        />
      </div>
    </DialogControlsSection>
  );
}
