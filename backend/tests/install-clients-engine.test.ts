/**
 * Install WoW's installable clients on the real engine (install.clients):
 * each installable client's patch product is checked against Blizzard's
 * patch service, replayed from responses recorded on 2026-12-02
 * (fixtures/install/patch-versions). A retired client is left out, and an
 * unreachable patch service is an error, never an unchecked list.
 */

import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configFromEnv, startEngine } from "../src/engine";
import { NetworkError, type RequestOptions } from "../src/wow/net/network";
import { type Cassette, type Interaction, loadCassette, ReplayNetwork } from "./providers/cassette";

const VERSIONS = (product: string) => `https://us.version.battle.net/v2/products/${product}/versions`;

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function patchVersions(): Promise<Cassette> {
  return (await Bun.file(join(import.meta.dir, "fixtures/install/patch-versions/cassette.json")).json()) as Cassette;
}

/** The recorded answer for `from`, served as `to`'s answer. */
function answerAs(cassette: Cassette, from: string, to: string): Interaction {
  const hit = cassette.interactions.find((i) => i.url === VERSIONS(from));
  if (!hit) throw new Error(`no recording for ${from}`);
  return { ...structuredClone(hit), url: VERSIONS(to) };
}

/** The recording with `product`'s answer replaced. */
function withAnswer(cassette: Cassette, product: string, answer: Interaction): Cassette {
  return {
    ...cassette,
    interactions: [...cassette.interactions.filter((i) => i.url !== VERSIONS(product)), answer],
  };
}

/** Replays the recording, but `unreachable` URLs fail as a dropped connection does. */
class FlakyNetwork extends ReplayNetwork {
  readonly asked: string[] = [];
  constructor(
    cassette: Cassette,
    private unreachable: string[] = [],
  ) {
    super(cassette);
  }

  override async getText(url: string, options: RequestOptions = {}): Promise<string> {
    this.asked.push(url);
    if (this.unreachable.includes(url)) throw new NetworkError(`request to ${url} failed: no connection`, undefined, url);
    return super.getText(url, options);
  }
}

async function engineWith(versions: Cassette, unreachable: string[] = [], { droidDeck = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "wowdeck-install-clients-"));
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
  const hub = await loadCassette("wowup-hub");
  const network = new FlakyNetwork({ ...versions, interactions: [...hub.interactions, ...versions.interactions] }, unreachable);
  const engine = await startEngine({
    ...configFromEnv({ HOME: home, WOWDECK_DATA_DIR: join(root, "data") }, "9.9.9"),
    systemRoot: system,
    network,
    now: () => Date.UTC(2026, 11, 2),
    out: () => {},
  });
  return { engine, network };
}

test("every installable client Blizzard still serves is listed, in client table order", async () => {
  const { engine, network } = await engineWith(await patchVersions());

  expect(await engine.call("install.clients", {})).toEqual({
    result: {
      clients: [
        // Each with the branding a new Battle.net's shortcut for it is created under: its branding's first set.
        { versionUid: "wow", patchProduct: "wow", folder: "_retail_", name: "Retail", branding: { branding: "world-of-warcraft", set: "main" } },
        {
          versionUid: "wow_classic",
          patchProduct: "wow_classic",
          folder: "_classic_",
          name: "Classic",
          branding: { branding: "mists-of-pandaria-classic", set: "main" },
        },
        {
          versionUid: "wow_classic_era",
          patchProduct: "wow_classic_era",
          folder: "_classic_era_",
          name: "Classic Era",
          branding: { branding: "world-of-warcraft-classic", set: "alliance" },
        },
        {
          versionUid: "wow_anniversary",
          patchProduct: "wow_anniversary",
          folder: "_anniversary_",
          name: "Anniversary",
          branding: { branding: "burning-crusade-anniversary", set: "main" },
        },
        {
          versionUid: "wow_forever",
          patchProduct: "wowf",
          folder: "_forever_",
          name: "Forever",
          branding: { branding: "world-of-warcraft-forever", set: "alliance" },
        },
      ],
    },
    error: null,
  });
  // Forever is checked by its patch product; `wow_forever/versions` is a 404.
  expect(network.asked).toContain(VERSIONS("wowf"));
  expect(network.asked).not.toContain(VERSIONS("wow_forever"));
  expect(network.misses).toEqual([]);
});

test("a client whose patch product answers with no build is retired and left out", async () => {
  // wowe3's recorded answer: the header and seqn, no region row.
  const recorded = await patchVersions();
  const { engine } = await engineWith(withAnswer(recorded, "wow_anniversary", answerAs(recorded, "wowe3", "wow_anniversary")));

  const answer = await engine.call("install.clients", {});
  expect(answer.error).toBeNull();
  expect(answer.result?.clients.map((c) => c.versionUid)).toEqual(["wow", "wow_classic", "wow_classic_era", "wow_forever"]);
});

test("a client whose patch product the patch service no longer knows (404) is retired and left out", async () => {
  // wow_classic_era_beta's recorded answer: 404 "No matched data for selector".
  const recorded = await patchVersions();
  const { engine } = await engineWith(withAnswer(recorded, "wowf", answerAs(recorded, "wow_classic_era_beta", "wowf")));

  const answer = await engine.call("install.clients", {});
  expect(answer.error).toBeNull();
  expect(answer.result?.clients.map((c) => c.versionUid)).toEqual([
    "wow",
    "wow_classic",
    "wow_classic_era",
    "wow_anniversary",
  ]);
});

test("an unreachable patch service is an error, not an unchecked list", async () => {
  const { engine } = await engineWith(await patchVersions(), [VERSIONS("wow_classic")]);

  const answer = await engine.call("install.clients", {});
  expect(answer.result).toBeNull();
  expect(answer.error?.code).toBe("versions_unreachable");
});

test("a server error from the patch service is an error too", async () => {
  const recorded = await patchVersions();
  const { engine } = await engineWith(
    withAnswer(recorded, "wow", { method: "GET", url: VERSIONS("wow"), status: 503 }),
  );

  expect((await engine.call("install.clients", {})).error?.code).toBe("versions_unreachable");
});

test("an answer that isn't a versions table (a captive portal's page) is an error", async () => {
  const recorded = await patchVersions();
  const { engine } = await engineWith(
    withAnswer(recorded, "wow_classic_era", {
      method: "GET",
      url: VERSIONS("wow_classic_era"),
      status: 200,
      response: "<html><body>Sign in to the hotel Wi-Fi</body></html>",
    }),
  );

  expect((await engine.call("install.clients", {})).error?.code).toBe("versions_unreachable");
});

test("DroidDeck sets up its own clients, so nothing is listed there", async () => {
  const { engine, network } = await engineWith(await patchVersions(), [], { droidDeck: true });

  expect((await engine.call("install.clients", {})).error?.code).toBe("not_on_droiddeck");
  expect(network.asked).toEqual([]);
});
