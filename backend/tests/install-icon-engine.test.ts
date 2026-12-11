/**
 * Install WoW's shortcut icon, on the real engine (install.icon, #411,
 * ADR 0024): saved in the grid folder of the Steam user whose
 * `shortcuts.vdf` holds the shortcut, replayed from SteamGridDB's CDN as
 * recorded on 2026-12-03 (fixtures/install/artwork/record.ts).
 */

import { afterEach, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ShortcutBranding } from "../src/api/contracts";
import { configFromEnv, startEngine } from "../src/engine";
import { ARTWORK_CATALOGUE } from "../src/wow/install/ArtworkCatalogue";
import { ArtworkDownloads } from "../src/wow/install/ArtworkDownloads";
import { NetworkError, type RequestOptions } from "../src/wow/net/network";
import { ICON, VANISHED } from "./fixtures/install/artwork/record";
import { writeShortcuts } from "./helpers/steamShortcuts";
import { type Cassette, type Interaction, ReplayNetwork } from "./providers/cassette";

const BATTLE_NET: ShortcutBranding = { branding: "battle-net", set: "main" };
const APP_ID = 3434826859;

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function recorded(): Promise<Cassette> {
  return (await Bun.file(join(import.meta.dir, "fixtures/install/artwork/cassette.json")).json()) as Cassette;
}

function answer(cassette: Cassette, url: string): Omit<Interaction, "method" | "url"> {
  const { status, response } = cassette.interactions.find((i) => i.url === url)!;
  return response === undefined ? { status } : { status, response };
}

/** The recording with `url` answered as `answer`. */
function answering(cassette: Cassette, url: string, answer: Omit<Interaction, "method" | "url">): Cassette {
  return {
    ...cassette,
    interactions: [...cassette.interactions.filter((i) => i.url !== url), { method: "GET", url, ...answer }],
  };
}

/** Replays the recording, but `unreachable` URLs fail as a dropped connection does; counts each ask. */
class CountingNetwork extends ReplayNetwork {
  readonly asked: string[] = [];
  constructor(
    cassette: Cassette,
    public unreachable: string[] = [],
  ) {
    super(cassette);
  }

  override async getBytes(url: string, options: RequestOptions = {}): Promise<Uint8Array> {
    this.asked.push(url);
    if (this.unreachable.includes(url)) throw new NetworkError(`request to ${url} failed: no connection`, undefined, url);
    return super.getBytes(url, options);
  }
}

/**
 * The engine over a home whose Steam user `owner` has shortcut APP_ID, and
 * user 100 another shortcut (null owner: no user has APP_ID). With `shared`,
 * user 100 has APP_ID too. With `linkedHome`, `~/.steam/steam` is a symlink
 * to `~/.local/share/Steam`, as SteamOS and Jovian set it up. `grid`: the
 * owner's grid folder, where the icon goes.
 */
async function engineWith(
  cassette: Cassette,
  { droidDeck = false, owner = "54679723" as string | null, shared = false, linkedHome = false } = {},
) {
  const root = mkdtempSync(join(tmpdir(), "wowdeck-icon-"));
  roots.push(root);
  const home = join(root, "home");
  const steam = join(home, ".local/share/Steam");
  mkdirSync(steam, { recursive: true });
  writeShortcuts(steam, [
    { appId: 2552495226, name: "Project Ebonhold", exe: "/opt/ebonhold/Wow.exe" },
    ...(shared ? [{ appId: APP_ID, name: "Battle.net", exe: "/bnet/Battle.net Launcher.exe" }] : []),
  ]);
  if (owner) writeShortcuts(steam, [{ appId: APP_ID, name: "Battle.net", exe: "/bnet/Battle.net Launcher.exe" }], owner);
  if (linkedHome) {
    mkdirSync(join(home, ".steam"), { recursive: true });
    symlinkSync(steam, join(home, ".steam/steam"));
  }
  const system = join(root, "system");
  mkdirSync(join(system, "usr/local/bin"), { recursive: true });
  if (droidDeck) {
    const launcher = join(system, "usr/local/bin/droiddeck-store-launch");
    writeFileSync(launcher, "#!/bin/sh\n");
    chmodSync(launcher, 0o755);
  }
  const network = new CountingNetwork(cassette);
  const data = join(root, "data");
  const engine = await startEngine({
    ...configFromEnv({ HOME: home, WOWDECK_DATA_DIR: data }, "9.9.9"),
    systemRoot: system,
    network,
    now: () => Date.UTC(2026, 11, 3),
    out: () => {},
  });
  return { engine, network, steam, data, grid: join(steam, "userdata", owner ?? "54679723", "config/grid") };
}

const ICON_FILE = `${APP_ID}_icon.png`;

test("the set's icon is saved as <appid>_icon.png in the grid folder of the Steam user who has the shortcut", async () => {
  const cassette = await recorded();
  const { engine, network, steam, data, grid } = await engineWith(cassette);

  const answered = await engine.call("install.icon", { appId: APP_ID, branding: BATTLE_NET });

  const path = join(grid, ICON_FILE);
  expect(answered).toEqual({ result: { path }, error: null });
  // The recorded file byte for byte: the catalogue's 256×256 PNG.
  const saved = readFileSync(path);
  expect(saved.toString("base64")).toBe(answer(cassette, ICON).response as string);
  expect([saved.readUInt32BE(16), saved.readUInt32BE(20)]).toEqual([256, 256]);
  expect(readdirSync(grid)).toEqual([ICON_FILE]);
  // Never another user's folder, and nothing in WoWDeck's data folder.
  expect(existsSync(join(steam, "userdata/100/config/grid"))).toBe(false);
  expect(existsSync(join(data, "shortcut-icons"))).toBe(false);
  expect(network.asked).toEqual([ICON]);
});

test("a user reached through both Steam homes (~/.steam/steam links to ~/.local/share/Steam) is one owner, not two", async () => {
  const { engine, grid } = await engineWith(await recorded(), { linkedHome: true });

  const answered = await engine.call("install.icon", { appId: APP_ID, branding: BATTLE_NET });

  expect(answered).toEqual({ result: { path: join(grid, ICON_FILE) }, error: null });
  expect(readdirSync(grid)).toEqual([ICON_FILE]);
});

test("a shortcut no Steam user has is no_shortcut: nothing is fetched or saved", async () => {
  const { engine, network, steam } = await engineWith(await recorded(), { owner: null });

  const answered = await engine.call("install.icon", { appId: APP_ID, branding: BATTLE_NET });

  expect(answered.result).toBeNull();
  expect(answered.error?.code).toBe("no_shortcut");
  expect(network.asked).toEqual([]);
  expect(existsSync(join(steam, "userdata/100/config/grid"))).toBe(false);
});

test("a shortcut two Steam users have is shortcut_ambiguous: no user is guessed, nothing is fetched or saved", async () => {
  const { engine, network, steam, grid } = await engineWith(await recorded(), { shared: true });

  const answered = await engine.call("install.icon", { appId: APP_ID, branding: BATTLE_NET });

  expect(answered.result).toBeNull();
  expect(answered.error?.code).toBe("shortcut_ambiguous");
  expect(network.asked).toEqual([]);
  expect(existsSync(grid)).toBe(false);
  expect(existsSync(join(steam, "userdata/100/config/grid"))).toBe(false);
});

test("saving again replaces the file; a failed download leaves the earlier one as it was", async () => {
  const cassette = await recorded();
  const first = await engineWith(cassette);
  const path = join(first.grid, ICON_FILE);
  await first.engine.call("install.icon", { appId: APP_ID, branding: BATTLE_NET });
  const original = readFileSync(path);

  // Another PNG under the same pinned URL: the file is replaced whole.
  const other = Buffer.concat([original.subarray(0, 8), Buffer.from("another icon")]);
  const replacing = await engineWith(answering(cassette, ICON, { status: 200, response: other.toString("base64") }));
  mkdirSync(replacing.grid, { recursive: true });
  writeFileSync(join(replacing.grid, ICON_FILE), original);
  expect((await replacing.engine.call("install.icon", { appId: APP_ID, branding: BATTLE_NET })).error).toBeNull();
  expect(readFileSync(join(replacing.grid, ICON_FILE))).toEqual(other);
  expect(readdirSync(replacing.grid)).toEqual([ICON_FILE]);

  // A vanished file, an unreachable CDN and bytes that aren't a PNG each keep the earlier icon.
  const failing: [Cassette, string[], string][] = [
    [answering(cassette, ICON, answer(cassette, VANISHED)), [], "artwork_vanished"],
    [cassette, [ICON], "artwork_unreachable"],
    [answering(cassette, ICON, { status: 200, response: Buffer.from("<html>").toString("base64") }), [], "artwork_unexpected"],
  ];
  for (const [answers, unreachable, code] of failing) {
    const { engine, network, grid } = await engineWith(answers);
    network.unreachable = unreachable;
    mkdirSync(grid, { recursive: true });
    writeFileSync(join(grid, ICON_FILE), original);

    const answered = await engine.call("install.icon", { appId: APP_ID, branding: BATTLE_NET });

    expect(answered.result).toBeNull();
    expect(answered.error?.code).toBe(code);
    expect(readFileSync(join(grid, ICON_FILE))).toEqual(original);
    expect(readdirSync(grid)).toEqual([ICON_FILE]);
  }
});

test("a file that can't be written is artwork_unsaved, and leaves nothing behind", async () => {
  const { engine, grid } = await engineWith(await recorded());
  // A folder where the icon goes: the rename onto it fails.
  mkdirSync(join(grid, ICON_FILE), { recursive: true });

  const answered = await engine.call("install.icon", { appId: APP_ID, branding: BATTLE_NET });

  expect(answered.result).toBeNull();
  expect(answered.error?.code).toBe("artwork_unsaved");
  expect(readdirSync(grid)).toEqual([ICON_FILE]);
});

test("only a shortcut appid and a branding's set are taken; nothing is fetched or saved otherwise", async () => {
  const { engine, network, grid } = await engineWith(await recorded());
  const refused = [
    { appId: 0, branding: BATTLE_NET },
    { appId: -1, branding: BATTLE_NET },
    { appId: 1.5, branding: BATTLE_NET },
    { appId: 2 ** 32, branding: BATTLE_NET },
    { appId: "../../evil", branding: BATTLE_NET },
    { appId: APP_ID, branding: { branding: "battle-net", set: "horde" } },
    { appId: APP_ID, branding: { branding: "elsewhere", set: "main" } },
    { appId: APP_ID, branding: null },
  ];
  for (const params of refused) {
    const answered = await engine.call("install.icon", params as never);
    expect(answered.error?.code).toBe("invalid_request");
  }
  expect(network.asked).toEqual([]);
  expect(existsSync(grid)).toBe(false);
});

test("never on DroidDeck", async () => {
  const { engine, network } = await engineWith(await recorded(), { droidDeck: true });

  const answered = await engine.call("install.icon", { appId: APP_ID, branding: BATTLE_NET });

  expect(answered.error?.code).toBe("not_on_droiddeck");
  expect(network.asked).toEqual([]);
});

test("an icon the catalogue pins as anything but a PNG is artwork_unexpected before any download", async () => {
  const { network, grid } = await engineWith(await recorded());
  const set = ARTWORK_CATALOGUE["battle-net"].main!;
  const asked: number[] = [];
  const artwork = new ArtworkDownloads({
    network,
    playOwner: "wowdeck",
    shortcuts: {
      owners: async (appId) => {
        asked.push(appId);
        return [];
      },
    },
    catalogue: () => ({ ...set, icon: { ...set.icon, url: "https://cdn2.steamgriddb.com/icon/0123456789abcdef.jpg" } }),
  });

  const refused = await artwork.icon(APP_ID, BATTLE_NET).catch((err: unknown) => err);

  expect(refused).toMatchObject({ code: "artwork_unexpected" });
  expect(asked).toEqual([]);
  expect(network.asked).toEqual([]);
  expect(existsSync(grid)).toBe(false);
});
