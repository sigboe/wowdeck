/** Fetch-based network client for providers (replaces WowUp's NetworkInterface + DownloadService). */

import { open, rename, rm } from "../fs/disk";
import { ProviderError } from "../errors";
import { reportAttempt, type AttemptOutcome } from "./attempts";
import { checkRequestTimeoutMs } from "./checkRequests";
import { sourceCostAWait, sourceIsSilent, sourceSilenceMs, sourceWentSilent } from "./silentSources";
import type { Clock } from "../utils/clock";

/** The real timers; a running request keeps the process alive (systemClock's don't). */
const requestClock: Clock = {
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface RequestOptions {
  headers?: Record<string, string>;
  query?: Record<string, string>;
  /** Applies to the whole request, body included (unless `streamBody`). */
  timeoutMs?: number;
  /**
   * Gives an attempt up when its answer hasn't begun after this long, and a
   * `downloadToFile` when its body then stops arriving for as long. However
   * slowly, a body that keeps arriving is not silence.
   */
  silenceMs?: number;
  /**
   * Hand back the response with its body still streaming (downloads, which
   * may legitimately take longer than the timeout). Default false: the body
   * is read inside the timeout, so a connection that stalls mid-body cannot
   * hang forever. The engine serves one RPC at a time, so one such hang
   * blocked every later request (Details descriptions and changelogs stopped
   * loading until a plugin reload; owner report, 2026-10-16).
   */
  streamBody?: boolean;
  /**
   * Hostnames (exact match, or a dot-suffix match like "forgecdn.net"
   * covering "edge.forgecdn.net") that `headers` may
   * be sent to — including across a redirect. When set, `headers` is
   * sent on the first request as normal, but if the response redirects
   * to a host outside this list, `headers` is dropped for that hop and
   * every hop after it (even if a later redirect lands back on a
   * trusted host — once broken, this request never resends the
   * credential). Plain `fetch`'s `redirect: "follow"` only strips the
   * handful of headers the Fetch spec itself treats as sensitive
   * (`Authorization`, `Cookie`, ...) on a cross-origin redirect — a
   * provider's own custom header (e.g. CurseForge's `X-Api-Key`) is not
   * among those, so it would otherwise be forwarded to wherever a
   * redirect points, including a host this project has no reason to
   * trust with that credential. Omit this option (existing behavior,
   * unchanged) for requests that carry no credential worth protecting.
   */
  trustedHostsForHeaders?: string[];
  /**
   * The largest body accepted, in bytes. A bigger Content-Length fails
   * before the body is read; without one, reading stops and the request is
   * aborted at the first chunk past the cap. Either way the request fails
   * with ResponseTooLargeError, which is not retried. Not with `streamBody`.
   */
  maxBytes?: number;
  /**
   * Aborts the request, body included. An aborted request fails with a
   * NetworkError at once and is never retried.
   */
  signal?: AbortSignal;
  /**
   * How often a transient failure (network error, 5xx, 429) is retried
   * (default 2). Requests that change state, or that the caller retries
   * itself, set 0.
   */
  retries?: number;
  /** "error" fails a request that is redirected instead of following it (default "follow"). */
  redirect?: "follow" | "error";
}

/** A finished request whose status the caller inspects itself (see NetworkClient.send). */
export interface NetworkResponse {
  status: number;
  ok: boolean;
  bytes: Uint8Array;
  /** A response header by its lower-case name, or null. */
  header(name: string): string | null;
  json<T>(): T;
}

export interface DownloadOptions extends RequestOptions {
  /**
   * Called after every chunk with the bytes received so far and the
   * response's Content-Length (null when it sent none).
   */
  onProgress?: (received: number, total: number | null) => void;
}

/** Exact or dot-suffix hostname match (`forgecdn.net` matches `edge.forgecdn.net` too). */
export function isHostTrusted(hostname: string, trustedHosts: string[]): boolean {
  const target = hostname.toLowerCase();
  return trustedHosts.some((host) => {
    const h = host.toLowerCase();
    return target === h || target.endsWith(`.${h}`);
  });
}

export class NetworkError extends Error {
  constructor(
    message: string,
    public status?: number,
    public url?: string,
    /** Response headers, lower-cased keys (GitHub rate-limit detection needs x-ratelimit-*). */
    public headers?: Record<string, string>,
  ) {
    super(message);
    this.name = "NetworkError";
  }
}

/** A body past RequestOptions.maxBytes: the same answer on every retry, so none is made. */
export class ResponseTooLargeError extends NetworkError {
  constructor(maxBytes: number, url: string) {
    super(`response from ${redactUrl(url)} is larger than ${maxBytes} bytes`, undefined, url);
    this.name = "ResponseTooLargeError";
  }
}

/**
 * No answer within RequestOptions.timeoutMs, headers or body, or silence
 * past `silenceMs`. `afterMs` null: not sent, since its source had stopped
 * answering (silentSources.ts).
 */
export class RequestTimeoutError extends NetworkError {
  constructor(afterMs: number | null, url: string) {
    const how = afterMs === null ? "its source timed out before" : `timed out after ${afterMs} ms`;
    super(`request to ${redactUrl(url)} failed: ${how}`, undefined, url);
    this.name = "RequestTimeoutError";
  }
}

/** How a failed attempt ended, for the trace (attempts.ts). */
function failedOutcome(err: unknown): AttemptOutcome {
  if (err instanceof RequestTimeoutError) {
    return { kind: "timeout" };
  }
  if (err instanceof NetworkError && err.status !== undefined) {
    return { kind: "http", status: err.status };
  }
  // The code only (ENOTFOUND, ConnectionRefused): a message may carry the URL.
  const code = (err as { cause?: { code?: unknown } } | null)?.cause?.code;
  return typeof code === "string" && /^[A-Za-z_]+$/.test(code) ? { kind: "network", code } : { kind: "network" };
}

function buildUrl(url: string, query?: Record<string, string>): string {
  if (!query || Object.keys(query).length === 0) {
    return url;
  }
  const u = new URL(url);
  for (const [k, v] of Object.entries(query)) {
    u.searchParams.set(k, v);
  }
  return u.toString();
}

/** Redact potential tokens/keys from URLs before logging (AGENTS.md rule 12). */
export function redactUrl(url: string): string {
  try {
    const u = new URL(url);
    u.search = u.search ? "?…" : "";
    if (u.pathname.split("/").some((p) => p.length > 24)) {
      return `${u.origin}${u.pathname.split("/").slice(0, -1).join("/")}/[redacted]`;
    }
    return u.toString();
  } catch {
    return "[invalid-url]";
  }
}

export class NetworkClient {
  /** `clock` runs the timeouts and the wait before a retry; tests pass their own. */
  constructor(private clock: Clock = requestClock) {}

  async postJson<T>(url: string, options: RequestOptions & { body?: unknown } = {}): Promise<T> {
    const res = await this.requestWithRetry("POST", url, {
      ...options,
      headers: { "Content-Type": "application/json", ...options.headers },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
    const text = await res.text();
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new NetworkError(`invalid JSON response from ${redactUrl(url)}`);
    }
  }

  async getJson<T>(url: string, options: RequestOptions = {}): Promise<T> {
    const res = await this.requestWithRetry("GET", url, options);
    const text = await res.text();
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new NetworkError(`invalid JSON response from ${redactUrl(url)}`);
    }
  }

  /**
   * HEAD a URL and report whether it's actually reachable, without ever
   * downloading the body — for a lightweight capability probe, not for
   * fetching real content. Three-way result mirrors the project's own
   * rule for ambiguous evidence (see classifyCurseForgeError): "failed"
   * only for a definitive, non-transient HTTP failure (a 4xx other than
   * 429); a network error, timeout, 429 or 5xx is "inconclusive" rather
   * than "failed", since those don't prove the URL itself is broken.
   */
  async headOk(url: string, options: RequestOptions = {}): Promise<"ok" | "failed" | "inconclusive"> {
    try {
      await this.requestWithRetry("HEAD", url, options);
      return "ok";
    } catch (err) {
      if (err instanceof NetworkError && err.status !== undefined && err.status !== 429 && err.status < 500) {
        return "failed";
      }
      return "inconclusive";
    }
  }

  /**
   * A request whose HTTP status the caller handles: a 4xx/5xx answer is
   * returned with its body, not thrown. Timeout, size cap, redirect trust
   * and log redaction apply as for every other request. `body` is sent as is
   * (set Content-Type in `headers`).
   */
  async send(
    method: string,
    url: string,
    options: RequestOptions & { body?: string | Uint8Array } = {},
  ): Promise<NetworkResponse> {
    const res = await this.requestWithRetry(method, url, { ...options, returnErrors: true });
    const bytes = new Uint8Array(await res.arrayBuffer());
    return {
      status: res.status,
      ok: res.ok,
      bytes,
      header: (name: string) => res.headers.get(name),
      json: <T>() => {
        try {
          return JSON.parse(new TextDecoder().decode(bytes)) as T;
        } catch {
          throw new NetworkError(`invalid JSON response from ${redactUrl(url)}`);
        }
      },
    };
  }

  async getText(url: string, options: RequestOptions = {}): Promise<string> {
    const res = await this.requestWithRetry("GET", url, options);
    return res.text();
  }

  /** The body as bytes (a binary file), with getText's retries, timeout and `maxBytes`. */
  async getBytes(url: string, options: RequestOptions = {}): Promise<Uint8Array> {
    const res = await this.requestWithRetry("GET", url, options);
    return new Uint8Array(await res.arrayBuffer());
  }

  /**
   * Stream a download to a file, reporting progress after every chunk.
   * Returns the byte count written. The body goes to disk as it arrives
   * (a `.part` file beside the destination), so a large download is never
   * held in memory. The destination appears only once the whole body
   * arrived; an abort (`signal`) fails it at once.
   */
  async downloadToFile(
    url: string,
    destinationPath: string,
    options: DownloadOptions = {},
  ): Promise<number> {
    const { onProgress, ...request } = options;
    const res = await this.requestWithRetry("GET", url, { ...request, streamBody: true });
    const length = Number.parseInt(res.headers.get("content-length") ?? "", 10);
    const total = Number.isSafeInteger(length) && length >= 0 ? length : null;
    let received = 0;
    const partPath = `${destinationPath}.part`;
    const part = await open(partPath, "w");
    try {
      const reader = res.body?.getReader();
      try {
        for (;;) {
          if (options.signal?.aborted) {
            throw new NetworkError(`download of ${redactUrl(url)} aborted`, undefined, url);
          }
          const chunk = await this.#withinSilence(
            reader?.read().catch((err: unknown) => {
              throw new NetworkError(`download of ${redactUrl(url)} failed: ${String(err)}`, undefined, url);
            }),
            options.silenceMs,
            url,
          );
          if (!chunk || chunk.done) break;
          if (chunk.value) {
            for (let written = 0; written < chunk.value.length; ) {
              written += (await part.write(chunk.value, written, chunk.value.length - written)).bytesWritten;
            }
            received += chunk.value.length;
            onProgress?.(received, total);
          }
        }
      } catch (err) {
        void reader?.cancel().catch(() => {});
        throw err;
      }
      await part.close();
      await rename(partPath, destinationPath);
    } catch (err) {
      await part.close().catch(() => {});
      await rm(partPath, { force: true }).catch(() => {});
      throw err;
    }
    return received;
  }

  /** A download's next chunk, or RequestTimeoutError once nothing came for `silenceMs`. */
  async #withinSilence<T>(chunk: Promise<T> | undefined, silenceMs: number | undefined, url: string): Promise<T | undefined> {
    if (!chunk || silenceMs === undefined) {
      return chunk;
    }
    let timer: unknown;
    const silence = new Promise<never>((_, reject) => {
      timer = this.clock.setTimeout(() => {
        sourceWentSilent();
        reject(new RequestTimeoutError(silenceMs, url));
      }, silenceMs);
    });
    try {
      return await Promise.race([chunk, silence]);
    } finally {
      this.clock.clearTimeout(timer);
    }
  }

  /**
   * Fetch with bounded retries: transient network errors, 5xx and 429 are
   * retried twice with linear backoff (deck Wi-Fi can be flaky). 4xx other
   * than 429 fails immediately.
   */
  private async requestWithRetry(
    method: string,
    url: string,
    options: RequestOptions & { body?: string | Uint8Array; returnErrors?: boolean } = {},
  ): Promise<Response> {
    const retries = options.retries ?? 2;
    const target = buildUrl(url, options.query);
    let lastError: unknown;
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (options.signal?.aborted) {
        throw new NetworkError(`${method} ${redactUrl(url)} aborted`, undefined, url);
      }
      const started = performance.now();
      const report = (outcome: AttemptOutcome, willRetry: boolean) =>
        reportAttempt({ attempt: attempt + 1, of: retries + 1, durationMs: performance.now() - started, outcome, willRetry });
      if (sourceIsSilent()) {
        // Not asked again in this check or install (silentSources.ts).
        reportAttempt({ attempt: attempt + 1, of: attempt + 1, durationMs: 0, outcome: { kind: "timeout" }, willRetry: false, notSent: true });
        throw new RequestTimeoutError(null, url);
      }
      try {
        const res = await this.fetchWithTimeout(target, options, method, options.body);
        const retryable = res.status >= 500 || res.status === 429;
        if (!retryable || attempt === retries) {
          report(res.ok ? { kind: "ok" } : { kind: "http", status: res.status }, false);
          if (!res.ok && !options.returnErrors) {
            throw new NetworkError(
              `${method} ${redactUrl(url)} failed: HTTP ${res.status}`,
              res.status,
              url,
              Object.fromEntries(res.headers.entries()),
            );
          }
          return res;
        }
        report({ kind: "http", status: res.status }, true);
        lastError = new NetworkError(`${method} ${redactUrl(url)} transient HTTP ${res.status}`, res.status, url);
      } catch (err) {
        if (
          err instanceof ResponseTooLargeError ||
          (err instanceof NetworkError && err.status !== undefined && err.status < 500 && err.status !== 429)
        ) {
          throw err;
        }
        if (err instanceof NetworkError && err.status !== undefined) {
          // The final retryable answer, already reported above.
          throw err;
        }
        const timedOut = err instanceof RequestTimeoutError;
        const willRetry = attempt < retries && !options.signal?.aborted && !(timedOut && sourceCostAWait());
        report(failedOutcome(err), willRetry);
        if (!willRetry && timedOut) {
          sourceWentSilent();
          throw err;
        }
        lastError = err;
      }
      if (options.signal?.aborted) {
        throw new NetworkError(`${method} ${redactUrl(url)} aborted`, undefined, url);
      }
      if (attempt === retries) {
        break;
      }
      await new Promise<void>((r) => this.clock.setTimeout(r, 500 * (attempt + 1)));
    }
    throw lastError instanceof Error ? lastError : new NetworkError(`request to ${redactUrl(url)} failed`);
  }

  private async fetchWithTimeout(
    url: string,
    options: RequestOptions & { body?: string | Uint8Array },
    method = "GET",
    body?: string | Uint8Array,
  ): Promise<Response> {
    const controller = new AbortController();
    // A check request (checkRequests.ts) gets the check's timeout at most
    // and never reuses a connection.
    const checkTimeoutMs = checkRequestTimeoutMs();
    const timeoutMs = Math.min(options.timeoutMs ?? 30_000, checkTimeoutMs ?? Infinity);
    // Bun reads `keepalive` as connection reuse (default true): false opens
    // a connection for this request alone and closes it after the answer.
    const reuse = checkTimeoutMs === undefined;
    let timedOutAfter: number | undefined;
    const giveUpAfter = (ms: number) =>
      this.clock.setTimeout(() => {
        timedOutAfter ??= ms;
        controller.abort();
      }, ms);
    const timeout = giveUpAfter(timeoutMs);
    const silenceMs = options.silenceMs ?? sourceSilenceMs();
    const silence = silenceMs !== undefined && silenceMs < timeoutMs ? giveUpAfter(silenceMs) : undefined;
    // The caller's abort reaches the body too; the timeout stops at the headers.
    const signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;
    try {
      const res = options.trustedHostsForHeaders
        ? await this.fetchFollowingTrustedRedirects(url, options, method, body, signal, reuse)
        : await fetch(url, {
            method,
            body,
            signal,
            keepalive: reuse,
            headers: { "User-Agent": "wowdeck/0.1 (addon manager)", ...options.headers },
            redirect: options.redirect ?? "follow",
          });
      // The answer has begun.
      this.clock.clearTimeout(silence);
      if (options.streamBody) {
        return res;
      }
      // Read the body while the timeout still runs (see `streamBody`).
      const noBody = method === "HEAD" || [101, 204, 205, 304].includes(res.status);
      const buffer = noBody
        ? null
        : options.maxBytes === undefined
          ? await res.arrayBuffer()
          : await readCapped(res, options.maxBytes, url, controller);
      return new Response(buffer, { status: res.status, statusText: res.statusText, headers: res.headers });
    } catch (err) {
      if (err instanceof ResponseTooLargeError) throw err;
      if (timedOutAfter !== undefined) throw new RequestTimeoutError(timedOutAfter, url);
      const wrapped = new NetworkError(`request to ${redactUrl(url)} failed: ${String(err)}`, undefined, url);
      wrapped.cause = err;
      throw wrapped;
    } finally {
      this.clock.clearTimeout(timeout);
      this.clock.clearTimeout(silence);
    }
  }

  /**
   * Follows redirects by hand (`redirect: "manual"` per hop) instead of
   * trusting `fetch`'s own `redirect: "follow"`, specifically so a
   * credential-bearing header never survives a redirect to a host
   * outside `options.trustedHostsForHeaders` — see that option's own
   * doc comment on why `fetch`'s built-in cross-origin header stripping
   * doesn't cover this (it only strips a fixed, spec-defined header
   * set, never a provider's own custom header).
   */
  private async fetchFollowingTrustedRedirects(
    initialUrl: string,
    options: RequestOptions & { body?: string | Uint8Array },
    method: string,
    body: string | Uint8Array | undefined,
    signal: AbortSignal,
    reuse: boolean,
  ): Promise<Response> {
    const trustedHosts = options.trustedHostsForHeaders!;
    let currentUrl = initialUrl;
    let currentHeaders: Record<string, string> = {
      "User-Agent": "wowdeck/0.1 (addon manager)",
      ...options.headers,
    };
    const MAX_REDIRECTS = 8;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const res = await fetch(currentUrl, { method, body, signal, headers: currentHeaders, redirect: "manual", keepalive: reuse });
      const isRedirect = res.status >= 300 && res.status < 400;
      const location = isRedirect ? res.headers.get("location") : null;
      if (!isRedirect || !location) {
        return res;
      }
      const nextUrl = new URL(location, currentUrl).toString();
      if (!isHostTrusted(new URL(nextUrl).hostname, trustedHosts)) {
        // Leaving the trusted set — drop the credential for this hop and
        // every hop after it, even if a later redirect happens to land
        // back on a trusted host.
        currentHeaders = { "User-Agent": "wowdeck/0.1 (addon manager)" };
      }
      currentUrl = nextUrl;
    }
    throw new NetworkError(`too many redirects for ${redactUrl(initialUrl)}`, undefined, initialUrl);
  }
}

/**
 * The body, read chunk by chunk and given up at the first chunk past
 * `maxBytes` (the request is aborted, so the rest is never downloaded).
 */
async function readCapped(
  res: Response,
  maxBytes: number,
  url: string,
  controller: AbortController,
): Promise<Uint8Array> {
  const tooLarge = () => {
    controller.abort();
    return new ResponseTooLargeError(maxBytes, url);
  };
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw tooLarge();
  }
  const reader = res.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > maxBytes) {
      void reader.cancel().catch(() => {});
      throw tooLarge();
    }
    chunks.push(value);
  }
  return new Uint8Array(await new Blob(chunks).arrayBuffer());
}

/** Minimal helper providers use to wrap network failures. */
export function wrapProviderError(provider: string, err: unknown): ProviderError {
  if (err instanceof ProviderError) {
    return err;
  }
  const message = err instanceof Error ? err.message : String(err);
  return new ProviderError(provider, message, err instanceof NetworkError ? "network_error" : "provider_error");
}
