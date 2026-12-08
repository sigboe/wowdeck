import { describe, expect, test } from "bun:test";
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { FaultInjectingFs } from "../src/wow/fs/StageFs";
import type { InstallRunRequest } from "../src/api/contracts";
import type { SavedDownload } from "../src/wow/install/ClientDownload";
import { StateStore } from "../src/wow/storage/StateStore";
import { defaultSettings } from "../src/wow/storage/settings";

const FIXTURE = join(import.meta.dir, "fixtures", "state", "legacy-state.json");

function loadFixtureStore(): { store: StateStore; path: string } {
  const path = join(mkdtempSync(join(tmpdir(), "state-store-")), "state.json");
  copyFileSync(FIXTURE, path);
  return { store: new StateStore(path), path };
}

describe("StateStore with a state file from an older build", () => {
  test("loads and keeps every live field", () => {
    const raw = JSON.parse(readFileSync(FIXTURE, "utf-8"));
    const { store } = loadFixtureStore();
    const state = store.load();

    const { ignoredAddons: _ignored, steamGame, ...settings } = raw.settings;
    expect(state.settings).toMatchObject(settings);
    // The hand-made link no installation found becomes an added game.
    expect(state.settings.steamAddedGames).toEqual([steamGame]);
    expect(state.installations).toEqual(raw.installations);
    expect(state.addons).toHaveLength(raw.addons.length);
    raw.addons.forEach((addon: Record<string, unknown>, i: number) => {
      const { autoUpdateEnabled: _auto, ...live } = addon;
      expect(state.addons[i]).toMatchObject(live);
    });
    expect(state.deviceId).toBe(raw.deviceId);
  });

  test("drops the retired keys, in memory and on the next save", () => {
    const { store, path } = loadFixtureStore();
    const state = store.load();
    expect(state.settings).not.toHaveProperty("ignoredAddons");
    expect(state.settings).not.toHaveProperty("steamGame");
    for (const addon of state.addons) {
      expect(addon).not.toHaveProperty("autoUpdateEnabled");
    }

    void store.persist();
    const saved = readFileSync(path, "utf-8");
    expect(saved).not.toContain("ignoredAddons");
    expect(saved).not.toContain("autoUpdateEnabled");
    expect(saved).not.toContain("steamGame\"");
  });
});

describe("StateStore migrates the old Steam settings once", () => {
  test("the load that migrates writes the result, so the old keys are gone from the file", () => {
    const { store, path } = loadFixtureStore();
    const migrated = store.load().settings;

    const saved = JSON.parse(readFileSync(path, "utf-8"));
    expect(saved.settings).not.toHaveProperty("steamGame");
    expect(saved.settings).not.toHaveProperty("steamAutoLink");
    expect(saved.settings.steamAddedGames).toEqual(migrated.steamAddedGames);
    expect(new StateStore(path).load().settings).toEqual(migrated);
  });

  test("Show in Steam off from Link detected Steam games off is kept on disk", () => {
    const path = join(mkdtempSync(join(tmpdir(), "state-store-")), "state.json");
    writeFileSync(path, JSON.stringify({ settings: { steamAutoLink: false } }));
    expect(new StateStore(path).load().settings.steamEnabled).toBe(false);
    expect(JSON.parse(readFileSync(path, "utf-8")).settings).toMatchObject({ steamEnabled: false });
  });

  test("a file without the old keys isn't written on load", () => {
    const path = join(mkdtempSync(join(tmpdir(), "state-store-")), "state.json");
    const text = JSON.stringify({ settings: { steamEnabled: true } });
    writeFileSync(path, text);
    new StateStore(path).load();
    expect(readFileSync(path, "utf-8")).toBe(text);
  });
});

describe("StateStore normalizes stored settings (RF-07)", () => {
  test("the update channel: missing or unknown is Stable, Beta is kept", () => {
    const path = join(mkdtempSync(join(tmpdir(), "state-store-")), "state.json");
    writeFileSync(path, JSON.stringify({ settings: {} }));
    expect(new StateStore(path).load().settings.pluginUpdateChannel).toBe("stable");
    writeFileSync(path, JSON.stringify({ settings: { pluginUpdateChannel: "beta" } }));
    expect(new StateStore(path).load().settings.pluginUpdateChannel).toBe("beta");
    writeFileSync(path, JSON.stringify({ settings: { pluginUpdateChannel: "nightly" } }));
    expect(new StateStore(path).load().settings.pluginUpdateChannel).toBe("stable");
  });

  test("Move to Stable after release: off when missing or garbage, a stored choice is kept", () => {
    const path = join(mkdtempSync(join(tmpdir(), "state-store-")), "state.json");
    writeFileSync(path, JSON.stringify({ settings: {} }));
    expect(new StateStore(path).load().settings.pluginMoveToStableAfterRelease).toBe(false);
    writeFileSync(path, JSON.stringify({ settings: { pluginMoveToStableAfterRelease: true } }));
    expect(new StateStore(path).load().settings.pluginMoveToStableAfterRelease).toBe(true);
    writeFileSync(path, JSON.stringify({ settings: { pluginMoveToStableAfterRelease: "yes" } }));
    expect(new StateStore(path).load().settings.pluginMoveToStableAfterRelease).toBe(false);
  });

  test("a stored answer keeps its channel; one from before channels has none", () => {
    const path = join(mkdtempSync(join(tmpdir(), "state-store-")), "state.json");
    const answer = { checkedAt: 123, latestVersion: "0.2.1-beta.3", releaseUrl: null, downloadUrl: null };
    writeFileSync(path, JSON.stringify({ settings: { lastPluginUpdate: { ...answer, channel: "beta" } } }));
    expect(new StateStore(path).load().settings.lastPluginUpdate).toEqual({ ...answer, channel: "beta" });
    writeFileSync(path, JSON.stringify({ settings: { lastPluginUpdate: answer } }));
    expect(new StateStore(path).load().settings.lastPluginUpdate).toEqual(answer);
  });

  test("the PR channel: a PR number is kept; anything else is no PR channel", () => {
    const path = join(mkdtempSync(join(tmpdir(), "state-store-")), "state.json");
    writeFileSync(path, JSON.stringify({ settings: {} }));
    expect(new StateStore(path).load().settings.pluginUpdatePrChannel).toBeNull();
    writeFileSync(path, JSON.stringify({ settings: { pluginUpdatePrChannel: 117 } }));
    expect(new StateStore(path).load().settings.pluginUpdatePrChannel).toBe(117);
    for (const bad of [0, -3, 1.5, "117", true]) {
      writeFileSync(path, JSON.stringify({ settings: { pluginUpdatePrChannel: bad } }));
      expect(new StateStore(path).load().settings.pluginUpdatePrChannel).toBeNull();
    }
  });

  test("a PR channel's stored answer keeps its PR; a broken PR part drops the answer", () => {
    const path = join(mkdtempSync(join(tmpdir(), "state-store-")), "state.json");
    const answer = {
      checkedAt: 123,
      channel: "beta" as const,
      latestVersion: "1.1.2-pr.117.2",
      releaseUrl: "https://github.com/sigboe/wowdeck/pull/117",
      downloadUrl: null,
    };
    const pr = { number: 117, title: "Add PR builds", state: "listed" as const };
    writeFileSync(path, JSON.stringify({ settings: { lastPluginUpdate: { ...answer, pr } } }));
    expect(new StateStore(path).load().settings.lastPluginUpdate).toEqual({ ...answer, pr });
    const untitled = { ...pr, title: null };
    writeFileSync(path, JSON.stringify({ settings: { lastPluginUpdate: { ...answer, pr: untitled } } }));
    expect(new StateStore(path).load().settings.lastPluginUpdate).toEqual({ ...answer, pr: untitled });
    for (const broken of [{ ...pr, number: "117" }, { ...pr, state: "draft" }, { ...pr, title: 4 }, "117"]) {
      writeFileSync(path, JSON.stringify({ settings: { lastPluginUpdate: { ...answer, pr: broken } } }));
      expect(new StateStore(path).load().settings.lastPluginUpdate).toBeNull();
    }
  });

  test("garbage values fall back to their defaults; good ones are kept", () => {
    const path = join(mkdtempSync(join(tmpdir(), "state-store-")), "state.json");
    writeFileSync(
      path,
      JSON.stringify({
        settings: {
          updateToastEnabled: "false",
          autoUpdate: "yes",
          wtfKeepSnapshots: 99,
          steamGame: { appId: -1, name: "x" },
          enabledProviders: "Curse",
          lastAutoUpdate: { at: "soon" },
          newlyUpdatedHours: -5,
          wtfBackupDir: 42,
          selectedInstallationId: "retail-0",
          pluginUpdateToastShownFor: "tomorrow",
          pluginUpdateLastRunVersion: 42,
          pluginUpdateStagedVersion: "1.2.3-rc.1",
          somethingOld: true,
        },
      }),
    );
    const { settings } = new StateStore(path).load();
    expect(settings).toEqual({
      ...defaultSettings(),
      updateToastEnabled: false,
      wtfKeepSnapshots: 10,
      selectedInstallationId: "retail-0",
    });
    expect(settings).not.toHaveProperty("somethingOld");
  });

  test("Choose the WoW version from Play starts on, and only a stored true keeps it on", () => {
    const path = join(mkdtempSync(join(tmpdir(), "state-store-")), "state.json");
    writeFileSync(path, JSON.stringify({ settings: {} }));
    expect(new StateStore(path).load().settings.steamLaunchMenu).toBe(true);
    for (const stored of ["true", 1, null]) {
      writeFileSync(path, JSON.stringify({ settings: { steamLaunchMenu: stored } }));
      expect(new StateStore(path).load().settings.steamLaunchMenu).toBe(false);
    }
  });

  test("the stored release-check answer survives a reload; a broken one costs one extra check, not a wrong answer", () => {
    const good = {
      checkedAt: 1_800_000_000_000,
      latestVersion: "v0.2.0",
      releaseUrl: "https://github.com/sigboe/wowdeck/releases/tag/v0.2.0",
      downloadUrl: null,
    };
    const path = join(mkdtempSync(join(tmpdir(), "state-store-")), "state.json");
    writeFileSync(
      path,
      JSON.stringify({
        settings: {
          lastPluginUpdate: good,
        },
      }),
    );
    const { settings } = new StateStore(path).load();
    // The v is stripped by the normalizer — versions compare without it.
    expect(settings.lastPluginUpdate).toEqual({ ...good, latestVersion: "0.2.0" });

    for (const broken of [
      null,
      "yesterday",
      { checkedAt: "soon", latestVersion: "0.2.0" },
      { checkedAt: 123 },
      { checkedAt: Number.NaN, latestVersion: "0.2.0" },
      { checkedAt: 123, latestVersion: "1.2.3.4" },
    ]) {
      writeFileSync(path, JSON.stringify({ settings: { lastPluginUpdate: broken } }));
      expect(new StateStore(path).load().settings.lastPluginUpdate).toBeNull();
    }

    // URLs are coerced, not fatal: a lost link costs nothing, a guessed
    // version would.
    writeFileSync(
      path,
      JSON.stringify({ settings: { lastPluginUpdate: { checkedAt: 123, latestVersion: "0.2.0", releaseUrl: 7, downloadUrl: [] } } }),
    );
    expect(new StateStore(path).load().settings.lastPluginUpdate).toEqual({
      checkedAt: 123,
      latestVersion: "0.2.0",
      releaseUrl: null,
      downloadUrl: null,
    });
  });

  test("a beta answer and its release notes survive a reload; notes that are not text are dropped", () => {
    const path = join(mkdtempSync(join(tmpdir(), "state-store-")), "state.json");
    const beta = {
      checkedAt: 123,
      latestVersion: "v0.3.1-beta.40",
      releaseUrl: null,
      downloadUrl: null,
      releaseNotes: "## What's changed\n- Get Addons: faster search",
    };
    writeFileSync(path, JSON.stringify({ settings: { lastPluginUpdate: beta, pluginUpdateToastShownFor: "v0.3.1-beta.40" } }));
    const { settings } = new StateStore(path).load();
    expect(settings.lastPluginUpdate).toEqual({ ...beta, latestVersion: "0.3.1-beta.40" });
    expect(settings.pluginUpdateToastShownFor).toBe("0.3.1-beta.40");

    writeFileSync(path, JSON.stringify({ settings: { lastPluginUpdate: { ...beta, releaseNotes: 7 } } }));
    expect(new StateStore(path).load().settings.lastPluginUpdate).not.toHaveProperty("releaseNotes");
    writeFileSync(path, JSON.stringify({ settings: { lastPluginUpdate: { ...beta, latestVersion: "0.3.1-rc.1" } } }));
    expect(new StateStore(path).load().settings.lastPluginUpdate).toBeNull();
  });

  test("the toast gate's shown-version mark survives a reload; anything but a version costs one toast, not a wrong one", () => {
    const path = join(mkdtempSync(join(tmpdir(), "state-store-")), "state.json");
    writeFileSync(path, JSON.stringify({ settings: { pluginUpdateToastShownFor: "v0.2.0" } }));
    // The v is stripped by the normalizer — versions compare without it.
    expect(new StateStore(path).load().settings.pluginUpdateToastShownFor).toBe("0.2.0");

    for (const broken of [null, "banana", "1.2.3.4", 42, "", { version: "0.2.0" }]) {
      writeFileSync(path, JSON.stringify({ settings: { pluginUpdateToastShownFor: broken } }));
      expect(new StateStore(path).load().settings.pluginUpdateToastShownFor).toBeNull();
    }
  });

  test("the release check's failure backoff survives a reload; a broken one costs one early retry, not a silenced check", () => {
    const path = join(mkdtempSync(join(tmpdir(), "state-store-")), "state.json");
    writeFileSync(
      path,
      JSON.stringify({ settings: { pluginUpdateBackoff: { failedAt: 1_800_000_000_000, failures: 2 } } }),
    );
    expect(new StateStore(path).load().settings.pluginUpdateBackoff).toEqual({
      failedAt: 1_800_000_000_000,
      failures: 2,
    });

    // A missing count, a zero count, a broken time: dropped whole rather
    // than half-trusted — the check runs once more instead of never.
    for (const broken of [
      null,
      "soon",
      { failedAt: 123 },
      { failures: 1 },
      { failedAt: Number.NaN, failures: 1 },
      { failedAt: 123, failures: 0 },
      { failedAt: 123, failures: 1.5 },
      { failedAt: 123, failures: "2" },
    ]) {
      writeFileSync(path, JSON.stringify({ settings: { pluginUpdateBackoff: broken } }));
      expect(new StateStore(path).load().settings.pluginUpdateBackoff).toBeNull();
    }
  });
});

describe("StateStore keeps the prefixes Install WoW made", () => {
  test("a registered prefix survives a restart, once per appid", () => {
    const path = join(mkdtempSync(join(tmpdir(), "state-store-")), "state.json");
    const store = new StateStore(path);
    store.addInstallWowPrefix(3434826859);
    store.addInstallWowPrefix(3434826859);

    expect(new StateStore(path).installWowPrefixes()).toEqual([3434826859]);
  });

  test("a file from an older build has none, and a damaged list keeps only appids", () => {
    const path = join(mkdtempSync(join(tmpdir(), "state-store-")), "state.json");
    writeFileSync(path, JSON.stringify({ installations: [], addons: [], settings: {} }));
    expect(new StateStore(path).installWowPrefixes()).toEqual([]);

    writeFileSync(path, JSON.stringify({ installations: [], addons: [], settings: {}, installWowPrefixes: [7, "x", -1, 8] }));
    expect(new StateStore(path).installWowPrefixes()).toEqual([7, 8]);
  });
});

/** A card id as Install WoW writes it in the card's marker. */
const CARD_ID = "5f0c1d2e-8a4b-4c6d-9e7f-0a1b2c3d4e5f";

describe("StateStore keeps the card each card Battle.net's shortcut belongs to (ADR 0025)", () => {
  test("a card is recorded once per shortcut, by its mount, card id and name, and read back after a restart", () => {
    const path = join(mkdtempSync(join(tmpdir(), "state-store-")), "state.json");
    const store = new StateStore(path);
    store.addInstallWowCard(3434826859, "/run/media/deck/WoWCard", CARD_ID, "WoWCard");
    store.addInstallWowCard(3434826859, "/run/media/deck/WoWCard", CARD_ID, "WoWCard");

    expect(new StateStore(path).installWowCards()).toEqual([
      { appId: 3434826859, mount: "/run/media/deck/WoWCard", cardId: CARD_ID, name: "WoWCard" },
    ]);
  });

  test("an entry from before card ids or names keeps its mount and gains neither", () => {
    const path = join(mkdtempSync(join(tmpdir(), "state-store-")), "state.json");
    const cards = [
      { appId: 7, mount: "/run/media/deck/A" },
      { appId: 8, mount: "/run/media/deck/B", cardId: 42, name: 3 },
      { appId: 9, mount: "/run/media/deck/C", cardId: CARD_ID },
    ];
    writeFileSync(path, JSON.stringify({ installations: [], addons: [], settings: {}, installWowCards: cards }));

    expect(new StateStore(path).installWowCards()).toEqual([
      { appId: 7, mount: "/run/media/deck/A" },
      { appId: 8, mount: "/run/media/deck/B" },
      { appId: 9, mount: "/run/media/deck/C", cardId: CARD_ID },
    ]);
  });

  test("a file from an older build has none, and damaged entries are dropped", () => {
    const path = join(mkdtempSync(join(tmpdir(), "state-store-")), "state.json");
    writeFileSync(path, JSON.stringify({ installations: [], addons: [], settings: {} }));
    expect(new StateStore(path).installWowCards()).toEqual([]);

    const cards = [{ appId: 7, mount: "/run/media/deck/A" }, { appId: "x", mount: "/m" }, { appId: 8, mount: "relative" }, 9];
    writeFileSync(path, JSON.stringify({ installations: [], addons: [], settings: {}, installWowCards: cards }));
    expect(new StateStore(path).installWowCards()).toEqual([{ appId: 7, mount: "/run/media/deck/A" }]);
  });
});

describe("StateStore keeps Install WoW's running download (#393)", () => {
  const saved: SavedDownload = {
    appId: 3434826859,
    versionUid: "wow_classic_era",
    folder: "/home/deck/Games/World of Warcraft",
    existed: false,
    sharedExisted: [],
    phase: "downloading",
    percent: 42.5,
    bytes: { done: 1_870_000_000, total: 4_401_709_011 },
    playable: true,
    error: null,
    pausedBy: null,
    folderLost: false,
  };

  test("a saved download survives a restart; clearing it leaves none", () => {
    const path = join(mkdtempSync(join(tmpdir(), "state-store-")), "state.json");
    const store = new StateStore(path);
    expect(store.installWowDownload()).toBeNull();

    store.setInstallWowDownload(saved);
    expect(new StateStore(path).installWowDownload()).toEqual(saved);

    store.setInstallWowDownload(null);
    expect(new StateStore(path).installWowDownload()).toBeNull();
    expect(JSON.parse(readFileSync(path, "utf-8"))).not.toHaveProperty("installWowDownload");
  });

  test("written atomically: a write that fails before its rename leaves the download saved before", () => {
    const path = join(mkdtempSync(join(tmpdir(), "state-store-")), "state.json");
    const fs = new FaultInjectingFs();
    const store = new StateStore(path, fs);
    store.setInstallWowDownload(saved);

    fs.failAt("state.replace");
    store.setInstallWowDownload({ ...saved, phase: "paused" });
    fs.failAt("state.write");
    store.setInstallWowDownload(null);

    expect(new StateStore(path).installWowDownload()).toEqual(saved);
    expect(readdirSync(dirname(path))).toEqual(["state.json"]);
  });

  test("a damaged record is dropped, the rest of the file read as ever", () => {
    const path = join(mkdtempSync(join(tmpdir(), "state-store-")), "state.json");
    writeFileSync(path, JSON.stringify({ installations: [], addons: [], settings: {}, installWowPrefixes: [7], installWowDownload: { ...saved, folder: "wow" } }));
    const store = new StateStore(path);
    expect(store.installWowDownload()).toBeNull();
    expect(store.installWowPrefixes()).toEqual([7]);
  });
});

describe("Install WoW's saved install run (InstallRun)", () => {
  const run: InstallRunRequest = {
    versionUid: "wow_classic_era",
    folder: "/home/deck/Games/World of Warcraft",
    lang: "deDE",
    region: "eu",
    battleNet: 3250576637,
  };

  test("a saved run survives a restart; clearing it leaves none", () => {
    const path = join(mkdtempSync(join(tmpdir(), "state-store-")), "state.json");
    const store = new StateStore(path);
    expect(store.installWowRun()).toBeNull();

    store.setInstallWowRun(run);
    expect(new StateStore(path).installWowRun()).toEqual(run);

    store.setInstallWowRun(null);
    expect(new StateStore(path).installWowRun()).toBeNull();
    expect(JSON.parse(readFileSync(path, "utf-8"))).not.toHaveProperty("installWowRun");
  });

  test("a new Battle.net's run survives a restart with its setup, its card, and whether its setup finished", () => {
    const path = join(mkdtempSync(join(tmpdir(), "state-store-")), "state.json");
    const store = new StateStore(path);
    const setup = {
      branding: { branding: "world-of-warcraft-classic", set: "horde" },
      card: { folder: "/run/media/deck/WoWCard/World of Warcraft", name: "WoWCard" },
    } as const;

    store.setInstallWowRun({ ...run, setup });
    expect(new StateStore(path).installWowRun()).toEqual({ ...run, setup });

    store.setInstallWowRun({ ...run, setup, setUp: true });
    expect(new StateStore(path).installWowRun()).toEqual({ ...run, setup, setUp: true });
  });

  test.each([
    ["a client Install WoW can't download", { ...run, versionUid: "wowt" }],
    ["a folder that isn't absolute", { ...run, folder: "Games" }],
    ["no region", { ...run, region: undefined }],
    ["a setup's branding the catalogue lacks", { ...run, setup: { branding: { branding: "starcraft", set: "main" } } }],
    ["a setup's card with no name", { ...run, setup: { branding: { branding: "battle-net", set: "main" }, card: { folder: "/run/media/deck/WoWCard" } } }],
  ])("a damaged run (%s) is dropped, the rest of the file read as ever", (_, damaged) => {
    const path = join(mkdtempSync(join(tmpdir(), "state-store-")), "state.json");
    writeFileSync(path, JSON.stringify({ installations: [], addons: [], settings: {}, installWowPrefixes: [7], installWowRun: damaged }));
    const store = new StateStore(path);
    expect(store.installWowRun()).toBeNull();
    expect(store.installWowPrefixes()).toEqual([7]);
  });
});
