import { DialogControlsSection, Field, Spinner } from "@decky/ui";
import type { InstallStep } from "../../backend/src/api/contracts";
import { registerFocusElement } from "../focusMemory";

/** A new Battle.net's setup steps in the order they run, as the player reads them (C05: no internal words). */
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
 * with a spinner, later ones are blank. Install WoW's run page shows a new
 * Battle.net's setup steps and the run's own this way.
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
