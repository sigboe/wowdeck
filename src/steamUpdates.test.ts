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
  const toasts: string[] = [];
  const updates = createSteamUpdates({
    rpc: fake.rpc,
    toast: (title, body) => toasts.push(`${title} | ${body}`),
    toastError: () => {},
    autoCheckOn: () => false,
    now: () => clock.now,
  });
  return { fake, clock, updates, toasts };
}

// #399: the game page box and the home badge follow a check the QAM started.
describe("a check another surface started", () => {
  test("shows checking while it runs, then the new counts and time", async () => {
    const { clock, updates } = harness({
      "addons.updateSummary": { installations: counts(3), failures: [] },
    });
    updates.checkingChanged({ running: true, installationIds: ["i1"] });
    expect(updates.get().checking).toBe(true);

    clock.now = 5000;
    updates.checkingChanged({ running: false, installationIds: ["i1"] });
    await settle();
    expect(updates.get()).toEqual({ summary: counts(3), checking: false, checkedAt: 5000 });
  });

  test("one that left out an installation the box lists keeps the last time (a card back)", async () => {
    const both = [...counts(1), { installationId: "i2", displayName: "Classic", updates: 0 }];
    const { updates } = harness({ "addons.updateSummary": { installations: both, failures: [] } });
    updates.checkingChanged({ running: true, installationIds: ["i2"] });
    updates.checkingChanged({ running: false, installationIds: ["i2"] });
    await settle();
    expect(updates.get()).toEqual({ summary: both, checking: false, checkedAt: null });
  });

  test("ending while our own check still waits on its answer keeps checking", async () => {
    const { fake, updates } = harness();
    const own = updates.checkNow({ toast: false });
    updates.checkingChanged({ running: true, installationIds: ["i1"] });
    updates.checkingChanged({ running: false, installationIds: ["i1"] });
    await settle();
    expect(updates.get().checking).toBe(true);

    await fake.next("addons.updateSummary").resolve({ installations: counts(1), failures: [] });
    await fake.next("addons.updateSummary").resolve({ installations: counts(1), failures: [] });
    await own;
    expect(updates.get().checking).toBe(false);
  });

  test("still running when our own check answers keeps checking until it ends", async () => {
    const { fake, updates } = harness();
    const own = updates.checkNow({ toast: false });
    updates.checkingChanged({ running: true, installationIds: ["i1"] });
    await fake.next("addons.updateSummary").resolve({ installations: counts(1), failures: [] });
    await own;
    expect(updates.get().checking).toBe(true);

    fake.answers["addons.updateSummary"] = { installations: counts(0), failures: [] };
    updates.checkingChanged({ running: false, installationIds: ["i1"] });
    await settle();
    expect(updates.get()).toMatchObject({ summary: counts(0), checking: false });
  });
});

describe("an addon changed", () => {
  test("reads the counts again", async () => {
    const { fake, updates } = harness({
      "addons.updateSummary": { installations: counts(2), failures: [] },
    });
    await updates.loadSummary();
    fake.answers["addons.updateSummary"] = { installations: counts(1), failures: [] };
    updates.addonsChanged();
    await settle();
    expect(updates.get().summary).toEqual(counts(1));
    expect(fake.paramsOf("addons.updateSummary")).toEqual([{ refresh: false }, { refresh: false }]);
  });

  test("reads nothing while the counts were never asked for", async () => {
    const { fake, updates } = harness();
    updates.addonsChanged();
    await settle();
    expect(fake.log).toEqual([]);
  });

  test("a read sent before it doesn't put the old counts back", async () => {
    const { fake, updates } = harness();
    void updates.loadSummary();
    updates.addonsChanged();
    const [before, after] = fake.pending("addons.updateSummary");
    await after!.resolve({ installations: counts(0), failures: [] });
    await before!.resolve({ installations: counts(1), failures: [] });
    expect(updates.get().summary).toEqual(counts(0));
  });
});

// #398 option C: the box's Check for updates says which source failed, and why.
describe("the box's own check", () => {
  test("names the source that failed and the reason", async () => {
    const { updates, toasts } = harness({
      "addons.updateSummary": {
        installations: counts(1),
        failures: [
          { installationId: "i1", providerId: "Curse", addons: 6, reason: "rate_limited" },
        ],
      },
    });
    await updates.checkNow({ toast: true });
    // What it did find stays in the notification.
    expect(toasts).toEqual([
      "Couldn't check 6 addons for updates | CurseForge is busy · 1 addon update · Try again later",
    ]);
    expect(updates.get().summary).toEqual(counts(1));
  });

  test("says what it found when every source answered", async () => {
    const { updates, toasts } = harness({
      "addons.updateSummary": { installations: counts(0), failures: [] },
    });
    await updates.checkNow({ toast: true });
    expect(toasts).toEqual(["Checked for addon updates | All addons are up to date"]);
  });
});
