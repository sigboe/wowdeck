/**
 * The shape checks Install WoW shares: on the Agent's answers (InstallForm,
 * ClientDownload) and on what the engine's state file stores (StateStore).
 */

import { isAbsolute } from "node:path";
import { BLIZZARD_REGIONS, type BlizzardRegion, type SetupDownload } from "../../api/contracts";
import { EngineError } from "../../bridge/jsonl";

/** Blizzard's locale form: `enUS`, `deDE`, `zhTW`. */
export const LOCALE = /^[a-z]{2}[A-Z]{2}$/;

/** One of Blizzard's regions Install WoW sets up for (BlizzardRegion). */
export function isBlizzardRegion(value: unknown): value is BlizzardRegion {
  return (BLIZZARD_REGIONS as readonly unknown[]).includes(value);
}

/** A JSON object: not null, not an array. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A Steam shortcut's appid: a positive 32-bit integer. */
export function isShortcutAppId(appId: unknown): appId is number {
  return Number.isInteger(appId) && (appId as number) > 0 && (appId as number) < 2 ** 32;
}

/** An absolute host path with no control characters. */
export function isFolder(folder: unknown): folder is string {
  return typeof folder === "string" && isAbsolute(folder) && !/\p{Cc}/u.test(folder);
}

/** A client download Start goes on with (SetupDownload): a version UID and an absolute WoW folder. */
export function isSetupDownload(value: unknown): value is SetupDownload {
  return isRecord(value) && typeof value.versionUid === "string" && value.versionUid !== "" && isFolder(value.folder);
}

/**
 * An Agent answer off the recorded shape (ADR 0022): logged with what was
 * off (`detail`, never the answer itself) under the reader that found it.
 */
export function unexpected(reader: "form" | "download", detail: string): EngineError {
  console.error(JSON.stringify({ component: "install", [reader]: "unexpected", detail }));
  return new EngineError("agent_unexpected", "The Agent answered with something unexpected");
}

/** One Agent call's answer, the token redacted by the helper. */
export interface AgentAnswer {
  status: number;
  body: string;
}
