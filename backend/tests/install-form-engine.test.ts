/**
 * Install WoW's install form (install.form): what a WoW client needs before
 * its download starts, read from Blizzard's Agent through the Agent helper.
 * The fake runner runs the real helper script against the Agent's answers
 * recorded on kaptan for all five installable clients (spike #366), with a
 * clock the engine's waits advance: no Wine, no network, no wall clock
 * (AGENTS.md rule 7).
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { AGENT_HANDOFF_CODES } from "../src/api/contracts";
import { installHandlers } from "../src/api/handlers/install";
import { JsonlServer } from "../src/bridge/jsonl";
import { InstallWow } from "../src/wow/install/InstallWow";
import { FakeAgent, type FakeAgentOptions } from "./helpers/fakeAgent";
import { subset } from "./helpers/subset";

const ROOT = "/tmp/opencode/wowdeck-tests/install-form";
const COMPAT = join(ROOT, "steamapps/compatdata");
const APPID = 3434826859;
const PREFIX = join(COMPAT, String(APPID));
const FOLDER = "/home/deck/Games/World of Warcraft";

const consoleError = console.error;

function engine(options: FakeAgentOptions & { playOwner?: "wowdeck" | "droiddeck" } = {}) {
  const agent = new FakeAgent(PREFIX, options);
  const installWow = new InstallWow({
    runner: agent.runner,
    compatRoot: async () => COMPAT,
    prefixes: { add: () => {}, has: (appId) => appId === APPID },
    progress: () => {},
    completed: () => {},
    download: () => {},
    register: async () => null,
    shortcuts: { find: async () => null },
    steamShortcuts: async () => [],
    fetchInstaller: async () => {},
    wait: (ms) => agent.advance(ms),
    playOwner: options.playOwner ?? "wowdeck",
    patchStatus: async () => "live",
    saved: { load: () => null, save: () => {} },
  });
  const call = async (method: string, params: unknown = {}) => {
    let response: { result?: unknown; error?: unknown } = {};
    const rpc = new JsonlServer((line) => {
      response = JSON.parse(line);
    });
    rpc.handle(installHandlers(subset<Parameters<typeof installHandlers>[0]>({ installWow })));
    await rpc.handleLine(JSON.stringify({ id: 1, method, params }));
    return response.result as { result: Record<string, unknown> | null; error: { code: string } | null };
  };
  return {
    agent,
    start: () => call("install.agentStart", { appId: APPID }),
    form: (versionUid: string, folder: unknown = FOLDER, region?: unknown) =>
      call("install.form", { versionUid, folder, ...(region === undefined ? {} : { region }) }),
  };
}

/** Classic Era's form read twice after one Agent start on kaptan: still estimating (1005), then estimated (1009). */
const estimate = JSON.parse(readFileSync(join(import.meta.dir, "fixtures/install/agent/forms.json"), "utf8")).estimate as Record<
  string,
  { status: number; body: string }[]
>;

/** Classic Era's recorded answer, loosely typed so a test can break one field. */
type Form = { response_uri?: string; form?: Record<string, Record<string, unknown>> };

/** The form calls the fake Agent saw, past the helper's own GET /agent. */
function formCalls(agent: FakeAgent) {
  return agent.requests.filter((request) => request.path !== "/agent");
}

beforeEach(() => {
  rmSync(ROOT, { recursive: true, force: true });
  mkdirSync(join(PREFIX, "pfx/drive_c"), { recursive: true });
  console.error = () => {};
});

afterEach(() => {
  console.error = consoleError;
  rmSync(ROOT, { recursive: true, force: true });
});

describe("a client's install form (install.form)", () => {
  test("reads Classic Era's form from the Agent: needs up to 11.5 GB, ten languages, its minimum specs", async () => {
    const e = engine();
    await e.start();

    const answer = await e.form("wow_classic_era");

    expect(answer.error).toBeNull();
    expect(answer.result).toEqual({
      form: {
        versionUid: "wow_classic_era",
        folder: FOLDER,
        needsUpTo: 11_500_000_000,
        estimating: true,
        languages: ["enUS", "esMX", "ptBR", "deDE", "esES", "frFR", "ruRU", "koKR", "zhTW", "zhCN"],
        minSpec: { os: "Windows 7", ramMb: 2048, cpuMhz: 2600, requires64bit: true },
      },
    });
    expect(formCalls(e.agent)).toEqual([
      expect.objectContaining({
        method: "POST",
        path: "/install",
        body: JSON.stringify({
          uid: "wow_classic_era",
          instructions_patch_url: "http://us.patch.battle.net:1119/wow_classic_era",
          instructions_product: "NGDP",
        }),
      }),
    ]);
  });

  test.each([
    ["wow", "wow", 52_000_000_000, 11, { os: "Windows 7", ramMb: 2048, cpuMhz: 2600, requires64bit: true }],
    ["wow_classic", "wow_classic", 11_500_000_000, 10, { os: "Windows 7", ramMb: 2048, cpuMhz: 2600, requires64bit: true }],
    ["wow_anniversary", "wow_anniversary", 11_500_000_000, 10, { os: "Windows 7", ramMb: 2048, cpuMhz: 2600, requires64bit: true }],
    // Forever's game_dir.error is 801 against the Agent's default folder, which WoWDeck never uses.
    ["wow_forever", "wowf", 128_000_000_000, 10, { os: "Windows 10", ramMb: 8192, cpuMhz: 3000, requires64bit: true }],
  ])("reads %s's recorded form, asking for patch product %s", async (versionUid, patchProduct, needsUpTo, languageCount, minSpec) => {
    const e = engine();
    await e.start();

    const answer = await e.form(versionUid);

    expect(answer.error).toBeNull();
    const form = answer.result!.form as { needsUpTo: number; languages: string[]; minSpec: unknown };
    expect(form).toMatchObject({ versionUid, folder: FOLDER, needsUpTo, minSpec });
    expect(form.languages).toHaveLength(languageCount);
    expect(form.languages[0]).toBe("enUS");
    expect(JSON.parse(formCalls(e.agent)[0]!.body)).toMatchObject({
      uid: versionUid,
      instructions_patch_url: `http://us.patch.battle.net:1119/${patchProduct}`,
    });
  });

  test.each(["eu", "kr", "tw", "us"])(
    "reads the form from region %s's patch service: the Agent downloads in the region its patch URL names (E-39 on kaptan)",
    async (region) => {
      const e = engine();
      await e.start();

      const answer = await e.form("wow_classic_era", FOLDER, region);

      expect(answer.error).toBeNull();
      expect(JSON.parse(formCalls(e.agent)[0]!.body)).toEqual({
        uid: "wow_classic_era",
        instructions_patch_url: `http://${region}.patch.battle.net:1119/wow_classic_era`,
        instructions_product: "NGDP",
      });
    },
  );

  test("refuses a region Install WoW doesn't set up for, China's included, without calling the Agent", async () => {
    const e = engine();
    await e.start();

    for (const region of ["cn", "EU", 3]) {
      expect((await e.form("wow_classic_era", FOLDER, region)).error).toMatchObject({ code: "invalid_request" });
    }
    expect(formCalls(e.agent)).toEqual([]);
  });

  test("while the Agent still estimates the size, says so; a later read has the estimate (E-23 on kaptan)", async () => {
    const [pending, done] = estimate.wow_classic_era!;
    let reads = 0;
    const e = engine({
      answer: (request) => {
        if (request.path !== "/install") return undefined;
        const recorded = reads++ === 0 ? pending! : done!;
        return { status: recorded.status, text: recorded.body };
      },
    });
    await e.start();

    const first = await e.form("wow_classic_era");
    const second = await e.form("wow_classic_era");

    expect(first.result!.form).toMatchObject({ needsUpTo: 11_500_000_000, estimating: true });
    expect(second.result!.form).toMatchObject({ needsUpTo: 4_800_000_000, estimating: false });
    // One POST /install per read: the engine never re-reads on its own.
    expect(formCalls(e.agent)).toHaveLength(2);
  });

  test("Retail offers Italian, which the Classic clients don't", async () => {
    const e = engine();
    await e.start();

    expect((await e.form("wow")).result!.form).toMatchObject({ languages: expect.arrayContaining(["itIT"]) });
    expect((await e.form("wow_classic")).result!.form).toMatchObject({ languages: expect.not.arrayContaining(["itIT"]) });
  });

  describe("an unexpected answer is a handoff error, asked once and never retried", () => {
    const recorded = JSON.parse(readFileSync(join(import.meta.dir, "fixtures/install/agent/forms.json"), "utf8")).forms
      .wow_classic_era.body as string;
    /** Classic Era's recorded form with one change. */
    const changed = (change: (body: Form) => void) => {
      const body = JSON.parse(recorded);
      change(body);
      return JSON.stringify(body);
    };

    test.each([
      ["a status other than 201", 200, recorded],
      ["a 404", 404, "{}"],
      ["a body that isn't JSON", 201, "<html>Service Unavailable</html>"],
      ["no form", 201, changed((b) => delete b.form)],
      ["another client's response_uri", 201, changed((b) => (b.response_uri = "/install/wow"))],
      ["a form that needs an account", 201, changed((b) => (b.form!.authentication!.error = 1))],
      ["no required space", 201, changed((b) => delete b.form!.game_dir!.required_space)],
      ["a required space that isn't a number", 201, changed((b) => (b.form!.game_dir!.required_space = "11.5 GB"))],
      ["no size estimate state", 201, changed((b) => delete b.form!.game_dir!.required_space_info)],
      ["a size estimate state that isn't an object", 201, changed((b) => (b.form!.game_dir!.required_space_info = 1009))],
      ["a size estimate without its state", 201, changed((b) => (b.form!.game_dir!.required_space_info = { size: 0 }))],
      ["a size estimate state never recorded", 201, changed((b) => (b.form!.game_dir!.required_space_info = { size: 0, state: 1003 }))],
      ["a size estimate state that isn't a number", 201, changed((b) => (b.form!.game_dir!.required_space_info = { size: 0, state: "1009" }))],
      ["no languages", 201, changed((b) => (b.form!.language!.list = []))],
      ["a minimum spec without RAM", 201, changed((b) => delete b.form!.min_spec!.required_ram)],
      ["a minimum spec without CPU speeds", 201, changed((b) => (b.form!.min_spec!.required_cpu_speed = []))],
    ])("%s", async (_, status, text) => {
      const e = engine({ answer: (request) => (request.path === "/install" ? { status, text } : undefined) });
      await e.start();

      const answer = await e.form("wow_classic_era");

      expect(answer.result).toBeNull();
      expect(answer.error?.code).toBe("agent_unexpected");
      expect(AGENT_HANDOFF_CODES).toContain(answer.error!.code as (typeof AGENT_HANDOFF_CODES)[number]);
      expect(formCalls(e.agent)).toHaveLength(1);
    });

    test("a 401 even after the helper fetched a new token is the handoff error \"unauthorized\"", async () => {
      const e = engine({ answer: (request) => (request.path === "/install" ? { status: 401, text: "" } : undefined) });
      await e.start();

      const answer = await e.form("wow_classic_era");

      expect(answer.error?.code).toBe("unauthorized");
      expect(AGENT_HANDOFF_CODES).toContain("unauthorized");
      // The helper's one token refresh, then the one repeat: no retry loop.
      expect(formCalls(e.agent)).toHaveLength(2);
    });
  });

  test("needs a running Agent helper", async () => {
    const e = engine();

    const answer = await e.form("wow_classic_era");

    expect(answer.error?.code).toBe("agent_not_running");
    expect(e.agent.runs).toEqual([]);
  });

  test("refuses a client Install WoW can't download, a relative folder, and DroidDeck, without calling the Agent", async () => {
    const e = engine();
    await e.start();

    expect((await e.form("wow_beta")).error?.code).toBe("not_installable");
    expect((await e.form("wowf")).error?.code).toBe("not_installable");
    expect((await e.form("wow_classic_era", "Games/World of Warcraft")).error?.code).toBe("invalid_request");
    expect((await e.form("wow_classic_era", 7)).error?.code).toBe("invalid_request");
    expect(formCalls(e.agent)).toEqual([]);

    const droid = engine({ playOwner: "droiddeck" });
    expect((await droid.form("wow_classic_era")).error?.code).toBe("not_on_droiddeck");
  });
});
