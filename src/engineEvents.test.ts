/// <reference types="bun-types" />
/**
 * Engine events reach the module-scope stores through the one router the
 * plugin connects at load, with no panel mounted: nothing here renders.
 */
import { beforeEach, describe, expect, mock, test } from "bun:test";
import type { Addon, Installation } from "./types";
import { connectEngine } from "./engineLink";
import { createFakeEngine, settle, type FakeEngine } from "./testSupport/fakeEngine";

const toasts: string[] = [];
mock.module("@decky/api", () => ({
  toaster: { toast: ({ title }: { title: string }) => toasts.push(title) },
}));

const addon = (id: string) => ({ id, name: id, installationId: "i1" }) as Addon;
const retail = { id: "i1", displayName: "Retail", selected: true } as Installation;

let fake: FakeEngine;
beforeEach(() => {
  toasts.length = 0;
  fake = createFakeEngine({
    "installations.list": { installations: [retail] },
    "addons.list": { addons: [addon("a1")] },
    "installations.recoveryStatus": { installations: [], stateFile: { status: "readable" } },
  });
  connectEngine(fake);
});

const { addonSession } = await import("./session");
const { engineChanges } = await import("./engineChanges");
const { steamUpdates } = await import("./steamUpdates");
const { checkProgress } = await import("./checkProgress");

describe("engine events with the panel closed", () => {
  test("a change event reaches the addon list", async () => {
    await addonSession.reloadAll();
    expect(addonSession.get().addons.map((a) => a.id)).toEqual(["a1"]);

    fake.answers["addons.list"] = { addons: [addon("a1"), addon("a2")] };
    fake.emit({ event: "addons.changed", params: { addonIds: [] } });
    await settle();

    expect(addonSession.get().addons.map((a) => a.id)).toEqual(["a1", "a2"]);
  });

  test("a change event moves the change count views reload on", () => {
    const before = engineChanges.get()["tradeskillmaster.changed"];
    fake.emit({ event: "tradeskillmaster.changed", params: {} });
    expect(engineChanges.get()["tradeskillmaster.changed"]).toBe(before + 1);
  });

  test("a card out and back greys the active installation, then loads its list again", async () => {
    const at = (availability: Installation["availability"]) => [{ ...retail, availability }];
    fake.answers["installations.list"] = { installations: at("available") };
    await addonSession.reloadAll();
    expect(addonSession.get().addons.map((a) => a.id)).toEqual(["a1"]);

    const lists = () => fake.paramsOf("addons.list").length;
    const before = lists();
    fake.emit({ event: "installations.changed", params: { installations: at("notInserted") } });
    await settle();
    expect(addonSession.get().installations[0]!.availability).toBe("notInserted");
    expect(addonSession.get().addons).toEqual([]);
    expect(lists()).toBe(before);

    fake.answers["addons.list"] = { addons: [addon("a1"), addon("a2")] };
    fake.emit({ event: "installations.changed", params: { installations: at("available") } });
    await settle();
    expect(addonSession.get().installations[0]!.availability).toBe("available");
    expect(addonSession.get().addons.map((a) => a.id)).toEqual(["a1", "a2"]);
    expect(lists()).toBe(before + 1);
    expect(toasts).toEqual([]);
  });

  test("another installation's flip updates the pickers and leaves the shown list alone", async () => {
    const classic = { id: "i2", displayName: "Classic", selected: false } as Installation;
    fake.answers["installations.list"] = {
      installations: [
        { ...retail, availability: "available" },
        { ...classic, availability: "available" },
      ],
    };
    await addonSession.reloadAll();
    const before = fake.paramsOf("addons.list").length;

    fake.emit({
      event: "installations.changed",
      params: {
        installations: [
          { ...retail, availability: "available" },
          { ...classic, availability: "notInserted" },
        ],
      },
    });
    await settle();

    expect(addonSession.get().installations.map((i) => i.availability)).toEqual([
      "available",
      "notInserted",
    ]);
    expect(addonSession.get().selectedId).toBe("i1");
    expect(fake.paramsOf("addons.list").length).toBe(before);
  });

  test("a check pass reaches the Steam pages and My Addons (#399)", async () => {
    await addonSession.reloadAll();
    const summary = [{ installationId: "i1", displayName: "Retail", updates: 2 }];
    fake.answers["addons.updateSummary"] = { installations: summary, failures: [] };
    fake.emit({ event: "addons.checking", params: { running: true, installationIds: ["i1"] } });
    expect(steamUpdates.get().checking).toBe(true);
    expect(addonSession.get().checkingIds).toEqual(["i1"]);

    const lists = fake.paramsOf("addons.list").length;
    fake.emit({ event: "addons.checking", params: { running: false, installationIds: ["i1"] } });
    await settle();
    expect(steamUpdates.get()).toMatchObject({ checking: false, summary });
    expect(steamUpdates.get().checkedAt).not.toBeNull();
    expect(addonSession.get().checkingIds).toEqual([]);
    expect(fake.paramsOf("addons.list").length).toBe(lists + 1);
  });

  test("the engine exiting mid-check ends it on every surface, and asks for nothing (#519)", async () => {
    await addonSession.reloadAll();
    fake.emit({ event: "addons.checking", params: { running: true, installationIds: ["i1"] } });
    fake.emit({
      event: "addons.checkProgress",
      params: { installationId: "i1", displayName: "Retail", providerId: null, elapsedMs: 9000 },
    });
    expect(checkProgress.get().line).not.toBeNull();
    const { checkedAt } = steamUpdates.get();
    const calls = fake.calls.length;

    fake.emit({ event: "engine_exited", params: {} });
    await settle();
    expect(addonSession.get().checkingIds).toEqual([]);
    expect(checkProgress.get().line).toBeNull();
    // A check that never finished isn't "Checked just now".
    expect(steamUpdates.get()).toMatchObject({ checking: false, checkedAt });
    // Asking would start a new engine by itself.
    expect(fake.calls.length).toBe(calls);
  });

  test("an updated addon moves the count on the Steam pages", async () => {
    const summary = (updates: number) => ({
      installations: [{ installationId: "i1", displayName: "Retail", updates }],
      failures: [],
    });
    fake.answers["addons.updateSummary"] = summary(2);
    await steamUpdates.loadSummary();
    fake.answers["addons.updateSummary"] = summary(1);
    fake.emit({ event: "addons.changed", params: { addonIds: ["a1"] } });
    await settle();
    expect(steamUpdates.get().summary?.[0]?.updates).toBe(1);
  });

  test("the check's progress line follows the engine's events (#398)", () => {
    fake.emit({
      event: "addons.checkProgress",
      params: {
        installationId: "i1",
        displayName: "Retail",
        providerId: "GitHub",
        elapsedMs: 12_000,
      },
    });
    expect(checkProgress.get().line).toMatchObject({ installation: "Retail", source: "GitHub" });
    fake.emit({ event: "addons.checking", params: { running: false, installationIds: ["i1"] } });
    expect(checkProgress.get().line).toBeNull();
  });

  test("an automatic update says what it did and refreshes the Steam summary", async () => {
    const summary = [{ installationId: "i1", displayName: "Retail", updates: 0 }];
    fake.answers["addons.updateSummary"] = { installations: summary, failures: [] };
    fake.emit({
      event: "addons.autoUpdated",
      params: { result: { at: 0, updated: ["Details"], failed: [], skipped: null } },
    });
    await settle();
    expect(toasts.length).toBe(1);
    expect(steamUpdates.get().summary).toEqual(summary);
  });
});
