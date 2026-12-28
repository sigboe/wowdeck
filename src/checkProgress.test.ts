/// <reference types="bun-types" />
import { describe, expect, test } from "bun:test";
import { createManualClock } from "./testSupport/manualClock";
import { createCheckProgress } from "./checkProgress";

/** The store over a manual clock; `advance` moves the time it reads and fires its timers. */
function harness() {
  const clock = createManualClock();
  let now = 100_000;
  const progress = createCheckProgress({ clock, now: () => now });
  return {
    clock,
    progress,
    advance(ms: number) {
      now += ms;
      clock.advance(ms);
    },
  };
}

const era = (providerId: string | null, elapsedMs: number) => ({
  installationId: "era",
  displayName: "Classic Era",
  providerId,
  elapsedMs,
});

// #398 option B: where a running check is, and for how long.
describe("the check's progress line", () => {
  test("shows nothing for a check's first 2 seconds, so a normal check is only the spinner", () => {
    const { progress, advance } = harness();
    progress.progressed(era(null, 0));
    expect(progress.get().line).toBeNull();
    advance(1000);
    expect(progress.get().line).toBeNull();
    advance(1000);
    expect(progress.get().line).toEqual({
      installation: "Classic Era",
      source: null,
      elapsed: "0:02",
    });
  });

  test("names the source while its call runs, by the name players know", () => {
    const { progress } = harness();
    progress.progressed(era("Curse", 12_000));
    expect(progress.get().line).toEqual({
      installation: "Classic Era",
      source: "CurseForge",
      elapsed: "0:12",
    });
    progress.progressed(era(null, 13_000));
    expect(progress.get().line?.source).toBeNull();
  });

  test("counts from the engine's running time, so joining a pass late shows the whole wait", () => {
    const { progress, advance } = harness();
    progress.progressed(era("Curse", 63_000));
    expect(progress.get().line?.elapsed).toBe("1:03");
    advance(1000);
    expect(progress.get().line?.elapsed).toBe("1:04");
  });

  test("goes when the pass ends, and stops counting", () => {
    const { clock, progress } = harness();
    progress.progressed(era("Curse", 5000));
    expect(clock.activeTimers()).toBe(1);
    progress.checkingChanged({ running: false });
    expect(progress.get().line).toBeNull();
    expect(clock.activeTimers()).toBe(0);
  });

  // #519: a dead engine never sends the pass's end.
  test("goes when the engine exits mid-check, and a later check shows as usual", () => {
    const { clock, progress, advance } = harness();
    progress.progressed(era("Curse", 5000));
    progress.engineExited();
    expect(progress.get().line).toBeNull();
    expect(clock.activeTimers()).toBe(0);
    advance(5000);
    expect(progress.get().line).toBeNull();

    progress.progressed(era(null, 0));
    advance(2000);
    expect(progress.get().line?.elapsed).toBe("0:02");
  });
});
