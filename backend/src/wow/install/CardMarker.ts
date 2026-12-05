/**
 * WoWDeck's marker (GLOSSARY: WoWDeck's marker): `wowdeck.json` in the WoW
 * folder of a card Install WoW set up (ADR 0025). It holds the branding, its
 * artwork set, the card Battle.net's prefix relative to the WoW folder, and
 * a random card id written at install. It is consent and branding, not
 * tracking: nothing in it names a user, a machine, an account or the mount
 * path.
 *
 * A marker is data read off a removable card (AGENTS.md rule 6): one that
 * isn't the shape below, or whose prefix lies outside the card (also
 * through a link), reads as no marker.
 */

import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import type { ArtworkSetId, BrandingId, ShortcutBranding } from "../../api/contracts";
import { isShortcutBranding } from "./Brandings";
import { BATTLE_NET_CONFIG, BATTLE_NET_DIR } from "./InstallCommon";
import { isRecord } from "./Shapes";

/** The marker's file name in the WoW folder. */
export const CARD_MARKER = "wowdeck.json";

/** The prefix of the Battle.net on the card mounted at `mount`, beside the card's WoW folder (ADR 0025). */
export function cardPrefix(mount: string): string {
  return join(mount, "WoWDeck", "prefix");
}

/** The launch option that sets a card Battle.net's shortcut's prefix (ADR 0025). */
export function cardLaunchOptions(mount: string): string {
  return `STEAM_COMPAT_DATA_PATH="${cardPrefix(mount)}" %command%`;
}

/** The prefix part of a launch option: `STEAM_COMPAT_DATA_PATH="…"`, or unquoted. */
const COMPAT_DATA_PATH = /STEAM_COMPAT_DATA_PATH=(?:"[^"]*"|\S*)/;

/**
 * The launch option `saved` with its prefix part set to the card mounted
 * at `mount` (ADR 0025), whatever else the player added kept as it is.
 * Without a prefix part, the card's goes in front of Steam's command.
 */
export function withCardPrefix(saved: string, mount: string): string {
  const part = `STEAM_COMPAT_DATA_PATH="${cardPrefix(mount)}"`;
  if (COMPAT_DATA_PATH.test(saved)) return saved.replace(COMPAT_DATA_PATH, () => part);
  if (saved.includes("%command%")) return `${part} ${saved}`;
  return saved.trim() ? `${cardLaunchOptions(mount)} ${saved.trim()}` : cardLaunchOptions(mount);
}

/**
 * What the shortcut of the card mounted at `mount` starts (install.launcher):
 * Battle.net's launcher in the card's prefix, its folder, and the launch
 * option that sets the prefix.
 */
export function cardLauncher(mount: string): { exe: string; startDir: string; launchOptions: string } {
  const startDir = join(cardPrefix(mount), ...BATTLE_NET_DIR);
  return { exe: join(startDir, "Battle.net Launcher.exe"), startDir, launchOptions: cardLaunchOptions(mount) };
}

/** The marker as `wowdeck.json` holds it. */
export interface CardMarker {
  branding: BrandingId;
  artworkSet: ArtworkSetId;
  /** The card Battle.net's prefix, relative to the WoW folder (`../WoWDeck/prefix`). */
  prefix: string;
  cardId: string;
}

/** A marker read off a card, with its prefix resolved to a host path on that card. */
export interface ReadCardMarker extends CardMarker {
  prefixPath: string;
}

const CARD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A new card's id: random, so it says nothing about the card, the machine or the player. */
export function newCardId(): string {
  return randomUUID();
}

/** Write a new marker into `wowFolder`, creating the folder when it isn't there yet. */
export async function writeCardMarker(
  wowFolder: string,
  { branding, prefixPath, cardId }: { branding: ShortcutBranding; prefixPath: string; cardId: string },
): Promise<void> {
  await mkdir(wowFolder, { recursive: true });
  await save(wowFolder, {
    branding: branding.branding,
    artworkSet: branding.set,
    prefix: relative(wowFolder, prefixPath),
    cardId,
  });
}

/**
 * The marker in the WoW folder of the card mounted at `mount`; null when
 * there is none, it isn't a marker's shape, or its prefix isn't on the card.
 */
export async function readCardMarker(mount: string, wowFolder: string): Promise<ReadCardMarker | null> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(join(wowFolder, CARD_MARKER), "utf8"));
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const { branding, artworkSet, prefix, cardId } = parsed;
  if (!isShortcutBranding({ branding, set: artworkSet })) return null;
  if (typeof prefix !== "string" || prefix === "" || isAbsolute(prefix)) return null;
  if (typeof cardId !== "string" || !CARD_ID.test(cardId)) return null;
  const prefixPath = resolve(wowFolder, prefix);
  if (!(await onCard(mount, prefixPath))) return null;
  return { branding: branding as BrandingId, artworkSet: artworkSet as ArtworkSetId, prefix, cardId, prefixPath };
}

/** The WoW folder Install WoW offers at the top of a card (WowFolders). */
export const CARD_WOW_FOLDER = "World of Warcraft";

/**
 * The card mounted at `mount`'s WoW folder and its marker; null when it has
 * none. The folder is `<card>/World of Warcraft`, or one the player picked
 * elsewhere on the card, which the card Battle.net's DefaultInstallPath
 * names as `W:/<its path on the card>` (InstallWow). Either must be a
 * folder on the card, not a link off it (rule 6).
 */
export async function findCardMarker(mount: string): Promise<{ wowFolder: string; marker: ReadCardMarker } | null> {
  for (const wowFolder of [join(mount, CARD_WOW_FOLDER), await installPathOn(mount)]) {
    if (wowFolder === null || !(await onCard(mount, wowFolder))) continue;
    // A link where the WoW folder would be leads off the card.
    if (!(await lstat(wowFolder).then((s) => s.isDirectory(), () => false))) continue;
    const marker = await readCardMarker(mount, wowFolder);
    if (marker) return { wowFolder, marker };
  }
  return null;
}

/** The folder on the card at `mount` its Battle.net's DefaultInstallPath names (`W:/…`); null for none or one off the card. */
async function installPathOn(mount: string): Promise<string | null> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(join(cardPrefix(mount), ...BATTLE_NET_CONFIG), "utf8"));
  } catch {
    return null;
  }
  const client = isRecord(parsed) ? parsed.Client : null;
  const install = isRecord(client) ? client.Install : null;
  const path = isRecord(install) ? install.DefaultInstallPath : null;
  if (typeof path !== "string" || !/^w:[\\/]/i.test(path)) return null;
  const parts = path.slice(3).split(/[\\/]/).filter((part) => part !== "" && part !== ".");
  if (parts.length === 0 || parts.includes("..")) return null;
  return join(mount, ...parts);
}

/** Rewrite the branding and artwork set of the marker in `wowFolder`; false when it has no marker. */
export async function updateCardMarkerBranding(mount: string, wowFolder: string, branding: ShortcutBranding): Promise<boolean> {
  const marker = await readCardMarker(mount, wowFolder);
  if (!marker) return false;
  await save(wowFolder, { branding: branding.branding, artworkSet: branding.set, prefix: marker.prefix, cardId: marker.cardId });
  return true;
}

/** Whether `path` lies on the card mounted at `mount`, below its root, also once links are followed. */
async function onCard(mount: string, path: string): Promise<boolean> {
  if (!below(mount, path)) return false;
  const real = await realpath(path).catch(() => null);
  if (real === null) return true;
  const realMount = await realpath(mount).catch(() => null);
  return realMount !== null && below(realMount, real);
}

function below(root: string, path: string): boolean {
  const inside = relative(root, path);
  return inside !== "" && !inside.startsWith("..") && !isAbsolute(inside);
}

/** Write the marker whole: a temporary file renamed over it, so a pulled card never holds half of one. */
async function save(wowFolder: string, marker: CardMarker): Promise<void> {
  const target = join(wowFolder, CARD_MARKER);
  const temporary = `${target}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(marker, null, 2)}\n`);
    await rename(temporary, target);
  } catch (err) {
    await rm(temporary, { force: true });
    throw err;
  }
}
