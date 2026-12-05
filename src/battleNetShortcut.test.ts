import { describe, expect, test } from "bun:test";
import type { SavedShortcut } from "../backend/src/api/contracts";
import { createBattleNetShortcut, type ShortcutApps } from "./battleNetShortcut";
import { createFakeEngine, engineFailure, type Answers } from "./testSupport/fakeEngine";

const APP_ID = 3434826859;
const BATTLE_NET =
  "/home/deck/.local/share/Steam/steamapps/compatdata/3434826859/pfx/drive_c/Program Files (x86)/Battle.net";
const launcher = {
  exe: `${BATTLE_NET}/Battle.net Launcher.exe`,
  startDir: BATTLE_NET,
  launchOptions: "",
};
const request = { name: "World of Warcraft Classic" };
const saved: SavedShortcut = {
  appId: APP_ID,
  name: request.name,
  exe: `"${launcher.exe}"`,
  startDir: `"${launcher.startDir}"`,
  icon: "",
  launchOptions: "",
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
    RemoveShortcut: (...args) => void calls.push(["RemoveShortcut", ...args]),
    SetShortcutLaunchOptions: (...args) => void calls.push(["SetShortcutLaunchOptions", ...args]),
    ...overrides,
  };
  return { apps, calls };
}

/** Waits recorded, never slept: no wall clock in tests. */
function fakeWait() {
  const waits: number[] = [];
  return { waits, wait: async (ms: number) => void waits.push(ms) };
}

function engineWith(answers: Answers) {
  return createFakeEngine({ "install.launcher": { result: launcher, error: null }, ...answers });
}

describe("creating the Battle.net shortcut", () => {
  test("adds it, points it at Battle.net's launcher in its own prefix, fixes Proton Experimental, and reports it once Steam saved it", async () => {
    const steam = fakeSteam();
    const fake = engineWith({ "install.shortcut": { shortcut: saved } });
    const shortcut = createBattleNetShortcut({
      apps: () => steam.apps,
      rpc: fake.rpc,
      wait: fakeWait().wait,
    });

    expect(await shortcut.create(request)).toEqual({ ok: true, shortcut: saved });
    expect(steam.calls).toEqual([
      ["AddShortcut", request.name, "/usr/bin/true", "/tmp", ""],
      ["SetShortcutName", APP_ID, request.name],
      ["SetShortcutExe", APP_ID, `"${launcher.exe}"`],
      ["SetShortcutStartDir", APP_ID, `"${launcher.startDir}"`],
      ["SpecifyCompatTool", APP_ID, "proton_experimental"],
    ]);
    expect(fake.paramsOf("install.launcher")).toEqual([{ appId: APP_ID }]);
    expect(fake.paramsOf("install.shortcut")).toEqual([{ appId: APP_ID }]);
  });

  test("reads back again until Steam has saved the shortcut with the values it was given", async () => {
    const steam = fakeSteam();
    const answers = [
      { shortcut: null },
      { shortcut: { ...saved, name: "", exe: "", startDir: "" } },
      { shortcut: saved },
    ];
    const fake = engineWith({ "install.shortcut": () => answers.shift()! });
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
    const fake = engineWith({ "install.shortcut": { shortcut: null } });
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
    // Steam may have it in memory: it goes, so no half-made Battle.net stays in the library.
    expect(steam.calls[steam.calls.length - 1]).toEqual(["RemoveShortcut", APP_ID]);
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
      const fake = engineWith({ "install.shortcut": { shortcut: saved } });
      const shortcut = createBattleNetShortcut({ apps, rpc: fake.rpc, wait: fakeWait().wait });
      expect(await shortcut.create(request)).toEqual({
        ok: false,
        error: "Couldn't create the Battle.net shortcut",
      });
      expect(fake.paramsOf("install.shortcut")).toEqual([]);
    }
  });

  test("a launcher path the engine can't give removes the new shortcut and fails", async () => {
    const steam = fakeSteam();
    const fake = engineWith({
      "install.launcher": { result: null, error: { code: "steam_missing", message: "no" } },
    });
    const shortcut = createBattleNetShortcut({
      apps: () => steam.apps,
      rpc: fake.rpc,
      wait: fakeWait().wait,
    });

    expect(await shortcut.create(request)).toEqual({
      ok: false,
      error: "Couldn't create the Battle.net shortcut",
    });
    expect(steam.calls.map((c) => c[0])).toEqual(["AddShortcut", "RemoveShortcut"]);
    expect(fake.paramsOf("install.shortcut")).toEqual([]);
  });

  test("a read-back the engine fails is tried again", async () => {
    const steam = fakeSteam();
    let calls = 0;
    const fake = engineWith({
      "install.shortcut": () =>
        ++calls === 1 ? engineFailure("internal_error") : { shortcut: saved },
    });
    const shortcut = createBattleNetShortcut({
      apps: () => steam.apps,
      rpc: fake.rpc,
      wait: fakeWait().wait,
    });
    expect(await shortcut.create(request)).toEqual({ ok: true, shortcut: saved });
  });
});

describe("removing the Battle.net shortcut", () => {
  test("asks Steam to remove it", () => {
    const steam = fakeSteam();
    const shortcut = createBattleNetShortcut({
      apps: () => steam.apps,
      rpc: createFakeEngine().rpc,
      wait: fakeWait().wait,
    });

    shortcut.remove(APP_ID);

    expect(steam.calls).toEqual([["RemoveShortcut", APP_ID]]);
  });

  test("a Steam that refuses doesn't throw", () => {
    const steam = fakeSteam({
      RemoveShortcut: () => {
        throw new Error("no");
      },
    });
    const shortcut = createBattleNetShortcut({
      apps: () => steam.apps,
      rpc: createFakeEngine().rpc,
      wait: fakeWait().wait,
    });

    expect(() => shortcut.remove(APP_ID)).not.toThrow();
  });
});

describe("starting the Battle.net shortcut (the handoff's Open Battle.net)", () => {
  const withRunGame = (RunGame: ShortcutApps["RunGame"]) => {
    const steam = fakeSteam({ RunGame });
    return {
      steam,
      shortcut: createBattleNetShortcut({
        apps: () => steam.apps,
        rpc: createFakeEngine().rpc,
        wait: fakeWait().wait,
      }),
    };
  };

  test("asks Steam to run it by its game ID, as Steam's own Play does for a shortcut", () => {
    const { steam, shortcut } = withRunGame(
      (...args) => void steam.calls.push(["RunGame", ...args]),
    );

    expect(shortcut.start(APP_ID)).toBe(true);

    // (3434826859 << 32) | 0x02000000: the decimal game ID Steam launches a shortcut by.
    expect(steam.calls).toEqual([["RunGame", "14752469026860957696", "", -1, 0]]);
  });

  test("says it couldn't when Steam has no RunGame or refuses", () => {
    expect(withRunGame(undefined).shortcut.start(APP_ID)).toBe(false);
    const refusing = withRunGame(() => {
      throw new Error("no");
    });
    expect(refusing.shortcut.start(APP_ID)).toBe(false);
  });
});

describe("a card's Battle.net shortcut (ADR 0025)", () => {
  const CARD = { folder: "/run/media/deck/WoWCard/World of Warcraft", name: "WoWCard" };
  const PREFIX = "/run/media/deck/WoWCard/WoWDeck/prefix";
  const onCard = {
    exe: `${PREFIX}/pfx/drive_c/Program Files (x86)/Battle.net/Battle.net Launcher.exe`,
    startDir: `${PREFIX}/pfx/drive_c/Program Files (x86)/Battle.net`,
    launchOptions: `STEAM_COMPAT_DATA_PATH="${PREFIX}" %command%`,
  };
  const savedAs = (name: string): SavedShortcut => ({
    appId: APP_ID,
    name,
    exe: `"${onCard.exe}"`,
    startDir: `"${onCard.startDir}"`,
    icon: "",
    launchOptions: onCard.launchOptions,
  });

  function cardShortcut(
    library: { appId: number; name: string }[],
    saves: (name: string) => SavedShortcut | null,
  ) {
    const steam = fakeSteam();
    const fake = createFakeEngine({
      "install.launcher": { result: onCard, error: null },
      "install.shortcut": () => ({
        shortcut: saves(
          steam.calls.filter((c) => c[0] === "SetShortcutName").slice(-1)[0]![2] as string,
        ),
      }),
    });
    const shortcut = createBattleNetShortcut({
      apps: () => steam.apps,
      rpc: fake.rpc,
      wait: fakeWait().wait,
      library: () => library,
    });
    return { steam, fake, shortcut };
  }

  test("points it at Battle.net in the card's prefix, sets the launch option naming that prefix, and fixes Proton Experimental", async () => {
    const { steam, fake, shortcut } = cardShortcut([], savedAs);

    expect(await shortcut.create({ name: "World of Warcraft", card: CARD })).toEqual({
      ok: true,
      shortcut: savedAs("World of Warcraft"),
    });
    expect(fake.paramsOf("install.launcher")).toEqual([{ appId: APP_ID, card: CARD.folder }]);
    expect(steam.calls).toContainEqual(["SetShortcutLaunchOptions", APP_ID, onCard.launchOptions]);
    expect(steam.calls).toContainEqual(["SpecifyCompatTool", APP_ID, "proton_experimental"]);
    expect(steam.calls).toContainEqual(["SetShortcutExe", APP_ID, `"${onCard.exe}"`]);
  });

  test("a Steam that never saves the launch option doesn't count: the shortcut goes", async () => {
    const { steam, shortcut } = cardShortcut([], (name) => ({
      ...savedAs(name),
      launchOptions: "",
    }));

    expect((await shortcut.create({ name: "World of Warcraft", card: CARD })).ok).toBe(false);
    expect(steam.calls[steam.calls.length - 1]).toEqual(["RemoveShortcut", APP_ID]);
  });

  test("a Steam without SetShortcutLaunchOptions can't make a card's shortcut", async () => {
    const steam = fakeSteam({ SetShortcutLaunchOptions: undefined });
    const fake = createFakeEngine({
      "install.launcher": { result: onCard, error: null },
      "install.shortcut": { shortcut: savedAs("World of Warcraft") },
    });
    const shortcut = createBattleNetShortcut({
      apps: () => steam.apps,
      rpc: fake.rpc,
      wait: fakeWait().wait,
    });

    expect((await shortcut.create({ name: "World of Warcraft", card: CARD })).ok).toBe(false);
  });

  test("when another shortcut already has the branding's name, the card's gets the card's name after it", async () => {
    const { steam, shortcut } = cardShortcut(
      [{ appId: 2552495226, name: "World of Warcraft" }],
      savedAs,
    );

    expect(await shortcut.create({ name: "World of Warcraft", card: CARD })).toEqual({
      ok: true,
      shortcut: savedAs("World of Warcraft (WoWCard)"),
    });
    expect(steam.calls[0]).toEqual([
      "AddShortcut",
      "World of Warcraft (WoWCard)",
      "/usr/bin/true",
      "/tmp",
      "",
    ]);
  });

  test("the name is taken whatever its case; another branding's name isn't", async () => {
    const taken = cardShortcut([{ appId: 2552495226, name: "world of warcraft" }], savedAs);
    const free = cardShortcut([{ appId: 2552495226, name: "World of Warcraft Classic" }], savedAs);

    expect(await taken.shortcut.create({ name: "World of Warcraft", card: CARD })).toMatchObject({
      shortcut: { name: "World of Warcraft (WoWCard)" },
    });
    expect(await free.shortcut.create({ name: "World of Warcraft", card: CARD })).toMatchObject({
      shortcut: { name: "World of Warcraft" },
    });
  });

  test("a rename on the branding page follows the same rule, never counting the card's own shortcut as taken", async () => {
    const { steam, shortcut } = cardShortcut(
      [
        { appId: APP_ID, name: "World of Warcraft" },
        { appId: 2552495226, name: "World of Warcraft Classic" },
      ],
      savedAs,
    );

    expect(await shortcut.rename(APP_ID, "World of Warcraft Classic", CARD)).toBe(true);
    expect(await shortcut.rename(APP_ID, "World of Warcraft", CARD)).toBe(true);
    expect(steam.calls.filter((c) => c[0] === "SetShortcutName")).toEqual([
      ["SetShortcutName", APP_ID, "World of Warcraft Classic (WoWCard)"],
      ["SetShortcutName", APP_ID, "World of Warcraft"],
    ]);
  });

  test("a shortcut on internal storage keeps the branding's name even when it is taken", async () => {
    const steam = fakeSteam();
    const fake = engineWith({ "install.shortcut": { shortcut: saved } });
    const shortcut = createBattleNetShortcut({
      apps: () => steam.apps,
      rpc: fake.rpc,
      wait: fakeWait().wait,
      library: () => [{ appId: 2552495226, name: request.name }],
    });

    expect(await shortcut.create(request)).toEqual({ ok: true, shortcut: saved });
    expect(steam.calls.map((c) => c[0])).not.toContain("SetShortcutLaunchOptions");
  });
});
