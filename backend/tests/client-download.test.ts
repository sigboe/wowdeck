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
  downloadProgressing,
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
    const checking = run(
      { type: "accepted" },
      { type: "progress", progress: working(0.5, 2_000_000_000) },
      { type: "progress", progress: done },
    );
    const finished = nextDownload(checking, { type: "checked", playable: true });

    expect([starting, preparing, downloading, checking, finished].map((d) => [d.phase, downloadRunning(d)])).toEqual([
      ["starting", true],
      ["preparing", true],
      ["downloading", true],
      ["checking", true],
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

  test.each([["starting"], ["preparing"], ["downloading"], ["checking"], ["repairing"]] as const)(
    "a failure from %s stops: the error and the progress so far stay, and it still runs until cleaned up",
    (phase) => {
      const events = {
        starting: [],
        preparing: [{ type: "accepted" }],
        downloading: [{ type: "accepted" }, { type: "progress", progress: working(0.25, 1) }],
        checking: [{ type: "accepted" }, { type: "progress", progress: done }],
        repairing: [{ type: "accepted" }, { type: "progress", progress: done }, { type: "checked", playable: false }],
      }[phase] as Parameters<typeof nextDownload>[1][];
      const before = run(...events);

      const stopping = nextDownload(before, { type: "failed", error: failure });

      expect(before.phase).toBe(phase);
      expect(stopping).toMatchObject({ phase: "stopping", percent: before.percent, bytesPerSecond: 0, secondsLeft: null, error: { code: "agent_gone" } });
      expect(downloadRunning(stopping)).toBe(true);
      expect(downloadProgressing(stopping)).toBe(false);
    },
  );

  test("once the Agent is stopped and the partial client removed, a failed download ends in the handoff to Battle.net's shortcut", () => {
    const handoff = run({ type: "accepted" }, { type: "progress", progress: working(0.25, 1) }, { type: "failed", error: failure }, { type: "cleaned" });

    expect(handoff).toMatchObject({ phase: "handoff", appId: 1, percent: 25, error: { code: "agent_gone" } });
    expect(downloadRunning(handoff)).toBe(false);
  });

  test("an ended download takes no event, and progress needs the Agent to have taken the call", () => {
    const finished = run({ type: "accepted" }, { type: "progress", progress: done }, { type: "checked", playable: true });
    const stopping = run({ type: "failed", error: failure });
    const handoff = run({ type: "failed", error: failure }, { type: "cleaned" });

    expect(() => nextDownload(finished, { type: "progress", progress: done })).toThrow(IllegalTransition);
    expect(() => nextDownload(stopping, { type: "progress", progress: done })).toThrow(IllegalTransition);
    expect(() => nextDownload(stopping, { type: "failed", error: failure })).toThrow(IllegalTransition);
    expect(() => nextDownload(handoff, { type: "accepted" })).toThrow(IllegalTransition);
    expect(() => nextDownload(handoff, { type: "cleaned" })).toThrow(IllegalTransition);
    expect(() => nextDownload(finished, { type: "failed", error: failure })).toThrow(IllegalTransition);
    expect(() => nextDownload(finished, { type: "cleaned" })).toThrow(IllegalTransition);
    expect(() => run({ type: "progress", progress: working(0.1, 1) })).toThrow(IllegalTransition);
    expect(() => run({ type: "accepted" }, { type: "accepted" })).toThrow(IllegalTransition);
    expect(() => nextDownload(finished, { type: "checked", playable: true })).toThrow(IllegalTransition);
    expect(() => run({ type: "accepted" }, { type: "checked", playable: true })).toThrow(IllegalTransition);
    expect(() => run({ type: "accepted" }, { type: "progress", progress: done }, { type: "progress", progress: done })).toThrow(IllegalTransition);
  });

  describe("the playable check, once the Agent reports the download done", () => {
    const checking = () => run({ type: "accepted" }, { type: "progress", progress: working(0.5, 2_000_000_000) }, { type: "progress", progress: done });

    test("a done download is checked, not yet finished, even when the Agent's progress already said playable", () => {
      const state = checking();

      expect(state).toMatchObject({ phase: "checking", percent: 100, bytes: { done: 4_401_709_011, total: 4_401_709_011 }, bytesPerSecond: 0, secondsLeft: null, error: null });
      expect(downloadProgressing(state)).toBe(false);
    });

    test("a playable client is finished: the client is ready", () => {
      expect(nextDownload(checking(), { type: "checked", playable: true })).toMatchObject({ phase: "finished", playable: true, percent: 100, error: null });
    });

    test("an unplayable client is repaired, stays repairing while it reads unplayable, and is finished once playable", () => {
      const repairing = nextDownload(checking(), { type: "checked", playable: false });
      const still = nextDownload(repairing, { type: "checked", playable: false });
      const finished = nextDownload(still, { type: "checked", playable: true });

      expect(repairing).toMatchObject({ phase: "repairing", playable: false, percent: 100 });
      expect(downloadRunning(repairing)).toBe(true);
      expect(downloadProgressing(repairing)).toBe(false);
      expect(still).toEqual(repairing);
      expect(finished).toMatchObject({ phase: "finished", playable: true });
    });

    test("a client that stays unplayable ends in the handoff", () => {
      const repairing = nextDownload(checking(), { type: "checked", playable: false });
      const stopping = nextDownload(repairing, { type: "failed", error: new EngineError("not_playable", "still unplayable") });

      expect(stopping).toMatchObject({ phase: "stopping", error: { code: "not_playable" } });
      expect(nextDownload(stopping, { type: "cleaned" })).toMatchObject({ phase: "handoff", playable: false, error: { code: "not_playable" } });
    });
  });

  test("no download is not running", () => {
    expect(downloadRunning(null)).toBe(false);
  });
});
