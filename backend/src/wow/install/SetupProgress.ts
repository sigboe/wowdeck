/**
 * Battle.net's own install progress while Blizzard's setup runs (the
 * "setup" step of a new Battle.net), read from the Agent's log.
 *
 * Blizzard's setup starts the Agent and asks it `GET /install/battle.net`
 * about twice a second; the Agent writes each answer, whole, into its log,
 * `ProgramData/Battle.net/Agent/Agent.<build>/Logs/Agent-<time>.log`. Its
 * `progress` (0 to 1) and `estimated_time_in_sec` are what Blizzard's own
 * setup window shows. Reading the log needs nothing inside the prefix: the
 * Agent refuses callers that aren't Blizzard's setup (spike on kaptan
 * 2026-12-08: our Agent helper, started beside the setup, got
 * "unauthorized"). The same spike saw each answer in the log within about
 * a second, the progress climbing from 0 to 1 through Battle.net's install
 * and staying at 1 through its update.
 *
 * Read only during the setup step: once setup ends, the install run's own
 * Agent writes a new log that starts again at 0. The log is data, never
 * run (AGENTS.md rule 6). Never throws: a log not there yet, or one without
 * an answer, reads as null.
 */

import { open, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { SetupProgress } from "../../api/contracts";

/** Where the Agent keeps its builds, each with its own Logs folder. */
const AGENT_ROOT = ["pfx", "drive_c", "ProgramData", "Battle.net", "Agent"];
const AGENT_BUILD = /^Agent\.\d+$/;
const AGENT_LOG = /^Agent-\d{8}T\d{6}\.log$/;
/** The end of the log read: an answer is about 7 KB, so this holds several. */
const TAIL_BYTES = 64 * 1024;
/**
 * Below this the Agent's time estimate isn't one yet: at 0.2 % it said 22
 * hours for an install that took four minutes (kaptan 2026-12-08).
 */
const ESTIMATE_FROM = 0.05;

/** The newest Agent log in `compatData`'s prefix; null when there is none yet. Log names carry their start time. */
async function newestAgentLog(compatData: string): Promise<string | null> {
  const root = join(compatData, ...AGENT_ROOT);
  const builds = (await readdir(root).catch(() => [] as string[])).filter((name) =>
    AGENT_BUILD.test(name),
  );
  let newest: { name: string; path: string } | null = null;
  for (const build of builds) {
    const logs = join(root, build, "Logs");
    for (const name of await readdir(logs).catch(() => [] as string[])) {
      if (AGENT_LOG.test(name) && (!newest || name > newest.name))
        newest = { name, path: join(logs, name) };
    }
  }
  return newest?.path ?? null;
}

/** The last `bytes` of the file at `path`. */
async function tail(path: string, bytes: number): Promise<string> {
  const file = await open(path, "r");
  try {
    const { size } = await file.stat();
    const length = Math.min(size, bytes);
    const buffer = Buffer.alloc(length);
    await file.read(buffer, 0, length, size - length);
    return buffer.toString("utf8");
  } finally {
    await file.close();
  }
}

/** The last value of `"field": <number>` in `text`; null when there is none. `"playable_progress"` is another field. */
function lastNumber(text: string, field: string): number | null {
  const pattern = new RegExp(`"${field}":\\s*(-?\\d+(?:\\.\\d+)?)`, "g");
  let value: number | null = null;
  for (const match of text.matchAll(pattern)) value = Number(match[1]);
  return value !== null && Number.isFinite(value) ? value : null;
}

/** Battle.net's install progress from the Agent's newest log answer in the parsed `text`; null when it holds none. */
export function readSetupProgressText(text: string): SetupProgress | null {
  const progress = lastNumber(text, "progress");
  if (progress === null) return null;
  const fraction = Math.min(1, Math.max(0, progress));
  const estimate = lastNumber(text, "estimated_time_in_sec");
  return {
    percent: Math.floor(fraction * 100),
    secondsLeft:
      estimate !== null && fraction >= ESTIMATE_FROM && fraction < 1
        ? Math.max(0, Math.round(estimate))
        : null,
  };
}

/** Battle.net's install progress in `compatData`'s prefix, from the Agent's newest log; null while there is none. */
export async function readSetupProgress(compatData: string): Promise<SetupProgress | null> {
  try {
    const log = await newestAgentLog(compatData);
    return log ? readSetupProgressText(await tail(log, TAIL_BYTES)) : null;
  } catch {
    return null;
  }
}
