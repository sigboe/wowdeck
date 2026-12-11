/**
 * Install WoW's artwork download, on the real engine (install.artwork):
 * replayed from SteamGridDB's CDN as recorded on 2026-12-03
 * (fixtures/install/artwork/record.ts).
 */

import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ShortcutBranding } from "../src/api/contracts";
import { configFromEnv, startEngine } from "../src/engine";
import { ARTWORK_CATALOGUE, type ArtworkSlots, artworkFor } from "../src/wow/install/ArtworkCatalogue";
import { ArtworkDownloads } from "../src/wow/install/ArtworkDownloads";
import { NetworkError, type RequestOptions } from "../src/wow/net/network";
import { PRESENT, VANISHED } from "./fixtures/install/artwork/record";
import { type Cassette, type Interaction, ReplayNetwork } from "./providers/cassette";

const BATTLE_NET: ShortcutBranding = { branding: "battle-net", set: "main" };
const CLASSIC_HORDE: ShortcutBranding = { branding: "world-of-warcraft-classic", set: "horde" };
/** The Classic Alliance hero, pinned as a JPEG. */
const CLASSIC_ALLIANCE_HERO = ARTWORK_CATALOGUE["world-of-warcraft-classic"].alliance!.hero.url;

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

async function engineWith(cassette: Cassette, unreachable: string[] = [], { droidDeck = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "wowdeck-artwork-"));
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
  const network = new CountingNetwork(cassette, unreachable);
  const engine = await startEngine({
    ...configFromEnv({ HOME: home, WOWDECK_DATA_DIR: join(root, "data") }, "9.9.9"),
    systemRoot: system,
    network,
    now: () => Date.UTC(2026, 11, 3),
    out: () => {},
  });
  return { engine, network };
}

test("a pinned image comes back as the file's bytes, in the format the catalogue pins", async () => {
  const cassette = await recorded();
  const { engine, network } = await engineWith(cassette);

  const answered = await engine.call("install.artwork", { branding: BATTLE_NET, slot: "logo" });

  expect(answered).toEqual({
    result: { image: { slot: "logo", format: "png", base64: answer(cassette, PRESENT).response as string } },
    error: null,
  });
  // The recorded file is the PNG the catalogue pins: 1440×220 in its IHDR.
  const bytes = Buffer.from(answered.result!.image.base64, "base64");
  expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([1440, 220]);
  expect(network.asked).toEqual([PRESENT]);
  expect(network.misses).toEqual([]);
});

test("each call downloads again: nothing is kept", async () => {
  const { engine, network } = await engineWith(await recorded());

  await engine.call("install.artwork", { branding: BATTLE_NET, slot: "logo" });
  await engine.call("install.artwork", { branding: BATTLE_NET, slot: "logo" });

  expect(network.asked).toEqual([PRESENT, PRESENT]);
});

test("a vanished file (the CDN's 404) is artwork_vanished", async () => {
  const cassette = await recorded();
  const { engine } = await engineWith(answering(cassette, PRESENT, answer(cassette, VANISHED)));

  const answered = await engine.call("install.artwork", { branding: BATTLE_NET, slot: "logo" });

  expect(answered.result).toBeNull();
  expect(answered.error?.code).toBe("artwork_vanished");
});

test("an unreachable CDN is artwork_unreachable", async () => {
  const { engine } = await engineWith(await recorded(), [PRESENT]);

  const answered = await engine.call("install.artwork", { branding: BATTLE_NET, slot: "logo" });

  expect(answered.result).toBeNull();
  expect(answered.error?.code).toBe("artwork_unreachable");
});

test("bytes that aren't an image of the pinned type are artwork_unexpected, never handed on", async () => {
  const cassette = await recorded();
  const png = answer(cassette, PRESENT).response as string;
  const broken: [ShortcutBranding, "logo" | "hero", string][] = [
    // A page instead of the file.
    [BATTLE_NET, "logo", Buffer.from("<html>Not found</html>").toString("base64")],
    // A JPEG where the catalogue pins a PNG.
    [BATTLE_NET, "logo", Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46]).toString("base64")],
    // A PNG where the catalogue pins a JPEG.
    [{ branding: "world-of-warcraft-classic", set: "alliance" }, "hero", png],
    // Nothing at all.
    [BATTLE_NET, "logo", ""],
  ];
  for (const [branding, slot, base64] of broken) {
    const url = ARTWORK_CATALOGUE[branding.branding][branding.set]![slot].url;
    const { engine } = await engineWith(answering(cassette, url, { status: 200, response: base64 }));

    const answered = await engine.call("install.artwork", { branding, slot });

    expect(answered.result).toBeNull();
    expect(answered.error?.code).toBe("artwork_unexpected");
  }
});

test("a JPEG the catalogue pins as one comes back as jpg", async () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]).toString("base64");
  const { engine } = await engineWith(answering(await recorded(), CLASSIC_ALLIANCE_HERO, { status: 200, response: jpeg }));

  const answered = await engine.call("install.artwork", {
    branding: { branding: "world-of-warcraft-classic", set: "alliance" },
    slot: "hero",
  });

  expect(answered.result?.image).toEqual({ slot: "hero", format: "jpg", base64: jpeg });
});

test("the icon is handed out too, to show on the branding page, as the PNG the catalogue pins", async () => {
  const cassette = await recorded();
  const icon = artworkFor(BATTLE_NET)!.icon.url;
  const { engine, network } = await engineWith(answering(cassette, icon, answer(cassette, PRESENT)));

  const answered = await engine.call("install.artwork", { branding: BATTLE_NET, slot: "icon" });

  expect(answered.result?.image).toMatchObject({ slot: "icon", format: "png" });
  expect(network.asked).toEqual([icon]);
});

test("only the catalogue's images are fetched: a set the branding lacks or an unknown slot is refused", async () => {
  const { engine, network } = await engineWith(await recorded());
  const refused = [
    { branding: { branding: "battle-net", set: "horde" }, slot: "logo" },
    { branding: CLASSIC_HORDE, slot: "https://example.com/x.png" },
    { branding: { branding: "elsewhere", set: "main" }, slot: "grid" },
    { branding: null, slot: "grid" },
  ];
  for (const params of refused) {
    const answered = await engine.call("install.artwork", params as never);
    expect(answered.error?.code).toBe("invalid_request");
  }
  expect(network.asked).toEqual([]);
});

test("never on DroidDeck", async () => {
  const { engine, network } = await engineWith(await recorded(), [], { droidDeck: true });

  const answered = await engine.call("install.artwork", { branding: BATTLE_NET, slot: "logo" });

  expect(answered.error?.code).toBe("not_on_droiddeck");
  expect(network.asked).toEqual([]);
});

/** Battle.net's set with `slot` pinned to `url`: a catalogue entry that is neither PNG nor JPEG. */
function misPinned(slot: keyof ArtworkSlots, url: string): ArtworkSlots {
  const set = ARTWORK_CATALOGUE["battle-net"].main!;
  return { ...set, [slot]: { ...set[slot], url } };
}

test("a catalogue entry pinned to neither a PNG nor a JPEG is artwork_unexpected, and nothing is fetched", async () => {
  const network = new CountingNetwork(await recorded());
  const artwork = new ArtworkDownloads({
    network,
    playOwner: "wowdeck",
    shortcuts: { owners: async () => [] },
    catalogue: () => misPinned("grid", "https://cdn2.steamgriddb.com/grid/0123456789abcdef.webp"),
  });

  const refused = await artwork.image(BATTLE_NET, "grid").catch((err: unknown) => err);

  expect(refused).toMatchObject({ code: "artwork_unexpected" });
  expect(network.asked).toEqual([]);
});
