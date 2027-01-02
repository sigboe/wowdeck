/**
 * What Install WoW's engine side (InstallWow, ClientDownloadRunner,
 * AgentHelper) shares: its log, the error codes it logs and hands off
 * with, and the refusals every request starts with.
 */

import { AGENT_HANDOFF_CODES, type PlayOwner } from "../../api/contracts";
import { EngineError } from "../../bridge/jsonl";
import type { CardBattleNet } from "../cards/CardBattleNet";
import { type InstallableWowClient, installableWowClient } from "../clients";

/** The WoW folder's name, as Battle.net names it: the default one and the one at the top of a card. */
export const WOW_FOLDER = "World of Warcraft";
/** Battle.net's own folder inside a prefix, as setup's `--installpath` names it. */
export const BATTLE_NET_DIR = ["pfx", "drive_c", "Program Files (x86)", "Battle.net"];
/** Where Battle.net keeps its config in a prefix (spike #367). */
export const BATTLE_NET_CONFIG = ["pfx", "drive_c", "users", "steamuser", "AppData", "Roaming", "Battle.net", "Battle.net.config"];

/**
 * A host folder as the Agent in a Battle.net's prefix sees it. In a card's
 * Battle.net (`card`, ADR 0025), a folder on the card is on the prefix's W:
 * drive (CardBattleNet.onWDrive), so `<card>/World of Warcraft` is
 * `W:/World of Warcraft` at any mount path. Anything else is on Wine's Z:
 * drive, the host's root.
 */
export function agentFolder(folder: string, card: CardBattleNet | null): string {
  return card?.onWDrive(folder) ?? `Z:${folder}`;
}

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

/**
 * Battle.net's Agent would carry an unfinished download on, on another drive
 * than the one it went to (InterruptedClients): no Agent starts there
 * meanwhile, and whatever would have started it has changed nothing.
 */
export const ANOTHER_DRIVE_CODE = "another_drive";

/** An EngineError as thrown; anything else is the Agent answering unexpectedly. */
export function asEngineError(err: unknown): EngineError {
  return err instanceof EngineError ? err : new EngineError("agent_unexpected", "The Agent answered with something unexpected");
}

/** The player cancelled the client download while a start or a resume of it was under way: nothing failed, and the cancel owns the cleanup. */
export class DownloadCancelled extends EngineError {
  constructor() {
    super("cancelled", "The download was cancelled");
  }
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
