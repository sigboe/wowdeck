/**
 * Install WoW's brandings (GLOSSARY: Branding): the name a shortcut Install
 * WoW creates gets, and the artwork sets it can wear. One branding per
 * installable client plus Battle.net (#409). This is the only list of
 * brandings and sets: the branding page's rows, the client's preselection
 * (install.clients) and the install run's check all read it. The artwork
 * catalogue (#409) adds each set's five pinned images by `BrandingId` and
 * `ArtworkSetId`.
 *
 * Pure data and pure functions: the frontend imports it as it is.
 */

import type { ArtworkSetId, BrandingId, ShortcutBranding } from "../../api/contracts";
import { WOW_CLIENTS, type WowClient } from "../clients";
import { WowClientType } from "../types";

/** One of a branding's artwork sets; `faction` names it where a branding has two. */
export interface ArtworkSet {
  id: ArtworkSetId;
  faction: "Alliance" | "Horde" | null;
}

export interface Branding {
  id: BrandingId;
  /** The shortcut's name in Steam's library. */
  name: string;
  /** The client this branding is preselected for; null for Battle.net, which only a pick gives. */
  client: WowClientType | null;
  /** Its artwork sets, the preselected one first. */
  sets: readonly ArtworkSet[];
}

const ONE_SET: readonly ArtworkSet[] = [{ id: "main", faction: null }];
/** Alliance first: it is the one preselected (#372). */
const FACTIONS: readonly ArtworkSet[] = [
  { id: "alliance", faction: "Alliance" },
  { id: "horde", faction: "Horde" },
];

/** In the order the branding page lists them. */
export const BRANDINGS: readonly Branding[] = [
  { id: "world-of-warcraft", name: "World of Warcraft", client: WowClientType.Retail, sets: ONE_SET },
  { id: "mists-of-pandaria-classic", name: "Mists of Pandaria Classic", client: WowClientType.Classic, sets: ONE_SET },
  { id: "world-of-warcraft-classic", name: "World of Warcraft Classic", client: WowClientType.ClassicEra, sets: FACTIONS },
  { id: "burning-crusade-anniversary", name: "Burning Crusade Anniversary", client: WowClientType.Anniversary, sets: ONE_SET },
  { id: "world-of-warcraft-forever", name: "World of Warcraft: Forever", client: WowClientType.Forever, sets: FACTIONS },
  { id: "battle-net", name: "Battle.net", client: null, sets: ONE_SET },
];

const BATTLE_NET: ShortcutBranding = { branding: "battle-net", set: "main" };

/**
 * The branding `client` preselects; null for a client Install WoW can't
 * download (ADR 0021: only Install WoW and Adopt create shortcuts).
 */
export function brandingFor(client: WowClient): Branding | null {
  if (!client.installable) return null;
  return BRANDINGS.find((branding) => branding.client === client.clientType) ?? null;
}

/**
 * The branding and set a new shortcut is created under for the client
 * `versionUid`: its branding's first set. Battle.net for no client or one
 * that isn't installable.
 */
export function preselectedBranding(versionUid: string | null): ShortcutBranding {
  const client = WOW_CLIENTS.find((c) => c.installable && c.versionUid === versionUid);
  const branding = client && brandingFor(client);
  return branding ? { branding: branding.id, set: branding.sets[0]!.id } : BATTLE_NET;
}

/** Whether `value` names a branding and one of its sets. */
export function isShortcutBranding(value: unknown): value is ShortcutBranding {
  if (typeof value !== "object" || value === null) return false;
  const { branding, set } = value as Record<string, unknown>;
  return BRANDINGS.some((b) => b.id === branding && b.sets.some((s) => s.id === set));
}

/** The shortcut name of `choice`: its branding's name, whichever set. */
export function brandingName(choice: ShortcutBranding): string {
  return BRANDINGS.find((b) => b.id === choice.branding)?.name ?? "Battle.net";
}

/** A row of the branding page: a branding and one of its sets. */
export interface BrandingChoice {
  branding: ShortcutBranding;
  /** The branding's name, with the faction where it has two sets. */
  label: string;
  /** The branding's name alone: the shortcut's name in Steam's library. */
  name: string;
  /** The set's faction where the branding has two; null otherwise. */
  faction: "Alliance" | "Horde" | null;
}

/** The branding page's rows, one per branding and set, in catalogue order. */
export function brandingChoices(): BrandingChoice[] {
  return BRANDINGS.flatMap((b) =>
    b.sets.map((set) => ({
      branding: { branding: b.id, set: set.id },
      label: set.faction ? `${b.name} (${set.faction})` : b.name,
      name: b.name,
      faction: set.faction,
    })),
  );
}
