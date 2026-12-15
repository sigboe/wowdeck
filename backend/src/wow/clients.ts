/**
 * Extracted and adapted from WowUp (GPL-3.0).
 * Upstream: wowup/wowup-electron/src/common/constants.ts (folder names)
 *       + wowup/wowup-electron/app/services/warcraft/warcraft-platform.service.ts
 *         (getClientTypeForFolderName)
 *       + wowup/wowup-lib/src/utils/wow-client.utils.ts (WowGameType, getWowGameType)
 * Commit: 89a0981ad00290d40368bf2a9f60209a40198502
 * Modified: yes — upstream's folder constants, folder switch and game type
 *   switch folded into one record per client, with the plugin's names,
 *   wire game type and Battle.net launch code beside them.
 * See docs/wowup-provenance.md.
 */

import { CLASSIC_LAUNCH_TARGET, type GameType } from "../api/contracts";
import { WowClientType } from "./types";

/** The WowUp Hub's game type, which groups clients that share addon lists. */
export enum WowGameType {
  Retail = "retail",
  Classic = "classic",
  BurningCrusade = "burningCrusade",
  WOTLK = "wotlk",
  Cata = "cata",
  Mists = "mists",
  Forever = "forever",
}

/**
 * How WoWDeck asks Battle.net for a client: `--exec="launch <code>"`.
 * `WoW` starts Retail, `WoWF` Forever, and `WoWC` the Classic version
 * Battle.net has active, so Mists of Pandaria Classic, Classic Era and
 * Anniversary share the one Classic row. Sources: docs/steam-launch-targets.md.
 */
export interface BattleNetLaunch {
  code: string;
  /** Set on clients that share one Play menu row: that row's target id. */
  row?: typeof CLASSIC_LAUNCH_TARGET;
}

const CLASSIC_ROW: BattleNetLaunch = { code: "WoWC", row: CLASSIC_LAUNCH_TARGET };

export interface WowClient {
  clientType: WowClientType;
  /** The flavor folder under the WoW root, e.g. `_forever_`. */
  folder: string;
  /**
   * The wire game type: the addon family. Several clients share one, and
   * WTF backup flavor keys derive from it, so values must never change.
   * The first client in the table with a game type is the one that game
   * type maps back to.
   */
  gameType: GameType;
  wowGameType: WowGameType;
  /** Short, CurseForge-style player-facing name. */
  shortName: string;
  /** WowUp's full name, shown in Installation details. */
  fullName: string;
  /**
   * Names the plugin once generated for this client and no longer does.
   * On a rename, move the old short or full name here; a detected
   * installation still carrying it is refreshed to the new short name.
   */
  formerNames: readonly string[];
  /** Absent: the Play menu has no row for it; Battle.net's own Play starts it. */
  launch?: BattleNetLaunch;
  /**
   * Install WoW can download this client through Blizzard's Agent. Only
   * installable clients carry a patch product and a version UID.
   */
  installable: boolean;
  /** GLOSSARY: Patch product. The name its versions are listed under on Blizzard's patch service. */
  patchProduct?: string;
  /** GLOSSARY: Version UID. The Agent's `uid` for this client (`POST /install`, `GET /game/<uid>`). */
  versionUid?: string;
}

/** A client Install WoW can download (`installable` is true). */
export type InstallableWowClient = WowClient & { installable: true; patchProduct: string; versionUid: string };

/**
 * Spike #366 (kaptan): the Agent took `POST /install` for these five uids,
 * and each patch product's versions answered 200. The Agent accepts any uid,
 * but Battle.net knows a client only by its own uid, which is the patch
 * product: an install under another uid shows as "Install" in Battle.net
 * (Forever as `wow_forever`, Deck, 2026-12-13).
 */
function installable(patchProduct: string, versionUid = patchProduct) {
  return { installable: true, patchProduct, versionUid } as const;
}

const NOT_INSTALLABLE = { installable: false } as const;

/**
 * One record per WoW client: the single source of truth for folders,
 * names, game types and Play menu rows. Add a client here and nowhere else.
 * The order is the order clients are listed in.
 *
 * `ClassicBeta` -> "Forever Beta" matches WowUp's rename in v2.24.1
 * (upstream 41352f97), once WoW Forever took the name "Forever".
 */
export const WOW_CLIENTS: readonly WowClient[] = [
  {
    clientType: WowClientType.Retail,
    folder: "_retail_",
    gameType: "retail",
    wowGameType: WowGameType.Retail,
    shortName: "Retail",
    fullName: "World of Warcraft",
    formerNames: [],
    launch: { code: "WoW" },
    ...installable("wow"),
  },
  {
    clientType: WowClientType.Classic,
    folder: "_classic_",
    gameType: "classic",
    wowGameType: WowGameType.Mists,
    shortName: "Classic",
    fullName: "Mists of Pandaria Classic",
    formerNames: [],
    launch: CLASSIC_ROW,
    ...installable("wow_classic"),
  },
  {
    clientType: WowClientType.ClassicEra,
    folder: "_classic_era_",
    gameType: "classic_era",
    wowGameType: WowGameType.Classic,
    shortName: "Classic Era",
    fullName: "World of Warcraft Classic",
    formerNames: [],
    launch: CLASSIC_ROW,
    ...installable("wow_classic_era"),
  },
  {
    clientType: WowClientType.RetailPtr,
    folder: "_ptr_",
    gameType: "ptr",
    wowGameType: WowGameType.Retail,
    shortName: "Retail PTR",
    fullName: "PTR (Midnight)",
    formerNames: [],
    ...NOT_INSTALLABLE,
  },
  {
    clientType: WowClientType.ClassicPtr,
    folder: "_classic_ptr_",
    gameType: "classic",
    wowGameType: WowGameType.Mists,
    shortName: "Classic PTR",
    fullName: "PTR (MoP Classic)",
    formerNames: [],
    ...NOT_INSTALLABLE,
  },
  {
    clientType: WowClientType.ClassicEraPtr,
    folder: "_classic_era_ptr_",
    gameType: "classic_era",
    wowGameType: WowGameType.Classic,
    shortName: "Classic Era PTR",
    fullName: "PTR (Classic Era)",
    formerNames: [],
    ...NOT_INSTALLABLE,
  },
  {
    clientType: WowClientType.Beta,
    folder: "_beta_",
    gameType: "beta",
    wowGameType: WowGameType.Retail,
    shortName: "Retail Beta",
    fullName: "The War Within Beta",
    formerNames: [],
    ...NOT_INSTALLABLE,
  },
  {
    clientType: WowClientType.ClassicBeta,
    folder: "_classic_beta_",
    gameType: "classic_beta",
    wowGameType: WowGameType.Forever,
    shortName: "Forever Beta",
    fullName: "World of Warcraft: Forever Beta",
    formerNames: ["Forever", "World of Warcraft: Forever"],
    ...NOT_INSTALLABLE,
  },
  {
    clientType: WowClientType.RetailXPtr,
    folder: "_xptr_",
    gameType: "ptr",
    wowGameType: WowGameType.Retail,
    shortName: "Retail XPTR",
    fullName: "PTR (TWW 11.2.7)",
    formerNames: [],
    ...NOT_INSTALLABLE,
  },
  {
    clientType: WowClientType.Anniversary,
    folder: "_anniversary_",
    gameType: "classic_era",
    wowGameType: WowGameType.BurningCrusade,
    shortName: "Anniversary",
    fullName: "Burning Crusade Anniversary",
    formerNames: [],
    launch: CLASSIC_ROW,
    ...installable("wow_anniversary"),
  },
  {
    clientType: WowClientType.Forever,
    folder: "_forever_",
    gameType: "forever",
    wowGameType: WowGameType.Forever,
    shortName: "Forever",
    fullName: "World of Warcraft: Forever",
    formerNames: [],
    launch: { code: "WoWF" },
    ...installable("wowf"),
  },
  {
    clientType: WowClientType.ClassicTitan,
    folder: "_classic_titan_",
    gameType: "classic_titan",
    wowGameType: WowGameType.WOTLK,
    shortName: "Titan Reforged",
    fullName: "World of Warcraft Titan Reforged Classic",
    formerNames: [],
    ...NOT_INSTALLABLE,
  },
  {
    clientType: WowClientType.ClassicCnBeta,
    folder: "_cn_beta_",
    gameType: "cn_beta",
    wowGameType: WowGameType.Forever,
    shortName: "China Beta",
    // WowUp has no full name for it.
    fullName: "China Beta",
    formerNames: [],
    ...NOT_INSTALLABLE,
  },
];

const byType = new Map(WOW_CLIENTS.map((c) => [c.clientType, c]));
const byFolder = new Map(WOW_CLIENTS.map((c) => [c.folder, c]));

/** A client's record; undefined for `WowClientType.None`. */
export function wowClient(clientType: WowClientType): WowClient | undefined {
  return byType.get(clientType);
}

/** The client installed in a flavor folder (exact, lower-case name). */
export function wowClientForFolder(folder: string): WowClient | undefined {
  return byFolder.get(folder);
}

/** The main client of a wire game type: the first in the table that carries it. */
export function wowClientForGameType(gameType: string): WowClient | undefined {
  return WOW_CLIENTS.find((c) => c.gameType === gameType);
}

/** The clients Install WoW can download, in table order. */
export function installableWowClients(): InstallableWowClient[] {
  return WOW_CLIENTS.filter((c): c is InstallableWowClient => c.installable);
}

/** The installable client with this version UID; undefined for any other. */
export function installableWowClient(versionUid: unknown): InstallableWowClient | undefined {
  return installableWowClients().find((c) => c.versionUid === versionUid);
}
