import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readSetupProgress, readSetupProgressText } from "../src/wow/install/SetupProgress";

/**
 * One of the Agent's answers to Blizzard's setup (`GET /install/battle.net`)
 * as its log holds it, trimmed: the fields and layout from kaptan's Agent
 * log of 2026-12-08, other fields left out.
 */
const answer = (
  progress: number,
  secondsLeft: number,
) => `[I 2026-12-08 20:51:11.0079] Response for GET /install/battle.net
{
  "download_complete": false,
  "download_rate": 1559756,
  "estimated_time_in_sec": ${secondsLeft},
  "paused": false,
  "playable": false,
  "playable_progress": 0.0,
  "progress": ${progress},
  "region": "eu",
}
`;

let compatData: string;
const logs = (build = "Agent.9886") => {
  const dir = join(compatData, "pfx/drive_c/ProgramData/Battle.net/Agent", build, "Logs");
  mkdirSync(dir, { recursive: true });
  return dir;
};

beforeEach(() => {
  compatData = mkdtempSync(join(tmpdir(), "wowdeck-setup-progress-"));
});
afterEach(() => rmSync(compatData, { recursive: true, force: true }));

describe("Battle.net's install progress from the Agent's log (SetupProgress)", () => {
  test("the last answer counts: its progress as a whole percent and the Agent's time left", () => {
    expect(readSetupProgressText(answer(0.2111, 210) + answer(0.3693, 31))).toEqual({
      percent: 36,
      secondsLeft: 31,
    });
  });

  test("no time left below 5 %, where the Agent's first guesses run to hours, nor once it is done", () => {
    expect(readSetupProgressText(answer(0.0022, 79098))).toEqual({ percent: 0, secondsLeft: null });
    expect(readSetupProgressText(answer(1.0, 0))).toEqual({ percent: 100, secondsLeft: null });
  });

  test("playable_progress is another field, and a log without an answer reads as none", () => {
    expect(readSetupProgressText('  "playable_progress": 0.5,\n')).toBeNull();
    expect(readSetupProgressText("[I 2026-12-08 20:50:50.0239] Agent starting\n")).toBeNull();
  });

  test("reads the newest Agent log of the prefix, across the Agent's builds", async () => {
    writeFileSync(join(logs("Agent.9885"), "Agent-20261208T203000.log"), answer(0.9, 5));
    writeFileSync(join(logs(), "Agent-20261208T205050.log"), answer(0.4961, 120));
    writeFileSync(join(logs(), "AgentErrors-20261208T205100.log"), answer(0.1, 900));

    expect(await readSetupProgress(compatData)).toEqual({ percent: 49, secondsLeft: 120 });
  });

  test("a prefix with no Agent log yet reads as none, and never throws", async () => {
    expect(await readSetupProgress(compatData)).toBeNull();
    expect(await readSetupProgress(join(compatData, "missing"))).toBeNull();
  });
});
