import { DialogBodyText, DialogControlsSection, Field, Spinner } from "@decky/ui";
import { useEffect, useSyncExternalStore } from "react";
import type { InstallStep } from "../../backend/src/api/contracts";
import { battleNetSetup as defaultSetup, type BattleNetSetup } from "../battleNetSetup";
import { registerFocusElement } from "../focusMemory";
import { descriptionStyle } from "../steamTheme";

/** The steps in the order they run, as the player reads them (C05: no internal words). */
export const SETUP_STEPS: [InstallStep, string][] = [
  ["shortcut", "Create the Battle.net shortcut"],
  ["prefix", "Prepare Windows files"],
  ["installer", "Download Blizzard's installer"],
  ["setup", "Install Battle.net"],
  ["stop", "Close Battle.net"],
];

const spinnerStyle = { width: "1em", display: "inline-block" };

/**
 * Steps in the order they run: done ones say so, the current one works
 * with a spinner, later ones are blank. Install WoW's run (#372) shows the
 * setup's steps and its own this way.
 */
export function StepRows({
  steps,
  current,
  focusView,
}: {
  steps: [string, string][];
  current: number;
  /** Registers each row in focus memory under this view, keyed by its step. */
  focusView?: string;
}) {
  return (
    <DialogControlsSection>
      {steps.map(([step, label], index) => (
        <div key={step} data-step={step}>
          <Field
            label={label}
            focusable
            {...(focusView
              ? {
                  ref: (el: HTMLDivElement | null) => registerFocusElement(focusView, step, el),
                }
              : {})}
            description={index < current ? "Done" : index === current ? "Working…" : ""}
          >
            {index === current && <Spinner style={spinnerStyle} />}
          </Field>
        </div>
      ))}
    </DialogControlsSection>
  );
}

interface Props {
  /** The setup store; the plugin's own unless a test passes one. */
  setup?: BattleNetSetup;
}

/**
 * Install WoW's "set up a new Battle.net" page body: the steps while the
 * engine works, the reason and Try again when a step failed, and ready at
 * the end. The wizard (#372) mounts it and starts the setup; this view only
 * reads the module-scope store (P6) and re-attaches to a running setup.
 */
export function BattleNetSetupView({ setup = defaultSetup }: Props) {
  const view = useSyncExternalStore(setup.subscribe, setup.get);

  useEffect(() => {
    void setup.attach();
  }, [setup]);

  if (view.phase === "idle") return null;

  if (view.phase === "ready") {
    return (
      <DialogControlsSection>
        <DialogBodyText>Battle.net is ready.</DialogBodyText>
      </DialogControlsSection>
    );
  }

  if (view.phase === "failed") {
    return (
      <DialogControlsSection>
        <DialogBodyText>
          <b>Couldn't set up Battle.net</b>
        </DialogBodyText>
        <DialogBodyText>{view.reason}</DialogBodyText>
        <div style={descriptionStyle}>
          You can also install Battle.net yourself in Desktop Mode.
        </div>
        <Field label="Try again" focusable highlightOnFocus onClick={() => void setup.retry()} />
      </DialogControlsSection>
    );
  }

  const current = SETUP_STEPS.findIndex(([step]) => step === view.step);
  return <StepRows steps={SETUP_STEPS} current={current} />;
}
