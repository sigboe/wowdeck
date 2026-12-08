import { DialogControlsSection, Field, Spinner } from "@decky/ui";
import { useEffect, useState } from "react";
import { FaCheck } from "react-icons/fa";
import type { InstallStep } from "../../backend/src/api/contracts";
import { STEAM, descriptionStyle } from "../steamTheme";
import { RowGlyph } from "./RowGlyph";

/** A new Battle.net's setup steps in the order they run, as the player reads them (C05: no internal words). */
export const SETUP_STEPS: [InstallStep, string][] = [
  ["shortcut", "Create the Battle.net shortcut"],
  ["prefix", "Prepare Windows files"],
  ["installer", "Download Blizzard's installer"],
  ["setup", "Install Battle.net"],
  ["stop", "Close Battle.net"],
];

const spinnerStyle = { width: "1em", display: "inline-block" };
const checkStyle = { width: "16px", color: STEAM.positive };

/** `seconds` as m:ss. */
export function elapsedText(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/**
 * How long the current step has worked, counted from when this row first
 * showed it, so a long step (Battle.net's own setup) reads as moving rather
 * than stuck. A reopened wizard counts again from 0:00.
 */
function Working() {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const started = Date.now();
    const timer = setInterval(() => setSeconds((Date.now() - started) / 1000), 1000);
    return () => clearInterval(timer);
  }, []);
  return <span style={descriptionStyle}>Working… {elapsedText(seconds)}</span>;
}

/**
 * Steps in the order they run: done ones carry Steam's green check, the
 * current one works with a spinner and a clock, later ones are blank. The
 * rows are information only, so none takes focus: the modal's footer
 * holds its actions. Install WoW's run page shows a new Battle.net's setup
 * steps and the run's own this way.
 */
export function StepRows({ steps, current }: { steps: [string, string][]; current: number }) {
  return (
    <DialogControlsSection>
      {steps.map(([step, label], index) => (
        <div
          key={step}
          data-step={step}
          data-state={index < current ? "done" : index === current ? "working" : "later"}
        >
          <Field label={label} description={index === current ? <Working key={step} /> : undefined}>
            {index < current && (
              <RowGlyph>
                <FaCheck style={checkStyle} />
              </RowGlyph>
            )}
            {index === current && <Spinner style={spinnerStyle} />}
          </Field>
        </div>
      ))}
    </DialogControlsSection>
  );
}
