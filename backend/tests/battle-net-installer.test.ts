/**
 * Fetching Blizzard's installer (ADR 0020): only over HTTPS, only from
 * downloader.battle.net, on every hop of a redirect. Requests are answered
 * from a recorded fixture (spike #366); no test reaches the network.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { BATTLE_NET_SETUP_URL, fetchBattleNetSetup, type Fetch } from "../src/wow/install/BattleNetInstaller";

const ROOT = "/tmp/opencode/wowdeck-tests/battle-net-installer";
const DEST = join(ROOT, "Battle.net-Setup.exe");

interface Recorded {
  url: string;
  status: number;
  location?: string;
  contentType?: string;
  bodyBase64?: string;
}

const fixture = (await Bun.file(join(import.meta.dir, "fixtures/install/battle-net-setup.json")).json()) as {
  interactions: Recorded[];
};

/** Answers from recordings; any URL without one is a test failure, never a network request. */
function replay(interactions: Recorded[] = fixture.interactions) {
  const requested: string[] = [];
  const fetch: Fetch = async (url, init) => {
    requested.push(url);
    expect(init.redirect).toBe("manual");
    const hit = interactions.find((i) => i.url === url);
    if (!hit) throw new Error(`no recording for ${url}`);
    const headers: Record<string, string> = {};
    if (hit.location) headers.location = hit.location;
    if (hit.contentType) headers["content-type"] = hit.contentType;
    const body = hit.bodyBase64 ? Buffer.from(hit.bodyBase64, "base64") : null;
    return new Response(body, { status: hit.status, headers });
  };
  return { fetch, requested };
}

beforeEach(() => {
  rmSync(ROOT, { recursive: true, force: true });
  mkdirSync(ROOT, { recursive: true });
});

afterEach(() => {
  rmSync(ROOT, { recursive: true, force: true });
});

describe("fetching Battle.net's installer", () => {
  test("follows Blizzard's redirect on downloader.battle.net and saves the installer", async () => {
    const { fetch, requested } = replay();

    await fetchBattleNetSetup(DEST, { fetch });

    expect(requested).toEqual([
      BATTLE_NET_SETUP_URL,
      "https://downloader.battle.net/download/installer/win/1.0.69/Battle.net-Setup.exe",
    ]);
    expect(readFileSync(DEST).subarray(0, 2).toString("latin1")).toBe("MZ");
  });

  test.each([
    ["plain HTTP", "http://downloader.battle.net/download/getInstallerForGame"],
    ["another host", "https://downloader.battle.net.example.com/Battle.net-Setup.exe"],
    ["a subdomain", "https://evil.downloader.battle.net/Battle.net-Setup.exe"],
    ["Blizzard's other hosts", "https://us.patch.battle.net/Battle.net-Setup.exe"],
  ])("refuses %s without a request", async (_name, url) => {
    const { fetch, requested } = replay();

    const error = await fetchBattleNetSetup(DEST, { fetch, url }).catch((err: { code?: string }) => err.code);

    expect(error).toBe("installer_refused");
    expect(requested).toEqual([]);
    expect(existsSync(DEST)).toBe(false);
  });

  test.each([
    ["plain HTTP", "http://downloader.battle.net/download/installer/win/1.0.69/Battle.net-Setup.exe"],
    ["another host", "https://cdn.example.com/Battle.net-Setup.exe"],
  ])("refuses a redirect to %s and saves nothing", async (_name, location) => {
    const { fetch, requested } = replay([{ url: BATTLE_NET_SETUP_URL, status: 302, location }]);

    const error = await fetchBattleNetSetup(DEST, { fetch }).catch((err: { code?: string }) => err.code);

    expect(error).toBe("installer_refused");
    expect(requested).toEqual([BATTLE_NET_SETUP_URL]);
    expect(readdirSync(ROOT)).toEqual([]);
  });

  test.each([
    ["an error status", [{ url: BATTLE_NET_SETUP_URL, status: 503 }]],
    ["a body that isn't a Windows program", [{ url: BATTLE_NET_SETUP_URL, status: 200, bodyBase64: "PGh0bWw+" }]],
    ["endless redirects", [{ url: BATTLE_NET_SETUP_URL, status: 302, location: BATTLE_NET_SETUP_URL }]],
  ])("fails on %s and leaves no file", async (_name, interactions) => {
    const { fetch } = replay(interactions as Recorded[]);

    const error = await fetchBattleNetSetup(DEST, { fetch }).catch((err: { code?: string }) => err.code);

    expect(error).toBe("installer_failed");
    expect(readdirSync(ROOT)).toEqual([]);
  });

  test("a lost connection fails the fetch", async () => {
    const fetch: Fetch = async () => {
      throw new TypeError("network down");
    };

    const error = await fetchBattleNetSetup(DEST, { fetch }).catch((err: { code?: string }) => err.code);

    expect(error).toBe("installer_failed");
  });
});
