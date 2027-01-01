/**
 * A prefix runner that runs the real Agent helper script (agent-helper.jscript)
 * in-process against a recorded Blizzard Agent (fixtures/install/agent).
 * Windows Script Host's objects are replaced by `io` below: Windows paths
 * map to the test's folders (C: to the prefix's drive_c, Z: to /), and
 * HTTP calls reach the fake Agent. Time is a counter the engine's `wait`
 * advances, so the helper ticks every 250 ms as its own loop does (no wall
 * clock, AGENTS.md rule 7).
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { installableWowClients } from "../../src/wow/clients";
import type { PrefixRunner, ProtonRun, RunOutcome } from "../../src/wow/install/PrefixRunner";
import { type ProductDbEntry, writeProductDb } from "./productDb";

const recording = JSON.parse(readFileSync(join(import.meta.dir, "../fixtures/install/agent/agent.json"), "utf8")) as {
  port: number;
  getAgent: { status: number; body: string };
  fromHost: { status: number; body: string };
};

/** Each installable client's answer to POST /install, by version UID (spike #366). */
const forms = JSON.parse(readFileSync(join(import.meta.dir, "../fixtures/install/agent/forms.json"), "utf8")) as {
  forms: Record<string, { status: number; body: string }>;
};

/** One recorded answer of the Agent's. */
export interface RecordedAnswer {
  status: number;
  body: string;
}

/** The finalize answers and progress sequences recorded on kaptan (spike #366), by version UID. */
export const progressRecording = JSON.parse(
  readFileSync(join(import.meta.dir, "../fixtures/install/agent/progress.json"), "utf8"),
) as {
  finalize: Record<string, RecordedAnswer>;
  /** A repeated finalize of a client the Agent already took, after a kill and a fresh Agent start: 405. */
  finalizeAfterKill: RecordedAnswer;
  /** A finalize the Agent took while it still estimated the folder's space (2026-12-03): 201, the form handed back unfinalized. */
  finalizeEstimating: RecordedAnswer;
  sequences: Record<string, (RecordedAnswer & { at: string })[]>;
};

/** The Agent's answers to POST /uninstall (spike #366): refused while a job runs, else not installed. */
export const uninstallRecording = JSON.parse(
  readFileSync(join(import.meta.dir, "../fixtures/install/agent/uninstall.json"), "utf8"),
) as { refusedMidJob: RecordedAnswer; notInstalled: RecordedAnswer };

/**
 * The Agent's answers to GET /game/<uid> and POST /update (spike #366): Classic Era ready, flipped unplayable,
 * repaired; Forever ready (PR #461).
 */
export const gameRecording = JSON.parse(readFileSync(join(import.meta.dir, "../fixtures/install/agent/game.json"), "utf8")) as {
  game: {
    wow_classic_era: { ready: RecordedAnswer; unplayable: RecordedAnswer; repaired: RecordedAnswer };
    wowf: { ready: RecordedAnswer };
  } & Record<string, { ready: RecordedAnswer } | undefined>;
  update: RecordedAnswer;
};

/**
 * The Agent's answers to GET /update/<uid> once POST /update took the client
 * (spike #366): Retail's resumed download after an Agent kill, Classic
 * Era's update to its end.
 */
export const resumeRecording = JSON.parse(readFileSync(join(import.meta.dir, "../fixtures/install/agent/resume.json"), "utf8")) as {
  sequences: Record<string, (RecordedAnswer & { at: string })[]>;
};

/**
 * What Blizzard's Agent keeps after a cancel or a handoff (#435 on kaptan,
 * docs/hardware/2026-12-06-435-agent-leftovers): its answers while a
 * cancelled client blocks a new download (1200 with 5016), while it clears
 * an operation it resumed (1202), and to POST /uninstall and GET
 * /uninstall/<uid>. Recorded for wow_classic: the fake Agent puts the uid
 * it is asked for in place of it.
 */
export const leftoversRecording = JSON.parse(
  readFileSync(join(import.meta.dir, "../fixtures/install/agent/leftovers.json"), "utf8"),
) as Record<
  | "tactInstanceFailed"
  | "workingBeforeTheInstallBegan"
  | "resumedOperationCanceling"
  | "continuesAfterWaitingOutTheResumedOperation"
  | "uninstallAccepted"
  | "uninstallNotStarted"
  | "uninstallNotInstalled"
  | "uninstallStateGone"
  | "progressFromTheAgentRecordAfterCancel",
  RecordedAnswer
>;

/** A leftovers answer for `uid`, recorded for wow_classic. */
function leftoverAnswer(name: keyof typeof leftoversRecording, uid: string): { status: number; text: string } {
  const recorded = leftoversRecording[name];
  return { status: recorded.status, text: recorded.body.replace(/\bwow_classic\b/g, uid) };
}

/**
 * DEVICE (#447, kaptan's USB stick, 2026-12-10): while the Agent held an
 * uninstall behind its own update, it answered a new install of any
 * client with `installed` true, state 0 and the held client's old progress
 * (1.66 %), and began no operation. The body wasn't recorded: this is the
 * recorded progress answer from the Agent's record after a cancel
 * (leftovers.json `progressFromTheAgentRecordAfterCancel`) with those
 * values put in, as the engine log and the Agent's log described it.
 */
function heldUninstallAnswer(uid: string): { status: number; text: string } {
  const recorded = leftoverAnswer("progressFromTheAgentRecordAfterCancel", uid);
  const body = JSON.parse(recorded.text);
  body.state = 0;
  body.extended_status.state = 0;
  body.progress = 0.0166;
  body.playable_progress = 0.0166;
  return { status: recorded.status, text: JSON.stringify(body) };
}

/** DEVICE (#435, kaptan): an operation the Agent resumed at its start ended by itself ten seconds later. */
const RESUMED_OPERATION_MS = 10_000;
/** DEVICE (#435, S6 on kaptan): what an uninstall left in the client folder. */
export const UNINSTALL_LEFTOVERS = ["WowClassic_loader.dll", "libxell.dll"];

/** Blizzard's client folder names, as PartialClient knows them. */
const CLIENT_FOLDER = /^_[A-Za-z0-9]+(?:_[A-Za-z0-9]+)*_$/;

/** The fake Agent's token: never in a log or a host file. */
export const TOKEN = "Tk9UQVJFQUxUT0tFTjE";
/** What the Agent's command line looks like in the prefix's process list. */
export const AGENT_PROCESS = "C:\\ProgramData\\Battle.net\\Agent\\Agent.9886\\Agent.exe --internalclienttools";

/** One step of the helper's own loop (WScript.Sleep(250)). */
const TICK_MS = 250;
/** DEVICE (spike #366): the Agent answered 6–7 s after it started. */
const ANSWERS_AFTER_MS = 6500;
/** DEVICE (spike #366): the Agent quits 10 s after its last client idles. */
const IDLE_EXIT_MS = 10_000;

interface Helper {
  tick(): boolean;
}

/** The helper script, loaded the way cscript would run it but without WScript, so its main loop stays off. */
function helperFactory(): (io: unknown, mailbox: string, answerMs?: number) => Helper {
  const source = readFileSync(join(import.meta.dir, "../../src/wow/install/agent-helper.jscript"), "utf8");
  return new Function(`${source}\nreturn AgentHelper;`)() as (io: unknown, mailbox: string, answerMs?: number) => Helper;
}

export interface AgentRequest {
  method: string;
  path: string;
  body: string;
  authorization: string;
  at: number;
}

export interface FakeAgentOptions {
  /** How GET /agent answers inside the prefix; "host" answers as the host gets it (401). */
  answers?: "recorded" | "host";
  /** Battle.net's setup wrote Agent.dat. */
  agentDat?: boolean;
  /** An answer of the test's own, ahead of the recorded ones; undefined falls through to them. */
  answer?: (request: AgentRequest) => { status: number; text: string } | undefined;
  /** The answers to GET /install/<uid> after finalize, one per call, by version UID; the last one repeats. Default: the recording. */
  progress?: Record<string, RecordedAnswer[]>;
  /** The answer to POST /install/<uid> (finalize), by version UID. Default: the recording. */
  finalize?: Record<string, RecordedAnswer>;
  /**
   * A finalize the Agent takes writes what Classic Era's did on kaptan
   * (spike #366, step 5): the client folder, `Data`, `.product.db` and
   * `Launcher.db` in `game_dir` at once, and `.build.info` (step 9), and
   * `.battle.net` and `World of Warcraft Launcher.exe` (E-25). Only
   * for a `game_dir` the test owns: Z: is the host's root. The Agent's own
   * `product.db` lists the client, not installed; a test says when that
   * changes (`lists`).
   */
  writesClient?: boolean;
  /** Called as the runner's stop begins, before anything in the prefix ends. */
  onStop?: () => void;
  /**
   * The answers to GET /game/<uid> once the client was finalized, by version
   * UID, one per call, the last one repeating: `answers` until a POST
   * /update for it, then `afterUpdate` (default: `answers` goes on).
   * Default: the recorded ready answer, playable.
   */
  game?: Record<string, { answers: RecordedAnswer[]; afterUpdate?: RecordedAnswer[] }>;
  /** The answers to GET /update/<uid> after a POST /update in this Agent run, one per call, the last one repeating. Default: the recording. */
  update?: Record<string, RecordedAnswer[]>;
  /**
   * How long after the runner starts it the helper's own process comes up
   * and ticks. Default 0. DEVICE (spike #367): 60–70 s in a prefix on a
   * slow USB stick, where every Wine process starts that late.
   */
  startsAfterMs?: number;
  /**
   * How long after its start the Agent answers. Default: ANSWERS_AFTER_MS.
   * DEVICE (spike #367): about 105 s in a prefix on a slow USB stick.
   */
  answersAfterMs?: number;
  /**
   * The Agent keeps what #435 found on kaptan (leftoversRecording): a client
   * it was given stays in its records across its starts, with its row in
   * the WoW folder's `.product.db` (writesClient). At its next start it
   * recreates the client's folder empty, and takes the interrupted
   * operation up again for ten seconds: a new install's progress reads 1202
   * meanwhile, and POST /uninstall is refused as mid-job (a guess: no
   * request was recorded in those seconds). A new install of a client its
   * records and `.product.db` name, beside another client in the WoW
   * folder, fails with 5016. POST /uninstall then removes the client's
   * folder, records and rows, leaving UNINSTALL_LEFTOVERS behind.
   * `uninstallDeferred`: it accepts the uninstall but holds it behind its
   * own update, which this run never finishes (T3b); its next start
   * completes it ten seconds in (T3c). While it holds one, a new install of
   * any client answers state 0 and never begins (#447). "every start": the
   * next start holds it again instead (not seen on a device; for the
   * engine's bound). `behindUpdate` (DEVICE #451, kaptan's WoWCard stick,
   * 2026-12-11): the Agent runs its own update `updateMs` after it answers
   * (14–133 s seen) and completes an uninstall asked before it
   * `completesMs` after the update (17–61 s). Stopped
   * after its update with that uninstall still held, its next start
   * validates its helper service (2110), completes the uninstall at once,
   * and fails the first new install of that client in that start with 5016;
   * the form read again and finalized in that start begins (probe runs
   * b1-c2same, b2-s5, b2-s20). `worksFirst` (DEVICE, kaptan 2026-12-28):
   * that failed install answers state 1003 with stage 0, 0 of 0, once
   * before the 5016.
   * Stopped before its update, the next start completes it ten seconds in
   * (T3c). `refills`: the resumed operation
   * writes into the client folder and Battle.net's shared root files before
   * it ends (T4a, q4).
   */
  leftovers?: { uninstallDeferred?: boolean | "every start"; behindUpdate?: { updateMs: number; completesMs: number; worksFirst?: boolean }; refills?: boolean };
  /**
   * How long the Agent goes on writing after the helper ended it, before
   * its process and the helper's run end. DEVICE (#451, #452, kaptan
   * 2026-12-10): on the WoWCard stick `Agent.exe` sat in `fsync` for more
   * than 122 s. Default 0.
   */
  flushesForMs?: number;
}

export class FakeAgent {
  now = 0;
  readonly runs: ProtonRun[] = [];
  readonly requests: AgentRequest[] = [];
  readonly started: string[] = [];
  stops = 0;
  /**
   * A process in the prefix that outlives every stop, as a Wine process
   * blocked on a slow card's I/O would; null when there is none.
   */
  stuck: string | null = null;
  /** The runner's stop ended the prefix while the Agent still wrote (FakeAgentOptions flushesForMs): what a card's stop waits out (#452). */
  killedWhileWriting = false;
  /** Until when the ended Agent still writes; null when it doesn't. */
  #writingUntil: number | null = null;
  #agentStartedAt: number | null = null;
  #lastRequest = 0;
  #helper: Helper | null = null;
  /** Clients whose form this Agent run handed out (POST /install). */
  #forms = new Set<string>();
  /** Finalized clients and how many progress answers each has had. */
  #downloads = new Map<string, number>();
  /**
   * Clients a finalize put in a WoW folder: the Agent knows them across its
   * restarts (spike #366: after a kill, GET /game answered `installed true`
   * and POST /update carried the download on).
   */
  #known = new Set<string>();
  /** Clients POST /update took in this Agent run and how many GET /update answers each has had. */
  #updates = new Map<string, number>();
  /** Finalized clients' GET /game answers so far, before and after their POST /update. */
  #games = new Map<string, { reads: number; updated: boolean; readsAfterUpdate: number }>();
  #end: ((outcome: RunOutcome) => void) | null = null;
  /** When the helper's process comes up (FakeAgentOptions startsAfterMs). */
  #helperUpAt = 0;
  /**
   * The Agent's records of the clients it was given, across its starts
   * (FakeAgentOptions leftovers): the WoW folder as the prefix names it (a
   * card's `W:` follows the card), the client folder, and an uninstall it
   * holds for its next start.
   */
  readonly records = new Map<string, { gameDir: string; folder: string; uninstallHeld: boolean }>();
  /** The clients the Agent's own `product.db` lists, by version UID (writesClient). */
  #listed = new Map<string, ProductDbEntry>();
  /** Clients a new install of failed with 5016 in this run. */
  #blocked = new Set<string>();
  /** When this run's own update runs (leftovers `behindUpdate`); null when it doesn't. */
  #updateAt: number | null = null;
  /** The run before was stopped after its update with an uninstall still held (leftovers `behindUpdate`). */
  #validates = false;
  /** Clients whose held uninstall this run completed at its start after such a stop: a new install of one fails with 5016 (#451). */
  #completedHeld = new Set<string>();
  /** Clients whose failed install answered as working first (leftovers `worksFirst`). */
  #worked = new Set<string>();
  /** Until when this run clears the operation it took up again, and when it completes an uninstall held from before. */
  #resumedUntil = 0;
  #heldUninstallAt: number | null = null;
  /** Uninstalls this run accepted and how many GET /uninstall answers each has had. */
  #uninstalls = new Map<string, number>();

  get #answersAfter(): number {
    return this.options.answersAfterMs ?? ANSWERS_AFTER_MS;
  }

  constructor(
    /** The prefix the Agent runs in; a card's moves with it, so a test relabelling a card sets the new one. */
    public compatData: string,
    private options: FakeAgentOptions = {},
  ) {
    const agent = join(compatData, "pfx/drive_c/ProgramData/Battle.net/Agent");
    mkdirSync(join(agent, "Agent.9886"), { recursive: true });
    writeFileSync(join(agent, "Agent.9886/Agent.exe"), "MZ");
    // An older Agent beside it, as Battle.net's updates leave them.
    mkdirSync(join(agent, "Agent.9801"), { recursive: true });
    writeFileSync(join(agent, "Agent.9801/Agent.exe"), "MZ");
    if (options.agentDat !== false) writeFileSync(join(agent, "Agent.dat"), `${recording.port}`);
  }

  /** The Agent runs: it was started, and it hasn't idled out or been stopped. */
  get agentRunning(): boolean {
    if (this.#agentStartedAt === null) return false;
    const idleSince = Math.max(this.#lastRequest, this.#agentStartedAt + this.#answersAfter);
    if (this.now - idleSince > IDLE_EXIT_MS) this.#agentStartedAt = null;
    return this.#agentStartedAt !== null;
  }

  /** The longest time the Agent went without a request while it answered. */
  longestIdle(): number {
    let longest = 0;
    for (let i = 1; i < this.requests.length; i++) {
      longest = Math.max(longest, this.requests[i]!.at - this.requests[i - 1]!.at);
    }
    return longest;
  }

  /** `kill -9` of the Agent alone, as spike #366 did: the helper stays and finds it gone. */
  killAgent(): void {
    this.#agentStartedAt = null;
  }

  /** Let `ms` pass: the helper ticks as its loop would. */
  async advance(ms: number): Promise<void> {
    for (let passed = 0; passed < ms; passed += TICK_MS) {
      this.now += TICK_MS;
      if (this.#helper && this.now >= this.#helperUpAt && this.#helper.tick()) this.#helperDone();
      if (this.#writingUntil !== null && this.now >= this.#writingUntil) this.#finish({ status: "exited", code: 0 });
    }
  }

  /** The helper's loop ended: its run ends, once the Agent it ended has finished writing. */
  #helperDone(): void {
    this.#helper = null;
    const flushes = this.options.flushesForMs ?? 0;
    if (flushes > 0) this.#writingUntil = this.now + flushes;
    else this.#finish({ status: "exited", code: 0 });
  }

  #finish(outcome: RunOutcome): void {
    this.#helper = null;
    this.#writingUntil = null;
    this.#end?.(outcome);
    this.#end = null;
  }

  #host(windowsPath: string): string {
    const parts = windowsPath.slice(3).split("\\").filter(Boolean);
    if (/^c:/i.test(windowsPath)) return join(this.compatData, "pfx/drive_c", ...parts);
    if (/^z:/i.test(windowsPath)) return join("/", ...parts);
    // Any other drive: where the prefix's dosdevices link for it leads (a card's W:, ADR 0025).
    const drive = join(this.compatData, "pfx/dosdevices", `${windowsPath[0]!.toLowerCase()}:`);
    if (/^[a-y]:/i.test(windowsPath) && existsSync(drive)) return join(realpathSync(drive), ...parts);
    throw new Error(`not a drive path: ${windowsPath}`);
  }

  #http(port: number, method: string, path: string, body: string, authorization: string): { status: number; text: string } {
    if (port !== recording.port || !this.agentRunning || this.now < this.#agentStartedAt! + this.#answersAfter) {
      throw new Error("connection refused");
    }
    this.requests.push({ method, path, body, authorization, at: this.now });
    this.#lastRequest = this.now;
    if (method === "GET" && path === "/agent") {
      if (this.options.answers === "host") return { status: recording.fromHost.status, text: recording.fromHost.body };
      return { status: recording.getAgent.status, text: recording.getAgent.body.replace("<token>", TOKEN) };
    }
    if (authorization !== TOKEN) return { status: 401, text: "" };
    const own = this.options.answer?.(this.requests.at(-1)!);
    if (own) return own;
    if (this.options.leftovers) {
      const left = this.#leftovers(method, path, body);
      if (left) return left;
    }
    const operation = /^\/install\/(\w+)$/.exec(path)?.[1];
    if (method === "POST" && operation) {
      // DEVICE (spike #366): after a kill and a fresh Agent start, a finalize of the known client, with no form read first, answered 405.
      if (this.#known.has(operation) && !this.#forms.has(operation)) {
        return { status: progressRecording.finalizeAfterKill.status, text: progressRecording.finalizeAfterKill.body };
      }
      // DEVICE (spike #366): finalize without a form first was never recorded; the 404 is a guess.
      if (!this.#forms.has(operation) || this.#downloads.has(operation)) return { status: 404, text: "{}" };
      const recorded = this.options.finalize?.[operation] ?? progressRecording.finalize[operation];
      if (!recorded) return { status: 404, text: "{}" };
      this.#downloads.set(operation, 0);
      this.#known.add(operation);
      if (this.options.leftovers) this.#record(operation, body);
      if (this.options.writesClient) this.#writeClient(operation, body);
      return { status: recorded.status, text: recorded.body };
    }
    if (method === "GET" && operation) {
      const polls = this.#downloads.get(operation);
      if (polls === undefined) return { status: 404, text: "{}" };
      const sequence = this.options.progress?.[operation] ?? progressRecording.sequences[operation] ?? [];
      this.#downloads.set(operation, polls + 1);
      const answer = sequence[Math.min(polls, sequence.length - 1)];
      return answer ? { status: answer.status, text: answer.body } : { status: 404, text: "{}" };
    }
    const update = /^\/update\/(\w+)$/.exec(path)?.[1];
    if (method === "GET" && update) {
      const polls = this.#updates.get(update);
      // DEVICE (spike #366): GET /update before POST /update was read once (state 1008, an Agent's first second); the 404 is a guess.
      if (polls === undefined) return { status: 404, text: "{}" };
      const sequence = this.options.update?.[update] ?? resumeRecording.sequences[update] ?? [];
      this.#updates.set(update, polls + 1);
      const answer = sequence[Math.min(polls, sequence.length - 1)];
      return answer ? { status: answer.status, text: answer.body } : { status: 404, text: "{}" };
    }
    const game = /^\/game\/(\w+)$/.exec(path)?.[1];
    if (method === "GET" && game) return this.#game(game);
    if (method === "POST" && path === "/update") {
      const uid = (JSON.parse(body) as { uid?: string }).uid ?? "";
      // DEVICE (spike #366): /update for a client this Agent never installed was never recorded; the 404 is a guess.
      if (!this.#known.has(uid)) return { status: 404, text: "{}" };
      this.#gameReads(uid).updated = true;
      if (!this.#updates.has(uid)) this.#updates.set(uid, 0);
      return { status: gameRecording.update.status, text: gameRecording.update.body.replaceAll("/wow\"", `/${uid}"`) };
    }
    if (method === "POST" && path === "/uninstall") {
      const uid = (JSON.parse(body) as { uid?: string }).uid ?? "";
      if (!this.#downloads.has(uid)) return { status: 200, text: uninstallRecording.notInstalled.body };
      return { status: 200, text: uninstallRecording.refusedMidJob.body.replaceAll("wow_anniversary", uid) };
    }
    if (method === "POST" && path === "/install") {
      const uid = (JSON.parse(body) as { uid?: string }).uid ?? "";
      const form = forms.forms[uid];
      if (form?.status === 201) this.#forms.add(uid);
      // DEVICE (spike #366): an unknown uid was never recorded; the Agent's answer to it is a guess.
      return form ? { status: form.status, text: form.body } : { status: 404, text: "{}" };
    }
    return { status: 404, text: "{}" };
  }

  #gameReads(uid: string) {
    let reads = this.#games.get(uid);
    if (!reads) this.#games.set(uid, (reads = { reads: 0, updated: false, readsAfterUpdate: 0 }));
    return reads;
  }

  /** GET /game/<uid>: known once finalized (the spike never read it before). */
  #game(uid: string): { status: number; text: string } {
    if (!this.#known.has(uid)) return { status: 404, text: "{}" };
    const reads = this.#gameReads(uid);
    const recorded = gameRecording.game[uid];
    const own = this.options.game?.[uid] ?? (recorded ? { answers: [recorded.ready] } : { answers: [] });
    let sequence = own.answers;
    let index = reads.reads++;
    if (reads.updated && own.afterUpdate) {
      sequence = own.afterUpdate;
      index = reads.readsAfterUpdate++;
    }
    const answer = sequence[Math.min(index, sequence.length - 1)];
    return answer ? { status: answer.status, text: answer.body } : { status: 404, text: "{}" };
  }

  /** The host WoW folder a finalize names. */
  #gameDir(body: string): string {
    return this.#host(this.#windowsGameDir(body));
  }

  #windowsGameDir(body: string): string {
    return (JSON.parse(body) as { game_dir: string }).game_dir.replaceAll("/", "\\");
  }

  /** A record's WoW folder on the host now; null when its drive isn't there. */
  #wowOf(record: { gameDir: string }): string | null {
    try {
      const wow = this.#host(record.gameDir);
      return existsSync(wow) ? wow : null;
    } catch {
      return null;
    }
  }

  /** A finalize in leftovers mode: the Agent records the client, and fails it with 5016 when the WoW folder still holds it beside another client. */
  #record(uid: string, body: string): void {
    const folder = installableWowClients().find((client) => client.versionUid === uid)!.folder;
    const wow = this.#gameDir(body);
    const named = existsSync(join(wow, ".product.db")) && readFileSync(join(wow, ".product.db"), "utf8").split("\n").includes(uid);
    const another = existsSync(wow) && readdirSync(wow).some((name) => CLIENT_FOLDER.test(name) && name !== folder);
    if (this.records.has(uid) && named && another) this.#blocked.add(uid);
    this.records.set(uid, { gameDir: this.#windowsGameDir(body), folder, uninstallHeld: false });
  }

  /** A held uninstall completes once its time came (T3c: ten seconds after the start). */
  #settle(): void {
    if (this.#heldUninstallAt === null || this.now < this.#heldUninstallAt) return;
    this.#heldUninstallAt = null;
    for (const [uid, record] of this.records) if (record.uninstallHeld) this.#uninstall(uid);
  }

  /** The leftovers answers ahead of the rest (FakeAgentOptions leftovers); undefined falls through. */
  #leftovers(method: string, path: string, body: string): { status: number; text: string } | undefined {
    this.#settle();
    const clearing = this.now < this.#resumedUntil || this.#heldUninstallAt !== null;
    const install = /^\/install\/(\w+)$/.exec(path)?.[1];
    if (method === "GET" && install && this.#downloads.has(install)) {
      if ([...this.records.values()].some((record) => record.uninstallHeld)) return heldUninstallAnswer(install);
      if (this.now < this.#resumedUntil) return leftoverAnswer("resumedOperationCanceling", install);
      if (this.#blocked.has(install) || this.#completedHeld.has(install)) {
        if (this.options.leftovers!.behindUpdate?.worksFirst && !this.#worked.has(install)) {
          this.#worked.add(install);
          return leftoverAnswer("workingBeforeTheInstallBegan", install);
        }
        // DEVICE (#451, kaptan 2026-12-11): the failed operation ends; the form read again and finalized in the same start begins.
        this.#downloads.delete(install);
        this.#forms.delete(install);
        this.#completedHeld.delete(install);
        return leftoverAnswer("tactInstanceFailed", install);
      }
      return undefined;
    }
    if (method === "POST" && path === "/uninstall") {
      const uid = (JSON.parse(body) as { uid?: string }).uid ?? "";
      if (this.#downloads.has(uid) || clearing) {
        return { status: 200, text: uninstallRecording.refusedMidJob.body.replaceAll("wow_anniversary", uid) };
      }
      const record = this.records.get(uid);
      if (!record) return leftoverAnswer("uninstallNotInstalled", uid);
      const behind = this.options.leftovers!.behindUpdate;
      if (behind && this.#updateAt !== null && this.now < this.#updateAt) {
        record.uninstallHeld = true;
        this.#heldUninstallAt = this.#updateAt + behind.completesMs;
      } else if (this.options.leftovers!.uninstallDeferred) record.uninstallHeld = true;
      else this.#uninstalls.set(uid, 0);
      return leftoverAnswer("uninstallAccepted", uid);
    }
    const uninstall = /^\/uninstall\/(\w+)$/.exec(path)?.[1];
    if (method === "GET" && uninstall) {
      if (this.records.get(uninstall)?.uninstallHeld) return leftoverAnswer("uninstallNotStarted", uninstall);
      const reads = this.#uninstalls.get(uninstall);
      if (reads === undefined) return leftoverAnswer("uninstallStateGone", uninstall);
      this.#uninstalls.set(uninstall, reads + 1);
      if (reads === 0) return leftoverAnswer("uninstallNotStarted", uninstall);
      this.#uninstalls.delete(uninstall);
      this.#uninstall(uninstall);
      return leftoverAnswer("uninstallStateGone", uninstall);
    }
    return undefined;
  }

  /** The Agent ends (leftovers `behindUpdate`): after its update, with an uninstall still held, its next start validates (#451). */
  #ending(): void {
    if (this.#updateAt === null || this.now < this.#updateAt) return;
    this.#updateAt = null;
    this.#settle();
    if ([...this.records.values()].some((record) => record.uninstallHeld)) this.#validates = true;
  }

  /**
   * The Agent's own `product.db` lists the client `uid` a finalize put in a
   * WoW folder, as installed or not. DEVICE (#435's snapshots): a download's
   * client turned installed somewhere between 1 and 2 %.
   */
  lists(uid: string, installed: boolean): void {
    this.#listed.get(uid)!.installed = installed;
    this.#writeProductDb();
  }

  #writeProductDb(): void {
    writeProductDb(join(this.compatData, "pfx"), [...this.#listed.values()]);
  }

  /** What an uninstall did on kaptan (S6): the client's folder, records and rows go, two files of it stay. */
  #uninstall(uid: string): void {
    const record = this.records.get(uid);
    if (!record) return;
    this.records.delete(uid);
    this.#known.delete(uid);
    this.#blocked.delete(uid);
    if (this.#listed.delete(uid)) this.#writeProductDb();
    const wow = this.#wowOf(record);
    if (!wow) return;
    const client = join(wow, record.folder);
    rmSync(client, { recursive: true, force: true });
    mkdirSync(client);
    for (const name of UNINSTALL_LEFTOVERS) writeFileSync(join(client, name), "MZ");
    for (const shared of [".product.db", ".build.info"]) {
      const file = join(wow, shared);
      if (!existsSync(file)) continue;
      writeFileSync(file, readFileSync(file, "utf8").split("\n").filter((line) => !line.split("|").includes(uid)).join("\n"));
    }
  }

  /** The Agent's start in leftovers mode: client folders recreated, an interrupted operation taken up again, a held uninstall completed. */
  #startWithLeftovers(): void {
    const answering = this.now + this.#answersAfter;
    this.#resumedUntil = 0;
    this.#heldUninstallAt = null;
    this.#uninstalls.clear();
    this.#blocked.clear();
    this.#completedHeld.clear();
    this.#worked.clear();
    const behind = this.options.leftovers!.behindUpdate;
    this.#updateAt = behind ? answering + behind.updateMs : null;
    const validates = this.#validates;
    this.#validates = false;
    for (const [uid, record] of this.records) {
      if (record.uninstallHeld && validates) {
        this.#uninstall(uid);
        this.#completedHeld.add(uid);
        continue;
      }
      if (record.uninstallHeld) {
        if (this.options.leftovers!.uninstallDeferred !== "every start") this.#heldUninstallAt = answering + RESUMED_OPERATION_MS;
        continue;
      }
      const wow = this.#wowOf(record);
      if (!wow) {
        // DEVICE (kaptan, 2027-01-01, 4 of 4): started with no drive at the WoW folder's path, the Agent takes the client out of product.db, and never goes on with it.
        this.records.delete(uid);
        this.#known.delete(uid);
        if (this.#listed.delete(uid)) this.#writeProductDb();
        continue;
      }
      // DEVICE (#435): "Game subfolder _classic_ was removed and has been recreated."
      mkdirSync(join(wow, record.folder), { recursive: true });
      this.#resumedUntil = answering + RESUMED_OPERATION_MS;
      if (this.options.leftovers!.refills) {
        writeFileSync(join(wow, record.folder, "WowClassic_loader.dll"), "MZ");
        writeFileSync(join(wow, record.folder, "WowClassic.exe"), "MZ");
        mkdirSync(join(wow, "Data", "data"), { recursive: true });
        writeFileSync(join(wow, "Launcher.db"), "enUS");
        writeFileSync(join(wow, ".patch.result"), "ok");
      }
    }
  }

  /** What a finalize put in the WoW folder on kaptan (writesClient). */
  #writeClient(uid: string, body: string): void {
    const folder = installableWowClients().find((client) => client.versionUid === uid)!.folder;
    const wow = this.#gameDir(body);
    this.#listed.set(uid, { uid, installPath: (JSON.parse(body) as { game_dir: string }).game_dir, subfolder: folder, installed: false });
    this.#writeProductDb();
    mkdirSync(join(wow, folder), { recursive: true });
    writeFileSync(join(wow, folder, ".flavor.info"), `Product Flavor!STRING:0\n${uid}\n`);
    mkdirSync(join(wow, "Data", "data"), { recursive: true });
    writeFileSync(join(wow, "Data", "data", "data.000"), "casc");
    // One row per client the Agent was given, as the WoW folder's own records hold them (#435).
    const rows = (file: string, row: string) => {
      const path = join(wow, file);
      const lines = existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean) : [];
      writeFileSync(path, [...lines.filter((line) => line !== row), row].join("\n") + "\n");
    };
    rows(".product.db", uid);
    writeFileSync(join(wow, "Launcher.db"), "enUS");
    if (!existsSync(join(wow, ".build.info"))) writeFileSync(join(wow, ".build.info"), "Branch!STRING:0|Product!STRING:0\n");
    rows(".build.info", `us|${uid}`);
    // DEVICE (E-25, E-27 on kaptan, 2026-12-03): the Agent's own cache and the launcher, at once too.
    mkdirSync(join(wow, ".battle.net", "config"), { recursive: true });
    writeFileSync(join(wow, ".battle.net", "config", "config.000"), "cfg");
    writeFileSync(join(wow, "World of Warcraft Launcher.exe"), "MZ");
  }

  /** Ask the Agent as the helper would, with its token: what the Agent answers right now. */
  ask(method: string, path: string, body = ""): { status: number; text: string } {
    return this.#http(recording.port, method, path, body, TOKEN);
  }

  /** Windows Script Host as the helper uses it. */
  #io() {
    const read = (path: string): string => {
      const bytes = readFileSync(this.#host(path));
      return bytes[0] === 0xff && bytes[1] === 0xfe ? bytes.subarray(2).toString("utf16le") : bytes.toString("latin1");
    };
    return {
      now: () => this.now,
      exists: (path: string) => existsSync(this.#host(path)),
      list: (path: string) => readdirSync(this.#host(path)),
      read,
      write: (path: string, text: string) => {
        const host = this.#host(path);
        writeFileSync(`${host}.tmp`, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]));
        renameSync(`${host}.tmp`, host);
      },
      remove: (path: string) => rmSync(this.#host(path), { force: true }),
      http: (port: number, method: string, path: string, body: string, authorization: string) =>
        this.#http(port, method, path, body, authorization),
      start: (commandLine: string) => {
        this.started.push(commandLine);
        this.#agentStartedAt = this.now;
        this.#lastRequest = this.now;
        this.#forms.clear();
        this.#downloads.clear();
        this.#updates.clear();
        this.#games.clear();
        if (this.options.leftovers) this.#startWithLeftovers();
        return {
          terminate: () => {
            this.#ending();
            this.#agentStartedAt = null;
          },
        };
      },
    };
  }

  readonly runner: PrefixRunner = {
    run: async (run) => {
      this.runs.push(run);
      // cscript //nologo <script> <mailbox> [<answerMs>]
      const mailbox = run.command[3]!;
      const answerMs = run.command[4] === undefined ? undefined : Number(run.command[4]);
      mkdirSync(dirname(this.#host(mailbox)), { recursive: true });
      this.#helper = helperFactory()(this.#io(), mailbox, answerMs);
      this.#helperUpAt = this.now + (this.options.startsAfterMs ?? 0);
      return new Promise((resolve) => (this.#end = resolve));
    },
    processes: async () => {
      const running: string[] = [];
      if (this.#helper) running.push("C:\\windows\\system32\\cscript.exe //nologo agent-helper.js");
      if (this.agentRunning || this.#writingUntil !== null) running.push(AGENT_PROCESS);
      if (this.stuck) running.push(this.stuck);
      return running;
    },
    stop: async () => {
      this.options.onStop?.();
      this.stops++;
      this.#ending();
      this.#agentStartedAt = null;
      if (this.#writingUntil !== null) this.killedWhileWriting = true;
      if (this.#helper || this.#writingUntil !== null) this.#finish({ status: "exited", code: 143 });
    },
  };
}
