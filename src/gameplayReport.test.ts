import { afterEach, describe, expect, test } from "bun:test";
import type { GameplayReport } from "../backend/src/api/contracts";
import { readGameplay, startGameplayReport } from "./gameplayReport";
import { createManualClock } from "./testSupport/manualClock";

type SteamWindow = Parameters<typeof readGameplay>[0];

describe("reading Steam's gameplay state (readGameplay)", () => {
  test("a game runs when Steam's running-app list has any app, as Steam counts it for its own downloads", () => {
    const steam = (apps: unknown, allowed: unknown): SteamWindow => ({
      SteamUIStore: { RunningApps: apps as never },
      settingsStore: { clientSettings: { download_while_app_running: allowed } },
    });

    expect(readGameplay(steam([{ appid: 3434826859 }], false))).toEqual({
      gameRunning: true,
      downloadsAllowed: false,
    });
    expect(readGameplay(steam([], true))).toEqual({ gameRunning: false, downloadsAllowed: true });
  });

  test("what Steam's stores don't hold reads as null", () => {
    expect(readGameplay({})).toEqual({ gameRunning: null, downloadsAllowed: null });
    expect(
      readGameplay({
        SteamUIStore: { RunningApps: null },
        settingsStore: { clientSettings: { download_while_app_running: 1 } },
      }),
    ).toEqual({ gameRunning: null, downloadsAllowed: null });
  });

  test("a store that throws reads as null", () => {
    const throwing = {
      get SteamUIStore(): never {
        throw new Error("gone");
      },
      get settingsStore(): never {
        throw new Error("gone");
      },
    };
    expect(readGameplay(throwing)).toEqual({ gameRunning: null, downloadsAllowed: null });
  });
});

describe("reporting it to the engine (startGameplayReport)", () => {
  let stop: (() => void) | null = null;
  afterEach(() => stop?.());

  function setup() {
    const clock = createManualClock();
    let state: GameplayReport = { gameRunning: false, downloadsAllowed: false };
    const sent: GameplayReport[] = [];
    let failNext = false;
    stop = startGameplayReport({
      clock,
      read: () => state,
      send: async (report) => {
        if (failNext) {
          failNext = false;
          throw new Error("not_connected");
        }
        sent.push(report);
      },
    });
    return {
      clock,
      sent,
      set: (next: GameplayReport) => (state = next),
      failNext: () => (failNext = true),
    };
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  test("sends at start, then only when something changed", async () => {
    const s = setup();
    await settle();
    expect(s.sent).toEqual([{ gameRunning: false, downloadsAllowed: false }]);

    s.clock.advance(6_000);
    await settle();
    expect(s.sent).toHaveLength(1);

    s.set({ gameRunning: true, downloadsAllowed: false });
    s.clock.advance(2_000);
    await settle();
    expect(s.sent[s.sent.length - 1]).toEqual({ gameRunning: true, downloadsAllowed: false });
    expect(s.sent).toHaveLength(2);
  });

  test("sends again every 30 s, so a restarted engine hears it", async () => {
    const s = setup();
    await settle();
    s.clock.advance(30_000);
    await settle();
    expect(s.sent).toHaveLength(2);
  });

  test("a send that failed is tried again at the next tick", async () => {
    const s = setup();
    await settle();
    s.failNext();
    s.set({ gameRunning: true, downloadsAllowed: null });
    s.clock.advance(2_000);
    await settle();
    expect(s.sent).toHaveLength(1);
    s.clock.advance(2_000);
    await settle();
    expect(s.sent[s.sent.length - 1]).toEqual({ gameRunning: true, downloadsAllowed: null });
  });

  test("stop clears its timer", () => {
    const s = setup();
    stop!();
    stop = null;
    expect(s.clock.activeTimers()).toBe(0);
  });
});
