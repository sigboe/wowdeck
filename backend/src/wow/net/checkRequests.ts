/**
 * Check requests (#397): the update check's requests to the sources, for
 * its folder scan and for each addon's latest release. A check can start
 * seconds after a wake that changed the Deck's address (USB Ethernet gone,
 * another access point, a new lease). A request written to a connection
 * opened before that change never gets an answer, and the client keeps
 * reusing such connections, so one source's call waited out two 30 s
 * timeouts (DEVICE 2026-12-02).
 *
 * For a check request, NetworkClient opens a fresh connection on every
 * attempt and closes it after, and cuts each attempt off at the check's
 * deadline, whatever the source asked for. Everything else (downloads,
 * installs, descriptions) keeps its own timeout and reuses connections.
 */

import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Each check request attempt's deadline. The three sources together answer
 * in under 2 s on the Deck's Wi-Fi. With two retries and their 0.5 s and
 * 1 s backoff, a request that never gets an answer costs
 * 12 + 0.5 + 12 + 1 + 12 = 37.5 s (91.5 s with the client's 30 s default).
 * A check waits that long for a source once (silentSources.ts).
 */
export const CHECK_REQUEST_TIMEOUT_MS = 12_000;

const scope = new AsyncLocalStorage<number>();

/** Run `work` with every request made inside it sent as a check request, at most `timeoutMs` per attempt. */
export function asCheckRequests<T>(timeoutMs: number, work: () => Promise<T>): Promise<T> {
  return scope.run(timeoutMs, work);
}

/** NetworkClient's side: the attempt timeout of the check this request runs in, or undefined outside one. */
export function checkRequestTimeoutMs(): number | undefined {
  return scope.getStore();
}
