/// <reference types="bun-types" />
import { expect, mock, test } from "bun:test";
import { defaultSettings } from "../backend/src/wow/storage/settings";
import { createInstallDownload } from "./installDownload";
import { createSettingsStore } from "./settingsStore";
import { createStartupReads } from "./startupReads";
import { createFakeEngine, engineFailure, settle } from "./testSupport/fakeEngine";

// linkedGames' own toasts go through @decky/api, which needs Decky's loader.
mock.module("@decky/api", () => ({ toaster: { toast: () => {} } }));
const { createLinkedGamesStore } = await import("./linkedGames");

test("asking again reads only what has no answer yet", async () => {
  const fake = createFakeEngine({
    "settings.get": engineFailure("engine_exited"),
    "linkedGames.get": engineFailure("engine_exited"),
    "install.downloadState": { download: null },
  });
  const settings = createSettingsStore({
    get: async () => (await fake.rpc("settings.get")).settings,
    set: async (patch) => (await fake.rpc("settings.set", { settings: patch })).settings,
    toast: () => {},
  });
  const linkedGames = createLinkedGamesStore({ rpc: fake.rpc, toast: () => {} });
  const installDownload = createInstallDownload({ rpc: fake.rpc, events: { on: () => () => {} } });
  const read = createStartupReads({ settings, linkedGames, installDownload });
  const asked = () => fake.calls.splice(0).map((c) => c.method);

  read();
  await settle();
  expect(asked()).toEqual(["settings.get", "linkedGames.get", "install.downloadState"]);
  expect([settings.get().loaded, linkedGames.get().loaded]).toEqual([false, false]);

  fake.answers["settings.get"] = { settings: defaultSettings() };
  fake.answers["linkedGames.get"] = {
    enabled: true,
    games: [],
    removed: [],
    playOwner: "wowdeck",
  };
  read();
  await settle();
  expect(asked()).toEqual(["settings.get", "linkedGames.get"]);
  expect([settings.get().loaded, linkedGames.get().loaded]).toEqual([true, true]);

  read();
  await settle();
  expect(asked()).toEqual([]);
});
