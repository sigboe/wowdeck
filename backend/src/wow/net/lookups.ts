/**
 * Lookups (#397): the update check's requests to the sources, asking for
 * each addon's latest release. A check can start seconds after a wake that
 * changed the Deck's address (USB Ethernet gone, another access point, a
 * new lease). A request written to a connection opened before that change
 * never gets an answer, and the client keeps reusing such connections, so
 * one source's call waited out two 30 s timeouts (DEVICE 2026-12-02).
 *
 * Inside a lookup, NetworkClient opens a fresh connection for every attempt
 * and closes it after, and cuts each attempt off at the lookup deadline,
 * whatever the source asked for. Everything else (downloads, installs,
 * descriptions) keeps its own timeout and reuses connections.
 */

import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Each lookup attempt's deadline. The three sources together answer in
 * under 2 s on the Deck's Wi-Fi. With two retries and their 0.5 s and 1 s
 * backoff, a source that never answers costs 12 + 0.5 + 12 + 1 + 12 = 37.5 s
 * (91.5 s with the client's 30 s default).
 */
export const LOOKUP_TIMEOUT_MS = 12_000;

const lookup = new AsyncLocalStorage<number>();

/** Run `work` as a lookup: every request made inside it gets a fresh connection and at most `timeoutMs` per attempt. */
export function asLookup<T>(work: () => Promise<T>, timeoutMs = LOOKUP_TIMEOUT_MS): Promise<T> {
  return lookup.run(timeoutMs, work);
}

/** NetworkClient's side: the deadline of the lookup this request runs in, or undefined outside one. */
export function lookupDeadline(): number | undefined {
  return lookup.getStore();
}
