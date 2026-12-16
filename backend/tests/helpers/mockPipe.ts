/**
 * An in-process stand-in for the ForeverWowCraft pipe, answered behind the
 * fake network client (NetworkClient.send) at a host ending in `.invalid`,
 * which never resolves. It answers as the pipe's documented behaviour does
 * (fwchelper/pipe.py's docstring): register gives a token; a scan is 201
 * taken, 200 had it already (same mark), 409 not needed within `fresh`
 * seconds of the house's newest, 400 not a document, 401 for a token it
 * doesn't know. Sightings (fwc-vendors/1) are kept one document per sender,
 * 400 when they hold no vendors, trainers or recipes. The lists (fwc-lists/1)
 * are what `setLists` set, 404 when none was set. A test can queue answers (429 with Retry-After, 400, the pipe
 * down) ahead of the rules. Every request is recorded, its body unpacked.
 */
import { gunzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { NetworkError, type NetworkResponse } from "../../src/wow/net/network";

/** The mock pipe's address: `.invalid` never resolves, so nothing here reaches a real host. */
export const PIPE = "https://pipe.fwc.invalid";

export interface PipeRequest {
  method: string;
  path: string;
  headers: Record<string, string>;
  /** The body as sent: gunzipped when it was gzipped. */
  text: string;
  /** The body parsed as JSON. */
  json: any;
}

/** An answer queued ahead of the rules: a status (with Retry-After), or the pipe out of reach. */
export type Queued = { status: number; retryAfter?: number; body?: unknown } | { down: true };

const enc = (s: string) => new TextEncoder().encode(s);

/** Python's json.dumps(sort_keys=True, separators=(",", ":"), ensure_ascii=False), for the mock's own marks. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const keys = Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical((value as any)[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function mockPipe() {
  const requests: PipeRequest[] = [];
  /** Answers to give next, per path, before the rules. */
  const queued = new Map<string, Queued[]>();
  const tokens = new Set<string>();
  const marks = new Set<string>();
  /** "<realm>|<faction>" -> the newest scan the pipe holds. */
  const houses = new Map<string, number>();
  let fresh = 600;
  let registered = 0;
  /** What GET /v1/lists serves: a document, or null for 404. */
  let lists: unknown = null;
  /** Each sender's sightings mark, by token. */
  const sightings = new Map<string, string>();

  const answer = (status: number, body: unknown, headers: Record<string, string> = {}): NetworkResponse => {
    const bytes = enc(JSON.stringify(body));
    const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
    return {
      status,
      ok: status < 400,
      bytes,
      header: (name) => lower[name.toLowerCase()] ?? null,
      json: () => JSON.parse(JSON.stringify(body)),
    };
  };

  async function send(method: string, url: string, options: { body?: string | Uint8Array; headers?: Record<string, string> } = {}): Promise<NetworkResponse> {
    const path = url.slice(PIPE.length);
    const headers = options.headers ?? {};
    const raw = typeof options.body === "string" ? enc(options.body) : (options.body ?? new Uint8Array());
    const text = new TextDecoder().decode(headers["Content-Encoding"] === "gzip" ? gunzipSync(raw) : raw);
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    requests.push({ method, path, headers, text, json });

    const next = queued.get(path)?.shift();
    if (next && "down" in next) throw new NetworkError(`request to ${url} failed: connection refused`, undefined, url);
    if (next) return answer(next.status, next.body ?? { error: "queued" }, next.retryAfter ? { "Retry-After": String(next.retryAfter) } : {});

    if (method === "POST" && path === "/v1/register") {
      registered++;
      const token = `token-${registered}-${createHash("sha256").update(String(registered)).digest("hex").slice(0, 16)}`;
      tokens.add(token);
      return answer(201, { name: `mock-${registered}`, token, trust: "public" });
    }
    const bearer = headers.Authorization?.replace(/^Bearer /, "");
    if (!bearer) return answer(401, { error: "a token is needed" });
    if (!tokens.has(bearer)) return answer(401, { error: "unknown token" });
    if (method === "POST" && path === "/v1/scans") {
      if (!json || json.format !== "fwc-scan/1" || typeof json.realm !== "string" || !json.realm.trim() || !Object.keys(json.items ?? {}).length) {
        return answer(400, { error: "not a fwc-scan/1 document" });
      }
      const mark = createHash("sha256").update(canonical({ realm: json.realm, faction: json.faction ?? "", items: json.items })).digest("hex");
      if (marks.has(mark)) return answer(200, { id: 1, new: false, trust: "public" });
      const house = `${json.realm}|${json.faction ?? ""}`;
      const newest = houses.get(house);
      if (newest !== undefined && json.scanned_at - newest < fresh) {
        return answer(409, { fresh: true, error: "not needed", newest, wanted_from: newest + fresh });
      }
      marks.add(mark);
      houses.set(house, Math.max(newest ?? 0, json.scanned_at));
      return answer(201, { id: marks.size, new: true, trust: "public" });
    }
    if (method === "POST" && path === "/v1/vendors") {
      if (!json || json.format !== "fwc-vendors/1") return answer(400, { error: "not a fwc-vendors/1 document" });
      const empty = (x: unknown) => !x || typeof x !== "object" || !Object.keys(x).length;
      if (empty(json.vendors) && empty(json.trainers) && empty(json.recipes)) return answer(400, { error: "no vendors" });
      const mark = createHash("sha256").update(canonical([json.vendors, json.trainers ?? {}, json.recipes ?? {}, json.colours ?? null])).digest("hex");
      const fresh = sightings.get(bearer) !== mark;
      sightings.set(bearer, mark);
      return answer(200, { vendors: Object.keys(json.vendors ?? {}).length, new: fresh });
    }
    if (method === "GET" && path === "/v1/lists") {
      return lists === null ? answer(404, { error: "no lists" }) : answer(200, lists);
    }
    return answer(404, { error: "no such path" });
  }

  return {
    send,
    requests,
    /** Requests to a path. */
    to: (path: string) => requests.filter((r) => r.path === path),
    /** Queue answers for a path, given before the rules. */
    queue: (path: string, ...answers: Queued[]) => queued.set(path, [...(queued.get(path) ?? []), ...answers]),
    /** A house someone else scanned at `newest` (unix seconds). */
    seed: (house: string, newest: number) => houses.set(house, newest),
    setFresh: (seconds: number) => {
      fresh = seconds;
    },
    /** The lists GET /v1/lists serves; null: none set (404). */
    setLists: (doc: unknown) => {
      lists = doc;
    },
    /** Forget every token, as a pipe reset would. */
    forgetTokens: () => tokens.clear(),
  };
}

export type MockPipe = ReturnType<typeof mockPipe>;
