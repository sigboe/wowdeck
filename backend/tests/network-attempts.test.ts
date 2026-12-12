/**
 * NetworkClient reports every attempt of every request made inside a
 * traceRequests call: how long it took and how it ended (#398). Against a
 * local server, no network.
 */
import { describe, expect, test } from "bun:test";
import { NetworkClient } from "../src/wow/net/network";
import { traceRequests, type RequestAttempt } from "../src/wow/net/attempts";

async function withServer<T>(fetch: (req: Request) => Response | Promise<Response>, run: (base: string) => Promise<T>): Promise<T> {
  const server = Bun.serve({ port: 0, fetch });
  try {
    return await run(`http://localhost:${server.port}`);
  } finally {
    server.stop(true);
  }
}

/** The attempts, without their durations (which vary). */
function shapes(attempts: RequestAttempt[]) {
  return attempts.map(({ attempt, of, outcome, willRetry }) => ({ attempt, of, outcome, willRetry }));
}

describe("request attempts (#398)", () => {
  test("a clean request is one ok attempt", async () => {
    const attempts: RequestAttempt[] = [];
    await withServer(
      () => Response.json({ ok: 1 }),
      (base) => traceRequests((a) => attempts.push(a), () => new NetworkClient().getJson(`${base}/`)),
    );
    expect(shapes(attempts)).toEqual([{ attempt: 1, of: 3, outcome: { kind: "ok" }, willRetry: false }]);
    expect(attempts[0]!.durationMs).toBeGreaterThanOrEqual(0);
  });

  test("a 429 that clears is reported attempt by attempt", async () => {
    let calls = 0;
    const attempts: RequestAttempt[] = [];
    await withServer(
      () => (++calls === 1 ? new Response("slow down", { status: 429 }) : Response.json({ ok: 1 })),
      (base) => traceRequests((a) => attempts.push(a), () => new NetworkClient().getJson(`${base}/`)),
    );
    expect(shapes(attempts)).toEqual([
      { attempt: 1, of: 3, outcome: { kind: "http", status: 429 }, willRetry: true },
      { attempt: 2, of: 3, outcome: { kind: "ok" }, willRetry: false },
    ]);
  });

  test("a request that never answers times out on every attempt", async () => {
    const attempts: RequestAttempt[] = [];
    await withServer(
      () => new Promise<Response>(() => {}),
      (base) =>
        traceRequests(
          (a) => attempts.push(a),
          async () => {
            await expect(new NetworkClient().getJson(`${base}/`, { timeoutMs: 50, retries: 1 })).rejects.toThrow();
          },
        ),
    );
    expect(shapes(attempts)).toEqual([
      { attempt: 1, of: 2, outcome: { kind: "timeout" }, willRetry: true },
      { attempt: 2, of: 2, outcome: { kind: "timeout" }, willRetry: false },
    ]);
  });

  test("a refused connection is a network error, and a 404 ends at once", async () => {
    const attempts: RequestAttempt[] = [];
    const port = await withServer(() => new Response(), async (base) => new URL(base).port);
    await traceRequests(
      (a) => attempts.push(a),
      async () => {
            await expect(new NetworkClient().getJson(`http://localhost:${port}/`, { retries: 0 })).rejects.toThrow();
          },
    );
    await withServer(
      () => new Response("gone", { status: 404 }),
      (base) =>
        traceRequests(
          (a) => attempts.push(a),
          async () => {
            await expect(new NetworkClient().getJson(`${base}/`)).rejects.toThrow();
          },
        ),
    );
    expect(shapes(attempts).map((a) => a.outcome.kind)).toEqual(["network", "http"]);
    expect(attempts[1]!.willRetry).toBe(false);
  });

  test("outside a trace nothing is reported", async () => {
    const attempts: RequestAttempt[] = [];
    await withServer(
      () => Response.json({ ok: 1 }),
      async (base) => {
        await traceRequests((a) => attempts.push(a), async () => {});
        await new NetworkClient().getJson(`${base}/`);
      },
    );
    expect(attempts).toEqual([]);
  });
});
