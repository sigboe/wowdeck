/**
 * Sources that stopped answering (#543). On a network that accepts
 * connections and never answers, every request waits out all its attempts.
 * An update check makes many, one after another, and ran for minutes, past
 * the plugin's limit on a request (main.py REQUEST_TIMEOUT).
 *
 * Within one piece of work (a check, a run of updates, an install), a
 * source whose request timed out on its last attempt isn't asked again:
 * NetworkClient fails its next requests at once, as timed out. The next
 * piece of work asks it afresh.
 */

import { AsyncLocalStorage } from "node:async_hooks";

/** The sources that stopped answering in the surrounding piece of work. */
const silent = new AsyncLocalStorage<Set<string>>();

interface Question {
  source: string;
  silenceMs?: number;
}
const question = new AsyncLocalStorage<Question>();

/** Run `work`, remembering which sources stop answering in it; inside another such work, the two share what they know. */
export function rememberSilentSources<T>(work: () => Promise<T>): Promise<T> {
  return silent.getStore() ? work() : silent.run(new Set(), work);
}

/**
 * Run `ask`, whose requests all go to `source`. `silenceMs`: how long each
 * attempt waits for the answer to begin (RequestOptions.silenceMs), for
 * requests that don't say so themselves.
 */
export function askSource<T>(source: string, ask: () => Promise<T>, silenceMs?: number): Promise<T> {
  return question.run({ source, silenceMs }, ask);
}

/** NetworkClient's side: the silence allowed by the askSource this request runs in. */
export function sourceSilenceMs(): number | undefined {
  return question.getStore()?.silenceMs;
}

/** NetworkClient's side: whether the source this request goes to already stopped answering. */
export function sourceIsSilent(): boolean {
  const asked = question.getStore();
  return asked !== undefined && silent.getStore()?.has(asked.source) === true;
}

/** NetworkClient's side: a request's last attempt timed out. */
export function sourceWentSilent(): void {
  const asked = question.getStore();
  if (asked) silent.getStore()?.add(asked.source);
}
