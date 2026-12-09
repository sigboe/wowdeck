/**
 * The Agent helper, engine side (AgentHelper): the engine starts the
 * helper script inside a Battle.net prefix through the prefix runner; the
 * helper starts Blizzard's Agent, takes its token from GET /agent and keeps
 * it alive until it is stopped. The install run and a resume start it this
 * way. The fake runner runs the real helper script against the Agent's
 * answers recorded on kaptan (spike #366), with a clock the helper's waits
 * advance: no Wine, no network, no wall clock (AGENTS.md rule 7).
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { EngineError } from "../src/bridge/jsonl";
import { AgentHelper } from "../src/wow/install/AgentHelper";
import { AGENT_PROCESS, FakeAgent, type FakeAgentOptions, TOKEN } from "./helpers/fakeAgent";

const ROOT = "/tmp/opencode/wowdeck-tests/install-agent-helper";
const APPID = 3434826859;
const PREFIX = join(ROOT, "steamapps/compatdata", String(APPID));
const MAILBOX = join(PREFIX, "wowdeck-agent");

const logs: string[] = [];
const consoleError = console.error;

/** The fake Agent in the prefix, and the helper's start there: the helper, or the error the start failed with. */
function prefix(options: FakeAgentOptions = {}) {
  const agent = new FakeAgent(PREFIX, options);
  return {
    agent,
    start: () =>
      AgentHelper.start({ runner: agent.runner, wait: (ms) => agent.advance(ms) }, PREFIX).then(
        (helper) => ({ helper, error: null }),
        (error: EngineError) => ({ helper: null, error }),
      ),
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

describe("the Agent helper", () => {
  test("starts the helper headless in the prefix, and the helper starts the newest Agent", async () => {
    const e = prefix();

    const started = await e.start();

    expect(started.error).toBeNull();
    expect(e.agent.runs).toHaveLength(1);
    const run = e.agent.runs[0]!;
    expect(run).toMatchObject({ compatData: PREFIX, verb: "run", headless: true });
    expect(run.command.slice(0, 2)).toEqual(["C:\\windows\\system32\\cscript.exe", "//nologo"]);
    expect(run.command[2]).toBe(`Z:${MAILBOX.replaceAll("/", "\\")}\\agent-helper.js`);
    expect(run.command.at(-1)).toBe(`Z:${MAILBOX.replaceAll("/", "\\")}`);
    expect(e.agent.started).toEqual(['"C:\\ProgramData\\Battle.net\\Agent\\Agent.9886\\Agent.exe" --internalclienttools']);
  });

  test("the helper takes the token from GET /agent and sends it on every later call", async () => {
    const e = prefix();

    const { helper } = await e.start();
    await helper!.status(APPID);

    const [first, ...later] = e.agent.requests;
    expect(first).toMatchObject({ method: "GET", path: "/agent", authorization: "" });
    expect(later.length).toBeGreaterThan(0);
    expect(later.every((request) => request.authorization === TOKEN)).toBe(true);
  });

  test("reads the Agent's status through the helper", async () => {
    const e = prefix();
    const { helper } = await e.start();

    const status = await helper!.status(APPID);

    expect(status).toEqual({ appId: APPID, version: "2.42.1.9886", region: "us", state: 1004, polls: expect.any(Number) });
  });

  test("keeps the Agent alive past its 10 s idle exit, polling at least every 2 s", async () => {
    const e = prefix();
    const { helper } = await e.start();
    const before = await helper!.status(APPID);

    await e.agent.advance(30_000);
    const after = await helper!.status(APPID);

    expect(after.polls).toBeGreaterThan(before.polls + 10);
    expect(e.agent.longestIdle()).toBeLessThanOrEqual(2000);
    expect(await e.agent.runner.processes(PREFIX)).toContain(AGENT_PROCESS);
  });

  test("stop ends the helper and the Agent, and leaves no mailbox behind", async () => {
    const e = prefix();
    const { helper } = await e.start();

    await helper!.stop();

    expect(await e.agent.runner.processes(PREFIX)).toEqual([]);
    expect(e.agent.stops).toBe(1);
    expect(existsSync(MAILBOX)).toBe(false);
    expect(helper!.ended).toBe(true);
  });

  test("wine's own processes left by an earlier start, none naming the script, are stopped and the start goes on (DEVICE kaptan 2026-12-09)", async () => {
    const e = prefix({ onStop: () => void (e.agent.stuck = null) });
    e.agent.stuck = "C:\\windows\\system32\\services.exe";

    const started = await e.start();

    expect(started.error).toBeNull();
    expect(e.agent.stops).toBe(1);
    expect(logs.join("\n")).toContain('"agent":"stopped_leftovers"');
  });

  test("a Battle.net the player runs in the prefix still makes the start refuse with prefix_busy, and stops nothing", async () => {
    const e = prefix();
    e.agent.stuck = "Z:\\home\\deck\\compatdata\\1\\pfx\\drive_c\\Program Files (x86)\\Battle.net\\Battle.net.exe";

    const started = await e.start();

    expect(started.error?.code).toBe("prefix_busy");
    expect(e.agent.stops).toBe(0);
    expect(e.agent.runs).toHaveLength(0);
  });

  test("a running WoW client makes the start refuse with prefix_busy", async () => {
    const e = prefix();
    e.agent.stuck = "C:\\Program Files (x86)\\World of Warcraft\\_classic_era_\\WowClassic.exe";

    expect((await e.start()).error?.code).toBe("prefix_busy");
    expect(e.agent.stops).toBe(0);
  });

  test("a 401 from GET /agent (the host's answer) is an error, not retried", async () => {
    const e = prefix({ answers: "host" });

    const started = await e.start();

    expect(started.error?.code).toBe("unauthorized");
    expect(e.agent.runs).toHaveLength(1);
    expect(e.agent.requests).toHaveLength(1);
    expect(await e.agent.runner.processes(PREFIX)).toEqual([]);
  });

  test("a missing Agent.dat is an error, not retried, and the Agent is never started", async () => {
    const e = prefix({ agentDat: false });

    const started = await e.start();

    expect(started.error?.code).toBe("agent_dat_missing");
    expect(e.agent.runs).toHaveLength(1);
    expect(e.agent.started).toEqual([]);
    expect(await e.agent.runner.processes(PREFIX)).toEqual([]);
  });

  test("the token never reaches a log or a file on the host", async () => {
    const e = prefix();

    const { helper } = await e.start();
    await helper!.status(APPID);
    const files = mailboxText();
    await helper!.stop();

    expect(files).toContain("2.42.1.9886");
    expect(files).not.toContain(TOKEN);
    expect(logs.length).toBeGreaterThan(0);
    expect(logs.join("\n")).not.toContain(TOKEN);
  });
});
