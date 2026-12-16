/**
 * The ForeverWowCraft site's documents (project-owned, adapted from
 * ForeverWowCraft-Helper v1.8.12, fwchelper/plans.py: `get`, MIT): JSON of at
 * most a set size unpacked, read over https only, under WoWDeck's own name.
 * Every failure is a PlansError of kind "reach", as upstream has it: not
 * reachable, an HTTP error, too large, not JSON (NaN and Infinity included).
 *
 * Changes from upstream: requests go through the engine's network client
 * with no retry (upstream makes none either), and a document stored gzipped
 * is unpacked a slice at a time, so its size is bounded as it unpacks.
 */
import { Gunzip } from "fflate";
import type { NetworkClient } from "../net/network";
import { MAX_BYTES, PlansError } from "./plans";

/** One request's time limit (settings.PIPE_TIMEOUT). */
export const SITE_TIMEOUT_MS = 60_000;

class TooLarge extends Error {}

/** `data` unpacked, or TooLarge past `limit` bytes. */
function gunzipUpTo(data: Uint8Array, limit: number): Uint8Array {
  const chunks: Uint8Array[] = [];
  let total = 0;
  const gunzip = new Gunzip((chunk) => {
    total += chunk.length;
    if (total > limit) throw new TooLarge();
    chunks.push(chunk);
  });
  const slice = 4096;
  for (let at = 0; at < data.length; at += slice) {
    gunzip.push(data.subarray(at, at + slice), at + slice >= data.length);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

export class Site {
  constructor(
    private network: Pick<NetworkClient, "getBytes">,
    /** The site's base URL, without a trailing slash. */
    readonly base: string,
    private userAgent: string,
  ) {}

  /** A JSON document at `path` under the site, of at most `limit` bytes unpacked. */
  async get(path: string, limit = MAX_BYTES): Promise<unknown> {
    const url = `${this.base}/${path}`;
    if (!/^(?:https:\/\/|http:\/\/127\.0\.0\.1[:/]|http:\/\/localhost[:/])/.test(url)) {
      throw new PlansError(`${url}: only https is read`, "reach");
    }
    let data: Uint8Array;
    try {
      data = await this.network.getBytes(url, {
        headers: { "User-Agent": this.userAgent, Accept: "application/json" },
        timeoutMs: SITE_TIMEOUT_MS,
        maxBytes: limit,
        retries: 0,
      });
    } catch (err) {
      throw new PlansError(`${path} could not be read (${err instanceof Error ? err.message : String(err)})`, "reach");
    }
    try {
      if (data[0] === 0x1f && data[1] === 0x8b) data = gunzipUpTo(data, limit);
      if (data.length > limit) throw new TooLarge();
      return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data));
    } catch (err) {
      throw new PlansError(err instanceof TooLarge ? `${path} is too large` : `${path} is not JSON`, "reach");
    }
  }
}
