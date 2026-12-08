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
 * The current step's own progress, where the engine reads one (Battle.net's
 * install, from the Agent's log): the percent and time left over Steam's
 * progress bar, in place of the clock.
 */
function Measured({ progress }: { progress: SetupProgress }) {
  const facts = [
    `${progress.percent}%`,
    ...(progress.secondsLeft === null ? [] : [timeLeft(progress.secondsLeft)]),
  ];
  return (
    <span style={{ ...descriptionStyle, display: "block" }}>
      {facts.join(" · ")}
      <span style={{ display: "block", marginTop: "4px" }}>
        <ProgressBar nProgress={progress.percent} />
      </span>
    </span>
  );
}

/**
 * Steps in the order they run: done ones carry Steam's green check, the
 * current one works with a spinner and a clock, later ones are blank. The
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
            description={
              index !== current ? undefined : progress ? (
                <Measured progress={progress} />
              ) : (
                <Working key={step} />
              )
            }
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
