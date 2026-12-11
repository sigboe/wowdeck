/**
 * The Agent helper, engine side (GLOSSARY: Agent helper; ADR 0022). The
 * helper is a script inside a Battle.net prefix (`agent-helper.jscript`,
 * shipped inside the engine as data) that starts Blizzard's Agent, takes
 * its token and keeps it alive. This module starts it through the prefix
 * runner, talks to it through a mailbox folder, and stops it.
 *
 * Why a mailbox folder and not the helper's stdin and stdout: the helper
 * runs under gamescope, the runtime, Proton's launcher and Wine, and only
 * files were proven to cross all of them (spike #366's driver.js). The
 * folder is also independent of the engine's process, so a later engine can
 * find a helper that outlived it. The protocol is described at the top of
 * the script.
 */

import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentAnswer } from "./Shapes";
import { EngineError } from "../../bridge/jsonl";
import { errorCode, log } from "./InstallCommon";
import type { PrefixRunner, RunOutcome } from "./PrefixRunner";
import helperScript from "./agent-helper.jscript" with { type: "text" };

export interface AgentHelperDeps {
  runner: PrefixRunner;
  wait: (ms: number) => Promise<void>;
}

export type { AgentAnswer } from "./Shapes";

/**
 * Blizzard's Agent as the helper reads it (AgentHelper.status): from the
 * Agent's own `GET /agent`, its `version`, `region` (`us`, `eu`, …) and
 * `state` code (1004 when idle, spike #366), plus `polls`, how many times
 * the helper has kept the Agent alive since it connected (about once a
 * second, so it grows while nothing else calls the Agent). `appId` is the
 * shortcut whose prefix the Agent runs in.
 */
export interface AgentStatus {
  appId: number;
  version: string;
  region: string;
  state: number;
  polls: number;
}

/** Beside the prefix, as Battle.net's setup keeps its installer (InstallWow). */
const MAILBOX = "wowdeck-agent";
const SCRIPT = "agent-helper.js";
/** Wine's own cscript. No `//E:JScript`: Proton's cscript exits at once on it, and takes the engine from SCRIPT's `.js` ending. */
const CSCRIPT = ["C:\\windows\\system32\\cscript.exe", "//nologo"];

const POLL_MS = 250;
/**
 * How long a start waits for the helper to report the Agent ready: under
 * the bridge's 120 s request timeout. The helper gives the Agent 90 s
 * (spike #366: it answered after 6–7 s); Proton starts in about 6 s.
 */
const READY_POLLS = 400;
/**
 * In a card's prefix (ADR 0025; spike #367, a USB stick on kaptan): every
 * Wine process took 60–70 s to start, so the helper itself comes up that
 * late, and the Agent answered about 105 s after the helper started it.
 * The helper gives the Agent CARD_ANSWER_MS, and a start waits for that
 * plus the helper's own start: CARD_START_MS (about 7 minutes). The
 * bridge's deadline for install.resume and install.cancel (main.py
 * AGENT_START_TIMEOUT) covers that plus one Agent call, with room to
 * spare; an install run answers before its Agent step.
 */
const CARD_ANSWER_MS = 300_000;
export const CARD_START_MS = 400_000;
const CARD_READY_POLLS = CARD_START_MS / POLL_MS;
/** An Agent call: the helper's own HTTP timeouts total 80 s at most. */
const CALL_POLLS = 400;
/** How long the engine waits for one Agent call's answer. */
export const AGENT_CALL_MS = CALL_POLLS * POLL_MS;
/** The helper's command line names its script: how one an earlier engine left running in a prefix is known. */
const LEFT_HELPER = /\bagent-helper\.js\b/i;
/**
 * What is the player's own in a prefix: Battle.net's UI, or a WoW client.
 * A prefix running only Wine's and Proton's own processes, the Agent and
 * the like is what an earlier engine's start left (DEVICE kaptan
 * 2026-12-09: a reload while the helper booted left wineserver and
 * services.exe, none naming the script).
 */
const PLAYERS = /(?:^|[\\/ "])(?:Battle\.net(?: Launcher)?|Wow[\w-]*)\.exe\b/i;

/** How long a stopped helper gets to end by itself before the runner ends the prefix. */
const STOP_POLLS = 20;
/**
 * The same in a card's prefix. The helper ends the Agent at once, but the
 * Agent's process lasts until its writes reach the card: on the WoWCard
 * stick `Agent.exe` sat in `fsync` for more than 122 s (#451, kaptan
 * 2026-12-10). Ending the prefix before that killed it mid-write and
 * ended the stop in `stop_failed`, so a card's stop waits up to 4 minutes
 * for the run to end by itself (#452). The bridge's deadlines for the requests
 * that wait on a stop allow for it (main.py AGENT_START_TIMEOUT).
 */
export const CARD_STOP_MS = 240_000;
const CARD_STOP_POLLS = CARD_STOP_MS / POLL_MS;

const MESSAGES: Record<string, string> = {
  agent_missing: "Battle.net's Agent isn't in this prefix",
  agent_dat_missing: "Battle.net's Agent.dat is missing, so the Agent's port is unknown",
  unauthorized: "The Agent refused the helper",
  agent_unexpected: "The Agent answered with something unexpected",
  agent_no_answer: "The Agent didn't answer",
  agent_gone: "The Agent stopped answering",
  helper_exited: "The Agent helper ended by itself",
  agent_unreachable: "The Agent couldn't be reached",
  stop_failed: "The Agent kept running after it was stopped",
};

function engineError(code: string): EngineError {
  return new EngineError(code, MESSAGES[code] ?? `The Agent helper failed (${code})`);
}

/** A host path as the prefix sees it: Wine maps `/` to drive Z:. */
function windowsPath(path: string): string {
  return `Z:${path.replaceAll("/", "\\")}`;
}

/** The mailbox's files are UTF-16LE with a byte-order mark, as Windows Script Host writes them. */
function encode(text: string): Buffer {
  return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]);
}

function decode(bytes: Buffer): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.subarray(2).toString("utf16le");
  return bytes.toString("utf8");
}

type HelperState =
  | { state: "starting" }
  | { state: "ready"; polls: number; agent: string }
  | { state: "failed"; error: string }
  | { state: "stopped" };

export class AgentHelper {
  #requests = 0;
  #ended: RunOutcome | null = null;

  private constructor(
    private deps: AgentHelperDeps,
    readonly compatData: string,
    private mailbox: string,
    run: Promise<RunOutcome>,
    /** The prefix is on a card (start's `onCard`): a stop waits CARD_STOP_MS for it. */
    private onCard: boolean,
  ) {
    void run.then((outcome) => (this.#ended = outcome));
  }

  /** The helper's run has ended: by itself, or stopped. */
  get ended(): boolean {
    return this.#ended !== null;
  }

  /**
   * Start the helper in `compatData`'s prefix and wait until the Agent
   * answers it. A failure (an error the helper reports is never retried)
   * leaves nothing running. `onCard`: the prefix is on a card, where the
   * helper and the Agent start far slower (CARD_READY_POLLS). `cutShort`:
   * checked at every poll while the start waits for the Agent; once true
   * the start ends what it started, as a failed one does, and throws
   * "cancelled" (#434: a cancel or a pause doesn't wait out a card's start).
   */
  static async start(deps: AgentHelperDeps, compatData: string, onCard = false, cutShort: () => boolean = () => false): Promise<AgentHelper> {
    const left = await AgentHelper.stopLeft(deps.runner, compatData);
    if (left) log({ agent: left === "helper" ? "stopped_left_helper" : "stopped_leftovers" });
    if ((await deps.runner.processes(compatData)).length > 0) {
      throw new EngineError("prefix_busy", "Something is already running in this Battle.net's prefix");
    }
    const mailbox = join(compatData, MAILBOX);
    await rm(mailbox, { recursive: true, force: true });
    await mkdir(mailbox, { recursive: true });
    await writeFile(join(mailbox, SCRIPT), helperScript);
    const run = deps.runner
      .run({
        compatData,
        verb: "run",
        headless: true,
        command: [...CSCRIPT, windowsPath(join(mailbox, SCRIPT)), windowsPath(mailbox), ...(onCard ? [String(CARD_ANSWER_MS)] : [])],
      })
      .catch((): RunOutcome => ({ status: "exited", code: -1 }));
    const helper = new AgentHelper(deps, compatData, mailbox, run, onCard);
    try {
      await helper.#ready(onCard ? CARD_READY_POLLS : READY_POLLS, cutShort);
    } catch (err) {
      log({ agent: "failed", code: errorCode(err) });
      await helper.shutDown().catch(() => {});
      throw err;
    }
    log({ agent: "ready" });
    return helper;
  }

  /**
   * Stop a helper left running in `compatData`'s prefix, and the Agent with
   * it: the helper outlives the engine that started it (#433: a plugin
   * reload between the Agent's start and the download), and a new engine
   * holds nothing of it. A prefix running nothing of the player's (PLAYERS)
   * is what an earlier start left, with or without the helper's own command
   * line among it: stopped too. Anything of the player's (Battle.net they
   * opened, a game) stays. Says what was stopped, or null.
   */
  static async stopLeft(runner: PrefixRunner, compatData: string): Promise<"helper" | "leftovers" | null> {
    const running = await runner.processes(compatData);
    const helper = running.some((command) => LEFT_HELPER.test(command));
    const leftovers = running.length > 0 && !running.some((command) => PLAYERS.test(command));
    if (!helper && !leftovers) return null;
    await runner.stop(compatData);
    return helper ? "helper" : "leftovers";
  }

  async #state(): Promise<HelperState | null> {
    const bytes = await readFile(join(this.mailbox, "state")).catch(() => null);
    if (!bytes) return null;
    try {
      return JSON.parse(decode(bytes)) as HelperState;
    } catch {
      return null;
    }
  }

  /** Throws when the helper has ended or failed. */
  async #alive(): Promise<HelperState | null> {
    const state = await this.#state();
    if (state?.state === "failed") throw engineError(state.error);
    const ended = this.#ended;
    if (ended) {
      if (ended.status === "runtime_missing") throw new EngineError("runtime_missing", "Steam Linux Runtime 4 is not installed or cannot run here");
      if (ended.status === "proton_missing") throw new EngineError("proton_missing", "Proton Experimental is not installed");
      if (ended.status === "gamescope_missing") throw new EngineError("gamescope_missing", "gamescope was not found");
      throw engineError(state?.state === "stopped" ? "agent_gone" : "helper_exited");
    }
    return state;
  }

  async #ready(polls: number, cutShort: () => boolean): Promise<void> {
    for (let poll = 0; poll < polls; poll++) {
      if (cutShort()) throw new EngineError("cancelled", "The Agent's start was cut short");
      if ((await this.#alive())?.state === "ready") return;
      await this.deps.wait(POLL_MS);
    }
    throw engineError("agent_no_answer");
  }

  /** Send one request and wait for its answer. */
  async #request(lines: string[]): Promise<string> {
    const id = ++this.#requests;
    const path = join(this.mailbox, `req-${id}`);
    await writeFile(`${path}.tmp`, encode(lines.join("\n")));
    await rename(`${path}.tmp`, path);
    const answer = join(this.mailbox, `res-${id}`);
    for (let poll = 0; poll < CALL_POLLS; poll++) {
      await this.deps.wait(POLL_MS);
      const bytes = await readFile(answer).catch(() => null);
      if (bytes) {
        await rm(answer, { force: true });
        return decode(bytes);
      }
      await this.#alive();
    }
    throw engineError("agent_no_answer");
  }

  /**
   * One call to the Agent's local API with the helper's token: what later
   * Install WoW steps build on. Throws "agent_unreachable" when the Agent
   * didn't take the call.
   */
  async call(method: string, path: string, body = ""): Promise<AgentAnswer> {
    const text = await this.#request(["call", method, path, body]);
    const newline = text.indexOf("\n");
    const head = newline < 0 ? text : text.slice(0, newline);
    const rest = newline < 0 ? "" : text.slice(newline + 1);
    if (/^\d+$/.test(head)) return { status: Number(head), body: rest };
    const failed = /^error (\w+)$/.exec(head);
    throw engineError(failed ? failed[1]! : "agent_unexpected");
  }

  /** The Agent's own answer to GET /agent, and how often the helper has polled it. */
  async status(appId: number): Promise<AgentStatus> {
    const answer = await this.call("GET", "/agent");
    if (answer.status === 401) throw engineError("unauthorized");
    let agent: { version?: unknown; region?: unknown; state?: unknown };
    try {
      agent = JSON.parse(answer.body) as typeof agent;
    } catch {
      throw engineError("agent_unexpected");
    }
    if (answer.status !== 200 || typeof agent.version !== "string" || typeof agent.state !== "number") {
      throw engineError("agent_unexpected");
    }
    const state = await this.#state();
    return {
      appId,
      version: agent.version,
      region: typeof agent.region === "string" ? agent.region : "",
      state: agent.state,
      polls: state?.state === "ready" ? state.polls : 0,
    };
  }

  /**
   * Stop the helper and the Agent: asked first, then everything in the
   * prefix ended. The run ends by itself once the Agent's last writes are
   * done; only a run still going after STOP_POLLS (CARD_STOP_POLLS on a
   * card, #452) has its prefix ended under it. A mailbox that can't take
   * the request (a card pulled with it, #434) skips the asking, never the
   * ending.
   */
  async stop(): Promise<void> {
    let askedMs = 0;
    if (!this.#ended && (await this.#askToStop())) askedMs = await this.#waitForEnd(this.onCard ? CARD_STOP_POLLS : STOP_POLLS);
    try {
      await this.shutDown();
    } catch (err) {
      log({ agent: "stop_failed", askedMs });
      throw err;
    }
    log({ agent: "stopped", askedMs });
  }

  /** Wait up to `polls` polls for the helper's run to end; answers how long it waited. */
  async #waitForEnd(polls: number): Promise<number> {
    let poll = 0;
    for (; poll < polls && !this.#ended; poll++) await this.deps.wait(POLL_MS);
    return poll * POLL_MS;
  }

  /** Put the stop request in the mailbox; false when it couldn't be written. */
  async #askToStop(): Promise<boolean> {
    const path = join(this.mailbox, `req-${++this.#requests}`);
    try {
      await writeFile(`${path}.tmp`, encode("stop"));
      await rename(`${path}.tmp`, path);
      return true;
    } catch (err) {
      log({ agent: "stop_unasked", code: (err as NodeJS.ErrnoException).code ?? "unknown" });
      return false;
    }
  }

  /** End everything in the prefix without asking the helper, wait for the run, and take the mailbox away. */
  async shutDown(): Promise<void> {
    await this.deps.runner.stop(this.compatData);
    await this.#waitForEnd(STOP_POLLS);
    const left = await this.deps.runner.processes(this.compatData);
    // A card pulled with the mailbox on it: nothing to take away, and the stop's outcome is what counts.
    await rm(this.mailbox, { recursive: true, force: true }).catch(() => {});
    if (!this.#ended || left.length > 0) throw engineError("stop_failed");
  }
}
