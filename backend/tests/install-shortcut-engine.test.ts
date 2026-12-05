/**
 * Install WoW's shortcut read-back on the real engine: after Steam's client
 * API creates the Battle.net shortcut, the frontend asks the engine whether
 * Steam has written it to `shortcuts.vdf` yet (ADR 0021).
 */

import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configFromEnv, startEngine } from "../src/engine";
import { writeShortcuts } from "./helpers/steamShortcuts";
import { loadCassette, ReplayNetwork } from "./providers/cassette";

const NEW_SHORTCUT = 3434826859;
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function engineOverHome() {
  const root = mkdtempSync(join(tmpdir(), "wowdeck-install-shortcut-"));
  roots.push(root);
  const home = join(root, "home");
  const steam = join(home, ".local/share/Steam");
  mkdirSync(steam, { recursive: true });
  const engine = await startEngine({
    ...configFromEnv({ HOME: home, WOWDECK_DATA_DIR: join(root, "data") }, "9.9.9"),
    network: new ReplayNetwork(await loadCassette("wowup-hub")),
    now: () => Date.UTC(2026, 11, 2),
    out: () => {},
  });
  return { engine, steam, home };
}

test("the read-back finds the new shortcut by appid in shortcuts.vdf", async () => {
  const { engine, steam, home } = await engineOverHome();
  const folder = join(home, "Applications/Battle.net");
  const exe = join(folder, "Battle.net Launcher.exe");
  writeShortcuts(steam, [
    { appId: 2552495226, name: "Project Ebonhold", exe: "/opt/ebonhold/Wow.exe" },
    { appId: NEW_SHORTCUT, name: "World of Warcraft Classic", exe, startDir: folder },
  ]);

  expect(await engine.call("install.shortcut", { appId: NEW_SHORTCUT })).toEqual({
    shortcut: { appId: NEW_SHORTCUT, name: "World of Warcraft Classic", exe: `"${exe}"`, startDir: `"${folder}"`, icon: "", launchOptions: "" },
  });
});

test("the read-back gives the launch options Steam saved, so a card's shortcut is checked to name the card's prefix", async () => {
  const { engine, steam } = await engineOverHome();
  const prefix = "/run/media/deck/WoWCard/WoWDeck/prefix";
  const launchOptions = `STEAM_COMPAT_DATA_PATH="${prefix}" %command%`;
  writeShortcuts(steam, [
    { appId: NEW_SHORTCUT, name: "World of Warcraft", exe: `${prefix}/pfx/drive_c/Program Files (x86)/Battle.net/Battle.net Launcher.exe`, launchOptions },
  ]);

  expect((await engine.call("install.shortcut", { appId: NEW_SHORTCUT })).shortcut?.launchOptions).toBe(launchOptions);
});

test("the read-back gives the icon path SetShortcutIcon saved, unquoted as Steam keeps it", async () => {
  const { engine, steam, home } = await engineOverHome();
  const exe = join(home, "Applications/Battle.net/Battle.net Launcher.exe");
  // DEVICE (kaptan, spike #366): Steam saved SetShortcutIcon's path in the shortcut's `icon`.
  const icon = join(home, "homebrew/data/wowdeck/shortcut-icons", `${NEW_SHORTCUT}.png`);
  writeShortcuts(steam, [{ appId: NEW_SHORTCUT, name: "Battle.net", exe, icon }]);

  expect((await engine.call("install.shortcut", { appId: NEW_SHORTCUT })).shortcut?.icon).toBe(icon);
});

test("the read-back reports a shortcut Steam hasn't written as missing", async () => {
  const { engine, steam } = await engineOverHome();
  expect(await engine.call("install.shortcut", { appId: NEW_SHORTCUT })).toEqual({ shortcut: null });

  writeShortcuts(steam, [{ appId: 2552495226, name: "Project Ebonhold", exe: "/opt/ebonhold/Wow.exe" }]);
  expect(await engine.call("install.shortcut", { appId: NEW_SHORTCUT })).toEqual({ shortcut: null });
});

test("a shortcuts.vdf caught mid-write reads as missing, so the frontend retries", async () => {
  const { engine, steam } = await engineOverHome();
  mkdirSync(join(steam, "userdata/100/config"), { recursive: true });
  writeFileSync(join(steam, "userdata/100/config/shortcuts.vdf"), "\0shortcuts\0\x000\0\x02appid\0");
  expect(await engine.call("install.shortcut", { appId: NEW_SHORTCUT })).toEqual({ shortcut: null });
});
