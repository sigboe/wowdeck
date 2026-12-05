/**
 * CardReady on its own (ADR 0025, #422): what happens when recording a
 * setup's end fails. The engine-level behaviour (the setup, the event,
 * Play held) is in card-adopt-engine.test.ts.
 */

import { afterEach, beforeEach, expect, test } from "bun:test";
import type { RunOutcome } from "../src/wow/install/PrefixRunner";
import { CardReady } from "../src/wow/install/CardReady";

const APP_ID = 3434826859;
const logs: string[] = [];
const consoleError = console.error;
beforeEach(() => {
  logs.length = 0;
  console.error = (...args: unknown[]) => void logs.push(args.join(" "));
});
afterEach(() => {
  console.error = consoleError;
});

const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
};

test("a setup whose end can't be saved still ends: the card leaves the list, Play is no longer held, and the failure is logged", async () => {
  let end!: (outcome: RunOutcome) => void;
  const rejections: unknown[] = [];
  const onRejection = (reason: unknown) => void rejections.push(reason);
  process.on("unhandledRejection", onRejection);
  try {
    const ready = new CardReady({
      runner: { run: () => new Promise((resolve) => (end = resolve)) },
      cards: { find: () => undefined },
      pending: {
        list: () => [],
        set: (_appId, pending) => {
          if (!pending) throw new Error("disk full");
        },
      },
      reachable: async () => true,
      changed: () => {},
    });
    ready.start(APP_ID, "/run/media/deck/WoWCard", "WoWCard");
    expect(ready.of(APP_ID)).toEqual({ name: "WoWCard" });

    end({ status: "exited", code: 0 });
    await settle();

    expect(ready.of(APP_ID)).toBeNull();
    expect(ready.cards()).toEqual([]);
    expect(rejections).toEqual([]);
    expect(logs.some((line) => line.includes('"cardReady":"unsaved"'))).toBe(true);
  } finally {
    process.off("unhandledRejection", onRejection);
  }
});
