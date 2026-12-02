/**
 * The client download's state machine (ClientDownload): each transition is
 * one event, with no clock and no Agent. The engine tests replay whole
 * recorded downloads; these pin the transitions later tickets build on.
 */

import { describe, expect, test } from "bun:test";
import type { InstallDownload } from "../src/api/contracts";
import { EngineError } from "../src/bridge/jsonl";
import {
  type AgentProgress,
  downloadRunning,
  IllegalTransition,
  nextDownload,
  startDownload,
} from "../src/wow/install/ClientDownload";

const start = { appId: 1, versionUid: "wow_classic_era", folder: "/games/wow" };

const working = (progress: number, current: number, total = 4_401_709_011): AgentProgress => ({
  state: 1003,
  progress,
  playable: false,
  downloadComplete: false,
  downloadRate: 11_000_000,
  secondsLeft: 300,
  stage: { state: 500, current, total },
});
const done: AgentProgress = {
  state: 1004,
  progress: 1,
  playable: true,
  downloadComplete: true,
  downloadRate: 0,
  secondsLeft: 0,
  stage: { state: 1000, current: 0, total: 0 },
};
const failure = new EngineError("agent_gone", "The Agent stopped answering");

function run(...events: Parameters<typeof nextDownload>[1][]): InstallDownload {
  return events.reduce(nextDownload, startDownload(start));
}

describe("the client download's transitions", () => {
  test("starting → preparing → downloading → finished, running until the end", () => {
    const starting = startDownload(start);
    const preparing = run({ type: "accepted" });
    const downloading = run({ type: "accepted" }, { type: "progress", progress: working(0.5, 2_000_000_000) });
    const finished = run(
      { type: "accepted" },
      { type: "progress", progress: working(0.5, 2_000_000_000) },
      { type: "progress", progress: done },
    );

    expect([starting, preparing, downloading, finished].map((d) => [d.phase, downloadRunning(d)])).toEqual([
      ["starting", true],
      ["preparing", true],
      ["downloading", true],
      ["finished", false],
    ]);
    expect(downloading).toMatchObject({ percent: 50, bytes: { done: 2_000_000_000, total: 4_401_709_011 }, secondsLeft: 300 });
    // The Agent's done stage reads 0 of 0: the known total stays.
    expect(finished).toMatchObject({ percent: 100, bytes: { done: 4_401_709_011, total: 4_401_709_011 }, playable: true });
  });

  test("the Agent's file-list stage is preparing, with no size and no estimate", () => {
    const preparing = run({ type: "accepted" }, { type: "progress", progress: { ...working(0, 51_025_652, 189_408_369), stage: { state: 3, current: 51_025_652, total: 189_408_369 }, secondsLeft: 14_449 } });

    expect(preparing).toMatchObject({ phase: "preparing", bytes: null, secondsLeft: null });
  });

  test.each([["starting"], ["preparing"], ["downloading"]] as const)("fails from %s with the error, keeping the progress so far", (phase) => {
    const events = { starting: [], preparing: [{ type: "accepted" }], downloading: [{ type: "accepted" }, { type: "progress", progress: working(0.25, 1) }] }[phase] as Parameters<typeof nextDownload>[1][];
    const before = run(...events);

    const failed = nextDownload(before, { type: "failed", error: failure });

    expect(before.phase).toBe(phase);
    expect(failed).toMatchObject({ phase: "failed", percent: before.percent, error: { code: "agent_gone" } });
    expect(downloadRunning(failed)).toBe(false);
  });

  test("an ended download takes no event, and progress needs the Agent to have taken the call", () => {
    const finished = run({ type: "accepted" }, { type: "progress", progress: done });
    const failed = run({ type: "failed", error: failure });

    expect(() => nextDownload(finished, { type: "progress", progress: done })).toThrow(IllegalTransition);
    expect(() => nextDownload(failed, { type: "accepted" })).toThrow(IllegalTransition);
    expect(() => nextDownload(finished, { type: "failed", error: failure })).toThrow(IllegalTransition);
    expect(() => run({ type: "progress", progress: working(0.1, 1) })).toThrow(IllegalTransition);
    expect(() => run({ type: "accepted" }, { type: "accepted" })).toThrow(IllegalTransition);
  });

  test("no download is not running", () => {
    expect(downloadRunning(null)).toBe(false);
  });
});
