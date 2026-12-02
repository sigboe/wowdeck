/**
 * What Install WoW's engine side (InstallWow, ClientDownloadRunner,
 * AgentHelper) shares: its log, the error codes it logs and hands off
 * with, and the refusals every request starts with.
 */

import { AGENT_HANDOFF_CODES, type PlayOwner } from "../../api/contracts";
import { EngineError } from "../../bridge/jsonl";
import { type InstallableWowClient, installableWowClient } from "../clients";

/** Battle.net's own folder inside a prefix, as setup's `--installpath` names it. */
export const BATTLE_NET_DIR = ["pfx", "drive_c", "Program Files (x86)", "Battle.net"];

/** Structured, with no token and no path (AGENTS.md rule 8). */
export function log(fields: Record<string, unknown>): void {
  console.error(JSON.stringify({ component: "install", ...fields }));
}

/** An error's code for the log: an EngineError's own, anything else "unknown". */
export function errorCode(err: unknown): string {
  return err instanceof EngineError ? err.code : "unknown";
}

/** ADR 0022: a code that ends the download in the handoff. */
export function isHandoffCode(error: EngineError): boolean {
  return (AGENT_HANDOFF_CODES as readonly string[]).includes(error.code);
}

/** An EngineError as thrown; anything else is the Agent answering unexpectedly. */
export function asEngineError(err: unknown): EngineError {
  return err instanceof EngineError ? err : new EngineError("agent_unexpected", "The Agent answered with something unexpected");
}

/** DroidDeck sets up Battle.net and its clients itself: Install WoW refuses there, saying why. */
export function refuseOnDroidDeck(playOwner: PlayOwner, why: string): void {
  if (playOwner === "droiddeck") throw new EngineError("not_on_droiddeck", why);
}

/** The installable client with this version UID; throws "not_installable" for any other. */
export function installableClient(versionUid: unknown): InstallableWowClient {
  const client = installableWowClient(versionUid);
  if (!client) throw new EngineError("not_installable", "Not a WoW client Install WoW can download");
  return client;
}
