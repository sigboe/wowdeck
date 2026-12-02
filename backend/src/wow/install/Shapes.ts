/**
 * The shape checks Install WoW shares: on the Agent's answers (InstallForm,
 * ClientDownload) and on what the engine's state file stores (StateStore).
 */

import { EngineError } from "../../bridge/jsonl";

/** A JSON object: not null, not an array. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A Steam shortcut's appid: a positive 32-bit integer. */
export function isShortcutAppId(appId: unknown): appId is number {
  return Number.isInteger(appId) && (appId as number) > 0 && (appId as number) < 2 ** 32;
}

/**
 * An Agent answer off the recorded shape (ADR 0022): logged with what was
 * off (`detail`, never the answer itself) under the reader that found it.
 */
export function unexpected(reader: "form" | "download", detail: string): EngineError {
  console.error(JSON.stringify({ component: "install", [reader]: "unexpected", detail }));
  return new EngineError("agent_unexpected", "The Agent answered with something unexpected");
}
