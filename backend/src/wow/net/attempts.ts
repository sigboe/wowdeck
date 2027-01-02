/**
 * Request attempts, reported to whoever traces them (#398). The update
 * check wraps each source's call in traceRequests to log every attempt and
 * to say why a call failed: a timeout, an HTTP status or a network error
 * (DNS, refused connection). NetworkClient reports each attempt it makes;
 * outside a trace nothing is reported.
 */

import { AsyncLocalStorage } from "node:async_hooks";

/** How one attempt ended. `code` is the network error's code (ENOTFOUND, ConnectionRefused), when it has one. */
export type AttemptOutcome =
  | { kind: "ok" }
  | { kind: "timeout" }
  | { kind: "http"; status: number }
  | { kind: "network"; code?: string };

export interface RequestAttempt {
  /** 1-based. */
  attempt: number;
  /** How many attempts the request may make. */
  of: number;
  durationMs: number;
  outcome: AttemptOutcome;
  /** Another attempt follows. */
  willRetry: boolean;
  /** Nothing was sent: the source had already stopped answering (silentSources.ts). */
  notSent?: true;
}

const tracer = new AsyncLocalStorage<(attempt: RequestAttempt) => void>();

/** Run `work`, reporting every request attempt made inside it to `onAttempt`. */
export function traceRequests<T>(onAttempt: (attempt: RequestAttempt) => void, work: () => Promise<T>): Promise<T> {
  return tracer.run(onAttempt, work);
}

/** Run `work`, handing each attempt made inside it to the surrounding trace, if any, as `change` returns it. */
export function withAttempts<T>(change: (attempt: RequestAttempt) => RequestAttempt, work: () => Promise<T>): Promise<T> {
  const onAttempt = tracer.getStore();
  return onAttempt ? tracer.run((attempt) => onAttempt(change(attempt)), work) : work();
}

/** NetworkClient's side: report an attempt to the trace this request runs in, if any. */
export function reportAttempt(attempt: RequestAttempt): void {
  tracer.getStore()?.(attempt);
}

/** An outcome for the log: "ok", "timeout", "HTTP 429", "network error (ENOTFOUND)". */
export function outcomeText(outcome: AttemptOutcome): string {
  switch (outcome.kind) {
    case "ok":
      return "ok";
    case "timeout":
      return "timeout";
    case "http":
      return `HTTP ${outcome.status}`;
    case "network":
      return outcome.code ? `network error (${outcome.code})` : "network error";
  }
}
