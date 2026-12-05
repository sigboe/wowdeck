/**
 * Play while a card is out (ADR 0025, #420). A card Battle.net's shortcut
 * stays in Steam's library while its card is out, as Steam's own games on a
 * removed SD card do. Steam's Play would exit after 3 s with no message, so
 * WoWDeck's Play reads "Insert card" with the card's name instead.
 *
 * A shortcut counts only when this machine recorded its card (StateStore
 * installWowCards): a shortcut on internal storage never has a card out.
 */

import type { CardOut } from "../../api/contracts";
import { cardPrefix } from "../install/CardMarker";

/** What `cardOut` reads: the machine's record of the shortcut's card, and how it reaches a folder and names a card. */
export interface CardOutDeps {
  /** The card recorded for the shortcut `appId`; undefined when it is no card Battle.net's. */
  record(appId: number): { mount: string; name?: string } | undefined;
  /** Whether a folder can be reached now, bounded by a timeout (availabilityProbe). */
  reachable(path: string): Promise<boolean>;
  /** The name WoWDeck shows for the card at `mount` (cardName), for records from before names. */
  cardName(mount: string): Promise<string>;
}

/**
 * The card the shortcut `appId` belongs to while it is out: the card's
 * prefix, where Play starts Battle.net, can't be reached. Null while it is
 * in, and for any shortcut this machine recorded no card for.
 */
export async function cardOut(appId: number, deps: CardOutDeps): Promise<CardOut | null> {
  const record = deps.record(appId);
  if (!record || (await deps.reachable(cardPrefix(record.mount)))) return null;
  return { name: record.name ?? (await deps.cardName(record.mount)) };
}
