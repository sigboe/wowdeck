/**
 * Install WoW's shortcut icon, on the real engine (install.icon, #411):
 * replayed from SteamGridDB's CDN as recorded on 2026-12-03
 * (fixtures/install/artwork/record.ts).
 */

import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ShortcutBranding } from "../src/api/contracts";
import { configFromEnv, startEngine } from "../src/engine";
import { NetworkError, type RequestOptions } from "../src/wow/net/network";
import { ICON, VANISHED } from "./fixtures/install/artwork/record";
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

async function engineWith(cassette: Cassette, { droidDeck = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "wowdeck-icon-"));
  roots.push(root);
  const home = join(root, "home");
  mkdirSync(join(home, ".local/share/Steam"), { recursive: true });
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
  return { engine, network, icons: join(data, "shortcut-icons") };
}

test("the set's icon is saved in WoWDeck's data folder, one file per shortcut, and its path comes back", async () => {
  const cassette = await recorded();
  const { engine, network, icons } = await engineWith(cassette);

  const answered = await engine.call("install.icon", { appId: APP_ID, branding: BATTLE_NET });

  const path = join(icons, `${APP_ID}.png`);
  expect(answered).toEqual({ result: { path }, error: null });
  // The recorded file byte for byte: the catalogue's 256×256 PNG.
  const saved = readFileSync(path);
  expect(saved.toString("base64")).toBe(answer(cassette, ICON).response as string);
  expect([saved.readUInt32BE(16), saved.readUInt32BE(20)]).toEqual([256, 256]);
  expect(readdirSync(icons)).toEqual([`${APP_ID}.png`]);
  expect(network.asked).toEqual([ICON]);
});

test("saving again replaces the file; a failed download leaves the earlier one as it was", async () => {
  const cassette = await recorded();
  const first = await engineWith(cassette);
  const path = join(first.icons, `${APP_ID}.png`);
  await first.engine.call("install.icon", { appId: APP_ID, branding: BATTLE_NET });
  const original = readFileSync(path);

  // Another PNG under the same pinned URL: the file is replaced whole.
  const other = Buffer.concat([original.subarray(0, 8), Buffer.from("another icon")]);
  const replacing = await engineWith(answering(cassette, ICON, { status: 200, response: other.toString("base64") }));
  mkdirSync(replacing.icons, { recursive: true });
  writeFileSync(join(replacing.icons, `${APP_ID}.png`), original);
  expect((await replacing.engine.call("install.icon", { appId: APP_ID, branding: BATTLE_NET })).error).toBeNull();
  expect(readFileSync(join(replacing.icons, `${APP_ID}.png`))).toEqual(other);
  expect(readdirSync(replacing.icons)).toEqual([`${APP_ID}.png`]);

  // A vanished file, an unreachable CDN and bytes that aren't a PNG each keep the earlier icon.
  const failing: [Cassette, string[], string][] = [
    [answering(cassette, ICON, answer(cassette, VANISHED)), [], "artwork_vanished"],
    [cassette, [ICON], "artwork_unreachable"],
    [answering(cassette, ICON, { status: 200, response: Buffer.from("<html>").toString("base64") }), [], "artwork_unexpected"],
  ];
  for (const [answers, unreachable, code] of failing) {
    const { engine, network, icons } = await engineWith(answers);
    network.unreachable = unreachable;
    mkdirSync(icons, { recursive: true });
    writeFileSync(join(icons, `${APP_ID}.png`), original);

    const answered = await engine.call("install.icon", { appId: APP_ID, branding: BATTLE_NET });

    expect(answered.result).toBeNull();
    expect(answered.error?.code).toBe(code);
    expect(readFileSync(join(icons, `${APP_ID}.png`))).toEqual(original);
    expect(readdirSync(icons)).toEqual([`${APP_ID}.png`]);
  }
});

test("a file that can't be written is artwork_unsaved, and leaves nothing behind", async () => {
  const { engine, icons } = await engineWith(await recorded());
  // A folder where the icon goes: the rename onto it fails.
  mkdirSync(join(icons, `${APP_ID}.png`), { recursive: true });

  const answered = await engine.call("install.icon", { appId: APP_ID, branding: BATTLE_NET });

  expect(answered.result).toBeNull();
  expect(answered.error?.code).toBe("artwork_unsaved");
  expect(readdirSync(icons)).toEqual([`${APP_ID}.png`]);
});

test("only a shortcut appid and a branding's set are taken; nothing is fetched or saved otherwise", async () => {
  const { engine, network, icons } = await engineWith(await recorded());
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
  expect(existsSync(icons)).toBe(false);
});

test("never on DroidDeck", async () => {
  const { engine, network } = await engineWith(await recorded(), { droidDeck: true });

  const answered = await engine.call("install.icon", { appId: APP_ID, branding: BATTLE_NET });

  expect(answered.error?.code).toBe("not_on_droiddeck");
  expect(network.asked).toEqual([]);
});
