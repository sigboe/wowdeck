/**
 * Which Battle.net a WoW folder on a card installs through (#442, ADR
 * 0025): the card module decides it, the location page reads it
 * (install.wowFolders, install.checkWowFolder) and the install run uses it
 * (install.run). The card is the shared card fixture: a card with its own
 * Battle.net this machine knows, one whose Battle.net this machine has no
 * record of, or one with none. Driven through the real handler table, with
 * the recorded Agent (helpers/fakeAgent) in the card's prefix and a fake
 * Blizzard setup for a new one. What a test checks is what the frontend
 * sees: the answers, the run's events, the Agent calls made and the files
 * on the card. No Wine, no network, no wall clock (AGENTS.md rule 7).
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InstallRunRequest, InstallRunState, SavedShortcut, WowFolderChoice } from "../src/api/contracts";
import { installHandlers } from "../src/api/handlers/install";
import { JsonlServer } from "../src/bridge/jsonl";
import { Cards } from "../src/wow/cards/Cards";
import { Presence } from "../src/wow/cards/Presence";
import { CardAdopt } from "../src/wow/install/CardAdopt";
import { readSavedRun, type SavedRun } from "../src/wow/install/InstallRun";
import { installCards } from "../src/wow/install/InstallCards";
import { InstallWow } from "../src/wow/install/InstallWow";
import { heldClients } from "../src/wow/install/LeftClients";
import type { RunOutcome } from "../src/wow/install/PrefixRunner";
import { FILESYSTEM, WowFolders } from "../src/wow/install/WowFolders";
import { StateStore } from "../src/wow/storage/StateStore";
import { card, type CardOptions, type TestCard } from "./helpers/card";
import { FakeAgent } from "./helpers/fakeAgent";
import { writeProductDb } from "./helpers/productDb";
import { subset } from "./helpers/subset";

/** The card's shortcut this machine made when it set the card's Battle.net up. */
const OWN_APPID = 2833419657;
/** The shortcut the frontend just created for a new or found Battle.net (ADR 0021). */
const NEW_APPID = 3434826859;
const GB = 1_000_000_000;
const RUNNING_BATTLE_NET = "C:\\Program Files (x86)\\Battle.net\\Battle.net.exe --from-setup";

const consoleError = console.error;
let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "wowdeck-card-battle-net-"));
  console.error = () => {};
});

afterEach(() => {
  console.error = consoleError;
  rmSync(root, { recursive: true, force: true });
});

type Answer<T> = { result: T | null; error: { code: string; message: string } | null };

interface Options extends Partial<CardOptions> {
  /** This machine knows the card: its record and its shortcut in Steam, this appid (OWN_APPID). */
  known?: number;
  /** The clients the card's Agent has installed, as its product.db lists them. */
  installed?: string[];
  /** The clients a cancel removed from the known card's Battle.net that its Agent still lists (LeftClients), by versionUid. */
  left?: string[];
  /** The run under way an earlier engine saved, for an engine restart. */
  savedRun?: (c: TestCard) => SavedRun;
}

/** The engine over the shared card fixture, with what the frontend would do through Steam. */
function engine(options: Options = {}) {
  const home = join(root, "home/deck");
  mkdirSync(home, { recursive: true });
  const c: TestCard = card({ root, ...options });
  const store = new StateStore(join(root, "state.json"));
  const steam = new Map<number, SavedShortcut>();
  if (options.known !== undefined) {
    store.addInstallWowCard(options.known, c.mount, c.cardId, "WoWCard");
    steam.set(options.known, { appId: options.known, name: "World of Warcraft (WoWCard)", exe: `"${c.launcher}"`, startDir: '"y"', icon: "", launchOptions: c.launchOptions });
  }
  if (options.left) {
    const appId = options.known!;
    store.setInstallWowLeftClients(options.left.map((versionUid) => ({
      appId, versionUid, wowFolder: c.wowFolder, clientFolder: join(c.wowFolder, `_${versionUid}_`), sharedExisted: [], agent: "left" as const,
    })));
  }
  if (options.installed) {
    writeProductDb(join(c.prefix, "pfx"), options.installed.map((uid) => ({ uid, installPath: "W:/World of Warcraft", subfolder: `_${uid}_` })));
  }
  /** The recorded Agent in the card's prefix: there from the start when the card has a Battle.net, else once setup installs one. */
  let agent: FakeAgent | null = options.battleNet === false ? null : new FakeAgent(c.prefix, { writesClient: true });
  let setupRunning: string[] = [];
  let endSetup: ((outcome: RunOutcome) => void) | null = null;
  const seen = { setups: 0, protonSetups: 0 };
  const prefixes = new Set<number>();
  const links: { appId: number; folder: string }[] = [];
  const runs: InstallRunState[] = [];
  const listeners: (() => void)[] = [];
  const saved = { run: options.savedRun?.(c) ?? (null as SavedRun | null) };
  const runner = {
    run: async (run: Parameters<FakeAgent["runner"]["run"]>[0]): Promise<RunOutcome> => {
      if (run.command[0] === "cmd.exe") {
        // Proton's own prefix setup: a new prefix's, or a found card's getting ready on this machine.
        seen.protonSetups++;
        mkdirSync(join(run.compatData, "pfx/drive_c/windows"), { recursive: true });
        return { status: "exited", code: 0 };
      }
      if (run.command[0]!.endsWith("Battle.net-Setup.exe")) {
        // Blizzard's setup installs Battle.net and its Agent, and leaves Battle.net running.
        seen.setups++;
        const battleNet = join(run.compatData, "pfx/drive_c/Program Files (x86)/Battle.net");
        mkdirSync(battleNet, { recursive: true });
        writeFileSync(join(battleNet, "Battle.net Launcher.exe"), "MZ");
        agent = new FakeAgent(run.compatData, { writesClient: true });
        setupRunning = [RUNNING_BATTLE_NET];
        return new Promise((resolve) => (endSetup = resolve));
      }
      return agent!.runner.run(run);
    },
    processes: async (compatData: string) => [...setupRunning, ...((await agent?.runner.processes(compatData)) ?? [])],
    stop: async (compatData: string) => {
      setupRunning = [];
      endSetup?.({ status: "exited", code: 143 });
      endSetup = null;
      await agent?.runner.stop(compatData);
    },
  };
  const shortcuts = { find: async (appId: number) => steam.get(appId) ?? null };
  const cards = new Cards({
    // As engine.ts wires them: the left-client records InstallWow keeps.
    heldClients: (appId) => heldClients(store.installWowLeftClients(), appId),
    store,
    presence: new Presence({ homeDir: home, removableMedia: join(root, "run/media"), mountId: async () => null }),
    cardName: async () => "WoWCard",
    runner,
    shortcuts,
    gettingReadyChanged: () => {},
  });
  // Every drive here is formatted for Linux.
  const wowFolders = new WowFolders({
    homeDir: home,
    playOwner: "wowdeck",
    statfs: async () => ({ type: FILESYSTEM.ext4, bavail: (100 * GB) / 4096, bsize: 4096 }),
    cards,
  });
  const cardAdopt = new CardAdopt({
    playOwner: "wowdeck",
    cards,
    link: async (appId, folder) => void links.push({ appId, folder }),
    prefixes: { add: (appId) => prefixes.add(appId) },
    replaced: (from, to) => void installWow.learn({ type: "replaced", from, to }),
  });
  const installWow = new InstallWow({
    runner,
    compatRoot: async () => join(root, "steamapps/compatdata"),
    prefixes: { add: (appId) => prefixes.add(appId), has: (appId) => prefixes.has(appId) },
    // As engine.ts wires them.
    cards: installCards(cards, wowFolders, cardAdopt),
    download: () => {},
    run: (event) => {
      runs.push(event);
      listeners.forEach((listener) => listener());
    },
    register: async () => null,
    shortcuts,
    steamShortcuts: async () => [...steam.values()].map(({ appId, name }) => ({ appId, name })),
    fetchInstaller: async (destination) => writeFileSync(destination, "MZ"),
    wait: async (ms) => agent?.advance(ms),
    playOwner: "wowdeck",
    homeDir: home,
    patchStatus: async () => "live",
    saved: { load: () => null, save: () => {} },
    leftClients: { load: () => store.installWowLeftClients(), save: (clients) => store.setInstallWowLeftClients(clients) },
    savedRun: {
      load: () => readSavedRun(saved.run && structuredClone(saved.run)),
      save: (run) => void (saved.run = run && structuredClone(run)),
    },
  });
  const call = async <T>(method: string, params: unknown = {}) => {
    let response: { result?: unknown } = {};
    const rpc = new JsonlServer((line) => {
      response = JSON.parse(line);
    });
    rpc.handle(installHandlers(subset<Parameters<typeof installHandlers>[0]>({ installWow, wowFolders, cardAdopt, cards })));
    await rpc.handleLine(JSON.stringify({ id: 1, method, params }));
    return response.result as T;
  };
  const when = <T>(check: () => T | undefined | null | false) =>
    new Promise<T>((resolve) => {
      const now = check();
      if (now) return resolve(now);
      listeners.push(() => {
        const later = check();
        if (later) resolve(later);
      });
    });
  return {
    card: c,
    seen,
    links,
    runs,
    saved,
    agent: () => agent,
    /** The card's choice on the location page, asked for `versionUid`. */
    async cardChoice(versionUid = "wow_classic_era"): Promise<WowFolderChoice | undefined> {
      const answer = await call<Answer<{ choices: WowFolderChoice[] }>>("install.wowFolders", { versionUid });
      return answer.result!.choices.find((choice) => choice.kind === "card");
    },
    check: (folder: string, versionUid = "wow_classic_era") =>
      call<Answer<{ choice: WowFolderChoice }>>("install.checkWowFolder", { folder, versionUid }),
    /** What the frontend's Start does through Steam for a found or new Battle.net: the shortcut, pointing into the card's prefix. */
    createShortcut(): void {
      steam.set(NEW_APPID, { appId: NEW_APPID, name: "World of Warcraft Classic (WoWCard)", exe: `"${c.launcher}"`, startDir: '"y"', icon: "", launchOptions: c.launchOptions });
    },
    run: (request: Partial<InstallRunRequest>) =>
      call<Answer<{ run: InstallRunState }>>("install.run", {
        versionUid: "wow_classic_era",
        folder: c.wowFolder,
        lang: "enUS",
        region: "eu",
        ...request,
      }),
    adoptable: () => call<{ cards: unknown[] }>("install.adoptable", { findWow: true }),
    restore: () => installWow.restore(),
    ended: () => when(() => runs.find((run) => run.ended !== null)),
  };
}

/** The setup a found or new card Battle.net's run carries: the card, and the branding its shortcut was created under. */
function setupOn(c: TestCard, branding = { branding: "world-of-warcraft-classic", set: "horde" } as const) {
  return { battleNet: NEW_APPID, setup: { branding, card: { folder: c.wowFolder, name: "WoWCard" } } };
}

const marker = (c: TestCard) => JSON.parse(readFileSync(join(c.wowFolder, "wowdeck.json"), "utf8"));

describe("a card with its own Battle.net this machine knows", () => {
  test("the location page offers it as the card's own, by Steam's name for it", async () => {
    const e = engine({ known: OWN_APPID });

    expect((await e.cardChoice())?.battleNet).toEqual({
      kind: "own",
      appId: OWN_APPID,
      name: "World of Warcraft (WoWCard)",
      refused: null,
    });
  });

  test("Start runs the install through it, in the card's prefix, to a started download", async () => {
    const e = engine({ known: OWN_APPID });

    expect((await e.run({ battleNet: OWN_APPID })).error).toBeNull();

    expect(await e.ended()).toMatchObject({ appId: OWN_APPID, ended: "started", onCard: true, newBattleNet: false, adopts: false });
    expect(e.seen.setups).toBe(0);
    expect(e.agent()!.runs.every((run) => run.compatData === e.card.prefix)).toBe(true);
  });

  test("a client it already has is refused on the location page, and by the run before any Agent call", async () => {
    const e = engine({ known: OWN_APPID, installed: ["wow_classic_era"] });

    expect((await e.cardChoice("wow_classic_era"))?.battleNet).toMatchObject({ kind: "own", refused: "has_client" });
    expect((await e.cardChoice("wow"))?.battleNet).toMatchObject({ kind: "own", refused: null });
    const answer = await e.run({ battleNet: OWN_APPID });

    expect(answer.error?.code).toBe("has_client");
    expect(e.runs).toEqual([]);
    expect(e.agent()!.runs).toEqual([]);
    expect(e.agent()!.requests).toEqual([]);
  });

  test("a client a cancel removed, which its Agent still lists, is not refused, and a run for it starts with the Agent forgetting it (#445)", async () => {
    const e = engine({ known: OWN_APPID, installed: ["wow_classic_era"], left: ["wow_classic_era"] });

    expect((await e.cardChoice("wow_classic_era"))?.battleNet).toMatchObject({ kind: "own", refused: null });
    expect((await e.run({ battleNet: OWN_APPID })).error).toBeNull();

    expect(await e.ended()).toMatchObject({ appId: OWN_APPID, ended: "started", onCard: true });
    expect(e.agent()!.requests.some((request) => request.method === "POST" && request.path === "/uninstall")).toBe(true);
  });

  test("a run that would set up another Battle.net on it, or go through another one, is refused before anything runs", async () => {
    const e = engine({ known: OWN_APPID });
    e.createShortcut();

    expect((await e.run(setupOn(e.card))).error?.code).toBe("card_battle_net");
    expect((await e.run({ battleNet: NEW_APPID })).error?.code).toBe("card_battle_net");
    expect(e.seen).toEqual({ setups: 0, protonSetups: 0 });
    expect(e.agent()!.runs).toEqual([]);
  });

  test("a WoW folder off the card is refused through the card's Battle.net", async () => {
    const e = engine({ known: OWN_APPID });

    expect((await e.run({ battleNet: OWN_APPID, folder: join(root, "home/deck/Games/World of Warcraft") })).error?.code).toBe("card_battle_net");
    expect(e.agent()!.runs).toEqual([]);
  });
});

describe("a card whose Battle.net this machine has no record of", () => {
  test("the location page offers it as found, under the branding its marker holds", async () => {
    const e = engine();

    expect((await e.cardChoice())?.battleNet).toEqual({
      kind: "found",
      branding: { branding: "world-of-warcraft-classic", set: "horde" },
      refused: null,
    });
  });

  test("Start adopts it into the shortcut the frontend made, gets it ready, and downloads through it: no second Battle.net set up", async () => {
    const e = engine();
    e.createShortcut();

    const answer = await e.run(setupOn(e.card));

    expect(answer.error).toBeNull();
    expect(answer.result!.run).toMatchObject({ step: "shortcut", newBattleNet: true, adopts: true, onCard: true });
    expect(await e.ended()).toMatchObject({ appId: NEW_APPID, ended: "started" });
    expect(e.runs.map((run) => run.step)).toEqual(["shortcut", "prefix", "agent", "form", "download", "download"]);
    expect(e.seen).toEqual({ setups: 0, protonSetups: 1 });
    expect(e.links).toEqual([{ appId: NEW_APPID, folder: e.card.wowFolder }]);
    // Recorded now: no longer adoptable, and the next location page offers it as the card's own.
    expect((await e.adoptable()).cards).toEqual([]);
    expect((await e.cardChoice("wow"))?.battleNet).toMatchObject({ kind: "own", appId: NEW_APPID });
    expect(marker(e.card).cardId).toBe(e.card.cardId);
  });

  test("a client it already has is refused on the location page, and by the run before any Agent call", async () => {
    const e = engine({ installed: ["wow_classic_era"] });
    e.createShortcut();

    expect((await e.cardChoice())?.battleNet).toMatchObject({ kind: "found", refused: "has_client" });
    expect((await e.run(setupOn(e.card))).error?.code).toBe("has_client");
    expect(e.runs).toEqual([]);
    expect(e.agent()!.requests).toEqual([]);
    expect(e.seen.protonSetups).toBe(0);
  });

  test("a card whose marker carries another card's id is found too: this machine has no record of that card", async () => {
    const e = engine({ known: OWN_APPID, marker: { cardId: "00000000-0000-4000-8000-000000000000" } });

    expect((await e.cardChoice())?.battleNet).toMatchObject({ kind: "found", refused: null });
  });

  test("an engine restarted mid-adopt carries the run on through the adopted Battle.net: the card's prefix is neither removed nor set up again", async () => {
    // The earlier engine recorded the card against the new shortcut, then stopped while the card got ready.
    const e = engine({
      known: NEW_APPID,
      savedRun: (c) => ({ versionUid: "wow_classic_era", folder: c.wowFolder, lang: "enUS", region: "eu", ...setupOn(c), adopts: true }),
    });

    await e.restore();

    expect(await e.ended()).toMatchObject({ appId: NEW_APPID, ended: "started", adopts: true });
    expect(e.seen.setups).toBe(0);
    expect(marker(e.card).cardId).toBe(e.card.cardId);
  });
});

describe("a card with no Battle.net", () => {
  test("the location page offers a new one on the card", async () => {
    const e = engine({ battleNet: false, marker: null });

    expect((await e.cardChoice())?.battleNet).toEqual({ kind: "new", refused: null });
  });

  test("Start sets a new Battle.net up on the card, marks the card, and downloads through it", async () => {
    const e = engine({ battleNet: false, marker: null });
    e.createShortcut();

    expect((await e.run(setupOn(e.card))).error).toBeNull();

    expect(await e.ended()).toMatchObject({ appId: NEW_APPID, ended: "started", newBattleNet: true, adopts: false, onCard: true });
    expect(e.seen.setups).toBe(1);
    expect(marker(e.card)).toMatchObject({ branding: "world-of-warcraft-classic", artworkSet: "horde" });
  });

  test("a card holding WoWDeck's prefix folder without a marker WoWDeck can read is refused: neither used nor set up again", async () => {
    const e = engine({ marker: "{ not json" });
    e.createShortcut();

    expect((await e.cardChoice())?.battleNet).toEqual({ kind: "new", refused: "unknown_battle_net" });
    expect((await e.run(setupOn(e.card))).error?.code).toBe("unknown_battle_net");
    expect(e.seen).toEqual({ setups: 0, protonSetups: 0 });
  });
});

describe("a WoW folder the player picked elsewhere on the card (Custom, ADR 0025)", () => {
  test("gets the card's Battle.net as the offered folder does, and a client it has is refused for it too", async () => {
    const e = engine({ known: OWN_APPID, wowAt: "Games/WoW", installed: ["wow"] });

    const checked = await e.check(e.card.wowFolder, "wow_classic_era");
    expect(checked.result!.choice).toMatchObject({ kind: "custom", card: "WoWCard", battleNet: { kind: "own", appId: OWN_APPID, refused: null } });
    expect((await e.check(e.card.wowFolder, "wow")).result!.choice.battleNet).toMatchObject({ refused: "has_client" });
    expect((await e.run({ battleNet: OWN_APPID, versionUid: "wow" })).error?.code).toBe("has_client");

    expect((await e.run({ battleNet: OWN_APPID })).error).toBeNull();
    expect(await e.ended()).toMatchObject({ folder: e.card.wowFolder, ended: "started", onCard: true });
  });
});
