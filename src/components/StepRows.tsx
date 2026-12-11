import { DialogControlsSection, Field, ProgressBar, Spinner } from "@decky/ui";
import { useEffect, useState } from "react";
import { FaCheck } from "react-icons/fa";
import type { InstallStep, SetupProgress } from "../../backend/src/api/contracts";
import { timeLeft } from "../installDownloadView";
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
 * The current step's line: its own progress where the engine reads one
 * (Battle.net's install, from the Agent's log), the percent and time left;
 * otherwise how long it has worked, counted from when this row first
 * showed it, so a long step reads as moving rather than stuck (a reopened
 * wizard counts again from 0:00). A bar sits under it either way, moving
 * until there is a percent and then filling, so the row keeps one height
 * when the percent arrives (owner, 2026-12-08: the row grew and shifted
 * the rows under it).
 */
function Current({ progress }: { progress: SetupProgress | null }) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const started = Date.now();
    const timer = setInterval(() => setSeconds((Date.now() - started) / 1000), 1000);
    return () => clearInterval(timer);
  }, []);
  const text = progress
    ? [
        `${progress.percent}%`,
        ...(progress.secondsLeft === null ? [] : [timeLeft(progress.secondsLeft)]),
      ].join(" · ")
    : `Working… ${elapsedText(seconds)}`;
  return (
    <span style={{ ...descriptionStyle, display: "block" }}>
      {text}
      <span style={{ display: "block", marginTop: "4px" }}>
        {progress ? <ProgressBar nProgress={progress.percent} /> : <ProgressBar indeterminate />}
      </span>
    </span>
  );
}

/**
 * Steps in the order they run: done ones carry Steam's green check, the
 * current one works with a spinner, its line and a bar (Current), later
 * ones are blank. The
 * rows are information only, so none takes focus: the modal's footer
 * holds its actions. Install WoW's run page shows a new Battle.net's setup
 * steps and the run's own this way.
 */
export function StepRows({
  steps,
  current,
  progress = null,
}: {
  steps: [string, string][];
  current: number;
  /** The current step's measured progress; null shows the clock. */
  progress?: SetupProgress | null;
}) {
  return (
    <DialogControlsSection>
      {steps.map(([step, label], index) => (
        <div
          key={step}
          data-step={step}
          data-state={index < current ? "done" : index === current ? "working" : "later"}
        >
          <Field
            label={label}
            description={index === current ? <Current key={step} progress={progress} /> : undefined}
          >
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
