/**
 * The client download's state machine (ClientDownload): each transition is
 * one event, with no clock and no Agent. The engine tests replay whole
 * recorded downloads; these pin the transitions later tickets build on.
 */

import { describe, expect, test } from "bun:test";
import type { DownloadActions } from "../src/api/contracts";
import { EngineError } from "../src/bridge/jsonl";
import {
  type AgentProgress,
  type DownloadState,
  downloadProgressing,
  downloadRecoverable,
  downloadRunning,
  gameplayHolds,
  IllegalTransition,
  nextDownload,
  publishedDownload,
  readAgentProgress,
  readSavedDownload,
  restoreDownload,
  savedDownload,
  startDownload,
} from "../src/wow/install/ClientDownload";
import { SHARED_ROOT_ENTRIES } from "../src/wow/install/PartialClient";

/** Where a new download puts its client, in an empty WoW folder. */
const NEW = { existed: false, sharedExisted: [], folderLost: false };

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

function run(...events: Parameters<typeof nextDownload>[1][]): DownloadState {
  return events.reduce(nextDownload, startDownload(start));
}

describe("the client download's transitions", () => {
  test("starting → preparing → downloading → checking → registering → finished, running until the end", () => {
    const starting = startDownload(start);
    const preparing = run({ type: "accepted" });
    const downloading = run({ type: "accepted" }, { type: "progress", progress: working(0.5, 2_000_000_000) });
    const checking = run(
      { type: "accepted" },
      { type: "progress", progress: working(0.5, 2_000_000_000) },
      { type: "progress", progress: done },
    );
    const registering = nextDownload(checking, { type: "checked", playable: true });
    const finished = nextDownload(registering, { type: "registered", installationId: "ea10c2ff0f95" });

    expect([starting, preparing, downloading, checking, registering, finished].map((d) => [d.phase, downloadRunning(d)])).toEqual([
      ["starting", true],
      ["preparing", true],
      ["downloading", true],
      ["checking", true],
      ["registering", true],
      ["finished", false],
    ]);
    expect(starting.installationId).toBeNull();
    expect(registering.installationId).toBeNull();
    expect(finished.installationId).toBe("ea10c2ff0f95");
    expect(downloading).toMatchObject({ percent: 50, bytes: { done: 2_000_000_000, total: 4_401_709_011 }, secondsLeft: 300 });
    // The Agent's done stage reads 0 of 0: the known total stays.
    expect(finished).toMatchObject({ percent: 100, bytes: { done: 4_401_709_011, total: 4_401_709_011 }, playable: true });
  });

  test("the Agent's file-list stage is preparing, with no size and no estimate", () => {
    const preparing = run({ type: "accepted" }, { type: "progress", progress: { ...working(0, 51_025_652, 189_408_369), stage: { state: 3, current: 51_025_652, total: 189_408_369 }, secondsLeft: 14_449 } });

    expect(preparing).toMatchObject({ phase: "preparing", bytes: null, secondsLeft: null });
  });

  test("once downloading, a later stage that isn't the download keeps it downloading, with the bytes it had", () => {
    // E-28 on kaptan: a resumed Classic Era read `preparing` at 100 % for 2 s before it was done.
    const late = { ...working(1, 0, 0), stage: { state: 3, current: 0, total: 0 } };
    const downloading = run({ type: "accepted" }, { type: "progress", progress: working(0.99, 4_368_000_000) }, { type: "progress", progress: late });

    expect(downloading).toMatchObject({ phase: "downloading", percent: 100, bytes: { done: 4_368_000_000, total: 4_401_709_011 }, secondsLeft: null });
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
    const finished = run({ type: "accepted" }, { type: "progress", progress: done }, { type: "checked", playable: true }, { type: "registered", installationId: "a" });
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
    expect(() => nextDownload(finished, { type: "registered", installationId: "a" })).toThrow(IllegalTransition);
    expect(() => run({ type: "accepted" }, { type: "progress", progress: done }, { type: "registered", installationId: "a" })).toThrow(IllegalTransition);
  });

  describe("the playable check, once the Agent reports the download done", () => {
    const checking = () => run({ type: "accepted" }, { type: "progress", progress: working(0.5, 2_000_000_000) }, { type: "progress", progress: done });

    test("a done download is checked, not yet finished, even when the Agent's progress already said playable", () => {
      const state = checking();

      expect(state).toMatchObject({ phase: "checking", percent: 100, bytes: { done: 4_401_709_011, total: 4_401_709_011 }, bytesPerSecond: 0, secondsLeft: null, error: null });
      expect(downloadProgressing(state)).toBe(false);
    });

    test("a playable client is registered as an installation next, still running", () => {
      const registering = nextDownload(checking(), { type: "checked", playable: true });

      expect(registering).toMatchObject({ phase: "registering", playable: true, percent: 100, error: null, installationId: null });
      expect(downloadRunning(registering)).toBe(true);
      expect(downloadProgressing(registering)).toBe(false);
    });

    test("an unplayable client is repaired, stays repairing while it reads unplayable, and is finished once playable", () => {
      const repairing = nextDownload(checking(), { type: "checked", playable: false });
      const still = nextDownload(repairing, { type: "checked", playable: false });
      const registering = nextDownload(still, { type: "checked", playable: true });

      expect(repairing).toMatchObject({ phase: "repairing", playable: false, percent: 100 });
      expect(downloadRunning(repairing)).toBe(true);
      expect(downloadProgressing(repairing)).toBe(false);
      expect(still).toEqual(repairing);
      expect(registering).toMatchObject({ phase: "registering", playable: true });
    });

    test("a client that stays unplayable ends in the handoff", () => {
      const repairing = nextDownload(checking(), { type: "checked", playable: false });
      const stopping = nextDownload(repairing, { type: "failed", error: new EngineError("not_playable", "still unplayable") });

      expect(stopping).toMatchObject({ phase: "stopping", error: { code: "not_playable" } });
      expect(nextDownload(stopping, { type: "cleaned" })).toMatchObject({ phase: "handoff", playable: false, error: { code: "not_playable" } });
    });
  });

  describe("registration, once the client is playable", () => {
    const registering = () =>
      run({ type: "accepted" }, { type: "progress", progress: done }, { type: "checked", playable: true });

    test("a registered client is finished, naming its installation: the client is ready", () => {
      expect(nextDownload(registering(), { type: "registered", installationId: "ea10c2ff0f95" })).toMatchObject({
        phase: "finished",
        playable: true,
        percent: 100,
        error: null,
        installationId: "ea10c2ff0f95",
      });
    });

    test("a client Find WoW couldn't register is still finished, with no installation, never handed off", () => {
      expect(nextDownload(registering(), { type: "registered", installationId: null })).toMatchObject({
        phase: "finished",
        playable: true,
        error: null,
        installationId: null,
      });
      // The client is downloaded and playable: nothing about registering may remove it.
      expect(() => nextDownload(registering(), { type: "failed", error: failure })).toThrow(IllegalTransition);
    });
  });

  describe("pause and resume, by the player", () => {
    const downloading = () => run({ type: "accepted" }, { type: "progress", progress: working(0.25, 1_100_000_000) });
    const paused = () => nextDownload(downloading(), { type: "paused", by: "player" });
    /** Retail's first answers after POST /update (spike #366): the old progress, a 0-byte stage. */
    const unsized: AgentProgress = { ...working(0.0053, 0, 0), downloadRate: 0, secondsLeft: 0 };

    test("downloading → paused → resuming → downloading: paused keeps where it stopped, with no rate", () => {
      const stopped = paused();
      const resuming = nextDownload(stopped, { type: "resumed" });
      const again = nextDownload(resuming, { type: "progress", progress: working(0.3, 1_320_000_000) });

      expect(stopped).toMatchObject({ phase: "paused", percent: 25, bytes: { done: 1_100_000_000, total: 4_401_709_011 }, bytesPerSecond: 0, secondsLeft: null, error: null });
      expect(resuming).toMatchObject({ phase: "resuming", percent: 25, bytes: { done: 1_100_000_000, total: 4_401_709_011 } });
      expect(again).toMatchObject({ phase: "downloading", percent: 30, bytes: { done: 1_320_000_000, total: 4_401_709_011 } });
    });

    test("paused and resuming still run: no second download starts; only resuming reads the Agent's progress", () => {
      const stopped = paused();
      const resuming = nextDownload(stopped, { type: "resumed" });

      expect([downloadRunning(stopped), downloadProgressing(stopped)]).toEqual([true, false]);
      expect([downloadRunning(resuming), downloadProgressing(resuming)]).toEqual([true, true]);
    });

    test("while the resumed Agent hasn't sized its download yet, the place it stopped at stays", () => {
      const resuming = nextDownload(nextDownload(paused(), { type: "resumed" }), { type: "progress", progress: unsized });

      expect(resuming).toMatchObject({ phase: "resuming", percent: 25, bytes: { done: 1_100_000_000, total: 4_401_709_011 }, bytesPerSecond: 0 });
    });

    test("a resumed Agent that sizes only what is left (E-30): the place it stopped at stays, and the bytes count on from there", () => {
      // E-30 on kaptan: after a kill at 10.27 % (452,267,862 of 4,401,709,011), GET /update read 9,108,382 of 3,934,516,530, progress 0.0023.
      const lost = nextDownload(run({ type: "accepted" }, { type: "progress", progress: working(0.1027, 452_267_862) }), { type: "lost" });
      const left = (current: number, progress: number): AgentProgress => ({ ...working(progress, current, 3_934_516_530) });
      const again = nextDownload(lost, { type: "progress", progress: left(9_108_382, 0.0023) });
      const later = nextDownload(again, { type: "progress", progress: left(1_967_258_265, 0.5) });
      const finished = nextDownload(later, { type: "progress", progress: done });

      // 4,401,709,011 − 3,934,516,530 = 467,192,481 were on disk.
      expect(again).toMatchObject({ phase: "downloading", percent: 10.82, bytes: { done: 476_300_863, total: 4_401_709_011 } });
      expect(later).toMatchObject({ phase: "downloading", percent: 55.31, bytes: { done: 2_434_450_746, total: 4_401_709_011 } });
      expect(finished).toMatchObject({ phase: "checking", percent: 100, bytes: { done: 4_401_709_011, total: 4_401_709_011 } });
    });

    test("a resumed Agent's small stage that is already complete (#432) is not the rest of the download: the place it stopped at stays", () => {
      // kaptan, 2026-12-05: right after a resume the Agent can report a small update stage that is already complete.
      // Read as all that was left, it put the download at 100 % while the Agent was at 12.7 %. No answer was recorded; this is that sequence.
      const lost = nextDownload(run({ type: "accepted" }, { type: "progress", progress: working(0.1289, 567_441_800) }), { type: "lost" });
      const small: AgentProgress = { ...working(1, 23_068_672, 23_068_672), downloadRate: 0, secondsLeft: 0 };
      // Then the update sizes what is left (E-30): 3,834,267,211 of the 4,401,709,011.
      const left: AgentProgress = working(0.0026, 10_000_000, 3_834_267_211);

      const after = nextDownload(lost, { type: "progress", progress: small });
      const sized = nextDownload(after, { type: "progress", progress: left });
      const smallAgain = nextDownload(sized, { type: "progress", progress: small });

      expect(after).toMatchObject({ phase: "resuming", percent: 12.89, bytes: { done: 567_441_800, total: 4_401_709_011 }, bytesPerSecond: 0, secondsLeft: null });
      expect(sized).toMatchObject({ phase: "downloading", percent: 13.12, bytes: { done: 577_441_800, total: 4_401_709_011 } });
      // Read while downloading, it moves nothing either.
      expect(smallAgain).toMatchObject({ phase: "downloading", percent: 13.12, bytes: { done: 577_441_800, total: 4_401_709_011 }, bytesPerSecond: 0, secondsLeft: null });
    });

    test("on a slow card, a resumed Agent's small stage still under way (#449) is not the rest of the download either", () => {
      // kaptan, 2026-12-10, a USB stick standing in for an SD card: two minutes after a resume at 9.88 %, the download read 100 % at about 5 KB/s.
      // No answer was recorded; a stage of a few MB that is not yet complete is the read that gives it.
      const resumed = nextDownload(nextDownload(paused(), { type: "resumed" }), { type: "progress", progress: working(0.3, 1_320_000_000) });
      const small: AgentProgress = { ...working(0.97, 22_500_000, 23_068_672), downloadRate: 5_805 };

      expect(nextDownload(resumed, { type: "progress", progress: small })).toMatchObject({ phase: "downloading", percent: 30, bytes: { done: 1_320_000_000, total: 4_401_709_011 } });
    });

    test("a restored place up to a save behind the Agent: an update stage that sizes what is really left still moves it on", () => {
      // Saved at 90 % while the Agent got to 95 % (SAVE_EVERY_PERCENT); its update then sizes the last 5 %, 220,085,451 bytes.
      const restored = nextDownload(run({ type: "accepted" }, { type: "progress", progress: working(0.9, 3_961_538_110) }), { type: "lost" });
      const rest: AgentProgress = working(0.1, 22_008_545, 220_085_451);

      expect(nextDownload(restored, { type: "progress", progress: rest })).toMatchObject({ phase: "downloading", percent: 95.5, bytes: { total: 4_401_709_011 } });
    });

    test("a download restored behind its Agent (#545): a smaller rest that keeps its size while its bytes rise is taken, and the percent goes on to 100", () => {
      // kaptan, 2026-12-31: saved at 1.61 % (71 MB) before a reload, the old Agent got to about 380 MB; the new one sized the rest at 4021 MB, at about 30 MB/s.
      // The sizes are as measured; the answers themselves weren't recorded, so the steps are that rate at one read every 2 s.
      const restored = nextDownload(run({ type: "accepted" }, { type: "progress", progress: working(0.0161, 71_000_000) }), { type: "lost" });
      const rest = (current: number): AgentProgress => ({ ...working(current / 4_021_000_000, current, 4_021_000_000), downloadRate: 30_000_000 });
      const states: DownloadState[] = [restored];
      for (const progress of [unsized, rest(5_000_000), rest(65_000_000), rest(125_000_000), rest(2_000_000_000), rest(4_020_000_000), done]) {
        states.push(nextDownload(states.at(-1)!, { type: "progress", progress }));
      }

      expect(states.map((state) => state.phase)).toEqual([
        "resuming", "resuming", "resuming", "downloading", "downloading", "downloading", "downloading", "checking",
      ]);
      // 4,401,709,011 − 4,021,000,000 = 380,709,011 were on disk.
      expect(states.map((state) => state.percent)).toEqual([1.61, 1.61, 1.61, 10.13, 11.49, 54.09, 99.98, 100]);
      expect(states[3]).toMatchObject({ bytes: { done: 445_709_011, total: 4_401_709_011 }, bytesPerSecond: 30_000_000 });
      expect(publishedDownload(states[3]!).actions.pause.accepted).toBe(true);
    });

    test("while a restored download resumes, a small stage is still not the rest (#432, #449): one complete, one at 5 KB/s, or sizes that change", () => {
      const restored = nextDownload(run({ type: "accepted" }, { type: "progress", progress: working(0.0988, 434_888_850) }), { type: "lost" });
      const after = (...stages: [current: number, total: number][]) =>
        stages.reduce((state, [current, total]) => nextDownload(state, { type: "progress", progress: working(current / total, current, total) }), restored);
      const complete = after(...Array.from({ length: 60 }, (): [number, number] => [23_068_672, 23_068_672]));
      // Two minutes of reads, one every 2 s.
      const slow = after(...Array.from({ length: 60 }, (_, i): [number, number] => [22_500_000 + i * 2 * 5_805, 23_068_672]));
      const changing = after([5_000_000, 3_000_000_000], [65_000_000, 2_000_000_000], [125_000_000, 1_000_000_000]);

      for (const state of [complete, slow, changing]) {
        expect(state).toMatchObject({ phase: "resuming", percent: 9.88, bytes: { done: 434_888_850, total: 4_401_709_011 } });
      }
    });

    test.each([
      ["a stage after the download", { ...working(1, 0, 0), stage: { state: 3, current: 0, total: 0 } }],
      ["a download stage not yet sized", { ...working(1, 0, 0), downloadRate: 5_805 }],
    ] as const)("once the size is known, %s moves neither the percent nor the bytes (#449)", (_, answer) => {
      const resumed = nextDownload(nextDownload(paused(), { type: "resumed" }), { type: "progress", progress: working(0.1, 440_170_901) });

      expect(nextDownload(resumed, { type: "progress", progress: answer })).toMatchObject({ phase: "downloading", percent: 10, bytes: { done: 440_170_901, total: 4_401_709_011 } });
    });

    test("a resumed download the Agent reports done goes on to the playable check", () => {
      expect(nextDownload(nextDownload(paused(), { type: "resumed" }), { type: "progress", progress: done })).toMatchObject({ phase: "checking", percent: 100 });
    });

    test("a failure while resuming stops and hands off", () => {
      const resuming = nextDownload(paused(), { type: "resumed" });

      expect(nextDownload(resuming, { type: "failed", error: failure })).toMatchObject({ phase: "stopping", percent: 25, error: { code: "agent_gone" } });
    });

    test("paused takes no progress and no failure; only paused resumes", () => {
      const checking = run({ type: "accepted" }, { type: "progress", progress: done });

      expect(() => nextDownload(paused(), { type: "progress", progress: working(0.3, 1) })).toThrow(IllegalTransition);
      expect(() => nextDownload(paused(), { type: "failed", error: failure })).toThrow(IllegalTransition);
      expect(() => nextDownload(paused(), { type: "paused", by: "player" })).toThrow(IllegalTransition);
      expect(() => nextDownload(checking, { type: "paused", by: "player" })).toThrow(IllegalTransition);
      expect(() => nextDownload(downloading(), { type: "resumed" })).toThrow(IllegalTransition);
    });

    test("a resume whose Agent didn't start waits paused again, where it stopped", () => {
      const resuming = nextDownload(paused(), { type: "resumed" });

      expect(nextDownload(resuming, { type: "paused", by: "player" })).toEqual(paused());
    });
  });

  describe("cancel, by the player", () => {
    const downloading = () => run({ type: "accepted" }, { type: "progress", progress: working(0.25, 1_100_000_000) });
    const paused = () => nextDownload(downloading(), { type: "paused", by: "player" });
    const resuming = () => nextDownload(paused(), { type: "resumed" });

    test("downloading → stopping, with no error, then cancelled once the partial client is removed: not running, never the handoff", () => {
      const stopping = nextDownload(downloading(), { type: "cancelled" });
      const cancelled = nextDownload(stopping, { type: "cleaned" });

      expect(stopping).toMatchObject({ phase: "stopping", percent: 25, bytesPerSecond: 0, secondsLeft: null, error: null });
      expect(downloadRunning(stopping)).toBe(true);
      expect(cancelled).toMatchObject({ phase: "cancelled", appId: 1, percent: 25, error: null, installationId: null });
      expect(downloadRunning(cancelled)).toBe(false);
    });

    test("starting and everything past the download take no cancel", () => {
      const checking = run({ type: "accepted" }, { type: "progress", progress: done });
      const registering = nextDownload(checking, { type: "checked", playable: true });
      const finished = nextDownload(registering, { type: "registered", installationId: "a" });
      const stopping = run({ type: "failed", error: failure });
      const handoff = nextDownload(stopping, { type: "cleaned" });
      const cancelled = nextDownload(nextDownload(paused(), { type: "cancelled" }), { type: "cleaned" });

      for (const state of [startDownload(start), checking, registering, finished, stopping, handoff, cancelled]) {
        expect(() => nextDownload(state, { type: "cancelled" })).toThrow(IllegalTransition);
      }
    });

    test("a cancelled download takes no event: a new download starts a new state", () => {
      const cancelled = nextDownload(nextDownload(downloading(), { type: "cancelled" }), { type: "cleaned" });

      expect(() => nextDownload(cancelled, { type: "cleaned" })).toThrow(IllegalTransition);
      expect(() => nextDownload(cancelled, { type: "resumed" })).toThrow(IllegalTransition);
      expect(() => nextDownload(cancelled, { type: "failed", error: failure })).toThrow(IllegalTransition);
    });

    test("a cancel while it stops takes no failure, so nothing it reads then ends it in the handoff", () => {
      const stopping = nextDownload(resuming(), { type: "cancelled" });

      expect(() => nextDownload(stopping, { type: "failed", error: failure })).toThrow(IllegalTransition);
      expect(() => nextDownload(stopping, { type: "paused", by: "player" })).toThrow(IllegalTransition);
      expect(() => nextDownload(stopping, { type: "progress", progress: working(0.3, 1) })).toThrow(IllegalTransition);
    });
  });

  describe("recovery, when the Agent is lost under the download", () => {
    const downloading = () => run({ type: "accepted" }, { type: "progress", progress: working(0.25, 1_100_000_000) });
    const lost = (code: string) => new EngineError(code, code);

    test("downloading → resuming, keeping where it got to, with no rate; the resumed Agent's sized answer goes on downloading", () => {
      const resuming = nextDownload(downloading(), { type: "lost" });
      const again = nextDownload(resuming, { type: "progress", progress: working(0.3, 1_320_000_000) });

      expect(resuming).toMatchObject({ phase: "resuming", percent: 25, bytes: { done: 1_100_000_000, total: 4_401_709_011 }, bytesPerSecond: 0, secondsLeft: null, error: null });
      expect(again).toMatchObject({ phase: "downloading", percent: 30 });
    });

    test("preparing, a start whose connection is checked, and resuming are lost the same way; no other phase is", () => {
      const preparing = run({ type: "accepted" });
      const resuming = nextDownload(downloading(), { type: "lost" });
      const paused = nextDownload(downloading(), { type: "paused", by: "player" });
      const checking = run({ type: "accepted" }, { type: "progress", progress: done });
      const stopping = nextDownload(downloading(), { type: "cancelled" });

      expect(nextDownload(preparing, { type: "lost" }).phase).toBe("resuming");
      expect(nextDownload(nextDownload(preparing, { type: "unanswered" }), { type: "lost" }).phase).toBe("resuming");
      expect(nextDownload(resuming, { type: "lost" })).toEqual(resuming);
      for (const state of [startDownload(start), paused, checking, stopping]) {
        expect(() => nextDownload(state, { type: "lost" })).toThrow(IllegalTransition);
      }
    });

    test("a lost helper, a lost Agent and the Agent's lost operation are recovered while the Agent downloads; nothing else is", () => {
      for (const code of ["helper_exited", "agent_gone", "agent_unreachable", "agent_no_answer", "operation_lost"]) {
        expect([code, downloadRecoverable(downloading(), lost(code))]).toEqual([code, true]);
      }
      for (const code of ["agent_unexpected", "unauthorized", "not_playable", "prefix_busy"]) {
        expect([code, downloadRecoverable(downloading(), lost(code))]).toEqual([code, false]);
      }
    });

    test("a paused, stopping, cancelled or checked download is left alone", () => {
      const paused = nextDownload(downloading(), { type: "paused", by: "player" });
      const stopping = nextDownload(downloading(), { type: "cancelled" });
      const cancelled = nextDownload(stopping, { type: "cleaned" });
      const checking = run({ type: "accepted" }, { type: "progress", progress: done });

      for (const state of [startDownload(start), paused, stopping, cancelled, checking, null]) {
        expect(downloadRecoverable(state, lost("helper_exited"))).toBe(false);
      }
      expect(downloadRecoverable(run({ type: "accepted" }), lost("helper_exited"))).toBe(true);
      expect(downloadRecoverable(nextDownload(downloading(), { type: "lost" }), lost("operation_lost"))).toBe(true);
    });

    test("the Agent's 404 to a progress read is its lost operation (spike #366, after a kill); another status is unexpected", () => {
      expect(() => readAgentProgress({ status: 404, body: "{}" })).toThrow(expect.objectContaining({ code: "operation_lost" }));
      expect(() => readAgentProgress({ status: 500, body: "{}" })).toThrow(expect.objectContaining({ code: "agent_unexpected" }));
    });
  });

  test("no download is not running", () => {
    expect(downloadRunning(null)).toBe(false);
  });
});

describe("the saved download: what an engine restart reads back (#393)", () => {
  const downloading: DownloadState = {
    ...startDownload(start),
    phase: "downloading",
    percent: 42.5,
    bytes: { done: 1_870_000_000, total: 4_401_709_011 },
    bytesPerSecond: 11_000_000,
    secondsLeft: 230,
    playable: true,
  };

  test("keeps the client, folder, shortcut, phase and the progress shown, not the rate; an ended download saves nothing", () => {
    expect(savedDownload(downloading, NEW)).toEqual({
      appId: 1,
      versionUid: "wow_classic_era",
      folder: "/games/wow",
      existed: false,
      sharedExisted: [],
      phase: "downloading",
      percent: 42.5,
      bytes: { done: 1_870_000_000, total: 4_401_709_011 },
      playable: true,
      error: null,
      pausedBy: null,
      folderLost: false,
    });
    for (const phase of ["finished", "handoff", "cancelled"] as const) {
      expect(savedDownload({ ...downloading, phase }, NEW)).toBeNull();
    }
  });

  test("a download the Agent worked on comes back resuming, at the progress saved, with no rate", () => {
    for (const phase of ["starting", "preparing", "downloading", "resuming", "checking", "repairing"] as const) {
      expect(restoreDownload({ ...savedDownload(downloading, NEW)!, phase }, null)).toEqual({
        ...downloading,
        phase: "resuming",
        bytesPerSecond: 0,
        secondsLeft: null,
        installationId: null,
      });
    }
  });

  test("paused stays paused, registering and stopping carry on where they were", () => {
    const saved = savedDownload(downloading, NEW)!;
    expect(restoreDownload({ ...saved, phase: "paused" }, null)).toMatchObject({ phase: "paused", percent: 42.5, bytesPerSecond: 0 });
    expect(restoreDownload({ ...saved, phase: "registering" }, null)).toMatchObject({ phase: "registering" });
    const failing = { ...saved, phase: "stopping" as const, error: { code: "agent_unexpected", message: "x" } };
    expect(restoreDownload(failing, null)).toMatchObject({ phase: "stopping", error: { code: "agent_unexpected" } });
  });

  test("a download whose Battle.net is gone comes back stopping with that error; a cancel and a registration stay theirs", () => {
    const gone = new EngineError("battle_net_gone", "Battle.net is gone");
    const saved = savedDownload(downloading, NEW)!;
    for (const phase of ["preparing", "downloading", "paused", "resuming", "checking"] as const) {
      expect(restoreDownload({ ...saved, phase }, gone)).toMatchObject({
        phase: "stopping",
        bytesPerSecond: 0,
        error: { code: "battle_net_gone", message: "Battle.net is gone" },
      });
    }
    expect(restoreDownload({ ...saved, phase: "stopping" }, gone)).toMatchObject({ phase: "stopping", error: null });
    expect(restoreDownload({ ...saved, phase: "registering" }, gone)).toMatchObject({ phase: "registering", error: null });
  });

  test("a download whose WoW folder is missing (an SD card out) comes back paused for the folder; a pause, a cancel and a registration stay theirs", () => {
    const saved = savedDownload(downloading, NEW)!;
    for (const phase of ["starting", "preparing", "downloading", "resuming", "checking", "repairing"] as const) {
      expect(restoreDownload({ ...saved, phase }, null, true)).toMatchObject({
        phase: "paused",
        pausedBy: "wow_folder",
        percent: 42.5,
        bytesPerSecond: 0,
        error: { code: "wow_folder_unavailable", message: "Waiting for the WoW folder. Is the SD card inserted?" },
      });
    }
    const players = savedDownload(nextDownload(downloading, { type: "paused", by: "player" }), NEW)!;
    expect(restoreDownload(players, null, true)).toMatchObject({ phase: "paused", pausedBy: "player", error: null });
    expect(restoreDownload({ ...saved, phase: "stopping" }, null, true)).toMatchObject({ phase: "stopping", error: null });
    expect(restoreDownload({ ...saved, phase: "registering" }, null, true)).toMatchObject({ phase: "registering" });
    // A Battle.net that is gone still ends it in the handoff.
    expect(restoreDownload(saved, new EngineError("battle_net_gone", "gone"), true)).toMatchObject({ phase: "stopping", error: { code: "battle_net_gone" } });
  });

  test("the record keeps the filesystem the download went to; one 1.7.1 or older saved has none and still loads, a damaged one doesn't", () => {
    const saved = savedDownload(downloading, { ...NEW, filesystem: "1A2B-3C4D" })!;
    expect(saved.filesystem).toBe("1A2B-3C4D");
    expect(readSavedDownload(JSON.parse(JSON.stringify(saved)))).toEqual(saved);
    const { filesystem: _, ...older } = saved;
    expect(readSavedDownload(older)).toEqual(older);
    for (const filesystem of [null, 7, "", "/dev/sda1"]) expect(readSavedDownload({ ...saved, filesystem })).toBeNull();
  });

  test("an ended phase restores nothing", () => {
    for (const phase of ["finished", "handoff", "cancelled"] as const) {
      expect(restoreDownload({ ...savedDownload(downloading, NEW)!, phase }, null)).toBeNull();
    }
  });

  test("the record keeps which of Battle.net's shared root entries were there before; an older record without it counts them all as there", () => {
    const saved = savedDownload(downloading, { ...NEW, sharedExisted: ["Data", ".build.info"] })!;
    expect(saved.sharedExisted).toEqual(["Data", ".build.info"]);
    expect(readSavedDownload(JSON.parse(JSON.stringify(saved)))).toEqual(saved);

    const { sharedExisted: _, ...older } = saved;
    expect(readSavedDownload(older)!.sharedExisted).toEqual([...SHARED_ROOT_ENTRIES]);
  });

  test("the record keeps whether the WoW folder went away while the Agent wrote (E-33); an older record without it reads as false", () => {
    const saved = savedDownload(downloading, { ...NEW, folderLost: true })!;
    expect(saved.folderLost).toBe(true);
    expect(readSavedDownload(JSON.parse(JSON.stringify(saved)))).toEqual(saved);

    const { folderLost: _, ...older } = saved;
    expect(readSavedDownload(older)!.folderLost).toBe(false);
  });

  test("reading a stored record keeps only a well-formed one of an installable client", () => {
    const saved = savedDownload(downloading, { ...NEW, existed: true })!;
    expect(readSavedDownload(JSON.parse(JSON.stringify(saved)))).toEqual(saved);
    for (const broken of [
      null,
      "x",
      { ...saved, appId: -1 },
      { ...saved, versionUid: "wow_unknown" },
      { ...saved, folder: "relative/wow" },
      { ...saved, existed: "no" },
      { ...saved, phase: "exploded" },
      { ...saved, percent: "42" },
      { ...saved, bytes: { done: 1 } },
      { ...saved, playable: 1 },
      { ...saved, error: { code: 7 } },
      { ...saved, pausedBy: "steam" },
      { ...saved, folderLost: "yes" },
      { ...saved, sharedExisted: "Data" },
      { ...saved, sharedExisted: ["Interface"] },
    ]) {
      expect(readSavedDownload(broken)).toBeNull();
    }
  });
});

describe("Allow downloads during gameplay (#394): who paused", () => {
  const downloading = () => run({ type: "accepted" }, { type: "progress", progress: working(0.25, 1_100_000_000) });
  const pausedBy = (by: "player" | "gameplay") => nextDownload(downloading(), { type: "paused", by });

  test("a pause says who paused it; nothing else names a pauser, and a resume clears it", () => {
    expect(startDownload(start).pausedBy).toBeNull();
    expect(downloading().pausedBy).toBeNull();
    expect(pausedBy("player")).toMatchObject({ phase: "paused", pausedBy: "player", percent: 25, bytesPerSecond: 0 });
    expect(pausedBy("gameplay")).toMatchObject({ phase: "paused", pausedBy: "gameplay", percent: 25, bytesPerSecond: 0 });
    expect(nextDownload(pausedBy("gameplay"), { type: "resumed" })).toMatchObject({ phase: "resuming", pausedBy: null });
  });

  test("a cancelled pause no longer names who paused it", () => {
    expect(nextDownload(pausedBy("gameplay"), { type: "cancelled" })).toMatchObject({ phase: "stopping", pausedBy: null });
  });

  test("the player's pause during a gameplay pause turns it into the player's, at the same place", () => {
    const players = nextDownload(pausedBy("gameplay"), { type: "paused", by: "player" });

    expect(players).toEqual(pausedBy("player"));
  });

  test("a player's pause is never turned into a gameplay one, nor paused twice", () => {
    expect(() => nextDownload(pausedBy("player"), { type: "paused", by: "gameplay" })).toThrow(IllegalTransition);
    expect(() => nextDownload(pausedBy("player"), { type: "paused", by: "player" })).toThrow(IllegalTransition);
    expect(() => nextDownload(pausedBy("gameplay"), { type: "paused", by: "gameplay" })).toThrow(IllegalTransition);
  });

  test("a resume whose Agent didn't start waits paused again for whoever resumed it", () => {
    const resuming = nextDownload(pausedBy("gameplay"), { type: "resumed" });

    expect(nextDownload(resuming, { type: "paused", by: "gameplay" })).toEqual(pausedBy("gameplay"));
    expect(nextDownload(resuming, { type: "paused", by: "player" })).toEqual(pausedBy("player"));
  });

  test("the engine's own pause: a recovery whose Agent couldn't start waits paused by the agent, with why; a resume or a cancel clears it", () => {
    const resuming = nextDownload(downloading(), { type: "lost" });
    const why = new EngineError("prefix_busy", "Something else runs in the prefix");

    const paused = nextDownload(resuming, { type: "paused", by: "agent", error: why });

    expect(paused).toMatchObject({ phase: "paused", pausedBy: "agent", error: { code: "prefix_busy", message: "Something else runs in the prefix" } });
    expect(nextDownload(paused, { type: "resumed" })).toMatchObject({ phase: "resuming", pausedBy: null, error: null });
    expect(nextDownload(paused, { type: "cancelled" })).toMatchObject({ phase: "stopping", pausedBy: null, error: null });
    // Neither the player's pause nor gameplay takes it over: only a resume ends it.
    expect(() => nextDownload(paused, { type: "paused", by: "player" })).toThrow(IllegalTransition);
    expect(() => nextDownload(paused, { type: "paused", by: "gameplay" })).toThrow(IllegalTransition);
  });

  test("the agent's pause is saved with its reason and read back", () => {
    const resuming = nextDownload(downloading(), { type: "lost" });
    const paused = nextDownload(resuming, { type: "paused", by: "agent", error: new EngineError("prefix_busy", "busy") });
    const saved = savedDownload(paused, NEW)!;

    expect(readSavedDownload(JSON.parse(JSON.stringify(saved)))).toEqual(saved);
    expect(restoreDownload(saved, null)).toMatchObject({ phase: "paused", pausedBy: "agent", error: { code: "prefix_busy" } });
  });

  test("Steam's rule: a running game holds the download unless the setting allows downloads; an unreadable setting holds it", () => {
    expect(gameplayHolds({ gameRunning: true, downloadsAllowed: false })).toBe(true);
    expect(gameplayHolds({ gameRunning: true, downloadsAllowed: null })).toBe(true);
    expect(gameplayHolds({ gameRunning: true, downloadsAllowed: true })).toBe(false);
    expect(gameplayHolds({ gameRunning: false, downloadsAllowed: false })).toBe(false);
    // Whether a game runs can't be read: nothing to pause for.
    expect(gameplayHolds({ gameRunning: null, downloadsAllowed: false })).toBe(false);
  });

  test("the saved record keeps who paused; an older record of a pause reads as the player's", () => {
    const saved = savedDownload(pausedBy("gameplay"), NEW)!;
    expect(saved).toMatchObject({ phase: "paused", pausedBy: "gameplay" });
    expect(readSavedDownload(JSON.parse(JSON.stringify(saved)))).toEqual(saved);
    expect(restoreDownload(saved, null)).toMatchObject({ phase: "paused", pausedBy: "gameplay" });

    const { pausedBy: _, ...older } = savedDownload(pausedBy("player"), NEW)!;
    expect(readSavedDownload(older)).toMatchObject({ phase: "paused", pausedBy: "player" });
    const { pausedBy: __, ...olderRunning } = savedDownload(downloading(), NEW)!;
    expect(readSavedDownload(olderRunning)).toMatchObject({ phase: "downloading", pausedBy: null });
  });
});

describe("waiting for the WoW folder (#393): an SD card out is a pause, not a handoff", () => {
  const downloading = () => run({ type: "accepted" }, { type: "progress", progress: working(0.25, 1_100_000_000) });
  const missing = new EngineError("wow_folder_unavailable", "Waiting for the WoW folder. Is the SD card inserted?");
  const waiting = () => nextDownload(downloading(), { type: "paused", by: "wow_folder", error: missing });

  test("the Agent failing with the folder missing, wherever it works on the download, pauses with why", () => {
    const resuming = nextDownload(downloading(), { type: "lost" });
    const checking = run({ type: "accepted" }, { type: "progress", progress: done });
    const repairing = nextDownload(checking, { type: "checked", playable: false });
    for (const from of [downloading(), resuming, checking, repairing]) {
      expect(nextDownload(from, { type: "paused", by: "wow_folder", error: missing })).toMatchObject({
        phase: "paused",
        pausedBy: "wow_folder",
        bytesPerSecond: 0,
        error: { code: "wow_folder_unavailable", message: missing.message },
      });
    }
    expect(() => nextDownload(startDownload(start), { type: "paused", by: "wow_folder", error: missing })).toThrow(IllegalTransition);
  });

  test("a gameplay pause whose resume finds the folder missing waits for the folder", () => {
    const gameplay = nextDownload(downloading(), { type: "paused", by: "gameplay" });
    expect(nextDownload(gameplay, { type: "paused", by: "wow_folder", error: missing })).toEqual(waiting());
  });

  test("the folder back while a game holds downloads turns it into a gameplay pause; the player's pause takes it over; a resume or a cancel clears it", () => {
    expect(nextDownload(waiting(), { type: "paused", by: "gameplay" })).toEqual(nextDownload(downloading(), { type: "paused", by: "gameplay" }));
    expect(nextDownload(waiting(), { type: "paused", by: "player" })).toEqual(nextDownload(downloading(), { type: "paused", by: "player" }));
    expect(nextDownload(waiting(), { type: "resumed" })).toMatchObject({ phase: "resuming", pausedBy: null, error: null });
    expect(nextDownload(waiting(), { type: "cancelled" })).toMatchObject({ phase: "stopping", pausedBy: null, error: null });
  });

  test("it is saved with its reason and read back", () => {
    const saved = savedDownload(waiting(), NEW)!;

    expect(readSavedDownload(JSON.parse(JSON.stringify(saved)))).toEqual(saved);
    expect(restoreDownload(saved, null)).toMatchObject({ phase: "paused", pausedBy: "wow_folder", error: { code: "wow_folder_unavailable" } });
  });
});

describe("which actions the engine accepts, as every view reads them (#437)", () => {
  const preparing = () => run({ type: "accepted" });
  const downloading = () => run({ type: "accepted" }, { type: "progress", progress: working(0.25, 1_100_000_000) });
  const pausedBy = (by: "player" | "gameplay") => nextDownload(downloading(), { type: "paused", by });
  const agentPaused = () =>
    nextDownload(nextDownload(pausedBy("player"), { type: "resumed" }), { type: "paused", by: "agent", error: new EngineError("prefix_busy", "busy") });
  const folderWait = () =>
    nextDownload(downloading(), { type: "paused", by: "wow_folder", error: new EngineError("wow_folder_unavailable", "Waiting for the WoW folder. Is the SD card inserted?") });
  const resuming = () => nextDownload(pausedBy("player"), { type: "resumed" });
  const checking = () => run({ type: "accepted" }, { type: "progress", progress: done });
  const repairing = () => nextDownload(checking(), { type: "checked", playable: false });
  const registering = () => nextDownload(checking(), { type: "checked", playable: true });
  const finished = () => nextDownload(registering(), { type: "registered", installationId: "a" });
  const stopping = () => run({ type: "failed", error: failure });
  const handoff = () => nextDownload(stopping(), { type: "cleaned" });
  const cancelled = () => nextDownload(nextDownload(downloading(), { type: "cancelled" }), { type: "cleaned" });

  /** Each action as accepted, or as the code it is refused with. */
  const accepted = (actions: DownloadActions) =>
    Object.fromEntries(Object.entries(actions).map(([action, { accepted, reason }]) => [action, accepted ? "accepted" : reason!.code]));

  test.each([
    ["starting", () => startDownload(start), { pause: "not_pausable", resume: "not_paused", cancel: "not_cancellable" }],
    ["preparing", preparing, { pause: "accepted", resume: "not_paused", cancel: "accepted" }],
    ["downloading", downloading, { pause: "accepted", resume: "not_paused", cancel: "accepted" }],
    ["paused by the player", () => pausedBy("player"), { pause: "not_pausable", resume: "accepted", cancel: "accepted" }],
    ["paused for gameplay", () => pausedBy("gameplay"), { pause: "accepted", resume: "accepted", cancel: "accepted" }],
    ["paused by the engine", agentPaused, { pause: "not_pausable", resume: "accepted", cancel: "accepted" }],
    ["waiting for its WoW folder, back now", folderWait, { pause: "accepted", resume: "accepted", cancel: "accepted" }],
    ["resuming", resuming, { pause: "not_pausable", resume: "not_paused", cancel: "accepted" }],
    ["checking", checking, { pause: "not_pausable", resume: "not_paused", cancel: "not_cancellable" }],
    ["repairing", repairing, { pause: "not_pausable", resume: "not_paused", cancel: "not_cancellable" }],
    ["registering", registering, { pause: "not_pausable", resume: "not_paused", cancel: "not_cancellable" }],
    ["stopping", stopping, { pause: "not_pausable", resume: "not_paused", cancel: "not_cancellable" }],
    ["finished", finished, { pause: "no_download", resume: "no_download", cancel: "no_download" }],
    ["handed off", handoff, { pause: "no_download", resume: "no_download", cancel: "no_download" }],
    ["cancelled", cancelled, { pause: "no_download", resume: "no_download", cancel: "no_download" }],
  ] as const)("%s, with its WoW folder there", (_, state, expected) => {
    expect(accepted(publishedDownload(state()).actions)).toEqual(expected);
  });

  test("it runs until it finished, was cancelled or ended in the handoff", () => {
    const running = [startDownload(start), preparing(), downloading(), pausedBy("player"), resuming(), checking(), repairing(), registering(), stopping()];
    expect(running.map((state) => publishedDownload(state).running)).toEqual(running.map(() => true));
    expect([finished(), handoff(), cancelled()].map((state) => publishedDownload(state).running)).toEqual([false, false, false]);
  });

  test("with the card out, no pause can resume, and the refusal names the card to insert", () => {
    const out = { there: false, card: "WoWCard" } as const;

    for (const state of [pausedBy("player"), agentPaused()]) {
      expect(publishedDownload(state, out).actions.resume).toEqual({
        accepted: false,
        reason: { code: "wow_folder_unavailable", message: "Insert WoWCard to resume" },
      });
    }
    // A folder wait, and a gameplay pause (E-61), carry on by themselves once the card is in (and no game holds them).
    for (const state of [folderWait(), pausedBy("gameplay")]) {
      expect(publishedDownload(state, out).actions.resume).toEqual({
        accepted: false,
        reason: { code: "wow_folder_unavailable", message: "Insert WoWCard. The download goes on once it's in." },
      });
    }
    // The player can still take a folder wait over, and cancel either.
    expect(accepted(publishedDownload(folderWait(), out).actions)).toEqual({ pause: "accepted", resume: "wow_folder_unavailable", cancel: "accepted" });
    expect(accepted(publishedDownload(pausedBy("player"), out).actions)).toEqual({ pause: "not_pausable", resume: "wow_folder_unavailable", cancel: "accepted" });
  });

  test("a WoW folder missing on no card WoWDeck knows asks whether the SD card is inserted", () => {
    const out = { there: false, card: null } as const;

    expect(publishedDownload(pausedBy("player"), out).actions.resume.reason?.message).toBe("The WoW folder isn't available. Is the SD card inserted?");
    expect(publishedDownload(folderWait(), out).actions.resume.reason?.message).toBe("Waiting for the WoW folder. Is the SD card inserted?");
  });

  test("a missing WoW folder changes nothing while it downloads: the Agent's own failure says so", () => {
    expect(accepted(publishedDownload(downloading(), { there: false, card: "WoWCard" }).actions)).toEqual({ pause: "accepted", resume: "not_paused", cancel: "accepted" });
  });
});
