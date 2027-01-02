/**
 * One source's call in an update check, traced (#398): every attempt of a
 * retried request gets a log line, the call gets one with its addon count,
 * requests, attempts, duration and outcome, and a failed call says why
 * (SourceCheckFailureReason). No URL or key reaches the log: attempts carry
 * only their outcome, and an error's text is NetworkClient's redacted one.
 */

import type { SourceCheckFailureReason } from "../../api/contracts";
import { providerDisplayName } from "../../api/providers";
import { outcomeText, traceRequests, type AttemptOutcome } from "../net/attempts";

/**
 * How a source's call went. A call that answered can still have left
 * requests unanswered (`partial`: a source that keeps each addon's failure
 * to itself, such as GitHub), with the last such request's reason. A 404 is
 * an answer: the source doesn't have what it was asked for.
 */
export type SourceCallResult<T> =
  | { ok: true; value: T; partial: SourceCheckFailureReason | null }
  | { ok: false; error: unknown; reason: SourceCheckFailureReason };

/** A duration for the log: "1.2 s". */
export function secondsText(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`;
}

/** "1 addon", "2 addons" (the log reads like the UI). */
export function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

function isAnswer(outcome: AttemptOutcome): boolean {
  return outcome.kind === "ok" || (outcome.kind === "http" && outcome.status === 404);
}

function reasonFor(outcome: AttemptOutcome | null): SourceCheckFailureReason {
  switch (outcome?.kind) {
    case "timeout":
      return "timeout";
    case "network":
      return "offline";
    case "http":
      return outcome.status === 429 ? "rate_limited" : outcome.status >= 500 ? "server" : "error";
    default:
      return "error";
  }
}

/**
 * Run `call`, the source `providerId`'s answer for `addons` addons in the
 * installation named `installationName`, and log how it went. Never
 * throws: a failure comes back with its reason, and an answer that left
 * requests unanswered says so (`partial`).
 */
export async function traceSourceCall<T>(
  installationName: string,
  providerId: string,
  addons: number,
  call: () => Promise<T>,
): Promise<SourceCallResult<T>> {
  const source = providerDisplayName(providerId);
  const started = performance.now();
  let requests = 0;
  let attempts = 0;
  let last = null as AttemptOutcome | null;
  /** The last request whose final attempt failed, if any. */
  let unanswered = null as AttemptOutcome | null;
  const callLine = (outcome: string) =>
    console.error(
      `[check] ${installationName}: ${source}, ${count(addons, "addon")}, ${count(requests, "request")}, ` +
        `${count(attempts, "attempt")}, ${secondsText(performance.now() - started)}, ${outcome}`,
    );
  try {
    const value = await traceRequests((attempt) => {
      if (!attempt.notSent) {
        attempts++;
        if (attempt.attempt === 1) requests++;
      }
      last = attempt.outcome;
      if (!attempt.willRetry && !isAnswer(attempt.outcome)) unanswered = attempt.outcome;
      if (!attempt.notSent && (attempt.willRetry || attempt.attempt > 1)) {
        console.error(
          `[check] ${installationName}: ${source} request, attempt ${attempt.attempt} of ${attempt.of}, ` +
            `${secondsText(attempt.durationMs)}, ${outcomeText(attempt.outcome)}${attempt.willRetry ? ", retrying" : ""}`,
        );
      }
    }, call);
    callLine(unanswered ? `${outcomeText(unanswered)}, partial answer` : "ok");
    return { ok: true, value, partial: unanswered ? reasonFor(unanswered) : null };
  } catch (error) {
    // The last attempt says why, unless it succeeded and something after it failed.
    const failed = last?.kind === "ok" ? null : last;
    callLine(failed ? outcomeText(failed) : `error: ${String(error)}`);
    return { ok: false, error, reason: reasonFor(failed) };
  }
}
