/**
 * make check-artwork (#412), replayed from SteamGridDB's answers for the
 * whole catalogue as recorded on the date in the fixture
 * (`make check-artwork RECORD=tools/fixtures/check-artwork.json`). Failures
 * are the recorded answers with one thing changed, or answers recorded for
 * a made-up id and a made-up file.
 */

import { expect, test } from "bun:test";
import { join } from "node:path";
import { ARTWORK_CATALOGUE } from "../backend/src/wow/install/ArtworkCatalogue";
import {
  type Answer,
  type ArtworkHttp,
  imageAnswer,
  issueBody,
  MADE_UP_ASSET,
  MADE_UP_FILE,
  type Recording,
  replaying,
  run,
} from "./check-artwork";

async function recording(): Promise<Recording> {
  return (await Bun.file(join(import.meta.dir, "fixtures/check-artwork.json")).json()) as Recording;
}

/** Runs the check on the recorded answers, `changes` replacing some; counts every ask. */
async function check(changes: Record<string, Answer> = {}) {
  const recorded = await recording();
  const replay = replaying({ ...recorded, answers: { ...recorded.answers, ...changes } });
  const asked: string[] = [];
  const http: ArtworkHttp = {
    get: (url, kind) => {
      asked.push(url);
      return replay.get(url, kind);
    },
  };
  let out = "";
  const { code } = await run(http, (text) => (out += text));
  return { code, out, asked };
}

test("the catalogue as recorded resolves: nothing listed, exit 0", async () => {
  const { code, out } = await check();
  expect(out).toBe("Every pinned image resolves.\n");
  expect(code).toBe(0);
});

test("asks once per pinned file and once per SteamGridDB id, however many sets share them", async () => {
  const { asked } = await check();
  expect(new Set(asked).size).toBe(asked.length);
  const pins = Object.values(ARTWORK_CATALOGUE).flatMap((sets) => Object.values(sets).flatMap((s) => Object.values(s!)));
  expect(asked).toContain("https://www.steamgriddb.com/api/public/asset/grid/200485");
  expect(asked.length).toBe(new Set(pins.map((p) => p.url)).size + new Set(pins.map((p) => `${p.assetType}/${p.id}`)).size);
});

const ANSWER = "https://www.steamgriddb.com/api/public/asset";
/** Classic's wide grid: one image, pinned in both the Alliance and the Horde set. */
const CLASSIC_WIDE = ARTWORK_CATALOGUE["world-of-warcraft-classic"].alliance!.wideGrid;
const BATTLE_NET_HERO = ARTWORK_CATALOGUE["battle-net"].main!.hero;

test("a pinned file that is gone lists every entry pinning it, and exits 1", async () => {
  const recorded = await recording();
  const { code, out } = await check({ [CLASSIC_WIDE.url]: recorded.answers[MADE_UP_FILE]! });
  expect(out).toBe(
    "2 pinned images vanished or changed:\n" +
      "world-of-warcraft-classic alliance wideGrid 200485: the pinned file answers HTTP 404\n" +
      "world-of-warcraft-classic horde wideGrid 200485: the pinned file answers HTTP 404\n",
  );
  expect(code).toBe(1);
});

test("an id SteamGridDB no longer has is listed", async () => {
  const recorded = await recording();
  const { code, out } = await check({ [`${ANSWER}/hero/136576`]: recorded.answers[MADE_UP_ASSET]! });
  expect(out).toBe("1 pinned image vanished or changed:\nbattle-net main hero 136576: SteamGridDB no longer has this id\n");
  expect(code).toBe(1);
});

/** The recorded asset lookup for `pin`, with `change` applied to its asset. */
async function assetChanged(pin: { assetType: string; id: number }, change: Record<string, unknown>) {
  const url = `${ANSWER}/${pin.assetType}/${pin.id}`;
  const recorded = (await recording()).answers[url] as { status: number; json: { data: { asset: object } } };
  const json = structuredClone(recorded.json);
  json.data.asset = { ...json.data.asset, ...change };
  return { [url]: { status: recorded.status, json } };
}

test("an id SteamGridDB marks deleted is listed", async () => {
  const { out } = await check(await assetChanged(BATTLE_NET_HERO, { is_deleted: true }));
  expect(out).toEndWith("battle-net main hero 136576: deleted on SteamGridDB\n");
});

test("an id whose file moved is listed with its new URL", async () => {
  const moved = "https://cdn2.steamgriddb.com/hero/ffffffffffffffffffffffffffffffff.png";
  const { out } = await check(await assetChanged(BATTLE_NET_HERO, { url: moved }));
  expect(out).toEndWith(`battle-net main hero 136576: its URL is now ${moved}\n`);
});

test("a grid whose size changed says which slot it fits now", async () => {
  const { out } = await check(await assetChanged(CLASSIC_WIDE, { width: 600, height: 900 }));
  expect(out).toBe(
    "2 pinned images vanished or changed:\n" +
      "world-of-warcraft-classic alliance wideGrid 200485: its size is now 600×900, pinned 460×215, which fits the grid slot\n" +
      "world-of-warcraft-classic horde wideGrid 200485: its size is now 600×900, pinned 460×215, which fits the grid slot\n",
  );
});

test("a hero whose size changed is listed with both sizes", async () => {
  const { out } = await check(await assetChanged(BATTLE_NET_HERO, { width: 1920, height: 620 }));
  expect(out).toEndWith("battle-net main hero 136576: its size is now 1920×620, pinned 3840×1240\n");
});

test("an icon stored as .ico is pinned by its 256×256 PNG, and is listed once that PNG is gone", async () => {
  const icon = ARTWORK_CATALOGUE["battle-net"].main!.icon;
  expect(icon.url).toEndWith("/32/256x256.png");
  const { out } = await check(await assetChanged(icon, { extra_data: { 32: { 128: "https://cdn2.steamgriddb.com/icon/x/32/128x128.png" } } }));
  expect(out).toMatch(/^battle-net main icon 7238: its URL is now https:\/\/cdn2\.steamgriddb\.com\/icon\/.+\.ico$/m);
});

test("a pinned file that isn't the image its URL names is listed", async () => {
  const html = Buffer.from("<!DOCTYPE html><html>").toString("base64");
  const { out } = await check({ [BATTLE_NET_HERO.url]: { status: 200, head: html } });
  expect(out).toEndWith("battle-net main hero 136576: the pinned file is not a PNG image\n");
});

/** The engine's download cap (ArtworkDownloads.ts): 10 MiB. */
const CAP = 10 * 1024 * 1024;

test("a pinned file larger than the engine downloads is listed; one at the cap is not", async () => {
  const recorded = (await recording()).answers[BATTLE_NET_HERO.url] as { status: number; head: string };
  expect((await check({ [BATTLE_NET_HERO.url]: { ...recorded, size: CAP } })).code).toBe(0);

  const { code, out } = await check({ [BATTLE_NET_HERO.url]: { ...recorded, size: CAP + 1 } });
  expect(out).toEndWith("battle-net main hero 136576: the pinned file is 10485761 bytes, over the 10485760 Install WoW downloads\n");
  expect(code).toBe(1);
});

/** A PNG's first bytes, then `length` bytes more. */
function png(length: number): Uint8Array {
  const bytes = new Uint8Array(8 + length);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return bytes;
}

/** A body sent in 1 MiB chunks, so no Content-Length comes with it. */
function streamed(bytes: Uint8Array): ReadableStream<Uint8Array> {
  let at = 0;
  return new ReadableStream({
    pull(controller) {
      if (at >= bytes.length) return controller.close();
      controller.enqueue(bytes.subarray(at, at + 1024 * 1024));
      at += 1024 * 1024;
    },
  });
}

test("a file's size is its Content-Length, or the bytes read when it has none", async () => {
  const declared = await imageAnswer(new Response(streamed(png(100)), { headers: { "content-length": String(CAP + 1) } }));
  expect(declared.size).toBe(CAP + 1);
  expect(Buffer.from(declared.body.subarray(0, 8))).toEqual(Buffer.from(png(0)));

  const small = await imageAnswer(new Response(streamed(png(100))));
  expect(small.size).toBe(108);

  const large = await imageAnswer(new Response(streamed(png(CAP + 5 * 1024 * 1024))));
  expect(large.size).toBeGreaterThan(CAP);
  expect(large.body.length).toBe(16);
});

test("no answer, or an error answer from the lookup, is listed with what happened", async () => {
  const { out } = await check({
    [BATTLE_NET_HERO.url]: { error: "timed out" },
    [`${ANSWER}/hero/136576`]: { status: 503, text: "Service Unavailable" },
  });
  expect(out).toEndWith(
    "battle-net main hero 136576: the pinned file didn't answer (timed out); SteamGridDB's asset lookup answers HTTP 503\n",
  );
});

test("the weekly issue's body starts with the marker the workflow finds it by and lists each entry", () => {
  const body = issueBody([
    { branding: "battle-net", set: "main", slot: "hero", id: 136576, assetType: "hero", reasons: ["deleted on SteamGridDB"] },
  ]);
  expect(body.split("\n")[0]).toBe("<!-- check-artwork -->");
  expect(body).toContain("| battle-net | main | hero | [136576](https://www.steamgriddb.com/hero/136576) | deleted on SteamGridDB |");
});
