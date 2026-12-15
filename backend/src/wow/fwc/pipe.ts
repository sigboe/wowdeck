/**
 * The pipe: where scans go up (project-owned, adapted from
 * ForeverWowCraft-Helper v1.8.12, fwchelper/pipe.py: Pipe.register, request,
 * ask, send_scan, MIT). See docs/foreverwowcraft-provenance.md.
 *
 *   POST /v1/register  {"helper"}               -> {"name", "token", "trust"}   no token
 *   POST /v1/scans     a fwc-scan/1, gzipped    -> 201 taken, 200 had it already,
 *                                                  409 {"fresh", "newest", "wanted_from"} not needed,
 *                                                  400 refused, 429 + Retry-After too soon
 *   POST /v1/vendors   a fwc-vendors/1, gzipped -> {"vendors", "new"}, 400 refused, 429 too soon
 *   GET  /v1/lists                              -> the fwc-lists/1 document, 404 when none was set
 *
 * One function, `#request`, sends anything to the pipe, and it is guarded:
 * nothing goes while the ForeverWowCraft source is off (no consent, or turned
 * off), nothing goes over plain http but to this machine, and a scan from a
 * test fixture never goes to the project's pipe. One function, `#register`,
 * registers; only an upload that needs a token reaches it. Reading the lists
 * takes the identity an upload got, and never registers. The token is kept
 * in plugin data with mode 0600 (as the TradeSkillMaster token, ADR 0011) and
 * never logged.
 *
 * Changes from upstream: the identity file is WoWDeck's, keyed by the pipe's
 * address as upstream's is; requests go through the engine's network client
 * with no retry and a 60 s limit; the documents and User-Agent name WoWDeck;
 * reading the lists never registers, and a 401 there forgets the token
 * instead, so the next upload registers anew.
 */
import { randomBytes } from "node:crypto";
import { dirname } from "node:path";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "../fs/disk";
import type { NetworkClient, NetworkResponse } from "../net/network";
import { gunzipSync } from "node:zlib";
import { pack, type ScanDoc } from "./scan";
import type { SightingsDoc } from "./sightings";

/** The project's pipe (upstream settings.PIPE_URL). */
export const DEFAULT_FWC_PIPE = "https://pipe.foreverwowcraft.com";
/** One request's time limit (settings.PIPE_TIMEOUT). */
export const PIPE_TIMEOUT_MS = 60_000;
/** The most of an answer read. */
const MAX_ANSWER_BYTES = 1024 * 1024;
/** The most an answer unpacks to (the lists: 3 499 rows ship with the scanner). */
const MAX_UNPACKED_BYTES = 8 * 1024 * 1024;
/** Seconds to wait after a refused registration that names no wait (upstream's). */
const REGISTER_WAIT = 3600;
/** Seconds to wait after a 429 that names no wait (upstream's). */
const TOO_SOON_WAIT = 60;

/** Why something wasn't sent: the pipe couldn't be reached, or it refused. */
export class PipeError extends Error {
  constructor(
    message: string,
    readonly kind: "unreachable" | "refused",
  ) {
    super(message);
    this.name = "PipeError";
  }
}

/** The pipe holds senders to a pace, and this came too soon. `wait` is in seconds. */
export class TooSoon extends PipeError {
  constructor(
    message: string,
    readonly wait: number,
  ) {
    super(message, "refused");
    this.name = "TooSoon";
  }
}

/** The house has a fresh enough scan: this one isn't wanted (409). */
export class NotNeeded extends PipeError {
  constructor(
    readonly newest: unknown,
    readonly wantedFrom: unknown,
  ) {
    super("not needed: the auction house has a fresh scan", "refused");
    this.name = "NotNeeded";
  }
}

/** The guard refused: the source is off, or the address isn't one to send to. */
export class NotSent extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NotSent";
  }
}

interface Identity {
  name: string;
  token: string;
  since: number;
}

export interface PipeDeps {
  network: Pick<NetworkClient, "send">;
  /** The pipe's address, without a trailing slash (engine configuration; tests point it at a mock). */
  base: string;
  userAgent: string;
  /** What the documents say sent them: "WoWDeck <version> (Steam Deck)". */
  helper: string;
  /** `<plugin data>/foreverwowcraft/identity.json`. */
  identityFile: string;
  /** The guard: whether anything may go to the pipe now (the source is usable). */
  may: () => boolean;
  /** Epoch milliseconds. */
  now: () => number;
}

const log = (fields: Record<string, unknown>) => console.error(JSON.stringify({ component: "foreverwowcraft-pipe", ...fields }));
const decoder = new TextDecoder();

/** The answer's JSON, gunzipped first when it is gzipped (upstream `unpack`); undefined when it isn't JSON. */
function parsed(res: NetworkResponse): unknown {
  try {
    const gzipped = res.bytes[0] === 0x1f && res.bytes[1] === 0x8b;
    const bytes = gzipped ? gunzipSync(res.bytes, { maxOutputLength: MAX_UNPACKED_BYTES }) : res.bytes;
    return JSON.parse(decoder.decode(bytes)) as unknown;
  } catch {
    return undefined;
  }
}

function answerOf(res: NetworkResponse): Record<string, unknown> {
  try {
    const value = parsed(res);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Retry-After in whole seconds, or 0 when it names none. */
function retryAfter(res: NetworkResponse): number {
  const value = Number(res.header("retry-after"));
  return Number.isFinite(value) && value > 0 ? Math.ceil(value) : 0;
}

/** Whether `base` is the project's own pipe (or another of its hosts). */
const isProjects = (base: string): boolean => {
  try {
    const host = new URL(base).hostname.toLowerCase();
    return host === "foreverwowcraft.com" || host.endsWith(".foreverwowcraft.com");
  } catch {
    return false;
  }
};

export class Pipe {
  constructor(private deps: PipeDeps) {}

  /** The address scans go to. */
  get base(): string {
    return this.deps.base;
  }

  /** Whether WoWDeck has an identity at this pipe. */
  hasIdentity(): boolean {
    return this.#identity() !== null;
  }

  /** Forget the identity: the next upload registers anew. */
  forget(): boolean {
    const all = this.#identities();
    if (!(this.deps.base in all)) return false;
    delete all[this.deps.base];
    if (Object.keys(all).length) this.#writeIdentities(all);
    else rmSync(this.deps.identityFile, { force: true });
    log({ identity: "forgotten" });
    return true;
  }

  /**
   * Send a scan (POST /v1/scans): the pipe's answer to a scan it took (201,
   * or 200 when it had it already). Throws NotNeeded on a 409, TooSoon on a
   * 429, PipeError when refused or unreachable, NotSent when the guard says no.
   * `fixture`: the saved file is a test's.
   */
  async sendScan(doc: ScanDoc, fixture: boolean): Promise<{ new?: unknown }> {
    if (fixture && isProjects(this.deps.base)) {
      throw new NotSent("a test fixture's scan never goes to the project's pipe");
    }
    let token = await this.#token();
    let res = await this.#request("POST", "/v1/scans", pack(doc), token);
    if (res.status === 401) {
      // The pipe doesn't know the token (any more): register again and retry once.
      this.#drop(token);
      token = await this.#token();
      res = await this.#request("POST", "/v1/scans", pack(doc), token);
    }
    const answer = answerOf(res);
    if (res.status === 429) throw new TooSoon(String(answer.error ?? "") || "sent too soon", retryAfter(res) || TOO_SOON_WAIT);
    if (res.status === 409 && answer.fresh) throw new NotNeeded(answer.newest, answer.wanted_from);
    if (res.status >= 400) throw new PipeError(`POST /v1/scans: ${res.status} ${String(answer.error ?? "").slice(0, 120)}`.trim(), "refused");
    return answer;
  }

  /**
   * Send the sightings (POST /v1/vendors): the pipe's answer. Throws TooSoon
   * on a 429, PipeError when refused or unreachable, NotSent when the guard
   * says no. `fixture`: the saved file is a test's.
   */
  async sendSightings(doc: SightingsDoc, fixture: boolean): Promise<{ new?: unknown }> {
    if (fixture && isProjects(this.deps.base)) {
      throw new NotSent("a test fixture's sightings never go to the project's pipe");
    }
    let token = await this.#token();
    let res = await this.#request("POST", "/v1/vendors", pack(doc), token);
    if (res.status === 401) {
      this.#drop(token);
      token = await this.#token();
      res = await this.#request("POST", "/v1/vendors", pack(doc), token);
    }
    const answer = answerOf(res);
    if (res.status === 429) throw new TooSoon(String(answer.error ?? "") || "sent too soon", retryAfter(res) || TOO_SOON_WAIT);
    if (res.status >= 400) throw new PipeError(`POST /v1/vendors: ${res.status} ${String(answer.error ?? "").slice(0, 120)}`.trim(), "refused");
    return answer;
  }

  /**
   * The lists to scan (GET /v1/lists): the document, or null when the pipe
   * has none set (404). A read: it takes the kept identity and never
   * registers. Throws NotSent without an identity (a 401 forgets it),
   * TooSoon on a 429, PipeError when refused or unreachable.
   */
  async lists(): Promise<unknown> {
    const token = this.#identity()?.token;
    if (!token) throw new NotSent("no identity yet: the lists are read with the one an upload got");
    const res = await this.#request("GET", "/v1/lists", null, token);
    if (res.status === 401) {
      this.#drop(token);
      throw new NotSent("the pipe no longer knows the identity");
    }
    if (res.status === 404) return null;
    if (res.status === 429) throw new TooSoon(String(answerOf(res).error ?? "") || "asked too soon", retryAfter(res) || TOO_SOON_WAIT);
    if (res.status >= 400) throw new PipeError(`GET /v1/lists: ${res.status}`, "refused");
    const doc = parsed(res);
    if (doc === undefined) throw new PipeError("GET /v1/lists: not JSON", "refused");
    return doc;
  }

  /** The token to upload with: the kept identity's, else one registered now. */
  async #token(): Promise<string> {
    return this.#identity()?.token ?? (await this.#register());
  }

  /**
   * The one place WoWDeck registers at the pipe (POST /v1/register). Reached
   * only from an upload that needs a token. A 429 is TooSoon for its
   * Retry-After (an hour when it names none): the caller waits it out and
   * never asks again in a loop.
   */
  async #register(): Promise<string> {
    const res = await this.#request("POST", "/v1/register", new TextEncoder().encode(JSON.stringify({ helper: this.deps.helper })), null);
    if (res.status === 429) {
      throw new TooSoon("the pipe is not registering anyone right now", retryAfter(res) || REGISTER_WAIT);
    }
    const answer = answerOf(res);
    if (res.status >= 400 || typeof answer.token !== "string" || !answer.token || typeof answer.name !== "string") {
      throw new PipeError(`could not register: ${res.status}`, "refused");
    }
    const all = this.#identities();
    all[this.deps.base] = { name: answer.name, token: answer.token, since: Math.floor(this.deps.now() / 1000) };
    this.#writeIdentities(all);
    log({ identity: "registered" });
    return answer.token;
  }

  /**
   * The one place anything is sent to the pipe, guarded: the source must be
   * usable, and the address https (or plain http to this machine). `token`
   * null: a request that takes none (register). `body` null: a read.
   */
  async #request(
    method: "POST" | "GET",
    path: "/v1/register" | "/v1/scans" | "/v1/vendors" | "/v1/lists",
    body: Uint8Array | null,
    token: string | null,
  ): Promise<NetworkResponse> {
    if (!this.deps.may()) throw new NotSent("ForeverWowCraft is off");
    const url = `${this.deps.base}${path}`;
    if (!/^(?:https:\/\/|http:\/\/127\.0\.0\.1[:/]|http:\/\/localhost[:/])/.test(url)) {
      throw new NotSent("the pipe's address is not https");
    }
    const headers: Record<string, string> = { "User-Agent": this.deps.userAgent };
    if (body) headers["Content-Type"] = "application/json";
    if (token) headers.Authorization = `Bearer ${token}`;
    if (token && body) headers["Content-Encoding"] = "gzip";
    try {
      const res = await this.deps.network.send(method, url, {
        ...(body ? { body } : {}),
        headers,
        timeoutMs: PIPE_TIMEOUT_MS,
        maxBytes: MAX_ANSWER_BYTES,
        retries: 0,
      });
      log({ request: path, status: res.status });
      return res;
    } catch (err) {
      log({ request: path, reached: false });
      throw new PipeError(`the pipe could not be reached (${err instanceof Error ? err.name : "error"})`, "unreachable");
    }
  }

  #identities(): Record<string, Identity> {
    try {
      const all = JSON.parse(readFileSync(this.deps.identityFile, "utf8")) as unknown;
      return typeof all === "object" && all !== null && !Array.isArray(all) ? (all as Record<string, Identity>) : {};
    } catch {
      return {};
    }
  }

  #identity(): Identity | null {
    const mine = this.#identities()[this.deps.base];
    return mine && typeof mine.token === "string" && mine.token ? mine : null;
  }

  /** Forget a token the pipe no longer knows (unless another took its place meanwhile). */
  #drop(token: string): void {
    if (this.#identity()?.token === token) this.forget();
  }

  /** The identity file, written whole with mode 0600 (ADR 0011's pattern). */
  #writeIdentities(all: Record<string, Identity>): void {
    const path = this.deps.identityFile;
    mkdirSync(dirname(path), { recursive: true });
    const temp = `${path}.${randomBytes(8).toString("hex")}`;
    try {
      writeFileSync(temp, JSON.stringify(all, null, 1), { mode: 0o600, flag: "wx" });
      renameSync(temp, path);
    } finally {
      rmSync(temp, { force: true });
    }
  }
}
