/**
 * The room an installable client needs, on the real engine
 * (install.clientSize): read from Blizzard's public patch data, replayed
 * from answers recorded on 2026-12-03 (fixtures/install/client-size, whose
 * record.ts printed the per-language totals the figures below come from).
 */

import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configFromEnv, startEngine } from "../src/engine";
import { NetworkError, type RequestOptions } from "../src/wow/net/network";
import { type Cassette, type Interaction, ReplayNetwork } from "./providers/cassette";

const VERSIONS = (product: string) => `https://us.version.battle.net/v2/products/${product}/versions`;
const CDN = "https://us.cdn.blizzard.com/tpr/wow";
const ERA_BUILD_CONFIG = `${CDN}/config/56/04/5604ce35a8644bdcf0e26c1daf979c15`;
const ERA_SIZE_MANIFEST = `${CDN}/data/c5/17/c517386baa8a32c87ff1ef01501a92e4`;

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function recorded(): Promise<Cassette> {
  return (await Bun.file(join(import.meta.dir, "fixtures/install/client-size/cassette.json")).json()) as Cassette;
}

/** The recording with the answer for `url` replaced. */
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

  #ask(url: string): void {
    this.asked.push(url);
    if (this.unreachable.includes(url)) throw new NetworkError(`request to ${url} failed: no connection`, undefined, url);
  }

  override async getText(url: string, options: RequestOptions = {}): Promise<string> {
    this.#ask(url);
    return super.getText(url, options);
  }

  override async getBytes(url: string, options: RequestOptions = {}): Promise<Uint8Array> {
    this.#ask(url);
    return super.getBytes(url, options);
  }
}

async function engineWith(cassette: Cassette, unreachable: string[] = [], { droidDeck = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "wowdeck-client-size-"));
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

test("each installable client needs the most any language takes on Windows, with 5 % to spare", async () => {
  const { engine, network } = await engineWith(await recorded());

  // The largest language's total (record.ts printed them): Retail zhCN
  // 137488655347, Mists zhCN 23298274897, Classic Era ptBR 5240661718,
  // Anniversary ptBR 6834047326, Forever ptBR 51654396841; each × 1.05,
  // rounded up.
  const expected: Record<string, number> = {
    wow: 144363088115,
    wow_classic: 24463188642,
    wow_classic_era: 5502694804,
    wow_anniversary: 7175749693,
    wow_forever: 54237116684,
  };
  for (const [versionUid, needsUpTo] of Object.entries(expected)) {
    expect(await engine.call("install.clientSize", { versionUid })).toEqual({
      result: { size: { versionUid, needsUpTo } },
      error: null,
    });
  }
  // Forever's patch product is wowf.
  expect(network.asked).toContain(VERSIONS("wowf"));
  expect(network.misses).toEqual([]);
});

test("the same build's size manifest is fetched once; the versions are asked each time", async () => {
  const { engine, network } = await engineWith(await recorded());

  await engine.call("install.clientSize", { versionUid: "wow_classic_era" });
  const again = await engine.call("install.clientSize", { versionUid: "wow_classic_era" });

  expect(again.result?.size.needsUpTo).toBe(5502694804);
  expect(network.asked.filter((url) => url === VERSIONS("wow_classic_era"))).toHaveLength(2);
  expect(network.asked.filter((url) => url === ERA_SIZE_MANIFEST)).toHaveLength(1);
});

test("an unreachable patch service or CDN is an error, never a guess", async () => {
  for (const url of [VERSIONS("wow_classic_era"), ERA_BUILD_CONFIG, ERA_SIZE_MANIFEST]) {
    const { engine } = await engineWith(await recorded(), [url]);

    const answer = await engine.call("install.clientSize", { versionUid: "wow_classic_era" });

    expect(answer.result).toBeNull();
    expect(answer.error?.code).toBe("patch_unreachable");
  }
});

test("a failed read is not kept: the next ask reads again", async () => {
  const cassette = await recorded();
  const { engine, network } = await engineWith(cassette, [ERA_SIZE_MANIFEST]);
  expect((await engine.call("install.clientSize", { versionUid: "wow_classic_era" })).error?.code).toBe(
    "patch_unreachable",
  );

  network.asked.length = 0;
  network.unreachable = [];
  const answer = await engine.call("install.clientSize", { versionUid: "wow_classic_era" });

  expect(answer.result?.size.needsUpTo).toBe(5502694804);
});

test("an answer that isn't what the patch data looks like is an error, never a guess", async () => {
  const cassette = await recorded();
  const config = cassette.interactions.find((i) => i.url === ERA_BUILD_CONFIG)!.response as string;
  const broken: Cassette[] = [
    // A captive portal's page instead of the versions table.
    answering(cassette, VERSIONS("wow_classic_era"), { status: 200, response: "<html>Sign in to the Wi-Fi</html>" }),
    // A product that lists no build any more.
    answering(cassette, VERSIONS("wow_classic_era"), {
      status: 200,
      response: "Region!STRING:0|BuildConfig!HEX:16|CDNConfig!HEX:16|KeyRing!HEX:16|BuildId!DEC:4|VersionsName!String:0|ProductConfig!HEX:16\n## seqn = 1\n",
    }),
    // A build config without the size manifest.
    answering(cassette, ERA_BUILD_CONFIG, { status: 200, response: config.replace(/^size = .*$/m, "") }),
    // A size manifest that isn't one.
    answering(cassette, ERA_SIZE_MANIFEST, { status: 200, response: Buffer.from("BLTE\0\0\0\0Nnot a manifest").toString("base64") }),
    // Not BLTE at all.
    answering(cassette, ERA_SIZE_MANIFEST, { status: 200, response: Buffer.from("<html></html>").toString("base64") }),
  ];
  for (const cassette of broken) {
    const { engine } = await engineWith(cassette);

    const answer = await engine.call("install.clientSize", { versionUid: "wow_classic_era" });

    expect(answer.result).toBeNull();
    expect(answer.error?.code).toBe("patch_unexpected");
  }
});

test("only an installable client is read, and never on DroidDeck", async () => {
  const { engine, network } = await engineWith(await recorded());
  expect((await engine.call("install.clientSize", { versionUid: "wow_classic_ptr" })).error?.code).toBe(
    "not_installable",
  );
  expect(network.asked).toEqual([]);

  const droid = await engineWith(await recorded(), [], { droidDeck: true });
  expect((await droid.engine.call("install.clientSize", { versionUid: "wow" })).error?.code).toBe("not_on_droiddeck");
});
