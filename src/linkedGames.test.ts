/// <reference types="bun-types" />
import { beforeEach, describe, expect, mock, test } from "bun:test";
import type { LinkedGame, LinkedGames } from "../backend/src/api/contracts";
import { createFakeEngine, engineFailure, type FakeEngine } from "./testSupport/fakeEngine";

// The module's own toasts go through @decky/api, which needs Decky's loader.
mock.module("@decky/api", () => ({ toaster: { toast: () => {} } }));
const { createLinkedGamesStore } = await import("./linkedGames");

const wow: LinkedGame = { appId: 1, name: "World of Warcraft", source: "found" };
const bnet: LinkedGame = { appId: 2, name: "Battle.net", source: "found" };
const linked = (...games: LinkedGame[]): LinkedGames => ({
  enabled: true,
  games,
  removed: [],
  playOwner: "wowdeck",
});

let fake: FakeEngine;
let toasts: string[];
let store: ReturnType<typeof createLinkedGamesStore>;
beforeEach(() => {
  fake = createFakeEngine();
  toasts = [];
  store = createLinkedGamesStore({ rpc: fake.rpc, toast: (title) => toasts.push(title) });
});

describe("an answer older than linkedGames.changed", () => {
  test("a read doesn't put a removed game back", async () => {
    const read = store.load();
    store.changed(linked(wow));
    await fake.next("linkedGames.get").resolve(linked(wow, bnet));
    await read;
    expect(store.get()).toMatchObject({ loaded: true, games: [wow] });
  });

  test("a change's own answer doesn't undo a later event, and still says it was done", async () => {
    const adding = store.add(bnet);
    store.changed(linked());
    await fake.next("linkedGames.add").resolve(linked(wow, bnet));
    expect(await adding).toBe(true);
    expect(store.get().games).toEqual([]);
    expect(toasts).toEqual(["Added Battle.net"]);
  });

  test("Find games' answer doesn't undo a later event", async () => {
    const finding = store.find();
    store.changed(linked(bnet));
    await fake.next("linkedGames.find").resolve({ ...linked(wow, bnet), found: [wow] });
    await finding;
    expect(store.get().games).toEqual([bnet]);
    expect(toasts).toEqual(["Found World of Warcraft"]);
  });
});

test("an answer with no event since its call is shown", async () => {
  store.changed(linked(wow));
  fake.answers["linkedGames.add"] = linked(wow, bnet);
  await store.add(bnet);
  expect(store.get().games).toEqual([wow, bnet]);
});

test("a failed first read is an error until a later read answers", async () => {
  fake.answers["linkedGames.get"] = engineFailure("engine_exited", "Engine process exited");
  await store.load();
  expect(store.get().loaded).toBe(false);
  expect(store.get().error).not.toBeNull();
  fake.answers["linkedGames.get"] = linked(wow);
  await store.load();
  expect(store.get()).toMatchObject({ loaded: true, error: null, games: [wow] });
});
