import { describe, expect, test } from "bun:test";
import type { SavedShortcut } from "../backend/src/api/contracts";
import { createBattleNetShortcut, type ShortcutApps } from "./battleNetShortcut";
import { createFakeEngine } from "./testSupport/fakeEngine";

const APP_ID = 3434826859;
const request = {
  name: "World of Warcraft Classic",
  exe: "/home/deck/Applications/Battle.net/Battle.net Launcher.exe",
  startDir: "/home/deck/Applications/Battle.net",
};
const saved: SavedShortcut = {
  appId: APP_ID,
  name: request.name,
  exe: `"${request.exe}"`,
  startDir: `"${request.startDir}"`,
};

/** Steam's client API as the spike saw it: AddShortcut resolves an appid, the setters return nothing. */
function fakeSteam(overrides: Partial<ShortcutApps> = {}) {
  const calls: unknown[][] = [];
  const apps: ShortcutApps = {
    AddShortcut: async (...args) => {
      calls.push(["AddShortcut", ...args]);
      return APP_ID;
    },
    SetShortcutName: (...args) => void calls.push(["SetShortcutName", ...args]),
    SetShortcutExe: (...args) => void calls.push(["SetShortcutExe", ...args]),
    SetShortcutStartDir: (...args) => void calls.push(["SetShortcutStartDir", ...args]),
    SpecifyCompatTool: (...args) => void calls.push(["SpecifyCompatTool", ...args]),
    ...overrides,
  };
  return { apps, calls };
}

/** Waits recorded, never slept: no wall clock in tests. */
function fakeWait() {
  const waits: number[] = [];
  return { waits, wait: async (ms: number) => void waits.push(ms) };
}

describe("creating the Battle.net shortcut", () => {
  test("adds it, sets name, exe and start folder, fixes Proton Experimental, and reports it once Steam saved it", async () => {
    const steam = fakeSteam();
    const fake = createFakeEngine({ "install.shortcut": { shortcut: saved } });
    const shortcut = createBattleNetShortcut({
      apps: () => steam.apps,
      rpc: fake.rpc,
      wait: fakeWait().wait,
    });

    expect(await shortcut.create(request)).toEqual({ ok: true, shortcut: saved });
    expect(steam.calls).toEqual([
      ["AddShortcut", request.name, `"${request.exe}"`, `"${request.startDir}"`, ""],
      ["SetShortcutName", APP_ID, request.name],
      ["SetShortcutExe", APP_ID, `"${request.exe}"`],
      ["SetShortcutStartDir", APP_ID, `"${request.startDir}"`],
      ["SpecifyCompatTool", APP_ID, "proton_experimental"],
    ]);
    expect(fake.paramsOf("install.shortcut")).toEqual([{ appId: APP_ID }]);
  });

  test("reads back again until Steam has saved the shortcut with the values it was given", async () => {
    const steam = fakeSteam();
    const answers = [
      { shortcut: null },
      { shortcut: { ...saved, name: "", exe: "", startDir: "" } },
      { shortcut: saved },
    ];
    const fake = createFakeEngine({ "install.shortcut": () => answers.shift()! });
    const clock = fakeWait();
    const shortcut = createBattleNetShortcut({
      apps: () => steam.apps,
      rpc: fake.rpc,
      wait: clock.wait,
    });

    expect(await shortcut.create(request)).toEqual({ ok: true, shortcut: saved });
    expect(fake.paramsOf("install.shortcut")).toHaveLength(3);
    expect(clock.waits).toHaveLength(2);
  });

  test("fails, never claiming a shortcut, when Steam never saves it within the bounded read-back", async () => {
    const steam = fakeSteam();
    const fake = createFakeEngine({ "install.shortcut": { shortcut: null } });
    const clock = fakeWait();
    const shortcut = createBattleNetShortcut({
      apps: () => steam.apps,
      rpc: fake.rpc,
      wait: clock.wait,
    });

    expect(await shortcut.create(request)).toEqual({
      ok: false,
      error: "Couldn't create the Battle.net shortcut",
    });
    // Bounded: a short while (seconds), not forever.
    const waited = clock.waits.reduce((sum, ms) => sum + ms, 0);
    expect(waited).toBeGreaterThanOrEqual(2000);
    expect(waited).toBeLessThanOrEqual(10_000);
    expect(fake.paramsOf("install.shortcut").length).toBe(clock.waits.length + 1);
  });

  test("fails without a read-back when Steam's client API is missing or refuses", async () => {
    const failures = [
      () => undefined,
      () => fakeSteam({ AddShortcut: async () => Promise.reject(new Error("no")) }).apps,
      () =>
        fakeSteam({
          SpecifyCompatTool: () => {
            throw new Error("no");
          },
        }).apps,
    ];
    for (const apps of failures) {
      const fake = createFakeEngine({ "install.shortcut": { shortcut: saved } });
      const shortcut = createBattleNetShortcut({ apps, rpc: fake.rpc, wait: fakeWait().wait });
      expect(await shortcut.create(request)).toEqual({
        ok: false,
        error: "Couldn't create the Battle.net shortcut",
      });
      expect(fake.paramsOf("install.shortcut")).toEqual([]);
    }
  });

  test("a read-back the engine fails is tried again", async () => {
    const steam = fakeSteam();
    let calls = 0;
    const fake = createFakeEngine({
      "install.shortcut": () =>
        ++calls === 1 ? Promise.reject(new Error("lost")) : { shortcut: saved },
    });
    const shortcut = createBattleNetShortcut({
      apps: () => steam.apps,
      rpc: fake.rpc,
      wait: fakeWait().wait,
    });
    expect(await shortcut.create(request)).toEqual({ ok: true, shortcut: saved });
  });
});
