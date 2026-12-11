/**
 * The location page's answer for a WoW folder on a card (ADR 0025, #442):
 * which Battle.net the card's folder installs through, and why Start can't
 * install a client there (CardBattleNetChoice). The card module finds the
 * facts (Cards.battleNetOn); this turns them into the answer, so the
 * location page, Custom and the install run refuse by one rule. Pure, so
 * the frontend's tests build the answers the engine sends from it.
 */

import type { CardBattleNetChoice, CardRefusal, ShortcutBranding } from "../../api/contracts";

/** What the card module found about a card's Battle.net. */
export type CardBattleNetFacts =
  /** The card's own Battle.net, which this machine knows as shortcut `appId`, Steam naming it `name`; `clients`: those its Agent has installed. */
  | { kind: "own"; appId: number; name: string; clients: readonly string[] }
  /** The card's own Battle.net with no shortcut here; `writable`: the user can write its prefix. */
  | { kind: "found"; branding: ShortcutBranding; writable: boolean; clients: readonly string[] }
  /** No Battle.net WoWDeck can use on the card; `unknown`: WoWDeck's prefix folder is there anyway, without a marker WoWDeck can read. */
  | { kind: "new"; unknown: boolean };

/** The answer for a card whose Battle.net is `facts`, asked for the client `versionUid` (none: no client refuses). */
export function cardBattleNetChoice(facts: CardBattleNetFacts, versionUid: string | null): CardBattleNetChoice {
  switch (facts.kind) {
    case "own":
      return { kind: "own", appId: facts.appId, name: facts.name, refused: hasClient(facts.clients, versionUid) };
    case "found":
      return {
        kind: "found",
        branding: { ...facts.branding },
        refused: facts.writable ? hasClient(facts.clients, versionUid) : "not_writable",
      };
    case "new":
      return { kind: "new", refused: facts.unknown ? "unknown_battle_net" : null };
  }
}

function hasClient(clients: readonly string[], versionUid: string | null): CardRefusal | null {
  return versionUid !== null && clients.includes(versionUid) ? "has_client" : null;
}
