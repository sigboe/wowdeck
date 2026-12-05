/**
 * Blizzard's Battle.net installer, fetched for Install WoW (ADR 0020): only
 * over HTTPS and only from downloader.battle.net, checked on every hop of a
 * redirect. Nothing else WoWDeck downloads is ever run.
 */

import { open, rename, rm } from "node:fs/promises";
import { EngineError } from "../../bridge/jsonl";

/** DEVICE (spike #366, kaptan): redirects once, to `/download/installer/win/<version>/Battle.net-Setup.exe`. */
export const BATTLE_NET_SETUP_URL =
  "https://downloader.battle.net/download/getInstallerForGame?os=win&gameProgram=BATTLENET_APP&version=Live";

const HOST = "downloader.battle.net";
const MAX_HOPS = 5;
/** The installer was 4.7 MB in December 2026; anything far bigger isn't it. */
const MAX_BYTES = 64 * 1024 * 1024;
const TIMEOUT_MS = 5 * 60_000;

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export interface FetchInstallerOptions {
  fetch?: Fetch;
  /** Tests only: the first URL; it must pass the same check. */
  url?: string;
}

function allowed(url: URL): boolean {
  return url.protocol === "https:" && url.hostname.toLowerCase() === HOST && url.port === "" && !url.username && !url.password;
}

function refused(): EngineError {
  return new EngineError("installer_refused", "The Battle.net installer may come only from https://downloader.battle.net");
}

function failed(why: string): EngineError {
  return new EngineError("installer_failed", `Couldn't download the Battle.net installer: ${why}`);
}

/** The first hop's response with a body, after checking every hop's URL. */
async function reach(fetch: Fetch, start: string, signal: AbortSignal): Promise<Response> {
  let current = new URL(start);
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    if (!allowed(current)) throw refused();
    let res: Response;
    try {
      res = await fetch(current.toString(), {
        redirect: "manual",
        signal,
        headers: { "User-Agent": "wowdeck (Install WoW)" },
      });
    } catch {
      throw failed("no connection");
    }
    const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (!location) {
      if (!res.ok) throw failed(`HTTP ${res.status}`);
      return res;
    }
    void res.body?.cancel().catch(() => {});
    current = new URL(location, current);
  }
  throw failed("too many redirects");
}

/**
 * Save Battle.net-Setup.exe at `destination`. The file appears only once
 * the whole installer arrived and starts like a Windows program; any
 * failure leaves nothing behind. Throws an EngineError: "installer_refused"
 * (a URL off downloader.battle.net or not HTTPS) or "installer_failed".
 */
export async function fetchBattleNetSetup(destination: string, options: FetchInstallerOptions = {}): Promise<void> {
  const fetch = options.fetch ?? ((url, init) => globalThis.fetch(url, init));
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  const res = await reach(fetch, options.url ?? BATTLE_NET_SETUP_URL, signal);
  const part = `${destination}.part`;
  const file = await open(part, "w");
  try {
    let received = 0;
    const reader = res.body?.getReader();
    for (;;) {
      const chunk = await reader?.read().catch(() => {
        throw failed("the connection dropped");
      });
      if (!chunk || chunk.done) break;
      received += chunk.value.length;
      if (received > MAX_BYTES) {
        void reader?.cancel().catch(() => {});
        throw failed("the file is too large");
      }
      for (let written = 0; written < chunk.value.length; ) {
        written += (await file.write(chunk.value, written, chunk.value.length - written)).bytesWritten;
      }
    }
    await file.close();
    const head = await Bun.file(part).slice(0, 2).text();
    if (head !== "MZ") throw failed("it isn't a Windows program");
    await rename(part, destination);
  } catch (err) {
    await file.close().catch(() => {});
    await rm(part, { force: true });
    throw err;
  }
}
