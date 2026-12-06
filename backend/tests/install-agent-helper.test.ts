/**
 * The Agent helper, engine side: install.agentStart, install.agentStatus
 * and install.agentStop. The engine starts the helper script inside a
 * Battle.net prefix through the prefix runner; the helper starts
 * Blizzard's Agent, takes its token from GET /agent and keeps it alive.
 * The fake runner runs the real helper script against the Agent's
 * answers recorded on kaptan (spike #366), with a clock the engine's
 * waits advance: no Wine, no network, no wall clock (AGENTS.md rule 7).
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { installHandlers } from "../src/api/handlers/install";
import { JsonlServer } from "../src/bridge/jsonl";
import { InstallWow } from "../src/wow/install/InstallWow";
import { AGENT_PROCESS, FakeAgent, type FakeAgentOptions, TOKEN } from "./helpers/fakeAgent";
import { subset } from "./helpers/subset";

const ROOT = "/tmp/opencode/wowdeck-tests/install-agent-helper";
const COMPAT = join(ROOT, "steamapps/compatdata");
const APPID = 3434826859;
const PREFIX = join(COMPAT, String(APPID));
const MAILBOX = join(PREFIX, "wowdeck-agent");

const logs: string[] = [];
const consoleError = console.error;

function engine(options: FakeAgentOptions & { madeByInstallWow?: number[] } = {}) {
  const agent = new FakeAgent(PREFIX, options);
  const registered = new Set(options.madeByInstallWow ?? [APPID]);
  const installWow = new InstallWow({
    runner: agent.runner,
    compatRoot: async () => COMPAT,
    prefixes: { add: (appId) => void registered.add(appId), has: (appId) => registered.has(appId) },
    progress: () => {},
    completed: () => {},
    download: () => {},
    register: async () => null,
    shortcuts: { find: async () => null },
    steamShortcuts: async () => [{ appId: APPID, name: "Battle.net" }],
    fetchInstaller: async () => {},
    wait: (ms) => agent.advance(ms),
    playOwner: "wowdeck",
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
    start: (appId = APPID) => call("install.agentStart", { appId }),
    use: (appId = APPID) => call("install.useBattleNet", { appId }),
    status: () => call("install.agentStatus"),
    stop: () => call("install.agentStop"),
  };
}

/** Every file in the mailbox, decoded as the helper wrote it. */
function mailboxText(): string {
  if (!existsSync(MAILBOX)) return "";
  return readdirSync(MAILBOX)
    .map((name) => {
      const bytes = readFileSync(join(MAILBOX, name));
      return bytes[0] === 0xff ? bytes.subarray(2).toString("utf16le") : bytes.toString("utf8");
    })
    .join("\n");
}

beforeEach(() => {
  rmSync(ROOT, { recursive: true, force: true });
  mkdirSync(join(PREFIX, "pfx/drive_c"), { recursive: true });
  logs.length = 0;
  console.error = (...args: unknown[]) => void logs.push(args.join(" "));
});

afterEach(() => {
  console.error = consoleError;
  rmSync(ROOT, { recursive: true, force: true });
});

describe("the Agent helper (install.agentStart, install.agentStatus, install.agentStop)", () => {
  test("starts the helper headless in the prefix, and the helper starts the newest Agent", async () => {
    const e = engine();

    const started = await e.start();

    expect(started).toEqual({ result: { appId: APPID }, error: null });
    expect(e.agent.runs).toHaveLength(1);
    const run = e.agent.runs[0]!;
    expect(run).toMatchObject({ compatData: PREFIX, verb: "run", headless: true });
    expect(run.command.slice(0, 2)).toEqual(["C:\\windows\\system32\\cscript.exe", "//nologo"]);
    expect(run.command[2]).toBe(`Z:${MAILBOX.replaceAll("/", "\\")}\\agent-helper.js`);
    expect(run.command.at(-1)).toBe(`Z:${MAILBOX.replaceAll("/", "\\")}`);
    expect(e.agent.started).toEqual(['"C:\\ProgramData\\Battle.net\\Agent\\Agent.9886\\Agent.exe" --internalclienttools']);
  });

  test("the helper takes the token from GET /agent and sends it on every later call", async () => {
    const e = engine();

    await e.start();
    await e.status();

    const [first, ...later] = e.agent.requests;
    expect(first).toMatchObject({ method: "GET", path: "/agent", authorization: "" });
    expect(later.length).toBeGreaterThan(0);
    expect(later.every((request) => request.authorization === TOKEN)).toBe(true);
  });

  test("reads the Agent's status through the helper", async () => {
    const e = engine();
    await e.start();

    const status = await e.status();

    expect(status.error).toBeNull();
    expect(status.result).toEqual({
      agent: { appId: APPID, version: "2.42.1.9886", region: "us", state: 1004, polls: expect.any(Number) },
    });
  });

  test("keeps the Agent alive past its 10 s idle exit, polling at least every 2 s", async () => {
    const e = engine();
    await e.start();
    const before = (await e.status()).result!.agent as { polls: number };

    await e.agent.advance(30_000);
    const after = await e.status();

    expect(after.error).toBeNull();
    expect((after.result!.agent as { polls: number }).polls).toBeGreaterThan(before.polls + 10);
    expect(e.agent.longestIdle()).toBeLessThanOrEqual(2000);
    expect(await e.agent.runner.processes(PREFIX)).toContain(AGENT_PROCESS);
  });

  test("stop ends the helper and the Agent, and leaves no mailbox behind", async () => {
    const e = engine();
    await e.start();

    const stopped = await e.stop();

    expect(stopped).toEqual({ result: { appId: APPID }, error: null });
    expect(await e.agent.runner.processes(PREFIX)).toEqual([]);
    expect(e.agent.stops).toBe(1);
    expect(existsSync(MAILBOX)).toBe(false);
    expect((await e.status()).result).toEqual({ agent: null });
    expect((await e.stop()).result).toEqual({ appId: null });
  });

  test("a 401 from GET /agent (the host's answer) is an error, not retried", async () => {
    const e = engine({ answers: "host" });

    const started = await e.start();

    expect(started.error?.code).toBe("unauthorized");
    expect(e.agent.runs).toHaveLength(1);
    expect(e.agent.requests).toHaveLength(1);
    expect(await e.agent.runner.processes(PREFIX)).toEqual([]);
    expect((await e.status()).result).toEqual({ agent: null });
  });

  test("a missing Agent.dat is an error, not retried, and the Agent is never started", async () => {
    const e = engine({ agentDat: false });

    const started = await e.start();

    expect(started.error?.code).toBe("agent_dat_missing");
    expect(e.agent.runs).toHaveLength(1);
    expect(e.agent.started).toEqual([]);
    expect(await e.agent.runner.processes(PREFIX)).toEqual([]);
  });

  test("the token never reaches a log or a file on the host", async () => {
    const e = engine();

    await e.start();
    await e.status();
    const files = mailboxText();
    await e.stop();

    expect(files).toContain("2.42.1.9886");
    expect(files).not.toContain(TOKEN);
    expect(logs.length).toBeGreaterThan(0);
    expect(logs.join("\n")).not.toContain(TOKEN);
  });

  test("runs only in a prefix Install WoW made, one helper at a time: a second start for the same Battle.net uses the running one (#433)", async () => {
    const e = engine({ madeByInstallWow: [] });
    expect((await e.start()).error?.code).toBe("unknown_prefix");
    expect(e.agent.runs).toEqual([]);

    const f = engine();
    await f.start();
    expect(await f.start()).toEqual({ result: { appId: APPID }, error: null });
    expect(f.agent.runs).toHaveLength(1);
  });

  test("runs in the prefix of an existing Battle.net once the player chose it (install.useBattleNet)", async () => {
    const e = engine({ madeByInstallWow: [] });
    mkdirSync(join(PREFIX, "pfx/drive_c/Program Files (x86)/Battle.net"), { recursive: true });

    expect(await e.use()).toEqual({ result: { appId: APPID }, error: null });
    expect(await e.start()).toEqual({ result: { appId: APPID }, error: null });
    expect(e.agent.runs).toHaveLength(1);
  });
});
