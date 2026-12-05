/**
 * What Install WoW's engine side (InstallWow, ClientDownloadRunner,
 * AgentHelper) shares: its log, the error codes it logs and hands off
 * with, and the refusals every request starts with.
 */

import { relative } from "node:path";
import { AGENT_HANDOFF_CODES, type PlayOwner } from "../../api/contracts";
import { EngineError } from "../../bridge/jsonl";
import { type InstallableWowClient, installableWowClient } from "../clients";

/** The WoW folder's name, as Battle.net names it: the default one and the one at the top of a card. */
export const WOW_FOLDER = "World of Warcraft";
/** Battle.net's own folder inside a prefix, as setup's `--installpath` names it. */
export const BATTLE_NET_DIR = ["pfx", "drive_c", "Program Files (x86)", "Battle.net"];
/** Where Battle.net keeps its config in a prefix (spike #367). */
export const BATTLE_NET_CONFIG = ["pfx", "drive_c", "users", "steamuser", "AppData", "Roaming", "Battle.net", "Battle.net.config"];

/**
 * A host folder as the Agent in a Battle.net's prefix sees it. In a card's
 * Battle.net (on the card mounted at `card`, ADR 0025), a folder on the
 * card is on the prefix's W: drive, which links to the card's root, so
 * `<card>/World of Warcraft` is `W:/World of Warcraft` at any mount path.
 * Anything else is on Wine's Z: drive, the host's root.
 */
export function agentFolder(folder: string, card: string | null): string {
  const onCard = card === null ? null : relative(card, folder);
  if (onCard && !onCard.startsWith("..") && !onCard.startsWith("/")) return `W:/${onCard}`;
  return `Z:${folder}`;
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

/**
 * Work that runs one at a time, in the order it was asked for: a later
 * run waits for the one before it, whether that one succeeded or failed.
 * CardMove and CardAdopt share one, so neither writes card records the
 * other read before a change (ADR 0025).
 */
export class Serial {
  #tail: Promise<unknown> = Promise.resolve();

  run<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#tail.then(work, work);
    this.#tail = next.catch(() => undefined);
    return next;
  }
}
