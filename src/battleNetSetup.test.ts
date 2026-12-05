import { describe, expect, test } from "bun:test";
import type { InstallStep, SavedShortcut, ShortcutBranding } from "../backend/src/api/contracts";
import { createBattleNetSetup } from "./battleNetSetup";
import type { ShortcutResult } from "./battleNetShortcut";
import { createEventRouter } from "./engineLink";
import { createFakeEngine, settle, type Answers } from "./testSupport/fakeEngine";

const APP_ID = 3434826859;
/** The branding named "Battle.net" (Brandings.ts). */
const BATTLE_NET: ShortcutBranding = { branding: "battle-net", set: "main" };
const CARD = { folder: "/run/media/deck/WoWCard/World of Warcraft", name: "WoWCard" };
const SAVED: SavedShortcut = {
  appId: APP_ID,
  name: "Battle.net",
  exe: '"x"',
  startDir: '"y"',
  icon: "",
  launchOptions: "",
};

function setup(answers: Answers = {}, created: ShortcutResult = { ok: true, shortcut: SAVED }) {
  const fake = createFakeEngine({
    "install.setupBattleNet": { result: { appId: APP_ID }, error: null },
    "install.setupJob": { job: null },
    ...answers,
  });
  const router = createEventRouter();
  fake.subscribe(router.dispatch);
  const shortcutCalls: string[] = [];
  const flow = createBattleNetSetup({
    rpc: fake.rpc,
    events: router,
    shortcut: {
      create: async (request) => {
        shortcutCalls.push(
          `create ${request.name}${request.card ? ` on ${request.card.name}` : ""}`,
        );
        return created;
      },
      remove: (appId) => void shortcutCalls.push(`remove ${appId}`),
    },
  });
  const progress = (step: InstallStep, status: "running" | "done" | "failed") =>
    fake.emit({ event: "install.progress", params: { appId: APP_ID, step, status } });
  const complete = (error: { code: string; message: string } | null) =>
    fake.emit({ event: "install.setupCompleted", params: { appId: APP_ID, error } });
  return { fake, flow, shortcutCalls, progress, complete };
}

describe("setting up a new Battle.net, once the player confirmed", () => {
  test("creates the shortcut, then has the engine set Battle.net up in it", async () => {
    const { fake, flow, shortcutCalls } = setup();

    await flow.start({ branding: BATTLE_NET, lang: "deDE" });

    expect(shortcutCalls).toEqual(["create Battle.net"]);
    expect(fake.paramsOf("install.setupBattleNet")).toEqual([
      { appId: APP_ID, lang: "deDE", branding: BATTLE_NET },
    ]);
    expect(flow.get()).toEqual({ phase: "running", step: "shortcut" });
  });

  test("walks through the engine's steps to ready", async () => {
    const { flow, progress, complete } = setup();
    const seen: string[] = [];
    flow.subscribe(() => {
      const view = flow.get();
      seen.push(view.phase === "running" ? view.step : view.phase);
    });

    await flow.start({ branding: BATTLE_NET });
    for (const step of ["shortcut", "prefix", "installer", "setup", "stop"] as const) {
      progress(step, "running");
      progress(step, "done");
    }
    complete(null);

    expect([...new Set(seen)]).toEqual([
      "shortcut",
      "prefix",
      "installer",
      "setup",
      "stop",
      "ready",
    ]);
    expect(flow.get()).toEqual({ phase: "ready", appId: APP_ID });
  });

  test("events for another shortcut don't move it", async () => {
    const { fake, flow } = setup();

    await flow.start({ branding: BATTLE_NET });
    fake.emit({
      event: "install.progress",
      params: { appId: 1, step: "setup", status: "running" },
    });
    fake.emit({ event: "install.setupCompleted", params: { appId: 1, error: null } });

    expect(flow.get()).toEqual({ phase: "running", step: "shortcut" });
  });

  test("a failed step says what went wrong in plain words and removes the new shortcut", async () => {
    const { flow, shortcutCalls, progress, complete } = setup();

    await flow.start({ branding: BATTLE_NET });
    progress("installer", "running");
    progress("installer", "failed");
    complete({
      code: "installer_failed",
      message: "Couldn't download the Battle.net installer: HTTP 503",
    });

    expect(flow.get()).toEqual({
      phase: "failed",
      reason: "Couldn't download Blizzard's installer. Check your connection and try again.",
    });
    expect(shortcutCalls).toEqual(["create Battle.net", `remove ${APP_ID}`]);
  });

  test.each([
    [
      "runtime_missing",
      "Steam Linux Runtime 4 isn't installed. Install it from your Steam library, then try again.",
    ],
    [
      "proton_missing",
      "Proton Experimental isn't installed. Install it from your Steam library, then try again.",
    ],
    ["setup_timeout", "Blizzard's installer didn't finish."],
    ["shortcut_missing", "Steam didn't keep the Battle.net shortcut."],
  ])("%s reads as a reason a player can act on", async (code, reason) => {
    const { flow, complete } = setup();

    await flow.start({ branding: BATTLE_NET });
    complete({ code, message: "engine words" });

    expect(flow.get()).toEqual({ phase: "failed", reason });
  });

  test("a shortcut Steam wouldn't create fails before the engine is asked", async () => {
    const { fake, flow } = setup(
      {},
      { ok: false, error: "Couldn't create the Battle.net shortcut" },
    );

    await flow.start({ branding: BATTLE_NET });

    expect(flow.get()).toEqual({
      phase: "failed",
      reason: "Steam didn't keep the Battle.net shortcut.",
    });
    expect(fake.paramsOf("install.setupBattleNet")).toEqual([]);
  });

  test("a setup the engine refuses removes the new shortcut", async () => {
    const { flow, shortcutCalls } = setup({
      "install.setupBattleNet": {
        result: null,
        error: { code: "busy", message: "A prefix is already being made" },
      },
    });

    await flow.start({ branding: BATTLE_NET });

    expect(flow.get()).toEqual({
      phase: "failed",
      reason: "Another Battle.net setup is already running.",
    });
    expect(shortcutCalls).toEqual(["create Battle.net", `remove ${APP_ID}`]);
  });

  test("a lost call reads as a plain failure, never raw text", async () => {
    const { flow } = setup({
      "install.setupBattleNet": new Error("Traceback (most recent call last):\nfetch failed"),
    });

    await flow.start({ branding: BATTLE_NET });

    expect(flow.get()).toEqual({
      phase: "failed",
      reason: "Couldn't reach the internet. Check your connection",
    });
  });

  test("Try again starts over with the same request", async () => {
    const { fake, flow, shortcutCalls, complete } = setup();

    await flow.start({ branding: BATTLE_NET, lang: "frFR" });
    complete({ code: "setup_failed", message: "x" });
    await flow.retry();

    expect(shortcutCalls).toEqual(["create Battle.net", `remove ${APP_ID}`, "create Battle.net"]);
    expect(fake.paramsOf("install.setupBattleNet")).toEqual([
      { appId: APP_ID, lang: "frFR", branding: BATTLE_NET },
      { appId: APP_ID, lang: "frFR", branding: BATTLE_NET },
    ]);
    expect(flow.get()).toEqual({ phase: "running", step: "shortcut" });
  });

  test("a second start while one runs is ignored", async () => {
    const { fake, flow } = setup();

    await flow.start({ branding: BATTLE_NET });
    await flow.start({ branding: BATTLE_NET });

    expect(fake.paramsOf("install.setupBattleNet")).toHaveLength(1);
  });

  test("a reopened view re-attaches to the engine's running setup", async () => {
    const { flow, complete } = setup({
      "install.setupJob": {
        job: {
          appId: APP_ID,
          step: "setup",
          lang: "enUS",
          region: null,
          download: null,
          branding: null,
          card: null,
        },
      },
    });

    await flow.attach();
    expect(flow.get()).toEqual({ phase: "running", step: "setup" });
    complete(null);
    await settle();

    expect(flow.get()).toEqual({ phase: "ready", appId: APP_ID });
  });

  test("a setup that ends while the re-attach asks the engine still ends in the view", async () => {
    const { fake, flow, complete } = setup({ "install.setupJob": undefined });

    const attached = flow.attach();
    await settle();
    complete(null);
    await fake.next("install.setupJob").resolve({
      job: {
        appId: APP_ID,
        step: "stop",
        lang: "enUS",
        region: null,
        download: null,
        branding: null,
        card: null,
      },
    });
    await attached;

    expect(flow.get()).toEqual({ phase: "ready", appId: APP_ID });
  });

  test("a re-attached setup that fails can be tried again with its language", async () => {
    const { fake, flow, shortcutCalls, complete } = setup({
      "install.setupJob": {
        job: {
          appId: APP_ID,
          step: "setup",
          lang: "frFR",
          region: null,
          download: null,
          branding: null,
          card: null,
        },
      },
    });

    await flow.attach();
    complete({ code: "setup_failed", message: "x" });
    await flow.retry();

    expect(shortcutCalls).toEqual([`remove ${APP_ID}`, "create Battle.net"]);
    // A job with no branding: the one its client preselects, Battle.net for none.
    expect(fake.paramsOf("install.setupBattleNet")).toEqual([
      { appId: APP_ID, lang: "frFR", branding: BATTLE_NET },
    ]);
    expect(flow.get()).toEqual({ phase: "running", step: "shortcut" });
  });

  test("on a card: the shortcut is created for the card, and the engine sets Battle.net up on it (ADR 0025)", async () => {
    const { fake, flow, shortcutCalls } = setup();

    await flow.start({ branding: BATTLE_NET, card: CARD });

    expect(shortcutCalls).toEqual(["create Battle.net on WoWCard"]);
    expect(fake.paramsOf("install.setupBattleNet")).toEqual([
      { appId: APP_ID, branding: BATTLE_NET, card: CARD.folder },
    ]);
  });

  test("a re-attached setup on a card is tried again on the same card", async () => {
    const { fake, flow, shortcutCalls, complete } = setup({
      "install.setupJob": {
        job: {
          appId: APP_ID,
          step: "setup",
          lang: "enUS",
          region: null,
          download: null,
          branding: BATTLE_NET,
          card: CARD,
        },
      },
    });

    await flow.attach();
    complete({ code: "setup_failed", message: "x" });
    await flow.retry();

    expect(shortcutCalls).toEqual([`remove ${APP_ID}`, "create Battle.net on WoWCard"]);
    expect(fake.paramsOf("install.setupBattleNet")).toEqual([
      { appId: APP_ID, lang: "enUS", branding: BATTLE_NET, card: CARD.folder },
    ]);
  });

  test("reset goes back to idle", async () => {
    const { flow, complete } = setup();

    await flow.start({ branding: BATTLE_NET });
    complete(null);
    flow.reset();

    expect(flow.get()).toEqual({ phase: "idle" });
  });
});
