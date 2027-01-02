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
 *
 * Two kinds of request say less about the source, and count apart:
 * - a **part** of it that the source can do without (askPart), such as
 *   CurseForge's file lists: only that part isn't asked again;
 * - its **archives** (askForArchive), each perhaps from another server. One
 *   that stalls says nothing about the next, so it takes two in a row.
 *
 * Either way the source has cost the work a full wait, so a later request
 * to it that times out isn't tried again. That bounds an install where one
 * after the other goes silent: of these waits only the first is a full one.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { SourceSilentError } from "../errors";
import { CHECK_REQUEST_TIMEOUT_MS } from "./checkRequests";
import { RequestTimeoutError } from "./network";

/** What the surrounding piece of work knows of its sources. */
interface Known {
  /** Requests in a row that timed out, by Question.key. */
  timeouts: Map<string, number>;
  /** The sources that cost it a full wait, with any request. */
  waited: Set<string>;
}
const known = new AsyncLocalStorage<Known>();

interface Question {
  source: string;
  /** What counts together: the source, one part of it, or its archives. */
  key: string;
  /** How many timeouts in a row make it silent. */
  limit: number;
  /** A part's source: when that is silent, so is the part. */
  partOf?: Question;
  silenceMs?: number;
}
const question = new AsyncLocalStorage<Question>();

/**
 * How long a source may take to begin each answer an install or update asks
 * it for, as in an update check: 37.5 s in all for one that never answers,
 * not 91.5 s. An answer that began has the request's own timeout.
 */
export const INSTALL_SILENCE_MS = CHECK_REQUEST_TIMEOUT_MS;

/**
 * Run `work`, remembering which sources stop answering in it. It starts
 * knowing nothing, also when other work set it off: a card's return noticed
 * during a check starts a check of its own.
 */
export function rememberSilentSources<T>(work: () => Promise<T>): Promise<T> {
  return known.run({ timeouts: new Map(), waited: new Set() }, work);
}

/** Run `ask`, whose requests all go to `source`. */
export function askSource<T>(source: string, ask: () => Promise<T>): Promise<T> {
  return question.run({ source, key: source, limit: 1 }, ask);
}

/** Run `ask`, whose requests go to a part of the source now asked that it can do without. */
export function askPart<T>(part: string, ask: () => Promise<T>): Promise<T> {
  const asked = question.getStore();
  return asked ? question.run({ ...asked, key: `${asked.key} ${part}`, partOf: asked }, ask) : ask();
}

/** Ask `source` about an addon for an install or update. One that never answers fails as SourceSilentError. */
export function askForInstall<T>(source: string, ask: () => Promise<T>): Promise<T> {
  return orSilent(source, question.run({ source, key: source, limit: 1, silenceMs: INSTALL_SILENCE_MS }, ask));
}

/** Download an archive of `source`; one that stalls fails as SourceSilentError. */
export async function askForArchive<T>(source: string, download: () => Promise<T>): Promise<T> {
  const key = `${source} archives`;
  const archive = await orSilent(source, question.run({ source, key, limit: 2 }, download));
  known.getStore()?.timeouts.delete(key);
  return archive;
}

async function orSilent<T>(source: string, answer: Promise<T>): Promise<T> {
  try {
    return await answer;
  } catch (err) {
    throw err instanceof RequestTimeoutError ? new SourceSilentError(source) : err;
  }
}

/** NetworkClient's side: the silence allowed by the question this request belongs to, for requests that don't say so themselves. */
export function sourceSilenceMs(): number | undefined {
  return question.getStore()?.silenceMs;
}

/** NetworkClient's side: whether what this request asks already stopped answering. */
export function sourceIsSilent(): boolean {
  const timeouts = known.getStore()?.timeouts;
  for (let asked = question.getStore(); timeouts && asked; asked = asked.partOf) {
    if ((timeouts.get(asked.key) ?? 0) >= asked.limit) return true;
  }
  return false;
}

/** NetworkClient's side: whether the source already cost this work a full wait, so a timeout isn't tried again. */
export function sourceCostAWait(): boolean {
  const asked = question.getStore();
  return asked !== undefined && known.getStore()?.waited.has(asked.source) === true;
}

/** NetworkClient's side: a request's last attempt timed out. */
export function sourceWentSilent(): void {
  const asked = question.getStore();
  const work = known.getStore();
  if (!asked || !work) return;
  work.timeouts.set(asked.key, (work.timeouts.get(asked.key) ?? 0) + 1);
  work.waited.add(asked.source);
}
