/// <reference types="bun-types" />
import { describe, expect, mock, test } from "bun:test";
import { createFakeEngine, settle, type Answers } from "./testSupport/fakeEngine";

// The module's own toasts go through @decky/api, which needs Decky's loader.
mock.module("@decky/api", () => ({ toaster: { toast: () => {} } }));
const { createSteamUpdates } = await import("./steamUpdates");

const counts = (updates: number) => [{ installationId: "i1", displayName: "Retail", updates }];

/** The Steam pages' store over the typed fake engine, its clock at `clock.now`. */
function harness(answers: Answers = {}) {
  const fake = createFakeEngine(answers);
  const clock = { now: 1000 };
  const updates = createSteamUpdates({
    rpc: fake.rpc,
    toast: () => {},
    toastError: () => {},
    autoCheckOn: () => false,
    now: () => clock.now,
  });
  return { fake, clock, updates };
}

// #399: the game page box and the home badge follow a check the QAM started.
describe("a check another surface started", () => {
  test("shows checking while it runs, then the new counts and time", async () => {
    const { clock, updates } = harness({ "addons.updateSummary": { installations: counts(3) } });
    updates.checkingChanged({ running: true });
    expect(updates.get().checking).toBe(true);

    clock.now = 5000;
    updates.checkingChanged({ running: false });
    await settle();
    expect(updates.get()).toEqual({ summary: counts(3), checking: false, checkedAt: 5000 });
  });

  test("ending while our own check still waits on its answer keeps checking", async () => {
    const { fake, updates } = harness();
    const own = updates.checkNow({ toast: false });
    updates.checkingChanged({ running: true });
    updates.checkingChanged({ running: false });
    await settle();
    expect(updates.get().checking).toBe(true);

    await fake.next("addons.updateSummary").resolve({ installations: counts(1) });
    await fake.next("addons.updateSummary").resolve({ installations: counts(1) });
    await own;
    expect(updates.get().checking).toBe(false);
  });

  test("still running when our own check answers keeps checking until it ends", async () => {
    const { fake, updates } = harness();
    const own = updates.checkNow({ toast: false });
    updates.checkingChanged({ running: true });
    await fake.next("addons.updateSummary").resolve({ installations: counts(1) });
    await own;
    expect(updates.get().checking).toBe(true);

    fake.answers["addons.updateSummary"] = { installations: counts(0) };
    updates.checkingChanged({ running: false });
    await settle();
    expect(updates.get()).toMatchObject({ summary: counts(0), checking: false });
  });
});
