/**
 * Wire protocol contracts shared by the engine, the Python bridge and the
 * frontend. This is the single source of truth for the RPC surface.
 *
 * Transport: newline-delimited JSON over the engine process stdin/stdout.
 */

export const PROTOCOL_VERSION = 1;

/** Request sent by the Python bridge to the engine. */
export interface RpcRequest {
  id: number;
  method: string;
  params: Record<string, unknown>;
}

/** Successful response. */
export interface RpcResult {
  id: number;
  result: unknown;
}

/** Error response. */
export interface RpcError {
  id: number;
  error: { code: string; message: string };
}

/**
 * The answer of a method that never throws for an expected failure: the
 * result, or the error a thrown RPC would carry (code from errorCodeFor).
 */
export interface Settled<T> {
  result: T | null;
  error: { code: string; message: string } | null;
}

/** Engine-initiated event, relayed to the frontend by the bridge. */
export interface RpcEvent {
  event: string;
  params: Record<string, unknown>;
}

export type RpcMessage = RpcRequest | RpcResult | RpcError | RpcEvent;

export function isRpcRequest(msg: RpcMessage): msg is RpcRequest {
  return (msg as RpcRequest).method !== undefined;
}

export function isRpcEvent(msg: RpcMessage): msg is RpcEvent {
  return (msg as RpcEvent).event !== undefined && !isRpcRequest(msg);
}

// ---------------------------------------------------------------------------
// Domain types (grows during extraction; keep backend-only types in the wow/
// subtree, only wire-visible shapes here)
// ---------------------------------------------------------------------------

export type GameType =
  | "retail"
  | "classic"
  | "classic_era"
  | "forever"
  | "classic_beta"
  | "classic_titan"
  | "cn_beta"
  | "ptr"
  | "beta";

/** How an installation entered the installation list. */
export type InstallationSource = "detected" | "manual";

/**
 * An installation a folder holds (installations.inspect). Restoration offers
 * its saved name, and its saved game type when a custom layout has none to detect.
 */
export interface FoundInstallation {
  gameType: GameType;
  displayName: string;
}

/** A Steam library shortcut linked to a discovered installation. */
export interface SteamGameLink {
  appId: number;
  name: string;
}

/**
 * How a linked game got on the list: detection found it, or the player
 * added it. A game both found and added is found.
 */
export type LinkedGameSource = "found" | "added";

/** GLOSSARY: Linked game. */
export interface LinkedGame extends SteamGameLink {
  source: LinkedGameSource;
}

/**
 * Who starts a linked game's Play on this machine, decided once at engine
 * startup. `droiddeck`: DroidDeck's store launcher
 * (`/usr/local/bin/droiddeck-store-launch`, executable, under the engine's
 * system root) replaces Steam's start of every Battle.net game, so WoWDeck
 * leaves Play to it: every `launch.*` method treats every app id as having
 * no launch state, and `launch.select` is refused with
 * "play_left_to_droiddeck". Saved launch targets and Play starts WoW stay
 * as they are. `wowdeck` everywhere else.
 */
export type PlayOwner = "wowdeck" | "droiddeck";

/**
 * The engine's one answer to "which Steam games get WoWDeck's section,
 * badge and Play button" (linkedGames.get, linkedGames.changed).
 */
export type LinkedGames = {
  /**
   * Show in Steam (PluginSettings.steamEnabled). Off: Steam's pages show
   * nothing of WoWDeck and every `launch.*` method treats every app id as
   * unlinked. `games` is kept either way.
   */
  enabled: boolean;
  /** One entry per app id, in app id order. */
  games: LinkedGame[];
  /**
   * The found games the player removed (PluginSettings.steamRemovedGames),
   * in the order removed: the Add a game picker lists them first, marked
   * Removed.
   */
  removed: SteamGameLink[];
  /** Who owns Play on this machine (PlayOwner); the same for every game. */
  playOwner: PlayOwner;
};

/** linkedGames.find's answer. */
export type FoundGames = LinkedGames & {
  /** The linked games this search brought back or found for the first time, in app id order. */
  found: LinkedGame[];
};

export type InstallationPreferences = Partial<Pick<Installation, "autoUpdateEnabled" | "hidden">>;

/**
 * Whether an installation's folder (`path`) can be reached right now,
 * worked out on every answer and never stored (GLOSSARY: Unavailable
 * installation). "notInserted" is an unreachable folder under `/run/media`,
 * where removable drives mount; "unavailable" is any other. A folder that
 * doesn't answer within a short time counts as unreachable, and so does one
 * on another card than the installation's own: two cards mounted at the same
 * path are two installations with the same `path`.
 *
 * An unreachable installation's addon work is paused: a call that would
 * change its addons, scan its folders, update or back it up is refused with
 * error code "installation_unavailable" (the message names the card or the
 * folder), and background checks, automatic updates and the like skip it.
 * Read-only answers come from what is stored (`addons.list` answers its
 * stored records, `unverified`). TradeSkillMaster's Ledger and auction
 * data have nothing stored, so their reads are refused too. Removing it from the list still works and
 * touches only WoWDeck's own records. Unavailable takes precedence over
 * recovery required (ADR 0006): its recovery waits until the folder is back.
 */
export type InstallationAvailability = "available" | "notInserted" | "unavailable";

/** A World of Warcraft installation (one per game flavor). */
export interface Installation {
  autoUpdateEnabled: boolean;
  hidden: boolean;
  id: string;
  gameType: GameType;
  /** Absolute path of the flavor root, e.g. .../World of Warcraft/_retail_ */
  path: string;
  /** Whether `path` can be reached now. An unavailable installation stays on the list as it was. */
  availability: InstallationAvailability;
  /** Absolute path of the Interface/AddOns directory. */
  addonsPath: string;
  displayName: string;
  /** Short client name, e.g. "Forever Beta" (client table, wow/clients.ts). */
  clientName: string;
  /** WowUp's full client name, e.g. "World of Warcraft: Forever Beta". */
  clientFullName: string;
  /** "manual" when the user added/confirmed this installation, "detected" otherwise. */
  source: InstallationSource;
  /** True when this is the engine's canonical active installation. */
  selected: boolean;
  /** Product version string when discoverable, else null. */
  version: string | null;
  /**
   * Steam shortcuts proven to launch this installation by registry or
   * executable discovery: detection evidence only. Whether a game is linked
   * is `linkedGames.get`'s answer.
   */
  steamGames?: SteamGameLink[];
}

/** An installed addon as reported by scanning the AddOns directory. */
export interface Addon {
  id: string;
  installationId: string;
  folderName: string;
  name: string;
  version: string | null;
  author: string | null;
  notes: string | null;
  interfaceVersion: string | null;
  /** Required dependencies from the TOC (`## Dependencies` / `## RequiredDeps`): folder names. */
  dependencies: string[];
  /** Optional dependencies from the TOC (`## OptionalDeps`): folder names. */
  optionalDependencies: string[];
  /**
   * Required dependencies whose folder is not in AddOns (WF-11): the addon
   * will not load. Blizzard's own (Blizzard_*) ship with the game and are
   * never missing.
   */
  missingDependencies: string[];
  /**
   * A library (WF-22): installed only because another addon needs it.
   * Stays one when nothing needs it any more; removed only when the user
   * chooses to (ADR 0008).
   */
  installedAsDependency: boolean;
  /**
   * Names of installed addons (same installation) that need this one: its
   * source lists it as required, or their TOC names one of its folders
   * (required or optional dependency).
   */
  neededBy: string[];
  /**
   * Names of the libraries removing this addon would leave unneeded, those
   * only they needed included: what Remove offers to remove too
   * (`addons.remove`'s `removeLibraries`). Empty for unmanaged folders.
   */
  leavesUnneeded: string[];
  /** Version kept from before the last update, for addons.rollback (BEYOND-02); null when none. */
  previousVersion: string | null;
  /**
   * addons.rollback returns to the newest release, which an earlier rollback
   * left: the menu offers "Undo rollback" instead of "Roll back". Decided by
   * release id, and by the version texts where an id is unknown.
   */
  undoesRollback: boolean;
  /** Automatic updates paused for this addon (WF-02): after a rollback to an older version, or by hand. */
  autoUpdatePaused: boolean;
  /**
   * Updated within the last `newlyUpdatedHours` (PC-07; any successful
   * update: manual, Update all, auto-update), unless a newer update has been
   * discovered since. Discovery clears this durably until another successful
   * update. Shared by status tags and My Addons sorting.
   */
  newlyUpdated: boolean;
  loadOnDemand: boolean;
  /** Provider that manages this addon, null when unmanaged. */
  providerId: string | null;
  externalId: string | null;
  externalUrl: string | null;
  gameVersion: string | null;
  /** Present when an update is available. */
  availableVersion: string | null;
  updateAvailable: boolean;
  ignored: boolean;
  /**
   * Why `ignored` is true: "user" = ignored from the menu; "git_repo" = a
   * git checkout, never matched or updated (listed unmanaged);
   * "raiderio_client" = a folder Raider.IO's own client keeps up to date,
   * never matched or updated (listed unmanaged). Null when not ignored.
   */
  ignoreReason: "user" | "git_repo" | "raiderio_client" | null;
  /** True when `problem` is set; kept for older readers. */
  broken: boolean;
  /**
   * "folders_missing": one or more of the addon's folders are gone from
   * AddOns (deleted outside the plugin). "not_on_provider": the provider no
   * longer returns the addon (removed there, or no file for this game
   * version). Null when fine.
   */
  problem: "folders_missing" | "not_on_provider" | null;
  /**
   * Managed by a source that is turned off or not set up (ProviderInfo.available
   * false): it is neither checked nor updated until the source is back. The
   * "Source off" tag.
   */
  sourceOff: boolean;
  /** Managed by a provider that allows installing the same release again (addons.reinstall). */
  canReinstall: boolean;
  /** Release channel the addon follows (WF-03). */
  channel: ReleaseChannel;
  /**
   * addons.setChannel is allowed: a provider with release channels
   * (CurseForge, WowUp Hub), and either a pre-release newer than stable or
   * the addon already follows Beta/Alpha.
   */
  canChangeChannel: boolean;
  /** When provided, only these account-permitted channels may be chosen. */
  allowedChannels?: ReleaseChannel[];
  /** For the My Addons Details action's result header — the backend's own WowAddon model already carries this. */
  thumbnailUrl: string | null;
}

/** An addon change's answer: the addon as it is now, and how the operation went. */
export interface AddonOperation {
  addon: Addon;
  operation: OperationResult;
}

/** An addon release channel (WowUp's Stable / Beta / Alpha). */
export type ReleaseChannel = "stable" | "beta" | "alpha";

export interface SearchResultScreenshot {
  url: string;
  thumbnailUrl: string | null;
  title: string | null;
}

/**
 * The client/flavor a game version belongs to, as the provider identifies
 * it. CurseForge reports this per version (its own gameVersionTypeId), so a
 * version number never has to be guessed into a flavor: 3.80.x is Titan
 * Reforged because the provider says so, not because 3.80 means anything to
 * us. `retail` still spans expansions, which the version's major.minor
 * names (11.x = The War Within, 12.x = Midnight, …).
 */
export type GameVersionClient =
  | "retail"
  | "classic_era"
  | "anniversary"
  | "wrath"
  | "cataclysm"
  | "mists"
  | "titan_reforged"
  | "forever";

export interface SearchResult {
  providerId: string;
  externalId: string;
  name: string;
  author: string | null;
  downloadCount: number | null;
  /** Plain-text summary (HTML/markdown stripped), user-presentable. */
  summary: string | null;
  thumbnailUrl: string | null;
  websiteUrl: string | null;
  latestVersion: string | null;
  /** WoW client the latest file targets (e.g. "11.0.2"), when known. */
  gameVersion: string | null;
  /**
   * Every game version the latest file targets, when the provider lists
   * more than one (CurseForge's per-file list; TukUI's patch list); null
   * when unknown. `gameVersion` is its first entry.
   */
  gameVersions: string[] | null;
  /**
   * The client/flavor of the entries in `gameVersions` the provider
   * identifies, keyed by version (CurseForge's per-file type ids). Null
   * when the provider doesn't say, as with TukUI's patch list.
   */
  gameVersionClients: Record<string, GameVersionClient> | null;
  /** Release day (YYYY-MM-DD) of the latest file, when the provider reports a real date. */
  releasedAt: string | null;
  /** Release channel of the latest file, when known. */
  channel: ReleaseChannel | null;
  /**
   * What each channel would install, when the provider has release
   * channels and some pre-release is newer than stable; null otherwise (no
   * real choice). `fileChannel` is the file's own channel: Beta may
   * resolve to a newer Stable file, and a channel with no file of its own
   * falls back to the newest file of any channel (upstream getLatestFile).
   */
  channelReleases: Array<{ channel: ReleaseChannel; version: string; fileChannel: ReleaseChannel }> | null;
  /** Required dependencies of the file that would be installed (WF-11); installed with it. The provider gives ids, not names. */
  requiredDependencies: number;
  /**
   * Every dependency of the file that would be installed, for the Details
   * Relationships page (WF-11): provider ids; names via addons.lookup.
   * Embedded libraries ship inside the addon. CurseForge has no API for
   * dependants (the addons that need this one).
   */
  relationships: Array<{ externalId: string; relation: "required" | "optional" | "embedded" }>;
  /** CurseForge favorites; null for other providers. */
  favoriteCount: number | null;
  /** Details modal Gallery — already on the provider's own response. */
  screenshots: SearchResultScreenshot[];
}

/**
 * The providers that failed in a lookup across several (a search, finding
 * sources), so the UI can tell a failure from an empty result.
 */
export type ProviderErrors = Array<{ providerId: string; error: string }>;

export interface ProviderInfo {
  id: string;
  name: string;
  enabled: boolean;
  /** Enabled and configured: usable for search, install and updates (ProviderRegistry.usable). */
  available: boolean;
  requiresApiKey: boolean;
  /** False when the provider needs configuration (e.g. API key) that is missing. */
  configured: boolean;
  /** False means this provider can never be toggled (e.g. GitHub) — the Settings UI must not render a toggle for it. */
  allowEdit: boolean;
  /** False means this provider has no catalog name-search (e.g. GitHub/WowInterface) — never list it in the Search box's helper text. */
  catalogSearch: boolean;
  /** Has Get Addons' Latest and Popular lists (discover.latest/popular): CurseForge, WowUp Hub. */
  discovers: boolean;
}

/**
 * A provider-scoped addon category. `id` is only meaningful to the
 * provider that returned it — never a universal id.
 */
export interface ProviderCategory {
  id: string;
  name: string;
}

export interface OperationResult {
  operationId: string;
  addonId: string | null;
  status: "updated" | "installed" | "removed" | "current" | "failed" | "skipped";
  error: string | null;
  /**
   * A failed operation's stable code, when its source gave the failure one
   * (a `ProviderError` code): "digest_mismatch" when the download didn't
   * match the SHA-256 its source published (a GitHub release asset's
   * digest), so nothing was changed; "no_version_for_client" when the source
   * has the addon, but no release of it for the installation's WoW version;
   * "source_timeout" when the source, or the connection to it, didn't answer
   * in time, so nothing is known about the addon.
   * `error` stays the player's text.
   */
  errorCode?: string;
  /** The addon's name, set where the caller has no addon record to look it up (import results). */
  addonName?: string;
  /**
   * Unique provider external ids of required targets that failed at any
   * depth during this install. Protected existing libraries are omitted.
   */
  missingRequiredDependencies?: string[];
  /**
   * The operation succeeded, but its cleanup didn't finish: temporary files
   * or its transaction marker are left. Plain text to show with the success;
   * the leftovers stay known as committed (never restored or undone) and go
   * at the next addon change. Root install results aggregate warnings from
   * successful descendants too. Never set on a failed operation.
   */
  cleanupWarning?: string;
  /**
   * Set (always with status "failed") when the installation is recovery
   * required: this operation's undo stopped and left recovery copies, or
   * it was refused because an earlier one did. Unlike an ordinary
   * failure, trying again does not help until recovery.
   */
  recoveryRequired?: true;
  /**
   * The separate addon operations this one ran after its own addon
   * committed, in order, each with `addonName` when known: the required
   * dependencies installed with it at every depth, or the libraries its
   * removal left unneeded. Each committed or failed on its own and stays that way;
   * this operation's `status` is its own addon's. An ordinary failure lets
   * the next one run; after one sets `recoveryRequired`, the rest are
   * refused (failed, `recoveryRequired`) and nothing more changes in the
   * installation. Install follow-ups are flat, unique per target, in execution
   * order, with no nested follow-ups. The returned and broadcast root result
   * include the complete traversal. Absent when there were none.
   */
  followUps?: OperationResult[];
}

/**
 * Whether an installation's addons can change (ADR 0006). "recoveryRequired":
 * an addon operation could not put its files back; addon changes, scans and
 * removing the installation are refused there until recovery.
 */
export interface InstallationRecoveryStatus {
  installationId: string;
  status: "ready" | "recoveryRequired";
}

/**
 * Whether the engine could read its saved state file (ADR 0006). One that
 * exists but can't be read may hold recovery information, so the engine
 * keeps it as it is: addon changes are paused in every installation and
 * nothing is saved (settings and installations included) until the player
 * repairs or restores it and restarts. The installation list is empty then,
 * so this is the only place the block shows; `reason` and `nextStep` word it.
 */
export type StateFileRecoveryStatus =
  | { status: "readable" }
  | { status: "unreadable"; reason: string; nextStep: string };

/**
 * What a recovery-required installation's recovery is about, pre-digested
 * for display (see `installations.recoveryDetails`). Locations are
 * AddOns-relative display text ("AddOns/Suite"), never paths to act on.
 */
export interface InstallationRecoveryDetails {
  installationId: string;
  installationName: string;
  status: InstallationRecoveryStatus["status"];
  /** One entry per addon operation whose undo stopped; empty when ready. */
  operations: RecoveryOperationDetails[];
  /**
   * Whether Retry recovery (`installations.retryRecovery`) can be offered:
   * every stopped operation left recovery information this build can read.
   * When it can't, `reason` says why and `nextStep` what to do instead.
   * Offered still runs every check again and may refuse.
   */
  retry: RecoveryActionAvailability;
  /**
   * Whether Verify recovery (`installations.verifyRecovery`) can be
   * offered, on the same terms: it needs readable recovery information to
   * know what the original arrangement was. Offered still checks every
   * byte and may refuse.
   */
  verify: RecoveryActionAvailability;
}

/** Whether a recovery action can be offered; when not, why and what to do instead. */
export type RecoveryActionAvailability = { available: true } | { available: false; reason: string; nextStep: string };

/**
 * What Retry recovery did. "recovered": the original files and records are
 * back and the installation's addons can change again (`cleanupWarning`
 * when temporary files are left). "refused": nothing was overwritten,
 * deleted or recreated, the installation stays recovery required, and
 * `reason`, `nextStep` and `conflicts` explain what is in the way.
 * `restored` names the addons put back either way (one refused operation
 * doesn't undo another that finished).
 */
export type RecoveryRetryResult =
  | { installationId: string; status: "recovered"; restored: string[]; cleanupWarning?: string }
  | {
      installationId: string;
      status: "refused";
      restored: string[];
      reason: string;
      nextStep: string;
      conflicts: { location: string; reason: string }[];
    };

/**
 * What Verify recovery found. "verified": the original folders are back
 * exactly as they were (every byte, and nothing where nothing was), the
 * original record is saved and the installation's addons can change again
 * (`cleanupWarning` when temporary files are left). "refused": nothing was
 * changed and the installation stays recovery required; `conflicts` lists
 * what still differs from the original. `verified` names the addons whose
 * repair was confirmed either way.
 */
export type RecoveryVerifyResult =
  | { installationId: string; status: "verified"; verified: string[]; cleanupWarning?: string }
  | {
      installationId: string;
      status: "refused";
      verified: string[];
      reason: string;
      nextStep: string;
      conflicts: { location: string; reason: string }[];
    };

/** The addon operations an addon transaction commits (ADR 0006). */
export const ADDON_OPERATIONS = ["install", "update", "remove", "rollback"] as const;
export type AddonOperationKind = (typeof ADDON_OPERATIONS)[number];

export interface RecoveryOperationDetails {
  transactionId: string;
  /** The addon's name from its original record, else its id. */
  addonName: string;
  /** The version the original record had; null for a new install or none known. */
  originalVersion: string | null;
  /** "unknown" when the recovery information can't be read. */
  operation: AddonOperationKind | "unknown";
  /** When the operation began (epoch ms); null when not recorded. */
  startedAt: number | null;
  /** Where the original files are kept now, and where each belongs. */
  preserved: { location: string; belongsAt: string }[];
  /** What stands in the way of putting the original arrangement back. */
  conflicts: { location: string; reason: string }[];
}

/** One row of an import preview — see `addons.previewImport`. */
export type ImportState = "new" | "no_change" | "conflict" | "unresolved";

export interface ImportComparison {
  name: string;
  providerId: string;
  externalId: string;
  versionId: string | null;
  state: ImportState;
  /** Human-readable reason, set for every state except "new". */
  reason: string | null;
  /**
   * The list marks it a library, installed only as another addon's required
   * dependency (the export's own `dependency` key); imported as one (WF-21).
   */
  dependency: boolean;
}

export interface ImportSummary {
  addedCt: number;
  noChangeCt: number;
  conflictCt: number;
  unresolvedCt: number;
  comparisons: ImportComparison[];
}

/**
 * What `addons.inspectArchive` found in a local addon archive (Manual
 * Install's From a file): the preview card shown before anything is
 * installed.
 */
export interface ArchivePreview {
  /** The archive's own file name, e.g. Foo-1.2.zip. */
  fileName: string;
  /** The addon's TOC title, falling back to the file name. */
  name: string;
  /** From the addon's TOC, when it states one. */
  author: string | null;
  /** The addon's own version from its TOC, when it states one. */
  version: string | null;
  /** The addon folders the archive installs; a bundle ships several. */
  folders: string[];
  /** The `addons.install` pair for this archive: always "File" here. */
  providerId: string;
  /** The `addons.install` external id: the archive's canonical path. */
  externalId: string;
  /** What Install will do with the installed addons (the card's button). */
  match: ArchiveMatch;
}

/**
 * What installing a picked archive does to the installation's records
 * (`ArchivePreview.match`), by the match rule a direct link's install
 * follows too: an archive that installs any folder exactly one record owns
 * goes into that record.
 *
 * - "new": no record owns any of its folders; Install adds one.
 * - "update": it goes into that record in place (id, flags and name kept,
 *   the files on disk kept as its previous version); the card says
 *   "Updates <name>".
 * - "reinstall": the same archive is already installed as that record.
 * - "takeover": an "update" of a record from a catalogue provider
 *   (CurseForge, Wago, …; `providerId`). Install switches its source to
 *   the file or link, so it stops getting update checks from there; the
 *   card warns before Install. A record from another file or link is a
 *   plain "update".
 * - "conflict": two or more records own its folders (`records`, each with
 *   the folders it shares with the archive, sorted). Install is refused,
 *   here and on a direct install call, since merging records is
 *   guesswork; the card offers Remove on each, and with one left the
 *   archive is an "update" of it.
 *
 * A discriminated union so later kinds can join without changing these.
 */
export type ArchiveMatch =
  | { kind: "new" }
  | { kind: "update"; addonId: string; name: string }
  | { kind: "reinstall"; addonId: string; name: string }
  | { kind: "takeover"; addonId: string; name: string; providerId: string }
  | { kind: "conflict"; records: ArchiveConflict[] };

/** One record an archive conflicts with (ArchiveMatch "conflict"). */
export interface ArchiveConflict {
  addonId: string;
  name: string;
  /** The record's folders the archive also installs, sorted. */
  folders: string[];
}

/** Who/what created a WTF backup. "unknown" = made by desktop WowUp or something else. */
export type WtfBackupKind = "manual" | "pre-restore" | "auto" | "unknown";

/**
 * The desktop's file manager on the user's D-Bus session bus
 * (org.freedesktop.FileManager1), as found when asked.
 */
export interface FileManagerState {
  running: boolean;
  /** Program name of the running file manager ("Dolphin"); null when not running or unknown. */
  name: string | null;
  /**
   * Steam app it runs under (SteamAppId: Dolphin added as a non-Steam game, or
   * the nested desktop session's shortcut), for switching to it after Show;
   * null when not started by Steam or unknown.
   */
  steamAppId: number | null;
}

/** One WTF backup zip in the backup folder — see docs/wtf-backup.md. */
export interface WtfBackupInfo {
  /** Bare file name, e.g. wtf_1700000000000.zip — the only identifier ever accepted back. */
  fileName: string;
  sizeBytes: number;
  /** Epoch ms from the backup's own metadata, else the file's mtime. */
  createdAt: number;
  kind: WtfBackupKind;
  /** Files (not directories) in the backup, from its metadata. */
  fileCount: number | null;
  /** Flavor folder the backup was made for (`_retail_`, `_classic_ptr_`, …); null for backups made by desktop WowUp (which doesn't record it). */
  flavor: string | null;
  /** The backup contains a Config.wtf (graphics/display settings, specific to the machine it came from). */
  hasConfig: boolean;
  /** Made by this plugin install (its device id matches). False for another computer's backups and for desktop WowUp's. */
  fromThisDevice: boolean;
  /** Restoring should default to keeping this device's Config.wtf (the backup came from another computer). */
  keepConfigSuggested: boolean;
  valid: boolean;
  /** Short plain-language reason when `valid` is false. */
  invalidReason: string | null;
}

/**
 * Another WoW version a Settings copy can bring settings from (wtf.copySources).
 * Ordered related first, then newest settings first.
 */
export interface WtfCopySource {
  /** Flavor key (`_classic_beta_`, …), as recorded in its backups and named back to wtf.copy. */
  flavor: string;
  /** The client's display name (Forever Beta, Retail PTR …), never the folder name. A version this build can't name isn't listed. */
  displayName: string;
  installed: boolean;
  /** An installation of this version, when installed. */
  installationId: string | null;
  /** In the same version family as the target installation (the engine alone decides). */
  related: boolean;
  /**
   * This version's current settings (its WTF folder), copyable as "Current settings". Null when it isn't
   * installed or has no WTF folder yet.
   */
  current: {
    /** Last time the settings changed: Config.wtf's mtime (WoW rewrites it on every logout), else the folder's (ms). */
    modifiedAt: number;
    hasConfig: boolean;
  } | null;
  /** This version's backups, newest first, as in wtf.list. */
  backups: WtfBackupInfo[];
  /** The source the copy dialog opens on: the related version with the newest settings, else the newest of any kind. */
  isDefault: boolean;
}

export type WtfJobKind = "create" | "restore" | "copy";
export type WtfPhase = "scan" | "compress" | "snapshot" | "extract" | "verify" | "swap" | "cleanup";
/** "unknown" = /proc couldn't be read; never treated as "not running". */
export type GameRunning = "running" | "not_running" | "unknown";

/** The WTF job currently running in the engine (one at a time). */
export interface WtfJobSnapshot {
  jobId: string;
  kind: WtfJobKind;
  installationId: string;
  phase: WtfPhase;
  /** Bytes processed in the current phase. */
  done: number;
  /** Bytes expected in the current phase, or null when unknown. */
  total: number | null;
}

// ---------------------------------------------------------------------------
// Method parameter/result contracts
// ---------------------------------------------------------------------------

/**
 * The ForeverWowCraft destination's state for one installation
 * (foreverwowcraft.state). Later tickets add the sightings.
 */
export interface ForeverWowCraftState {
  /**
   * The player accepted the consent dialog. Stored once, with no version:
   * turning the source off and on again doesn't ask again.
   */
  consented: boolean;
  /**
   * What the Scanner view is for: `forever`, the installation asked about is
   * a World of Warcraft: Forever installation; `otherClient`, it isn't, but
   * a Forever installation exists; `noForever`, there is no Forever
   * installation at all.
   */
  client: "forever" | "otherClient" | "noForever";
  /**
   * The ForeverWowCraftScanner addon as My Addons lists it (its version and
   * a waiting update), or null when ForeverWowCraft hasn't installed it
   * there or the installation isn't Forever.
   */
  scanner: Addon | null;
  /**
   * The scanner under its old name, ForeverCraftScanner (an install from
   * before 29 Sep 2026), in this Forever installation: two scanners would
   * both run, so the Scanner view offers to replace it
   * (foreverwowcraft.replaceOldScanner). `version` is its TOC's. Null when
   * there is none, when it is a developer's copy (a git checkout or a
   * development version, never replaced), or when the installation isn't
   * Forever.
   */
  oldScanner: { version: string | null } | null;
  /**
   * The routes WoWDeck fetched into this installation's Plans library, or
   * null when the installation isn't Forever.
   */
  routes: ForeverWowCraftRoutes | null;
  /**
   * The scans WoWDeck sent to the project's pipe from this installation, or
   * null when the installation isn't Forever.
   */
  scans: ForeverWowCraftScans | null;
  /**
   * WoWDeck has an identity at the pipe (it registered at its first
   * upload). It stays while the source is off; foreverwowcraft.forgetIdentity
   * forgets it.
   */
  identity: boolean;
}

/**
 * What came of the last scan of an auction house: `taken`, the pipe holds it
 * (it took it, or had it already); `notNeeded`, the house had a fresh scan
 * from someone, so nothing was sent or the pipe didn't want it; `refused`,
 * the pipe refused it, or WoWDeck didn't send a scan it would refuse.
 */
export type ForeverWowCraftScanOutcome = "taken" | "notNeeded" | "refused";

/** The last scan of one auction house WoWDeck dealt with. */
export interface ForeverWowCraftScansHouse {
  /** The realm as the scan names it (the addon's spelling). */
  realm: string;
  /** `Alliance`, `Horde`, or "" when the scan doesn't say. */
  faction: string;
  /** When WoWDeck dealt with it (epoch ms). */
  at: number;
  outcome: ForeverWowCraftScanOutcome;
}

/** One installation's scans (ForeverWowCraftState.scans, diagnostics). */
export interface ForeverWowCraftScans {
  /** Each auction house's last scan, the most recent last. */
  houses: ForeverWowCraftScansHouse[];
  /**
   * A scan waiting to be sent, or null: `unreachable`, the pipe couldn't be
   * reached; `refused`, it refused a scan; both are tried again at
   * `retryAt` (epoch ms). `tooSoon`, the pipe asked WoWDeck to wait until
   * `retryAt`: the scan goes with the next save after that. `since` is
   * when it started waiting (epoch ms).
   */
  waiting: { reason: "unreachable" | "refused" | "tooSoon"; since: number; retryAt: number } | null;
  /** What this installation has shared with the project so far, for the Scanner view. */
  shared: ForeverWowCraftShared;
}

/**
 * Running totals of what one installation shared, counted by WoWDeck (the
 * pipe reports nothing back): `scans`, auction house scans the pipe took;
 * `prices`, the items priced in them, summed over every scan; `places`,
 * the merchants and trainers in the last sightings sent (each sightings
 * document holds every one the addon kept, so this is a count, not a sum).
 */
export interface ForeverWowCraftShared {
  scans: number;
  prices: number;
  places: number;
}

/**
 * What went wrong in the last look for routes, as the addon is told
 * (FWCS_PLANS_PROBLEM): `reach`, the site couldn't be read; `update`, its
 * routes need a newer WoWDeck than the helper release it speaks; `unusable`,
 * it sent something that can't be used. The last good routes stay.
 */
export type ForeverWowCraftProblem = "reach" | "update" | "unusable";

/** One auction house whose routes are in the Plans library. */
export interface ForeverWowCraftRoutesHouse {
  /** The site's key of the house (`eupve--alliance`). */
  key: string;
  /** The house's name as the site shows it (`EU PvE`). */
  realm: string;
  /** `Alliance` or `Horde`. */
  faction: string;
  /** When WoWDeck last fetched its routes (epoch ms); null when it has kept them since before it recorded that. */
  fetchedAt: number | null;
  /** When the site made those routes (epoch ms), or null when the site didn't say. */
  generated: number | null;
}

/** One installation's routes (ForeverWowCraftState.routes, diagnostics). */
export interface ForeverWowCraftRoutes {
  /** When WoWDeck last looked at the site successfully (epoch ms), or null before the first look. */
  lookedAt: number | null;
  /** The houses in the Plans library, in the order they were written. */
  houses: ForeverWowCraftRoutesHouse[];
  /** The last look's problem (epoch ms); null when the last look worked or none was made. */
  problem: { kind: ForeverWowCraftProblem; at: number } | null;
}

/**
 * ForeverWowCraft in diagnostics: whether it is on, whether WoWDeck has an
 * identity at the pipe (never its token), and each Forever installation's
 * routes and scans.
 */
export interface ForeverWowCraftDiagnostics {
  enabled: boolean;
  identity: boolean;
  installations: { installationId: string; routes: ForeverWowCraftRoutes; scans: ForeverWowCraftScans }[];
}

/** What replacing the old-name scanner did (foreverwowcraft.replaceOldScanner). */
export interface ForeverWowCraftReplaceResult {
  /**
   * The WTF backup made first (kind "auto"), or null when the installation
   * has no WTF folder yet (nothing saved to carry).
   */
  backupFileName: string | null;
  /** How many WoW accounts' saved file was carried to the new name. */
  carried: number;
}

export interface TradeSkillMasterAccount {
  /** The signed-in account's label. An email address arrives shortened (`s•••@example.com`); bridge payloads end up in logs. */
  account: string | null;
  followedCount: number;
  allowance: number | null;
  follows: { realmId: number; name: string; region: string; gameVersion: string; auctionHouseType: string }[];
}
/**
 * One item of TradeSkillMaster news (GLOSSARY): what TradeSkillMaster sent
 * with its auction data, as the game's TSM News tab shows it.
 */
export interface TradeSkillMasterNewsItem {
  /** One line. */
  title: string;
  /** Plain text: TSM's HTML with its markup removed and entities decoded. */
  text: string;
  /** When TSM published it, in epoch seconds. */
  publishedAt: number;
  /** The full post, when it is an https URL; else null. */
  link: string | null;
}
export interface TradeSkillMasterDestination {
  tier: "free" | "gold" | "platinum";
  followedCount: number;
  allowance: number | null;
  realms: { id: number; name: string; auctionHouseType: string; followed: boolean; owned: boolean; declined: boolean; updated: number | null }[];
  regions: { id: number; name: string; updated: number | null }[];
}
/**
 * Why the Ledger has nothing to show, or "ready" when it has records:
 * `noAddon`, the addon is not installed and no account's file has records;
 * `noAccount`, the addon is installed but no account has saved a
 * TradeSkillMaster.lua yet; `noRecords`, the shown account's file holds no
 * sales, purchases, income, expenses, expirations, cancellations or gold log
 * points the addon would read. A file holding only headers, or an empty
 * TradeSkillMasterDB, has no records.
 */
export type TradeSkillMasterLedgerState = "noAddon" | "noAccount" | "noRecords" | "ready";
/** The Ledger of one WoW account of an installation (GLOSSARY: Ledger). */
export interface TradeSkillMasterLedger {
  state: TradeSkillMasterLedgerState;
  /** The installation's WoW accounts (`WTF/Account/<name>`) holding a TradeSkillMaster.lua, by name. */
  accounts: string[];
  /**
   * The account shown: the one asked for, else the one written last whose
   * file has records, else the one written last; null without accounts.
   */
  account: string | null;
  /** When the game last wrote the shown account's TradeSkillMaster.lua (it dates the records shown), in ms since the epoch; null without accounts. */
  recordedAt: number | null;
  /** World of Warcraft is running, so this session's trades are not on disk yet. */
  gameRunning: boolean;
  /**
   * The installation is Retail (or its test and beta clients), where the
   * addon records gold rounded to 1,000 gold, so the graph moves in those steps.
   */
  retail: boolean;
  /**
   * The installation's section of Wowhead, for links to its items: "" for
   * Retail (the site root), a path segment such as "classic" or
   * "mop-classic", or null when Wowhead has no section for it (betas, a
   * Classic client of unknown version).
   */
  wowhead: string | null;
  /**
   * The shown account's realms with records, sorted: a row of a realm's
   * record CSVs (`r@<realm>`) or a point of a character's or guild's gold log
   * there. The Realm filter adds All realms.
   */
  realms: string[];
  /** The realm shown; null is All realms (also when the one asked for has no records). */
  realm: string | null;
  /**
   * The Character filter's choices for the realm shown: each character of
   * the records' `player` column and of the gold logs, sorted by label,
   * then the Warband bank and each guild of the realm shown with a gold log,
   * guilds sorted by label. The Warband bank is a choice under every realm
   * whenever the addon saved its log (a game with a Warband bank), even one
   * with no point; picked, it has no gold history.
   */
  characters: TradeSkillMasterLedgerCharacter[];
  /**
   * The choice shown (a `characters` id); null is All characters (also when
   * the one asked for is not a choice). The Warband bank or a guild shows
   * only its gold log, and its trading figures are zero.
   */
  character: string | null;
  period: TradeSkillMasterLedgerPeriod;
  /** Distinct items bought or sold for this selection. */
  itemCount: number;
  /**
   * Export has something to write for the account and realm shown: a row of
   * a record CSV on the realm shown, or on any realm under All realms. Gold
   * logs are no records, so a realm or account with only gold logs has
   * nothing to export.
   */
  exportable: boolean;
  /** The trading figures for the selection (ADR 0018); null unless `state` is ready. */
  figures: TradeSkillMasterLedgerFigures | null;
  /**
   * The selection's gold graph (ADR 0018); null unless `state` is ready, and
   * null when the selection's gold logs hold no point ("No gold history").
   */
  gold: TradeSkillMasterLedgerGold | null;
}
/** The filters shared by the Ledger and its all-items list. */
export interface TradeSkillMasterLedgerParams {
  installationId: string;
  account?: string;
  realm?: string;
  character?: string;
  period?: TradeSkillMasterLedgerPeriod;
}

/**
 * What the Ledger's item list sorts by: `lastTraded` is the time of the
 * item's latest sale or purchase in the selection, the list's usual order;
 * `name` is the name the list shows.
 */
export const TSM_LEDGER_ITEM_SORTS = ["lastTraded", "name", "sold", "earned", "bought", "spent", "net"] as const;
export type TradeSkillMasterLedgerItemSort = (typeof TSM_LEDGER_ITEM_SORTS)[number];

export interface TradeSkillMasterLedgerItemsParams extends TradeSkillMasterLedgerParams {
  /** Keep the opened selection. Missing named filters produce an empty list. */
  exact?: boolean;
  /** Start of the page, from the preceding page's nextOffset. Defaults to zero. */
  offset?: number;
  /**
   * The order of the whole list, applied before paging. Absent or unknown:
   * lastTraded, newest first. Ties fall back to volume (earned plus spent),
   * highest first, then to the item string. A name sort compares names in
   * English collation and puts items without a cached name after the named
   * ones in either direction, by item ID.
   */
  sort?: TradeSkillMasterLedgerItemSort;
  /** Highest (Z) first. Absent: true, except for `name` (A to Z first). */
  descending?: boolean;
}

export interface TradeSkillMasterLedgerItemsPage {
  rows: TradeSkillMasterLedgerItem[];
  /** The next offset in the same ordered selection, or null at the end. */
  nextOffset: number | null;
}

/**
 * What Export writes: the records of one WoW account for one realm, or every
 * realm with records, whatever the Character and Period filters show.
 */
export interface TradeSkillMasterLedgerExportParams {
  installationId: string;
  /** The WoW account (`WTF/Account/<name>`); one without a TradeSkillMaster.lua is an error. */
  account: string;
  /**
   * One realm with a record row (TradeSkillMasterLedger.exportable); absent
   * is every such realm. With none, the export is an invalid request and
   * writes nothing.
   */
  realm?: string;
  /** An existing folder, as Decky's folder picker returned it. */
  folder: string;
}

export interface TradeSkillMasterLedgerItem {
  /** Canonical item string, shortened only if the row would exceed the page budget. */
  itemString: string;
  /** The cached name, or the item string when no name is available. Oversized strings may be shortened for display. */
  name: string;
  /** Items sold and bought: quantities summed over the records, as the Dashboard's daily counts sum them. */
  sold: number;
  bought: number;
  /** Amounts in copper. */
  earned: number;
  spent: number;
  net: number;
  /**
   * WoW's item quality (0 Poor … 8 WoW Token): a battle pet's from its item
   * string, else the addon's current item cache. Null when unknown (no
   * cached quality, or the older cache format, which stores none).
   */
  quality: number | null;
  /**
   * The item's icon: a FileDataID in the game's files, from the addon's
   * current item cache. Null when unknown (no cached item, or the older
   * cache format). Read it with `tradeskillmaster.itemIcons`.
   */
  texture: number | null;
}

export interface TradeSkillMasterItemIconsParams {
  installationId: string;
  /**
   * The WoW account whose Ledger shows the icons (absent: the engine's
   * pick, as for the Ledger). The other icons its item cache records are
   * looked up in the same pass, so later pages read only their files.
   */
  account?: string;
  /** TradeSkillMasterLedgerItem.texture values: at most 64. */
  textures: number[];
  /** The icon's width in device pixels, 1 to 512: the smallest stored size at least this large is read. */
  size: number;
}

export interface TradeSkillMasterItemIcons {
  /**
   * PNG data URLs by texture, decoded from the game's files on each call;
   * nothing is saved on disk. A texture the files lack is left out, as is
   * every texture of an installation without Battle.net's local storage.
   */
  icons: Record<string, string>;
}
/** The Ledger's periods, as the in-game Dashboard offers them; All is the default. */
export const TSM_LEDGER_PERIODS = ["1D", "1W", "1M", "3M", "6M", "1Y", "2Y", "All"] as const;
export type TradeSkillMasterLedgerPeriod = (typeof TSM_LEDGER_PERIODS)[number];
export interface TradeSkillMasterLedgerCharacter {
  /**
   * `<Name> - <Realm>`: a character is its name within the realm whose
   * records hold it (the records' `player` column carries no realm).
   */
  id: string;
  /** The name, with ` - <Realm>` under All realms when the account has several realms; "Warband bank" for the Warband bank. */
  label: string;
  /**
   * A character, the account-wide Warband bank (id `warbank`) or a guild
   * (id `guild:<Guild> - <Faction> - <Realm>`): the addon logs a guild's
   * gold while one of the player's characters leads it.
   */
  kind: "character" | "warbank" | "guild";
}
/**
 * The selection's gold over time, as the in-game Dashboard's graph and
 * summary show it: the sum of the selected gold logs, each carrying its last
 * balance forward and counting zero before its first point.
 */
export interface TradeSkillMasterLedgerGold {
  /**
   * `[ms since the epoch, copper]`, oldest first, from the period's start
   * (or the first point, whichever is later) to now, sampled as the addon's
   * graph samples a plot of the asked width: a step per 3 px, at most 300
   * steps, keeping every second step and the last (at most about 150 points).
   */
  points: [number, number][];
  /** The highest balance of the last 52 weeks, sampled every 6 hours and now. */
  high: number;
  /** The lowest balance of the last 52 weeks, sampled the same way. */
  low: number;
  /** Now minus 24 hours ago, or minus the first point when that is later. */
  dailyChange: number;
}
/** Earned, spent or profit over the selection, in copper. */
export interface TradeSkillMasterLedgerFlow {
  total: number;
  /** total ÷ the period's days; for All, ÷ the days since the selection's first gold-log point (at least 1). Unrounded. */
  perDay: number;
  /**
   * The item string with the highest total (for profit: the highest earned
   * minus spent, and only when above zero); null without one.
   */
  topItem: string | null;
  /** The local item-cache name for topItem, when known. */
  topItemName?: string;
  /** total minus the previous period's total of the same length; null for All. */
  trend: number | null;
}
/** The Ledger's figures, calculated as the addon's in-game Dashboard does (ADR 0018). */
export interface TradeSkillMasterLedgerFigures {
  /** Sales from every source, Σ price × quantity. Income records never count. */
  earned: TradeSkillMasterLedgerFlow;
  /** Purchases from every source, Σ price × quantity. Expense records never count. */
  spent: TradeSkillMasterLedgerFlow;
  /** earned − spent. */
  profit: TradeSkillMasterLedgerFlow;
  /** Items sold per day (quantity, not records), divided as `perDay`. Unrounded. */
  dailySales: number;
  /** Items bought per day, divided as `perDay`. Unrounded. */
  dailyPurchases: number;
  /** The highest price per item among the sales, in copper; 0 without sales. */
  topSale: number;
  /** The highest price per item among the purchases, in copper; 0 without purchases. */
  topPurchase: number;
}
export interface TradeSkillMasterAuthStatus {
  state: "off" | "signingIn" | "signedIn" | "signedOut";
  tier?: "free" | "gold" | "platinum";
  channels?: string[];
  /** The signed-in account's label. An email address arrives masked (`s•••@example.com`): Decky's debug log records every bridge payload. */
  account: string | null;
}

/** The Battle.net launcher's target id in `launch.select` and in saved choices. */
export const BATTLE_NET_LAUNCH_TARGET = "battlenet";
/** The Battle.net launcher's name in the menu row and on the Play button. */
export const BATTLE_NET_NAME = "Battle.net";
/**
 * The Classic row's target id: one row for Mists of Pandaria Classic,
 * Classic Era and Anniversary, which Battle.net starts with one code.
 */
export const CLASSIC_LAUNCH_TARGET = "classic";

interface LaunchTargetFields {
  /**
   * What `launch.select` takes: BATTLE_NET_LAUNCH_TARGET,
   * CLASSIC_LAUNCH_TARGET, or a Retail or Forever installation id.
   */
  id: string;
  /** The menu row's label: the client's full name, or BATTLE_NET_NAME. */
  name: string;
  /** The Play button's second line: the client's short name, or BATTLE_NET_NAME. */
  shortName: string;
}

/** The Battle.net launcher itself: Steam's own launch, with no launch ask. */
export interface BattleNetLaunchClient extends LaunchTargetFields {
  kind: "battlenet";
  id: typeof BATTLE_NET_LAUNCH_TARGET;
}

/** A WoW row Battle.net can be asked to start: Retail, Classic or Forever. */
export interface WowLaunchClient extends LaunchTargetFields {
  kind: "wow";
}

export type LaunchClient = BattleNetLaunchClient | WowLaunchClient;

export interface LaunchState {
  /**
   * Battle.net first, then a row for each of Retail, Classic and Forever
   * that Battle.net lists as installed in the shortcut's prefix.
   */
  clients: LaunchClient[];
  /** The saved choice for this shortcut; Battle.net when none is saved. */
  target: LaunchClient;
  entryRunning: boolean;
  gameRunning: GameRunning;
  busy: boolean;
}

/**
 * The card a card Battle.net's shortcut belongs to, while it is out (ADR
 * 0025): its prefix on the card can't be reached. `name` is the name
 * WoWDeck shows for the card (GLOSSARY: Card), as it read it when the card
 * was in.
 */
export type CardOut = { name: string };

/**
 * An adopted card whose Battle.net WoWDeck is getting ready on this machine
 * (ADR 0025): Proton's prefix setup runs in the card's prefix, where Proton
 * and Wine re-sync it to this machine. `appId`: the card's shortcut.
 * `name`: the name WoWDeck shows for the card (GLOSSARY: Card).
 */
export type CardGettingReady = { appId: number; name: string };

/**
 * A card shortcut whose card is in at a new mount path (ADR 0025, #423):
 * its saved exe, start folder or launch option still points into the card's
 * prefix at the old path. `exe`, `startDir` and `launchOptions` are what
 * they should be (install.launcher's answer for the card, unquoted). The
 * launch option is the saved one with only its `STEAM_COMPAT_DATA_PATH`
 * part pointing at the card's prefix: options the player added stay. `name`:
 * the name WoWDeck shows for the card (GLOSSARY: Card).
 */
export type MovedCard = {
  appId: number;
  name: string;
  exe: string;
  startDir: string;
  launchOptions: string;
};

export type LaunchCompletion = {
  appId: number;
  /**
   * The short name of the client that started (Classic names its version,
   * e.g. "Classic Era"), else the target's.
   */
  clientName: string;
  /**
   * `not-started`: Battle.net took the ask, yet no target client ran in the
   * window; Battle.net stays open for its own Play.
   */
  outcome: "confirmed" | "steam-refused" | "never-ready" | "ask-failed" | "not-started" | "unconfirmed";
};

/**
 * A Steam shortcut as Steam saved it to `shortcuts.vdf`. Exe and start
 * folder keep Steam's quotes. `icon`: the icon file `SetShortcutIcon` set,
 * as Steam saved it; empty while the shortcut has Steam's default icon.
 * `launchOptions`: the shortcut's launch options as Steam saved them; empty
 * when it has none. A card's Battle.net sets its prefix there (ADR 0025).
 */
export interface SavedShortcut {
  appId: number;
  name: string;
  exe: string;
  startDir: string;
  icon: string;
  launchOptions: string;
}

/**
 * A step of a new Battle.net's setup (GLOSSARY: Install WoW), the first
 * steps of an install run that sets one up (InstallRunStep), in the order
 * they run. "shortcut": the new shortcut is checked in `shortcuts.vdf`;
 * "prefix": the shortcut's Proton prefix is being made; "installer":
 * Blizzard's installer is being fetched; "setup": it runs headless;
 * "stop": the Battle.net it started at the end is being stopped.
 */
export type InstallStep = "shortcut" | "prefix" | "installer" | "setup" | "stop";

/**
 * Blizzard's region a new Battle.net and client download are set up for
 * (GLOSSARY: Region): Install WoW infers it from Steam's country. China
 * ("cn") is not one: Install WoW downloads through Blizzard's global
 * patch service, and a Chinese country maps to "tw" (#406).
 */
export const BLIZZARD_REGIONS = ["us", "eu", "kr", "tw"] as const;
export type BlizzardRegion = (typeof BLIZZARD_REGIONS)[number];

/**
 * A branding (GLOSSARY: Branding), by the id the branding catalogue
 * (wow/install/Brandings.ts) keys it by. Stable: saved install runs and card
 * markers carry it.
 */
export type BrandingId =
  | "world-of-warcraft"
  | "mists-of-pandaria-classic"
  | "world-of-warcraft-classic"
  | "burning-crusade-anniversary"
  | "world-of-warcraft-forever"
  | "battle-net";

/**
 * One of a branding's artwork sets: "alliance" and "horde" where it has
 * both, else its one set, "main".
 */
export type ArtworkSetId = "main" | "alliance" | "horde";

/**
 * The branding a shortcut Install WoW creates gets: the shortcut takes the
 * branding's name, and its artwork comes from `set`.
 */
export type ShortcutBranding = {
  branding: BrandingId;
  set: ArtworkSetId;
};

/**
 * A library slot whose art Install WoW sets through Steam's
 * `SetCustomArtworkForApp`: the portrait grid, the wide grid, the hero and
 * the logo. The icon goes in another way (`SetShortcutIcon`), so it isn't one.
 */
export const CUSTOM_ARTWORK_SLOTS = ["grid", "wideGrid", "hero", "logo"] as const;
export type CustomArtworkSlot = (typeof CUSTOM_ARTWORK_SLOTS)[number];

/** A Steam library slot a shortcut's artwork fills: the custom artwork slots and the icon. */
export type ArtworkSlot = CustomArtworkSlot | "icon";

/**
 * One artwork image as install.artwork hands it over: the file's bytes in
 * base64, and its format as `SetCustomArtworkForApp` takes it. Data only,
 * never run (AGENTS.md rule 6). The icon is only ever shown (the branding
 * page); Steam takes a shortcut's icon from install.icon's file.
 */
export type ArtworkImage = {
  slot: ArtworkSlot;
  format: "png" | "jpg";
  base64: string;
};

/**
 * What install.run downloads, and through which Battle.net (GLOSSARY:
 * Install run): the client `versionUid` into the WoW folder `folder` (an
 * absolute host path, created when it isn't there yet), through the
 * Battle.net of shortcut `battleNet`, with `lang` and `region` from Steam
 * (ADR 0023): the client downloads in `lang` when its install form offers
 * it, else in English, from `region`'s patch service. Without `setup`,
 * `battleNet` is an existing Battle.net (install.battleNets). With it,
 * `battleNet` is the shortcut the frontend just created for a new one (ADR
 * 0021), and the run sets Battle.net up there first (NewBattleNet).
 */
export type InstallRunRequest = {
  versionUid: string;
  folder: string;
  lang: string;
  region: BlizzardRegion;
  battleNet: number;
  setup?: NewBattleNet;
};

/**
 * The new Battle.net an install run sets up (InstallRunRequest `setup`):
 * `branding` is the branding the frontend created its shortcut under, which
 * the run keeps for the branding page and a card's marker; `card` is the
 * card the Battle.net goes on (ADR 0025), its WoW folder as
 * install.wowFolders offers it, absent for internal storage. On a card
 * whose own Battle.net this machine has no shortcut for (CardBattleNetChoice
 * "found"), the run adopts that Battle.net into the shortcut rather than
 * setting one up; `branding` is then the marker's.
 */
export type NewBattleNet = {
  branding: ShortcutBranding;
  card?: SetupCard;
};

/**
 * The install run's step. A new Battle.net's setup steps come first
 * (InstallStep: "shortcut", "prefix", "installer", "setup", "stop"). Then
 * "agent" while the engine registers the Battle.net and starts the Agent
 * helper in its prefix (the Agent forgets what a cancel or a handoff left
 * there first, #436; an Agent that holds on to one is started once more,
 * #447), "form" while it reads the client's install form,
 * "download" while it starts the client download.
 */
export type InstallRunStep = InstallStep | "agent" | "form" | "download";

/**
 * How an install run ended: "started" once the client download started
 * (the client download is the state from then on, InstallDownload);
 * "refused" when another WoWDeck download already ran, so the run started
 * nothing; "unstarted" when the Agent still held a client it was asked to
 * forget after the run started it twice (InstallRunState `error`,
 * "forget_held", #447): the run started no download, and the player's next
 * Start asks again. "unstarted" too, with "another_drive", when the run
 * didn't start the Agent at all: this Battle.net still holds a download that
 * was given up, and another drive is mounted where that one went, so the
 * Agent would carry it on over that drive's files (#532). The message names
 * the client and what to do, in the player's words; "cancelled" when the player cancelled the download while
 * the engine checked the connection (#577), with no `error`; "handoff" when
 * a step after Battle.net's setup failed: the client download is in the ADR 0022 handoff, through the run's Battle.net;
 * "setupFailed" when a new Battle.net's setup failed (InstallRunState
 * `error`): its prefix is gone, and the shortcut is the frontend's to
 * remove.
 */
export type InstallRunEnd = "started" | "refused" | "unstarted" | "cancelled" | "handoff" | "setupFailed";

/**
 * WoWDeck's install run (install.run, install.runState, the `install.run`
 * event; GLOSSARY: Install run): the client `versionUid` going into
 * `folder` through the Battle.net of shortcut `appId`, in `lang` and
 * `region` (InstallRunRequest). `clientName` is the client's short name
 * (InstallableClient `name`). `newBattleNet`: the run made that shortcut's
 * Battle.net its own first; `branding` is then the branding its shortcut
 * was created under, which the branding page starts from, and null for an
 * existing Battle.net, whose shortcut keeps its own; `card` the card a new
 * Battle.net goes on (null for internal storage and an existing
 * Battle.net). `adopts`: rather than setting Battle.net up, the run adopts
 * the card's own Battle.net, found by WoWDeck's marker, into the new
 * shortcut (CardBattleNetChoice "found"); its setup steps are then
 * "shortcut" and "prefix" (the card's Battle.net getting ready on this
 * machine) only. `onCard`: the Battle.net is a card's own (ADR 0025), so the
 * wizard warns about lending the card. `step` is where it is, or where it
 * ended; `ended` is null while it runs. `error`: why the setup failed, set
 * when it ended "setupFailed", why it started nothing, when it ended
 * "unstarted", or the download's own `error` when it ended "handoff".
 * `setupProgress`: Battle.net's own install
 * progress while the step is "setup" (SetupProgress), null on any other
 * step and until the Agent reports one.
 */
export type InstallRunState = {
  appId: number;
  versionUid: string;
  clientName: string;
  folder: string;
  lang: string;
  region: BlizzardRegion;
  branding: ShortcutBranding | null;
  newBattleNet: boolean;
  card: SetupCard | null;
  adopts: boolean;
  onCard: boolean;
  step: InstallRunStep;
  setupProgress: SetupProgress | null;
  ended: InstallRunEnd | null;
  error: { code: string; message: string } | null;
};

/**
 * How far Blizzard's setup has installed Battle.net, as Blizzard's own
 * setup window shows it: the Agent's answers, read from its log
 * (SetupProgress.ts). `percent` 0 to 100, rounded down; `secondsLeft` the
 * Agent's estimate, null until it is one (below 5 %) and once it is done.
 */
export type SetupProgress = {
  percent: number;
  secondsLeft: number | null;
};

/**
 * The card a new Battle.net goes on (ADR 0025): `folder` is the card's WoW
 * folder as install.wowFolders offers it (a WowFolderChoice of kind
 * "card"), `name` the name WoWDeck shows for the card (GLOSSARY: Card).
 */
export type SetupCard = {
  folder: string;
  name: string;
};

/**
 * A card with WoWDeck's marker this machine hasn't adopted (install.adoptable).
 * `folder`: the card's WoW folder, the `card` install.launcher and
 * install.adopt take. `name`: the name WoWDeck shows for the card
 * (GLOSSARY: Card). `branding`: the branding and artwork set the marker
 * holds. `writable`: false when the user can't write to the card's prefix
 * (its files belong to another user); adopt then creates no shortcut and
 * never changes ownership.
 */
export type AdoptableCard = {
  cardId: string;
  folder: string;
  name: string;
  branding: ShortcutBranding;
  writable: boolean;
};

/**
 * A Battle.net already on this machine: a Steam shortcut whose Proton
 * prefix holds `Program Files (x86)/Battle.net`. `name` is Steam's name
 * for the shortcut, empty when it has none. `clients`: the version UIDs of
 * the installable WoW clients this Battle.net has installed, as its Agent's
 * `product.db` marks them, also when their folder is gone. A Battle.net
 * holds one copy of each: the Agent refuses a second (#406, error 2410),
 * so Install WoW doesn't download one of these into it. A download
 * cancelled before it finished leaves its client listed but not installed,
 * and the Agent takes it again (DEVICE kaptan 2026-12-03), so it isn't here.
 * A card's own Battle.net (ADR 0025) is never one: only its card's WoW
 * folders use it, and the location page's answer names it
 * (CardBattleNetChoice).
 */
export type ExistingBattleNet = {
  appId: number;
  name: string;
  clients: string[];
};

/**
 * The Battle.net a WoW folder on a card installs through (ADR 0025), as
 * the engine's card module decides it (install.wowFolders,
 * install.checkWowFolder), and as install.run then uses it:
 * - "own": the card's own Battle.net, found by WoWDeck's marker, which this
 *   machine knows as shortcut `appId`, `name` being Steam's name for it.
 *   Start runs the install through it, with no new shortcut.
 * - "found": the card's own Battle.net, found by WoWDeck's marker, with no
 *   shortcut on this machine (set up on another machine, or its shortcut
 *   removed). Start creates one under `branding`, the marker's, and the
 *   run adopts the card's Battle.net into it (GLOSSARY: Adopt).
 * - "new": no Battle.net on the card yet. Start creates a shortcut and
 *   the run sets a new Battle.net up on the card.
 * `refused` says why Start can't install the client there, else null:
 * "has_client" when the card's Battle.net already has the client asked
 * about (its Agent refuses a second copy, #406; never without a client),
 * "not_writable" when the card's Battle.net belongs to another user (adopt
 * never changes ownership), "unknown_battle_net" when the card holds
 * WoWDeck's prefix folder without a marker WoWDeck can read, so it can
 * neither use that Battle.net nor set one up there.
 */
export type CardBattleNetChoice =
  | { kind: "own"; appId: number; name: string; refused: CardRefusal | null }
  | { kind: "found"; branding: ShortcutBranding; refused: CardRefusal | null }
  | { kind: "new"; refused: CardRefusal | null };

/** Why a card's WoW folder can't take the client (CardBattleNetChoice `refused`). */
export type CardRefusal = "has_client" | "not_writable" | "unknown_battle_net";

/**
 * A WoW client Install WoW can download (GLOSSARY: WoW client), from the
 * client table. `versionUid` is what the Agent installs it by (GLOSSARY:
 * Version UID); `patchProduct` names its files on Blizzard's patch service
 * (GLOSSARY: Patch product). `folder` is the flavor folder it lands in
 * inside the WoW folder; `name` is its short, player-facing name.
 * `branding` is the branding it preselects (GLOSSARY: Branding): a new
 * Battle.net's shortcut for it is created under it, and the branding page
 * starts from it.
 */
export type InstallableClient = {
  versionUid: string;
  patchProduct: string;
  folder: string;
  name: string;
  branding: ShortcutBranding;
};

/**
 * A WoW folder Install WoW can download into (install.wowFolders,
 * install.checkWowFolder). `kind`: "default" is `~/Games/World of Warcraft`;
 * "card" is the folder at the top of a removable drive formatted for Linux,
 * and `card` the name to show for it (GLOSSARY: Card): its label, or "SD
 * card" or "USB drive" without one, never the mount folder's name, which is
 * the UUID for an unlabelled card; "custom" is the player's pick, with
 * `card` set too when it is on such a drive: any WoW folder on a card gets
 * the card's own Battle.net (ADR 0025), which `battleNet` names (set
 * exactly when `card` is).
 * `exists` is false while nothing is there yet (the Agent makes it).
 * `freeBytes` is the free space on the drive that would hold the folder,
 * read on the folder or, when it is absent, its nearest existing parent;
 * null when it can't be read.
 */
export type WowFolderChoice = {
  folder: string;
  kind: "default" | "card" | "custom";
  card?: string;
  battleNet?: CardBattleNetChoice;
  exists: boolean;
  freeBytes: number | null;
};

/**
 * How much room a WoW client needs (install.clientSize), read before
 * Battle.net exists, from Blizzard's public patch data: the versions
 * table's build, its build config on Blizzard's CDN, and the size manifest
 * that names (GLOSSARY: Patch product). `needsUpTo` is in bytes and errs
 * high, never low: the largest total any language's Windows x86_64 files
 * take, plus 5 %. The language is chosen later, so the largest one counts.
 * High-resolution textures are left out: the Agent's own estimates leave
 * them out too (Mists of Pandaria Classic: 22.5 GB, where they would add
 * 58 GB).
 *
 * Against kaptan's Classic Era (1.15.9): it downloaded 4.4 GB and took
 * 4.6 GB on disk in spike #366 (4.81 GB in the E-24 run); the Agent's own
 * estimate was 4.8 GB, after its default of 11.5 GB while it estimated
 * (InstallForm). This figure is 5.5 GB. The Agent estimated 6.3 GB for
 * Anniversary (this: 7.2 GB), 22.5 GB for Mists of Pandaria Classic
 * (24.5 GB), 48.4 GB for Forever (54.2 GB) and 140 GB for Retail
 * (144.4 GB) on kaptan, 2026-12-03.
 */
export type ClientSize = {
  versionUid: string;
  needsUpTo: number;
};

/**
 * Where WoWDeck's one client download is (GLOSSARY: Client download):
 * "starting" while the Agent takes the install call; "preparing" while the
 * Agent reads the client's file lists (about 190 MB for Classic Era, before
 * the download's size is known); "checkingConnection" when the start failed
 * with an unexpected answer of the Agent's or none at all, while the engine
 * asks Blizzard's patch service whether it can be reached (#577, up to about
 * 20 s when nothing answers); "downloading"; "checking" once the Agent
 * reports the client downloaded, while the engine reads whether it is
 * playable (`GET /game/<uid>`); "repairing" when it wasn't, while Blizzard's
 * update repairs it (`POST /update`, spike #366: a flipped `playable` fixed
 * in under 40 s); "registering" once it is playable: the engine stops the
 * Agent helper and the Agent (nothing is left running in the prefix), then
 * Find WoW's detection registers the new installation (GLOSSARY:
 * Installation) from the WoW folder, linked to shortcut `appId`;
 * "finished" after that, so ready.
 * A failed registration never fails the download: it still ends
 * "finished", with no `installationId`. A
 * client that stays unplayable ends in the handoff with "not_playable",
 * its files kept (#388): it is fully downloaded, so Battle.net's Scan and
 * Repair reuses them.
 * When the Agent answers
 * something WoWDeck doesn't expect (`error`, one of AGENT_HANDOFF_CODES)
 * and something was downloaded already, the download goes "paused" with
 * `pausedBy` "agent" and that `error`, its files kept; START_UNREACHABLE_CODE
 * instead when Blizzard can't be reached, whatever was downloaded.
 * With nothing downloaded,
 * it goes "stopping" while the engine stops the Agent and
 * removes the partial client (except after "not_playable" and
 * "wow_folder_lost"), then ends in "handoff" (ADR 0022): the
 * player opens Battle.net and installs World of Warcraft there. Battle.net
 * and its shortcut stay; `appId` is that shortcut, so a surface offers a
 * button that starts it. With `error` START_UNREACHABLE_CODE it was the
 * connection: the surface names it and offers Try again instead, a new
 * install.run of the same client and folder through that shortcut.
 * Never retried by the engine, with one exception: when the Agent
 * helper or the Agent is lost while "preparing", "downloading" or
 * "resuming" (killed, or ended with Steam or a suspend), or the Agent lost
 * the download's operation, the engine starts it again and asks it to
 * carry on, as install.resume does: the download goes "resuming" with no
 * `error`, then on. A few recoveries in a row that fail end as an unexpected
 * answer does, with "agent_lost"; one the Agent can't be started for on WoWDeck's side
 * (e.g. `agent_dat_missing`, `prefix_busy`) leaves it "paused" with
 * `pausedBy` "agent" and that `error`, until install.resume.
 * The player can pause it while "preparing" or "downloading"
 * (install.pause): "paused" while the Agent is stopped and nothing
 * downloads; install.resume moves it to "resuming" while the engine starts
 * the Agent again and the Agent picks the download up where it stopped,
 * then on to "downloading" (or "checking" when it was done).
 * The player can cancel it while "preparing", "checkingConnection",
 * "downloading", "paused" or "resuming" (install.cancel): "stopping" with no `error` while the engine
 * stops the Agent (already stopped when paused) and removes the partial
 * client, then "cancelled". Battle.net and its shortcut stay, and a new
 * download can start.
 * The download follows Steam's "Allow downloads during gameplay"
 * (`download_while_app_running`, install.gameplay): while a game runs and
 * the setting is off or can't be read, it pauses with `pausedBy`
 * "gameplay", and resumes once no game runs. A player's pause
 * (install.pause, `pausedBy` "player") never resumes by itself.
 * The download outlives an engine restart and a reboot: the engine saves
 * it on every phase change and reads it back at its next start. One the
 * Agent worked on comes back "resuming" and is carried on as after a lost
 * Agent (the same bound); "paused" stays paused; "registering" and
 * "stopping" carry on. One whose Battle.net is gone by then comes back
 * "stopping" and ends in the handoff ("battle_net_gone"); one whose WoW
 * folder is missing waits "paused" for it (`pausedBy` "wow_folder").
 */
export type InstallDownloadPhase =
  | "starting"
  | "preparing"
  | "checkingConnection"
  | "downloading"
  | "paused"
  | "resuming"
  | "checking"
  | "repairing"
  | "registering"
  | "finished"
  | "stopping"
  | "handoff"
  | "cancelled";

/**
 * WoWDeck's one client download (an install run starts it;
 * install.downloadState, the `install.download` event): the client
 * `versionUid` going into the WoW folder `folder` through the Agent in
 * shortcut `appId`'s prefix.
 * `percent` is the Agent's own progress, 0 to 100. `bytes` is how much of
 * the download is done out of its total, null until the Agent knows the
 * total (Classic Era: 4.4 GB, while its form said up to 11.5 GB).
 * `bytesPerSecond` is the download rate; `secondsLeft` is the Agent's
 * estimate, null when it has none. `playable` turns true before the end
 * (Classic Era: at 13 %, spike #366), but the client is ready only once
 * `phase` is "finished", which is always playable. `error` is set in "stopping" and "handoff":
 * one of AGENT_HANDOFF_CODES, why the download ended in the ADR 0022
 * handoff, or START_UNREACHABLE_CODE; in "paused" with `pausedBy` "agent": why the engine couldn't
 * start the Agent again, or why the download can't go on; and in "paused" with `pausedBy` "wow_folder":
 * "wow_folder_unavailable", the folder it waits for. In "handoff", `appId` is the Battle.net shortcut to start.
 * `installationId` is set in "finished" only: the installation the client
 * became (installations.list), linked to shortcut `appId`; null when
 * detection didn't find it, so the player runs Find WoW installations.
 * `pausedBy` is set in "paused" only: who paused it (DownloadPauser).
 * `running` and `actions` are the engine's rules, published so no view
 * keeps a copy of the phase lists (#437). `running`: the download still
 * holds its place (no other starts) and every view shows it as under way;
 * false once it finished, was cancelled or ended in the handoff.
 * `actions`: which of install.pause, install.resume and install.cancel the
 * engine takes now, and why it refuses one (DownloadActions).
 */
export type InstallDownload = {
  appId: number;
  versionUid: string;
  folder: string;
  phase: InstallDownloadPhase;
  percent: number;
  bytes: { done: number; total: number } | null;
  bytesPerSecond: number;
  secondsLeft: number | null;
  playable: boolean;
  error: { code: string; message: string } | null;
  installationId: string | null;
  pausedBy: DownloadPauser | null;
  running: boolean;
  actions: DownloadActions;
};

/** A player's action on the client download: install.pause, install.resume or install.cancel. */
export type DownloadAction = "pause" | "resume" | "cancel";

/**
 * Whether the engine takes an action now. When it doesn't, `reason` is the
 * error its call would answer: the code, and a message in the player's
 * words that says what to do, when there is anything (the card to insert
 * for a resume while the WoW folder's card is out). Null when accepted.
 */
export interface DownloadActionState {
  accepted: boolean;
  reason: { code: string; message: string } | null;
}

/**
 * The client download's accepted actions (InstallDownload `actions`), the
 * one copy of the rules (ClientDownload downloadActions):
 * - pause: while "preparing" or "downloading", and while "paused" for
 *   gameplay or for the WoW folder, which makes it the player's pause.
 *   Refused otherwise ("not_pausable"; "no_download" once it ended).
 * - resume: while "paused", unless the WoW folder is missing
 *   ("wow_folder_unavailable", naming the card to insert when it is on a
 *   card). Refused otherwise ("not_paused"; "no_download").
 * - cancel: while "preparing", "checkingConnection", "downloading",
 *   "paused" or "resuming".
 *   Refused otherwise ("not_cancellable"; "no_download").
 * The engine checks whether the WoW folder is there whenever a drive is
 * mounted or unmounted, and at each resume, so a card pulled or put back
 * under a player's pause shows within seconds (#438).
 */
export type DownloadActions = Record<DownloadAction, DownloadActionState>;

/**
 * Who paused the client download. "player": install.pause, or a resume
 * whose Agent helper couldn't start; it waits for install.resume.
 * "gameplay": Steam's "Allow downloads during gameplay" held it while a
 * game ran (install.gameplay); it resumes once no game runs. "agent": the
 * engine's recovery of a lost Agent (or its carry-on after an engine
 * restart) couldn't start the Agent helper again for a reason of
 * WoWDeck's side; `error` says why (e.g. "prefix_busy": something, such as
 * Battle.net, runs in the prefix; "agent_dat_missing"; "another_drive",
 * InstallRunEnd, also when gameplay's or the folder's own resume met it).
 * Or the download can't go on with something downloaded: `error` is
 * START_UNREACHABLE_CODE, or the code of AGENT_HANDOFF_CODES that the same
 * failure has in the handoff. It waits for
 * install.resume; gameplay reports never resume it. "wow_folder" (#393):
 * the WoW folder is missing, usually an SD card that is out or not
 * mounted yet; `error` is "wow_folder_unavailable", with a message a
 * surface can show. The engine pauses so when the Agent fails while the
 * folder is missing, or at an engine start that finds it missing; it
 * removes nothing. Each drive mounted or unmounted checks the folder (no
 * Agent call; #438) and resumes once it is back, unless a game holds
 * downloads, which makes it a gameplay pause. The player's pause takes it over; install.resume
 * is refused while the folder is still missing.
 */
export type DownloadPauser = "player" | "gameplay" | "agent" | "wow_folder";

/**
 * What the frontend reads from Steam for "Allow downloads during gameplay"
 * (install.gameplay). `gameRunning`: whether any app runs in Steam's own
 * running-app list (`SteamUIStore.RunningApps`), as Steam counts it for its
 * own downloads; WoWDeck's Battle.net shortcut and WoW started through it
 * count, the Agent helper (run outside Steam) doesn't. `downloadsAllowed`:
 * Steam's client setting `download_while_app_running`. Either is null when
 * Steam's store couldn't be read.
 */
export interface GameplayReport {
  gameRunning: boolean | null;
  downloadsAllowed: boolean | null;
}

/**
 * The `install.*` error codes after which Install WoW stops and hands the
 * player to Battle.net's own window (ADR 0022): the Agent's undocumented
 * API answered with something unexpected or stopped answering, or the
 * downloaded client stayed unplayable after Blizzard's repair
 * ("not_playable": its files stay, for Battle.net's Scan and Repair). Never retried. "agent_lost": the Agent kept being lost
 * under the download, and the engine's recoveries (InstallDownloadPhase)
 * didn't keep it running. "battle_net_gone": at an engine start, the
 * saved download's Battle.net was gone. A missing WoW folder is no
 * handoff: the download waits paused for it (DownloadPauser "wow_folder").
 * "wow_folder_lost": the folder went away while the Agent wrote (an SD
 * card pulled) and, once it was back, the Agent didn't carry the download
 * on (E-33, kaptan: error 2421 to `POST /update` after a forced eject);
 * whatever it answered, the handoff keeps the files, so Battle.net can
 * reuse what was downloaded.
 */
export const AGENT_HANDOFF_CODES = [
  "agent_unexpected",
  "unauthorized",
  "agent_gone",
  "agent_unreachable",
  "agent_no_answer",
  "helper_exited",
  "not_playable",
  "agent_lost",
  "battle_net_gone",
  "wow_folder_lost",
] as const;
export type AgentHandoffCode = (typeof AGENT_HANDOFF_CODES)[number];

/**
 * The handoff's `error` when a start failed with "agent_unexpected",
 * "agent_unreachable", "agent_no_answer" or "agent_gone", or the Agent went
 * on holding an earlier download's client, and Blizzard's patch service
 * couldn't be reached (#577): the connection is what failed, so trying again
 * is what helps, not Battle.net's window. Also the `error` of a download
 * paused because it can't go on without a connection (DownloadPauser "agent").
 */
export const START_UNREACHABLE_CODE = "patch_unreachable";

export interface MethodMap {
  // ── Install WoW (GLOSSARY) ──────────────────────────────────────────────
  /**
   * Whether Install WoW is offered on this machine: false on DroidDeck,
   * whose store sets up Battle.net itself (PlayOwner "droiddeck"). The
   * frontend hides Install WoW entirely when false.
   */
  "install.available": {
    params: Record<string, never>;
    result: { available: boolean };
  };

  /**
   * Install WoW: the Battle.nets already on this machine, offered before a
   * new one so the player doesn't get a second launcher. Each is a Steam
   * shortcut whose prefix in Steam's own `steamapps/compatdata` (where an
   * install run's setup makes one) holds `Program Files (x86)/Battle.net`;
   * each appears once, in Steam's shortcut order.
   * A card's own Battle.net (ADR 0025) isn't listed: only its card's WoW
   * folders use it, and install.wowFolders names it (CardBattleNetChoice).
   * `error.code`: "not_on_droiddeck".
   */
  "install.battleNets": {
    params: Record<string, never>;
    result: Settled<{ battleNets: ExistingBattleNet[] }>;
  };

  /**
   * Install WoW's read-back of the Battle.net shortcut it just created
   * through Steam's client API (ADR 0021). Steam writes `shortcuts.vdf`
   * about 50 ms after the last setter and loses the shortcut if it is
   * killed before that, so the frontend reports the shortcut created only
   * once this finds it. Null while no Steam user's `shortcuts.vdf` holds
   * the appid, including a file caught mid-write: the caller retries. The
   * shortcut's `icon` is how the frontend sees Steam saved the icon
   * install.icon gave it.
   */
  "install.shortcut": {
    params: { appId: number };
    result: { shortcut: SavedShortcut | null };
  };

  /**
   * Install WoW: where the shortcut `appId` points once its Battle.net is
   * set up: Battle.net's launcher in the shortcut's own prefix, unquoted.
   * The frontend asks between AddShortcut and the setters, since the path
   * holds the appid. `launchOptions` is empty.
   * With `card` (a card's WoW folder, as install.wowFolders offers it), the
   * Battle.net goes on that card (ADR 0025): the launcher in the card's
   * prefix `<card>/WoWDeck/prefix`, and `launchOptions`
   * `STEAM_COMPAT_DATA_PATH="<card>/WoWDeck/prefix" %command%`, which
   * the shortcut needs, since Steam never puts a shortcut's prefix on a card.
   * `error.code`: "invalid_request", "steam_missing" or "not_a_card" (`card`
   * isn't a card's WoW folder install.wowFolders offers now).
   */
  "install.launcher": {
    params: { appId: number; card?: string };
    result: Settled<{ exe: string; startDir: string; launchOptions: string }>;
  };

  /**
   * Install WoW: the player settled the branding of the card Battle.net's
   * shortcut `appId` on the branding page (ADR 0025). The engine writes it
   * into the card's marker (`wowdeck.json` in the card's WoW folder,
   * GLOSSARY: WoWDeck's marker), keeping its card id and prefix, so a
   * machine that adopts the card gives its shortcut the same look. The
   * shortcut's own name and art are the frontend's (battleNetShortcut,
   * shortcutArtwork). `error.code`: "invalid_request" (not a shortcut
   * appid, or not a branding and one of its sets), "not_a_card" (this
   * machine set up no card Battle.net for the shortcut) or
   * "card_unavailable" (the card is out, or the marker at its mount isn't
   * that card's; nothing is written).
   */
  "install.cardBranding": {
    params: { appId: number; branding: ShortcutBranding };
    result: Settled<{ appId: number }>;
  };

  /**
   * Adopt (GLOSSARY): the cards in now that carry WoWDeck's marker and whose
   * card id this machine has no record of, neither from Install WoW nor an
   * earlier adopt (ADR 0021, 0025), by mount path. A card set up by hand or
   * by another tool has no marker and is never listed. Always empty on
   * DroidDeck, which never adopts. The frontend creates each writable
   * card's shortcut (battleNetShortcut, with `folder` as the card) and then
   * calls install.adopt; a card that isn't `writable` gets no shortcut.
   * A card whose shortcut the player removed in Steam stays removed: it
   * isn't listed again on that machine, across inserts and restarts. With
   * `findWow` (Find WoW installations asks), the list also holds each
   * recorded card in now whose every recorded shortcut is gone from
   * `shortcuts.vdf`, so its shortcut comes back, as a removed installation
   * does.
   */
  "install.adoptable": {
    params: { findWow?: boolean };
    result: { cards: AdoptableCard[] };
  };

  /**
   * Adopt: the frontend created shortcut `appId` for the adoptable card
   * whose WoW folder is `card`. The engine checks that Steam saved the
   * shortcut with the card's launch option (install.launcher), records the
   * card id, its mount and name with the shortcut (as Install WoW does, so
   * the card is never adopted again and Play can name it while it is out),
   * and links the card's WoW folder to the shortcut: Find WoW's automatic
   * scan runs, and `installations.changed` goes out. Addon records start
   * over on this machine; the scan re-identifies the card's addons.
   * `error.code`: "invalid_request", "not_on_droiddeck", "not_adoptable"
   * (no card with a marker at `card`, its card id is already recorded, or
   * its prefix isn't writable) or "shortcut_missing" (Steam didn't save
   * the shortcut with the card's launch option). Nothing is recorded then.
   * With `findWow`, a recorded card whose shortcut the player removed is
   * adopted again (install.adoptable with `findWow`): the new shortcut
   * replaces the removed one's record and link. Its Battle.net was made
   * ready here already, so no prefix setup runs.
   */
  "install.adopt": {
    params: { appId: number; card: string; findWow?: boolean };
    result: Settled<{ appId: number }>;
  };

  /**
   * The adopted cards whose Battle.net WoWDeck is getting ready now (ADR
   * 0025): right after install.adopt records a card, the engine runs
   * Proton's prefix setup in the card's prefix through the prefix runner,
   * so the player's first Play doesn't wait minutes on Proton and Wine
   * re-syncing it to this machine. A card leaves the list when the setup
   * ends, also when it fails: the shortcut stays, and the first Play
   * re-syncs as Steam would. An engine restart mid-setup runs it again
   * while the card is in, and drops it while the card is out. The
   * `install.cardsGettingReady` event carries every change.
   */
  "install.cardsGettingReady": {
    params: Record<string, never>;
    result: { cards: CardGettingReady[] };
  };

  /**
   * A card at a new mount path (GLOSSARY: Card; ADR 0025): the card
   * shortcuts the frontend should point at their card's new path. When a
   * card this machine recorded turns up at another mount path (a relabel,
   * another mount order, or a card back from another machine), the engine
   * has already moved its record, its WoW folder and the installations in
   * it, which keep their ids, addon records and links. Each shortcut whose
   * saved exe, start folder or launch option doesn't point into its card's
   * prefix while the card is in is listed; one the player removed isn't.
   * The frontend rewrites the three with Steam's client API, keeping the
   * shortcut's name, artwork and app id. The list is empty once Steam has
   * saved them. The `install.cardsMoved` event names them after a mount.
   */
  "install.cardsMoved": {
    params: Record<string, never>;
    result: { cards: MovedCard[] };
  };

  /**
   * Install WoW: the WoW clients it can download, in client table order.
   * Each installable client's patch product is checked live on Blizzard's
   * patch service (`us.version.battle.net`), and a retired one is left out.
   * There is no unchecked fallback: when the patch service can't be
   * reached or answers with something that isn't a versions table, the
   * whole call fails. `error.code`: "not_on_droiddeck" or
   * "versions_unreachable".
   */
  "install.clients": {
    params: Record<string, never>;
    result: Settled<{ clients: InstallableClient[] }>;
  };

  /**
   * Install WoW: the WoW folders offered on the location page, in order:
   * `~/Games/World of Warcraft` (also when it doesn't exist yet), then the
   * folder `World of Warcraft` at the top of each removable drive mounted
   * under the media folder (/run/media) and formatted for Linux (ext4,
   * btrfs, xfs, f2fs; exFAT, NTFS and FAT drives are left out). A folder
   * install.checkWowFolder would refuse is left out too. A card's folder
   * comes with the card's Battle.net (CardBattleNetChoice), refused for
   * `versionUid` when that Battle.net already has it.
   * `error.code`: "not_on_droiddeck".
   */
  "install.wowFolders": {
    params: { versionUid?: string };
    result: Settled<{ choices: WowFolderChoice[] }>;
  };

  /**
   * Install WoW: check the player's own WoW folder `folder` (Custom on the
   * location page) and read its drive's free space. `error.code`:
   * "invalid_request" (not an absolute folder), "not_on_droiddeck",
   * "in_prefix" (inside a Proton prefix, `compatdata/<appid>/pfx`, also
   * through a link) or "not_a_folder" (a symlink or a file, which an
   * install run's download refuses). A folder on a card comes with the card's
   * Battle.net, as install.wowFolders answers it for `versionUid`.
   */
  "install.checkWowFolder": {
    params: { folder: string; versionUid?: string };
    result: Settled<{ choice: WowFolderChoice }>;
  };

  /**
   * Install WoW: how much room the installable client `versionUid`
   * (install.clients) needs (ClientSize), read from Blizzard's public patch
   * data with no account and no Battle.net: its patch product's versions on
   * `us.version.battle.net`, then the build config and size manifest on
   * `us.cdn.blizzard.com`. What comes back is data, never run (ADR 0020).
   * A build's figure is kept while the engine runs, so asking again costs
   * one versions read; a failure is not kept. The size manifest is up to
   * about 40 MB (Retail), so the call can take seconds; it gives up after
   * 100 s, under the bridge's 120 s.
   * `error.code`: "not_installable", "not_on_droiddeck",
   * "patch_unreachable" (no answer, after retries) or "patch_unexpected"
   * (an answer that isn't the patch data's shape).
   */
  "install.clientSize": {
    params: { versionUid: string };
    result: Settled<{ size: ClientSize }>;
  };

  /**
   * WoWDeck's client download as the engine holds it now: the running one
   * (also one saved by the engine before a restart, InstallDownloadPhase),
   * or the last one to finish or end in the handoff; null when none ran since the engine
   * started. Every view reads this rather than keeping its own copy.
   */
  "install.downloadState": {
    params: Record<string, never>;
    result: { download: InstallDownload | null };
  };

  /**
   * Install WoW: pause WoWDeck's client download while it is "preparing"
   * or "downloading". The engine stops the Agent (spike #366: no pause
   * call of the Agent's was found; stopping it stops the download and
   * keeps what is on disk) and answers the "paused" state once it is
   * stopped. Nothing downloads while paused; the download keeps its place,
   * so no other can start. Refused as the download's `actions.pause`
   * says (DownloadActions): "no_download" (none runs: none started, or it
   * finished or ended in the handoff) or "not_pausable" (it is starting,
   * already paused by the player or the engine, or resuming, or past the
   * download: checking, repairing, registering or stopping). A download
   * paused for gameplay or waiting for its WoW folder takes the pause: it
   * stays paused, now the player's, and no longer resumes when the game
   * stops or the folder is back. In a card's prefix the stop waits up to
   * 4 minutes for the Agent's last writes to reach the card before it
   * ends the prefix (#452, AgentHelper CARD_STOP_MS), so the bridge gives
   * it the Agent start's deadline (main.py AGENT_START_TIMEOUT).
   */
  "install.pause": {
    params: Record<string, never>;
    result: Settled<{ download: InstallDownload }>;
  };

  /**
   * Install WoW: resume the paused client download. The engine starts the
   * Agent helper again in the download's prefix (unless one already runs
   * there) and asks Blizzard's update to continue the client (`POST
   * /update`, spike #366: it continues from what is on disk, not from
   * zero), then answers the "resuming" state and follows it as before.
   * The engine looks at the WoW folder first, then refuses as
   * `actions.resume` says (DownloadActions): "no_download", "not_paused"
   * (it isn't paused), "wow_folder_unavailable" (the WoW folder is
   * missing, or surely another drive is in its drive's place: it stays paused, and the message names the card to insert).
   * Otherwise `error.code`: "busy"
   * (an Agent helper runs in another prefix), a start failure the helper
   * reports ("prefix_busy", "steam_missing", "runtime_missing",
   * "proton_missing", "gamescope_missing") or "another_drive" (the Agent
   * isn't started, InstallRunEnd), which leave it paused,
   * "wow_folder_unavailable" (the folder went while it resumed: it waits
   * for it), START_UNREACHABLE_CODE or one of AGENT_HANDOFF_CODES, which
   * leave it paused by the "agent", or end it in the ADR 0022 handoff with
   * nothing downloaded (InstallDownloadPhase).
   * It resumes a pause for gameplay too: the player then chose to
   * download during this game, so the download isn't paused for gameplay
   * again until no game runs.
   */
  "install.resume": {
    params: Record<string, never>;
    result: Settled<{ download: InstallDownload }>;
  };

  /**
   * Install WoW: the frontend reports Steam's "Allow downloads during
   * gameplay" and whether a game runs (GameplayReport), on every change
   * and again now and then, since only Steam's UI holds both. While a game
   * runs and downloads aren't allowed (`downloadsAllowed` false or null),
   * a "preparing" or "downloading" download pauses with `pausedBy`
   * "gameplay"; a report with no game running resumes a download paused
   * for gameplay (also one saved paused across an engine restart). The
   * report doesn't check the WoW folder: the engine's mount watcher does
   * (#438). A player's pause stays. Answers at once with the download as it is; the
   * pause or resume then shows in `install.download` events. Before the
   * first report the engine pauses nothing, but a download it restored at
   * start waits for that report (up to a minute) before it starts the
   * Agent again, so it doesn't download during a game meanwhile.
   */
  "install.gameplay": {
    params: GameplayReport;
    result: { download: InstallDownload | null };
  };

  /**
   * Install WoW: cancel WoWDeck's client download while it is
   * "preparing", "checkingConnection", "downloading", "paused" or
   * "resuming". The engine stops
   * the Agent first (a paused download's Agent is already stopped; in a
   * card's prefix the stop waits for the Agent's last writes, as
   * install.pause's does, #452), then
   * removes the partial client as the handoff does, and answers the
   * "cancelled" state, with no `error`. The cancel asks the Agent nothing
   * more: it refuses `/uninstall` while it has a job (spike #366, error
   * 2410). The Agent still holds the client, so the next install run
   * through that Battle.net has it forget the client at its Agent start
   * (`POST /uninstall`, #436), and a new download of it starts. Battle.net
   * and its shortcut stay; the Agent helper is stopped, and a new install
   * run downloads the same client or another. Refused as `actions.cancel` says
   * (DownloadActions): "no_download" (none runs: none started, or it
   * finished, was cancelled or ended in the handoff) or "not_cancellable"
   * (it is starting, checking, repairing, registering or stopping). A
   * resume under way when the
   * cancel comes answers "cancelled": its Agent helper's start is cut short,
   * not waited out (#434), and the partial client goes only once nothing
   * runs in the prefix; otherwise it stays. The bridge gives it the Agent
   * start's deadline (main.py AGENT_START_TIMEOUT).
   */
  "install.cancel": {
    params: Record<string, never>;
    result: Settled<{ download: InstallDownload }>;
  };

  /**
   * Install WoW: the image of `slot` in `branding`'s artwork set, from its
   * pinned full-size file on `cdn2.steamgriddb.com` (ArtworkCatalogue.ts).
   * Only the catalogue's URLs are fetched, with no API key. The bytes must
   * be an image of the type the catalogue pins (PNG or JPEG, by its magic
   * bytes) and at most 10 MiB; they come back as data for the frontend to
   * hand to Steam or show, never run. `slot` "icon" is for showing only
   * (the branding page's rows; install.icon saves a shortcut's). Nothing is
   * kept: each call downloads again.
   * `error.code`: "invalid_request" (a set the branding doesn't have, or not
   * an ArtworkSlot), "not_on_droiddeck", "artwork_vanished" (the CDN
   * answered 4xx: the file is gone; `make check-artwork` reports it),
   * "artwork_unreachable" (no answer, a 5xx or 429, after retries) or
   * "artwork_unexpected" (not an image of the pinned type, or too large;
   * or the catalogue pins a file that is neither PNG nor JPEG, a catalogue
   * defect, and nothing is fetched).
   */
  "install.artwork": {
    params: { branding: ShortcutBranding; slot: ArtworkSlot };
    result: Settled<{ image: ArtworkImage }>;
  };

  /**
   * Install WoW: the icon of `branding`'s artwork set, saved for shortcut
   * `appId`. Steam refuses the icon in `SetCustomArtworkForApp`; its
   * `SetShortcutIcon(appId, path)` takes a file that has to stay on disk.
   * So the engine downloads the catalogue's pinned 256×256 PNG from
   * `cdn2.steamgriddb.com` (no API key), checks it is a PNG by its magic
   * bytes, and saves it as `<appId>_icon.png` in the `config/grid` folder
   * of the one Steam user whose `shortcuts.vdf` has the shortcut (ADR 0024),
   * one file per shortcut. Saving again replaces the file atomically; a
   * failed download leaves any earlier file as it was. The file is data,
   * never run. `path`: the saved file, for SetShortcutIcon.
   * `error.code`: "invalid_request" (not a shortcut appid, or a set the
   * branding doesn't have), "not_on_droiddeck", "no_shortcut" (no Steam
   * user's `shortcuts.vdf` has the appid; nothing is fetched),
   * "shortcut_ambiguous" (more than one user's has it: no user is guessed,
   * nothing is fetched, and the shortcut keeps Steam's default icon),
   * "artwork_vanished", "artwork_unreachable" or "artwork_unexpected" (as
   * install.artwork; a pinned icon that isn't a PNG is refused before
   * anything is fetched), or "artwork_unsaved" (the file couldn't be
   * written).
   */
  "install.icon": {
    params: { appId: number; branding: ShortcutBranding };
    result: Settled<{ path: string }>;
  };

  /**
   * Install WoW's Start, as one engine call (GLOSSARY: Install run).
   * Answers at once with the run's state (its first step); every change
   * after comes as the `install.run` event, and install.runState reads it
   * again. With another WoWDeck download running, the run starts nothing
   * and ends "refused" at once.
   *
   * Setup. With `setup`, the engine first sets up a new Battle.net for the
   * shortcut `battleNet` the frontend just created (ADR 0020, 0021), its
   * steps the run's first ones (InstallStep): it checks the shortcut in
   * `shortcuts.vdf`, makes its Proton prefix (`compatdata/<appId>`) through
   * Steam Linux Runtime and Proton Experimental, fetches
   * `Battle.net-Setup.exe` from https://downloader.battle.net only, runs it
   * inside a headless gamescope with `--lang`, `--region` (upper case;
   * DEVICE E-39: setup then installs from that region and starts
   * Battle.net with `--setregion=EU`) and `--installpath`, and stops the
   * Battle.net it starts (about 90 s in all). WoWDeck writes no Battle.net
   * config, except on a card. A setup that fails stops what it started and
   * removes the prefix, and ends the run "setupFailed" with its error
   * (InstallRunState `error`): "shortcut_missing", "steam_missing",
   * "prefix_exists" (the shortcut already has compat data; it is left as
   * it is), "runtime_missing", "proton_missing", "prefix_failed",
   * "installer_refused", "installer_failed", "gamescope_missing",
   * "setup_failed", "setup_timeout", "stop_failed" or, adopting a card's,
   * "not_adoptable". The frontend then removes the shortcut.
   *
   * Download. Then the engine registers the Battle.net (an existing one
   * only while its prefix holds Battle.net, ADR 0020) and starts the Agent
   * helper in its prefix (GLOSSARY: Agent helper; ADR 0022): through the
   * prefix runner, in a headless gamescope, the helper starts Blizzard's
   * Agent and takes its token from `GET /agent` inside the prefix (about
   * 15 s; in a card's prefix up to about 7 minutes, spike #367,
   * AgentHelper CARD_START_MS). The fresh Agent first forgets the clients
   * a cancel or a handoff removed from this Battle.net's WoW folders (`POST
   * /uninstall`, #436; LeftClients), for at most 50 s more. While another
   * drive is where one of them went, the Agent isn't started, and the run
   * ends "unstarted" with "another_drive" (#532). An Agent that
   * still holds one is stopped and started once more, and asked again
   * (#447): it would answer the download with state 0. One that still
   * holds it after that ends the run "unstarted" with "forget_held", the
   * helper stopped and no download started. The engine
   * reads the client's install form for `folder` from `region`'s patch
   * service (`http://<region>.patch.battle.net:1119`; the Agent downloads
   * in the region that URL names, E-39), picks the client's language
   * (`lang` when the form offers it, else English) and starts the client
   * download: it creates a WoW folder that isn't there yet (its missing
   * parents only inside the home folder, `~/Games`) and finalizes the form
   * (`POST /install/<uid>`); the client goes into `folder` itself. In a
   * card's Battle.net (ADR 0025) the Agent gets a folder on the card as
   * Wine's `W:` drive sees it (`<card>/World of Warcraft` is `W:/World of
   * Warcraft`); any other folder is `Z:` and the host path. No Battle.net
   * account is needed. Once the Agent took the download, the run ends
   * "started" and the client download is the state: the engine follows it
   * as the `install.download` event until "finished" or "handoff".
   *
   * A step past the setup that fails ends the run in "handoff": the engine
   * stops the Agent helper, and the client download is in the ADR 0022
   * handoff through this Battle.net, with the step's error: one of
   * AGENT_HANDOFF_CODES, a helper start failure ("prefix_busy",
   * "agent_missing", "agent_dat_missing", "unauthorized", …), "no_battle_net"
   * (the Battle.net is gone by Start), "not_a_folder" (the WoW folder is a
   * symlink or a file: a cleanup could never remove a partial client from
   * it safely) or "wow_folder_unavailable" (it couldn't be created: outside
   * the home folder its parent, a drive, isn't there). A step that fails
   * with "agent_unexpected", "agent_unreachable", "agent_no_answer" or
   * "agent_gone" has the engine ask Blizzard's patch service for the client
   * once, in the download's phase "checkingConnection"; when that can't be
   * reached, the error is START_UNREACHABLE_CODE (#577). So does a download
   * that fails so before its install begins, after the run ended "started".
   * An Agent that holds on to an earlier download's client has the service
   * asked too, during the step "agent". The download's own
   * failure removes the partial client; an earlier one removes nothing.
   *
   * The run is saved until it ends: an engine restarted mid-run (a plugin
   * reload) carries it on. Mid-setup, it stops what the setup left
   * running, removes the half-made prefix and sets Battle.net up again;
   * past the setup, it goes on from the Agent step, whose start stops the
   * helper the earlier engine left (#433). One that reached the download is
   * over, and the restored client download carries on.
   *
   * A `folder` on a card goes through the card's own Battle.net, as the
   * card module decides it (CardBattleNetChoice): "own" with `battleNet`
   * its shortcut and no `setup`; "found" and "new" with `setup` naming the
   * card. "new" sets the Battle.net up on the card: its prefix at
   * `<card>/WoWDeck/prefix`, its `pfx/dosdevices/w:` a relative link to the
   * card's root, Battle.net's config written before Blizzard's installer
   * runs with one setting, `DefaultInstallPath` `W:/World of Warcraft`, and
   * the shortcut step also checking that Steam saved the shortcut's launch
   * option naming that prefix (install.launcher); the card's marker then
   * records `setup.branding`. "found" adopts the card's Battle.net into the
   * new shortcut (its setup steps "shortcut", then "prefix" while it gets
   * ready on this machine) rather than setting one up. Before anything
   * runs, the run refuses a client the Battle.net already has, on a card
   * or not.
   *
   * `error.code` (nothing started): "invalid_request" (not a shortcut
   * appid, an absolute folder, a locale, a region, a branding or a card),
   * "not_installable", "not_on_droiddeck", "busy" (a run is under way),
   * "has_client" (the Battle.net already has the client), "not_writable"
   * or "unknown_battle_net" (the card's Battle.net can't be used,
   * CardBattleNetChoice `refused`), or "card_battle_net" (a folder on a
   * card asked through another Battle.net than the card's, or without the
   * setup its card needs).
   */
  "install.run": {
    params: InstallRunRequest;
    result: Settled<{ run: InstallRunState }>;
  };

  /** The install run under way (also one carried on after an engine restart), or the last one to end since the engine started; null when none ran. */
  "install.runState": {
    params: Record<string, never>;
    result: { run: InstallRunState | null };
  };

  /** Local removal and optional account cleanup have independent outcomes. */
  "tradeskillmaster.cleanupPreview": { params: { installationId: string }; result: TradeSkillMasterAccount["follows"] };
  "tradeskillmaster.removeAddons": { params: { installationId: string; cleanupFollows?: boolean; cleanupPreview?: TradeSkillMasterAccount["follows"] }; result: { operations: OperationResult[]; cleanup?: { removed: TradeSkillMasterAccount["follows"]; leftBehind: TradeSkillMasterAccount["follows"]; error?: string } } };
  "tradeskillmaster.account": { params: Record<string, never>; result: TradeSkillMasterAccount };
  "tradeskillmaster.unfollow": { params: { realmId: number; auctionHouseType: string }; result: TradeSkillMasterAccount };
  "tradeskillmaster.refresh": { params: { installationId: string }; result: void };
  "tradeskillmaster.wake": { params: Record<string, never>; result: void };
  "tradeskillmaster.setFollow": { params: { installationId: string; realmId: number; auctionHouseType: string; followed: boolean }; result: TradeSkillMasterDestination };
  "tradeskillmaster.destination": { params: { installationId: string }; result: TradeSkillMasterDestination };
  /**
   * The installation's TradeSkillMaster news from the last 30 days (at the
   * engine's clock), newest first, read from the APP_INFO entry of its
   * AppData.lua. Signed out and after a restart alike; empty before the
   * first sync, and for a missing, unreadable or malformed file. Never an
   * error for the file's sake. TSM's app message is not read.
   */
  "tradeskillmaster.news": { params: { installationId: string }; result: { news: TradeSkillMasterNewsItem[] } };
  /**
   * The Ledger of the installation's WoW account (`account`, or the
   * engine's pick) for a realm and character (absent: All) and a period
   * (absent: All). `plotWidth` is the gold graph's plot width in CSS px:
   * the graph samples it as the addon's graph samples a plot that wide
   * (absent: the addon's limit of 300 steps). Reads WoW files only.
   */
  "tradeskillmaster.ledger": {
    params: TradeSkillMasterLedgerParams & { plotWidth?: number };
    result: TradeSkillMasterLedger;
  };
  /** Items bought or sold for the Ledger selection, newest last trade first. */
  "tradeskillmaster.ledgerItems": {
    params: TradeSkillMasterLedgerItemsParams;
    result: TradeSkillMasterLedgerItemsPage;
  };
  /** The Ledger's item icons, read from the installation's game files. */
  "tradeskillmaster.itemIcons": {
    params: TradeSkillMasterItemIconsParams;
    result: TradeSkillMasterItemIcons;
  };
  /**
   * Export (GLOSSARY: Ledger): the account's records, read fresh, as the
   * ZIP of CSVs TradeSkillMaster's desktop app writes, saved into `folder`
   * as `TSM_<realm or N_Realms>_<date>.zip` (` (n)` added when that name is
   * taken). One `TSM_<realm>_<dataset>_<date>.csv` per realm and dataset
   * (Sales, Buys, Income, Expense, Expired, Cancelled): UTF-8 with a BOM, the
   * stored header and rows with an `itemName` column after `itemString`.
   * Realm names are made safe for file names (`_2`, `_3`, … tell apart
   * realms whose safe names are the same); the date is the UTC day. The ZIP
   * is written to a hidden temporary file beside its final name and
   * published without replacing any file, so a failed export leaves no
   * file; temporary files an interrupted export left go first. On success the engine remembers `folder`
   * (PluginSettings.tsmLedgerExportFolder). WoW files are only read.
   */
  "tradeskillmaster.ledgerExport": {
    params: TradeSkillMasterLedgerExportParams;
    result: { path: string };
  };
  /**
   * Where Export's folder picker starts: the folder the last export went to
   * while it still exists, else `~/Documents`, created when missing (the
   * home folder if it can't be).
   */
  "tradeskillmaster.ledgerExportFolder": {
    params: Record<string, never>;
    result: { folder: string };
  };
  /**
   * The ForeverWowCraft destination's state for an installation, the
   * active one. Without one (Options), only `consented` is meaningful.
   */
  "foreverwowcraft.state": { params: { installationId?: string }; result: ForeverWowCraftState };
  /**
   * The player accepted the consent dialog: store the consent and turn the
   * source on. The only way on before consent: `providers.setEnabled`
   * refuses ForeverWowCraft until then.
   */
  "foreverwowcraft.acceptConsent": { params: Record<string, never>; result: { providers: ProviderInfo[] } };
  /**
   * Forget WoWDeck's identity at the pipe (X on the ForeverWowCraft row):
   * its token file goes, and the next upload registers anew. `forgotten`
   * is false when there was none. Emits foreverwowcraft.changed.
   */
  "foreverwowcraft.forgetIdentity": { params: Record<string, never>; result: { forgotten: boolean } };
  /**
   * The player accepted the Scanner view's offer to replace ForeverCraftScanner
   * (ForeverWowCraftState.oldScanner), as the official helper does: back up
   * WTF (kind "auto"), install ForeverWowCraftScanner unless a copy is on
   * disk already, carry the old saved file to the new name under each WoW
   * account (when the new one is absent or older; the old file stays), then
   * remove the old folder. A failure after the backup leaves the old folder
   * and the saved files as they were; the backup stays. Refused with
   * game_running while WoW runs (it rewrites saved files at logout),
   * invalid_request when the source isn't usable, the installation isn't
   * Forever or there is no old scanner to replace. Emits
   * foreverwowcraft.changed.
   */
  "foreverwowcraft.replaceOldScanner": {
    params: { installationId: string };
    result: ForeverWowCraftReplaceResult;
  };
  "tradeskillmaster.status": { params: Record<string, never>; result: TradeSkillMasterAuthStatus };
  "tradeskillmaster.signIn": { params: Record<string, never>; result: { authorizeUrl: string } };
  "tradeskillmaster.cancel": { params: Record<string, never>; result: TradeSkillMasterAuthStatus };
  "tradeskillmaster.signOut": { params: Record<string, never>; result: TradeSkillMasterAuthStatus };
  "system.getStatus": {
    params: Record<string, never>;
    result: {
      backendVersion: string;
      protocolVersion: number;
      pid: number;
      /**
       * The engine's HOME: the home folder of the user Decky runs Steam for
       * (main.py sets it from DECKY_USER_HOME). File pickers start here.
       */
      homeDir: string;
    };
  };
  "system.diagnostics": {
    params: Record<string, never>;
    result: Diagnostics;
  };
  "system.updateCheck": {
    /**
     * Whether a newer WoWDeck release exists on GitHub — the plugin's own
     * update notice, on the owner's update channel (Stable: GitHub's
     * releases/latest; Beta: the releases list, newest stable or beta). At
     * most one call to GitHub per 24 hours, following the same cadence
     * rule as the addon check behind the SteamOS toast (CheckCadence):
     * each check keeps its own stored timestamp, so a sleeping Deck re-checks on wake instead of trusting a
     * session that may be weeks old. Inside the interval the stored answer
     * is returned (recomputed against the running version) and `checked` is
     * false. A failed check never advances the interval — instead it backs
     * off: consecutive failures space the next network attempt 1h, 2h, then
     * 4h (capped), and any success clears the backoff and re-arms the daily
     * cadence; within a backoff window the stored answer serves without a
     * request, exactly like the daily cap. Authenticated with the optional
     * GitHub token when GitHub accepts it, so a still-private repo answers
     * too. "unknown" — never an RPC error, never a toast — when the check
     * cannot run (offline, rate limited, nothing reachable); background
     * failures are visible only in the engine's structured stderr log.
     * "available" carries the `offer`; whether it is installable says
     * whether the release has the WoWDeck.zip system.updateStage downloads.
     * On a test build (X.Y.Z-test.N) the channel's newest build is always
     * offered (`leaveTest`, older or not), so a test build's owner has the
     * way back to a published channel; a genuinely newer build still offers
     * as `update`.
     *
     * A PR build (X.Y.Z-pr.N or X.Y.Z-pr.N.K) is on its PR channel
     * (GLOSSARY: PR channel) from the moment it first runs until the owner
     * picks Stable or Beta (system.setUpdateChannel). The PR channel's
     * source is the PR builds list, asked under the same daily cadence,
     * failure backoff and once-per-version toast as Stable and Beta: a
     * newer listed build of the same PR offers as `prUpdate`, and a listed
     * PR with nothing newer answers "current". While the PR is not listed,
     * the stored channel's newest build offers as `prClosed` or `prUnlisted`.
     * A PR build that left its PR channel is on no channel, like a test build.
     */
    params: {
      /**
       * A toast trigger (plugin load, wake from suspend): only such a call
       * may report — and so spend — the version's once-only toast. Options
       * and staging leave it unset; they show the update panel instead.
       */
      notify?: boolean;
      /**
       * Check again (GLOSSARY): ask GitHub at once, past the daily interval
       * and any failure backoff. Its answer is stored and clears the
       * backoff like any success, so the daily cadence restarts; a failure
       * counts toward the backoff like any other.
       */
      force?: boolean;
    };
    result: {
      status: "current" | "available" | "unknown";
      currentVersion: string;
      /**
       * The update channel this answer served (GLOSSARY: Update channel,
       * PR channel), so the channel modal can check its row and the panel
       * can say "Up to date with PR #N". Null on no channel: a test build,
       * or a PR build whose owner left its PR channel.
       */
      channel: ServedChannel | null;
      /**
       * The one release on offer, ready to render: the toast, the update
       * panel, its dot and the Options → Updates row all read it, so they
       * cannot disagree. Non-null exactly on "available".
       */
      offer: PluginUpdateOffer | null;
      /**
       * True when a network attempt just ran (a failed one still serves the
       * stored answer); false when the interval or a failure-backoff window
       * served it without one. No surface keys on it: it makes the cadence
       * observable over the RPC.
       */
      checked: boolean;
      /**
       * True when this call's network attempt failed, so the answer is the
       * stored one (or "unknown"): Check again says "Couldn't check for
       * updates" instead of reporting a stale answer as fresh.
       */
      failed: boolean;
      /**
       * Whether the update toast should fire now: computed engine-side,
       * true only for a `notify` call's first answer whose `offer` is
       * installable *and* not already toast-shown. At-most-once
       * per release version: the engine marks the version shown
       * (PluginSettings.pluginUpdateToastShownFor) the moment it reports
       * pending, so re-checks, plugin reloads, QAM churn and engine
       * restarts can never re-toast it; a genuinely newer version is a new
       * key and earns its own single toast. A cached answer (no network
       * run) recomputes this without touching the network.
       */
      toastPending: boolean;
    };
  };
  "about.get": {
    /**
     * Options › About's data (GLOSSARY: Funding link, Supporter). Local
     * only: it never asks the network, so opening About is instant. The
     * fetched files behind it refresh only when the WoWDeck update check
     * asks GitHub (ADR-0005).
     */
    params: Record<string, never>;
    result: AboutInfo;
  };
  "system.getUpdateChannel": {
    /** Which WoWDeck builds the update check offers (GLOSSARY: Update channel). Stable until the owner picks another. */
    params: Record<string, never>;
    result: { channel: UpdateChannel };
  };
  "system.setUpdateChannel": {
    /**
     * Store the update channel and check it at once: this check ignores the
     * daily interval and any failure-backoff window, so the owner sees what
     * the new channel offers right away. Answers like system.updateCheck
     * (never spending the toast); "unknown" when the channel's source could
     * not be asked. The channel is stored even then. On a PR build this
     * leaves the PR channel (GLOSSARY: PR channel) for the picked one.
     */
    params: { channel: UpdateChannel };
    result: MethodMap["system.updateCheck"]["result"];
  };
  "system.updateStage": {
    /**
     * Stage the newer WoWDeck release for Decky's own installer: download
     * the release's WoWDeck.zip (with the optional GitHub token, so a
     * private pre-release repo works), verify its SHA-256 and package
     * structure (the plugin's name and the release's version), and leave
     * it as a 0600 file in the OS temp dir. The caller hands the returned
     * file:// artifact, version and sha256 to Decky's
     * utilities/install_plugin, whose native prompt installs and reloads
     * the plugin. This engine never extracts or replaces its own
     * installed files, and nothing is staged on any failure.
     *
     * The download reports its bytes as `system.downloadProgress` events
     * (total from Content-Length). system.cancelDownload aborts it: the
     * partial file is deleted, nothing is staged, and `error.code` is
     * "cancelled". A failure partway is "download_failed".
     * The bridge waits for the download's terminal answer without its
     * ordinary request deadline; slow downloads remain cancellable.
     * A `prUpdate` offer stages through system.installPrBuild's path: the
     * PR builds list is read again, the build must still be the offered
     * version ("not_listed" otherwise), and its zip must match the
     * published sha256.
     */
    params: Record<string, never>;
    result: {
      result: { artifact: string; version: string; sha256: string } | null;
      error: { code: string; message: string } | null;
    };
  };
  "system.listPrBuilds": {
    /**
     * The PR builds published right now (GLOSSARY: PR build), newest PR
     * first, read from the list CI publishes on GitHub Pages beside the
     * zips (ADR 0010). Asked only when the PR builds modal opens: one
     * network call per call, no cache, no polling, no toast. Entries that
     * do not match the published shape are left out. `builds` is null —
     * never an RPC error — when the list could not be fetched or is not a
     * list at all (offline, Pages down, garbage), so the modal can say it
     * couldn't load and offer a retry; an empty array is "no PR builds
     * right now".
     */
    params: Record<string, never>;
    result: { builds: PrBuild[] | null };
  };
  "system.installPrBuild": {
    /**
     * Stage the PR build the owner confirmed (GLOSSARY: PR build) for
     * Decky's own installer, like system.updateStage: read the list again
     * (the zip's URL and sha256 never come from the caller), download the
     * PR's WoWDeck.zip from Pages without any token, refuse it unless its
     * sha256 matches the published one, verify the package (WoWDeck at
     * exactly `version`), and leave it as a 0600 file in the OS temp dir.
     * The caller hands the returned file:// artifact, version and sha256
     * to utilities/install_plugin, whose native prompt confirms the
     * install. The stored Stable or Beta choice is never touched; the
     * installed build joins its PR channel when it first runs. Nothing is
     * staged on any failure, and `error.code` says which:
     * "list_unavailable" (the list couldn't load), "not_listed" (the PR
     * left the list, or was rebuilt since the owner confirmed `version`),
     * "download_failed", "checksum_mismatch", "archive_invalid" or
     * "cancelled" (system.cancelDownload). The download reports its bytes
     * as `system.downloadProgress` events, the total from the list's
     * `zipSize`.
     * Like system.updateStage, the bridge waits for its terminal answer
     * without the ordinary request deadline.
     */
    params: {
      /** The PR's number. */
      number: number;
      /** The build's version the owner confirmed (X.Y.Z-pr.N or X.Y.Z-pr.N.K). */
      version: string;
    };
    result: MethodMap["system.updateStage"]["result"];
  };
  "system.cancelDownload": {
    /**
     * Cancel the WoWDeck download in flight (system.updateStage or
     * system.installPrBuild): its partial file is deleted, nothing is
     * staged, and that call answers with `error.code` "cancelled".
     * `cancelled` is false, and nothing happens, when no download is in
     * flight (it already finished, or never started).
     */
    params: Record<string, never>;
    result: { cancelled: boolean };
  };
  /**
   * Saves the shortcut's launch target. It never changes My Addons'
   * active installation. Refused with "play_left_to_droiddeck" while
   * DroidDeck owns Play (PlayOwner).
   */
  "launch.select": {
    params: { appId: number; targetId: string };
    result: { target: LaunchClient };
  };
  /**
   * The shortcut's launch state; null when WoWDeck can't launch through it.
   * `cardOut`: set only with no state, when the shortcut is a card
   * Battle.net's this machine knows (ADR 0025) and its card is out, so Play
   * reads "Insert card" and starts nothing (#420).
   * `gettingReady`: set, with no state, while the shortcut's adopted card
   * is getting ready (install.cardsGettingReady), so Play reads "Getting
   * <card> ready…" and starts nothing; launch.start answers no state then.
   */
  "launch.state": {
    params: { appId: number };
    result: { state: LaunchState | null; cardOut?: CardOut; gettingReady?: { name: string } };
  };
  "launch.start": {
    params: { appId: number; canStartSteam?: boolean; steamEntryRunning?: boolean };
    result: { state: LaunchState | null; steamStart?: { gameId: string; attemptId: string } };
  };
  "launch.steamRefused": {
    params: { attemptId: string };
    result: void;
  };
  /**
   * One client's icon for the Play button: a data: URL of a single-image
   * ICO, the smallest image of at least 48 px, or validated SVG
   * (`data:image/svg+xml;base64,`). Null means WoWDeck's glyph
   * (no such client, no icon, or the read failed; a failed read is tried
   * again on the next call). Kept out of `launch.state`, which the page
   * polls every 2 s.
   */
  "launch.icon": {
    params: { appId: number; targetId: string };
    result: { icon: string | null };
  };

  /** The linked games and Show in Steam. */
  "linkedGames.get": {
    params: Record<string, never>;
    result: LinkedGames;
  };
  /**
   * Link a game from Steam's library (app id and name). A removed game
   * comes off the removed list and is found again; a game detection already
   * found stays found; any other game is added. Fails when the state file
   * can't take the change. Fires linkedGames.changed.
   */
  "linkedGames.add": {
    params: SteamGameLink;
    result: LinkedGames;
  };
  /**
   * Unlink any linked game. A found game goes on the removed list
   * (`steamRemovedGames`) and stays unlinked through later automatic scans
   * and restarts; an added game is deleted. Fails when the app id isn't
   * linked or the state file can't take the change. Fires
   * linkedGames.changed.
   */
  "linkedGames.remove": {
    params: { appId: number };
    result: LinkedGames;
  };
  /**
   * Find games: run the startup scan (removed installations stay out),
   * then clear the removed games list, so every found game comes back. Answers with what
   * came back or was found for the first time. Fires linkedGames.changed.
   */
  "linkedGames.find": {
    params: Record<string, never>;
    result: FoundGames;
  };

  "installations.list": {
    params: Record<string, never>;
    result: { installations: Installation[] };
  };
  /**
   * Find WoW installations: detect, bringing back every removed
   * installation found (GLOSSARY: Removed installation). One whose folder
   * isn't found stays removed. `restored` counts those brought back. The
   * engine's startup scan leaves removed installations out. Both leave out
   * a client Install WoW hasn't finished downloading, or still has to remove
   * after a cancel; the finished download adds it.
   */
  "installations.detect": {
    params: Record<string, never>;
    result: { installations: Installation[]; restored: number };
  };
  "installations.update": {
    params: { installationId: string } & InstallationPreferences;
    result: { installation: Installation };
  };
  "installations.select": {
    params: { installationId: string };
    result: { installation: Installation | null };
  };
  /**
   * Add the installations a folder holds. A client Install WoW hasn't
   * finished downloading, or still has to remove after a cancel, is refused
   * with the reason as the message; beside another new one it is left out.
   */
  "installations.add": {
    params: {
      /** WoW root, flavor dir, or prefix root (same rules as custom scan paths). */
      path: string;
      /** Optional user-facing label. */
      displayName?: string;
      /** Force the client type when the path is not a recognized flavor dir. */
      clientType?: GameType;
    };
    result: { installations: Installation[] };
  };
  /**
   * What a folder holds, without adding it: one entry per WoW version folder
   * found there (the folder itself or flavors below a game root). Fills in
   * Add installation's display name and game version as soon as a folder is
   * picked. Offers a removed installation's saved name; a custom layout
   * with WoW markers also offers its saved game type. Names a client
   * installations.add would leave out only when that is the folder's only
   * new one, so the add says why. Empty when nothing is recognised.
   */
  "installations.inspect": {
    params: { path: string };
    result: { found: FoundInstallation[] };
  };
  /**
   * Remove an installation from the list (never touches WoW files). A
   * recovery-required one is refused ("recovery_required"); an unavailable
   * one is removed, its recovery information kept as it is. Fires
   * addons.changed, and linkedGames.changed: the Steam games found for it
   * are no longer linked.
   */
  "installations.remove": {
    params: { installationId: string };
    result: { installationId: string };
  };
  /**
   * Every installation's recovery status (read-only; allowed in a recovery
   * required installation). Refused calls answer error code
   * "recovery_required" or an operation with `recoveryRequired`. An
   * unavailable installation reads "ready" while its folder is out: its
   * recovery waits until the folder is back (ADR 0006), and its
   * `availability` says why its addons can't change meanwhile.
   */
  "installations.recoveryStatus": {
    params: Record<string, never>;
    result: { installations: InstallationRecoveryStatus[]; stateFile: StateFileRecoveryStatus };
  };
  /**
   * One installation's recovery details: the preserved locations and the
   * conflicts found now (read-only, never repairs; allowed in a recovery
   * required installation). Unknown installation: "not_found".
   */
  "installations.recoveryDetails": {
    params: { installationId: string };
    result: InstallationRecoveryDetails;
  };
  /**
   * Retry recovery, on the player's request only: in the engine's addon
   * change queue, check the recorded evidence again and, when it shows the
   * files are exactly as the stopped operation left them, put the original
   * folders and record back, then lift the block. Refusals are a result,
   * never an error. Unknown installation: "not_found".
   */
  "installations.retryRecovery": {
    params: { installationId: string };
    result: RecoveryRetryResult;
  };
  /**
   * Verify recovery, on the player's request only, after they put the
   * original files back by hand: in the engine's addon change queue, check
   * that every place the stopped operation touched holds exactly what it
   * held before (and that what wasn't there isn't), then save the original
   * record and only then lift the block. Never changes files or the
   * recorded evidence; refusals are a result, never an error. Unknown
   * installation: "not_found".
   */
  "installations.verifyRecovery": {
    params: { installationId: string };
    result: RecoveryVerifyResult;
  };
  /**
   * The installation's addons. In a recovery-required installation
   * this is read-only: the stored addon records as they are, without
   * scanning folders or reconciling anything, and `unverified` is set (the
   * files may not match them). Unmanaged folders are not listed then.
   */
  "addons.list": {
    params: { installationId: string };
    result: { addons: Addon[]; unverified?: true };
  };
  /**
   * Check the installation, then list it. `everyInstallation`: My Addons'
   * Check for updates (#399, owner 2026-12-07) checks every installation
   * first, this one first, then runs automatic updates, as the Steam page's
   * check does. The answer is still this installation's.
   */
  "addons.refresh": {
    params: { installationId: string; everyInstallation?: boolean };
    /**
     * `updated` and `failed` count this installation's addons; `failures`
     * names each source that failed, and why, in every installation the
     * check covered (#398).
     */
    result: { addons: Addon[]; updated: number; failed: number; failures: SourceCheckFailure[] };
  };
  "addons.search": {
    /** providerId: one source with `ProviderInfo.catalogSearch`; any other answers no results. */
    params: { installationId: string; query: string; providerId?: string };
    result: { results: SearchResult[]; providerErrors: ProviderErrors };
  };
  "addons.resolveUrlImport": {
    /**
     * Install from URL — a GitHub/WowInterface URL, GitHub owner/repository
     * shorthand or Nix-style github:owner/repository reference, or an
     * https link to a .zip/.rar/.7z file (provider "Zip").
     */
    params: { installationId: string; url: string };
    /**
     * Never a thrown RPC error: a failure (no compatible release, rate
     * limited, not found, bad input) is an expected outcome and comes back
     * in `error`. `code` is a ProviderError code (e.g.
     * "no_version_for_client", "github_rate_limited",
     * "source_removed") or the bridge's "invalid_request" / "not_found"
     * (errorCodeFor); the UI maps known codes to a sentence and otherwise
     * shows `message`.
     */
    result: Settled<SearchResult>;
  };
  /**
   * Install from file (Manual Install's From a file): inspect an archive
   * already on this Deck — a .zip, .rar or .7z picked with Steam's file
   * picker — without installing anything. The returned preview carries the
   * `addons.install` pair (provider "File", the archive's canonical path).
   *
   * Never a thrown RPC error, like `addons.resolveUrlImport`: `error.code`
   * is one of "archive_not_supported" (wrong extension or not an archive
   * by its bytes), "archive_no_addons" (nothing installable: no folder
   * with a .toc inside, or a top-level folder without one),
   * "archive_unreadable" (missing, moved, not a regular file), or
   * "archive_extraction_failed" (damaged, password-protected, or a host
   * tool the Deck lacks); the UI maps known codes to a sentence and
   * otherwise shows `message`.
   */
  "addons.inspectArchive": {
    params: { installationId: string; path: string };
    result: Settled<ArchivePreview>;
  };
  "discover.latest": {
    /** providerId: a source with `ProviderInfo.discovers` (the list's Source menu). */
    params: { installationId: string; providerId: string; index: number; pageSize: number };
    result: { results: SearchResult[]; totalCount: number };
  };
  "discover.popular": {
    /**
     * providerId: as for discover.latest. categoryId: an id from
     * addons.getCategories for that source, or omitted for "All Categories".
     */
    params: { installationId: string; providerId: string; index: number; pageSize: number; categoryId?: string };
    result: { results: SearchResult[]; totalCount: number };
  };
  "addons.getDescription": {
    params: { providerId: string; externalId: string };
    result: { description: string | null };
  };
  "addons.getChangelog": {
    params: { installationId: string; providerId: string; externalId: string };
    /**
     * `notesUrl`: with no changelog, where the source's release notes are
     * read instead (a website), which the Changelog's empty state offers.
     * Absent for most sources.
     */
    result: { changelog: string | null; notesUrl?: string };
  };
  "addons.getCategories": {
    params: { installationId: string; providerId: string };
    /** null means the provider doesn't support category retrieval — distinct from a genuinely empty list. */
    result: { categories: ProviderCategory[] | null };
  };
  "addons.install": {
    /** `channel`: install from that release channel and follow it (providers with channels only). */
    params: { providerId: string; externalId: string; channel?: ReleaseChannel; installationId: string };
    result: AddonOperation;
  };
  /**
   * Put the kept previous version back (BEYOND-02); the current one becomes
   * the kept one, so this can be undone. Status "installed". Auto-update
   * leaves the release rolled back from alone.
   */
  "addons.rollback": {
    params: { addonId: string };
    result: AddonOperation;
  };
  /** Pause or resume automatic updates for one addon (WF-02). */
  "addons.setAutoUpdatePaused": {
    params: { addonId: string; paused: boolean };
    result: { addon: Addon };
  };
  /** Disk space the kept previous versions use, over every installation. */
  "rollback.status": {
    params: Record<string, never>;
    result: { bytes: number; count: number };
  };
  /** Delete every kept previous version. */
  "rollback.clear": {
    params: Record<string, never>;
    result: { bytes: number; count: number };
  };
  /**
   * Names for provider ids (the Relationships page, WF-11), and whether each
   * is installed in the installation named. Ids the provider does not
   * return for this game version are left out.
   */
  "addons.lookup": {
    params: { installationId: string; providerId: string; externalIds: string[] };
    result: { addons: Array<{ externalId: string; name: string; thumbnailUrl: string | null; installed: boolean }> };
  };
  /**
   * Follow another release channel and install its latest release now
   * (WF-03), also when that is older (back to Stable). Status "installed";
   * on "failed" the addon keeps its old channel.
   */
  "addons.setChannel": {
    params: { addonId: string; channel: ReleaseChannel };
    result: AddonOperation;
  };
  /**
   * An addon's folders in the installation's AddOns (WF-20, the
   * Details Folders page): a managed addon's recorded folders, main folder
   * first, or an unmanaged addon's one folder; `present` false when it is
   * gone from disk. With the file manager addons.showFolders would use.
   */
  "addons.folders": {
    params: { installationId: string; addonId: string };
    result: { addonsPath: string; folders: Array<{ name: string; path: string; present: boolean }>; fileManager: FileManagerState };
  };
  /**
   * Shows the addon's folders (those on disk) in the file manager that is
   * already running (WF-20). `shown` false when none is: nothing is started.
   * `steamAppId` is the Steam app it runs under, to switch to (see
   * FileManagerState).
   */
  "addons.showFolders": {
    params: { installationId: string; addonId: string };
    result: { shown: boolean; steamAppId: number | null };
  };
  "addons.remove": {
    /**
     * `removeLibraries`: also remove the libraries this removal leaves
     * unneeded (the engine's own reckoning, as `Addon.leavesUnneeded`
     * lists them), each in its own transaction, reported in `followUps`.
     * Off, they stay installed, still libraries. No other library is ever
     * removed.
     */
    params: { addonId: string; removeLibraries: boolean };
    result: { addonId: string; operation: OperationResult };
  };
  "addons.removeUnmanaged": {
    params: { folderName: string; installationId: string };
    result: { operation: OperationResult };
  };
  /**
   * Online sources for an unmanaged folder (WF-23), or a managed addon's
   * copies on other providers (WF-12; its own provider is left out): addons named by the TOC's
   * project ids (X-Curse-Project-ID, X-WoWI-ID, X-Tukui-ProjectID) and
   * addons on the catalog providers found by the TOC title and folder name,
   * whose release installs that folder (a managed addon's main one). TOC-named
   * first, then exact name, then by downloads.
   */
  "addons.findSources": {
    params: { folderName: string; installationId: string } | { addonId: string };
    result: { results: SearchResult[]; providerErrors: ProviderErrors };
  };
  /**
   * Make an unmanaged folder managed (WF-23): installs the chosen source's
   * release over it. The files there before are kept as the previous version
   * (addons.rollback returns to them). Status "installed", or "failed".
   */
  "addons.adopt": {
    params: { installationId: string; folderName: string; providerId: string; externalId: string };
    result: AddonOperation;
  };
  /**
   * Switch a managed addon to another source (WF-12; upstream's "Provider"
   * menu): installs that source's release over the addon, which from then
   * on updates from there. The same addon (id, ignore and pause flags, kept
   * previous version), as a channel switch. Refused when that source is
   * already installed as another addon, or its release lacks the addon's
   * main folder. Status "installed", or "failed" (the addon is unchanged).
   */
  "addons.changeSource": {
    params: { addonId: string; providerId: string; externalId: string };
    result: AddonOperation;
  };
  "addons.setIgnored": {
    params: { addonId: string; ignored: boolean };
    result: { addon: Addon };
  };
  "addons.update": {
    params: { addonId: string };
    result: AddonOperation;
  };
  /** Install the addon's current release again (repair). Status "installed" on success. */
  "addons.reinstall": {
    params: { addonId: string };
    result: AddonOperation;
  };
  "addons.updateAll": {
    /**
     * allInstallations (WF-13): every installation, each first checked for
     * updates (its metadata may be old), failures isolated per installation
     * and per addon. Otherwise the installation named. An addon whose
     * automatic updates were paused after the run started is "skipped".
     */
    params: { installationId: string } | { allInstallations: true };
    result: { operations: OperationResult[] };
  };
  "addons.export": {
    /** WowUp-compatible addon-list export, scoped to one installation. */
    params: { installationId: string };
    result: {
      /** Base64 — paste/save this, exactly WowUp's own export string format. */
      payload: string;
      collectionName: string;
      exportedCount: number;
      ignoredCount: number;
      /** Addons that could not be represented in the export (truthfully reported, never silently dropped). */
      unsupported: { name: string; reason: string }[];
    };
  };
  "addons.previewImport": {
    /** Decode + compare only — never installs anything. */
    params: { importString: string; installationId: string };
    result: {
      summary: ImportSummary | null;
      /** Set only for a whole-import failure (malformed string, empty list, incompatible client) — per-entry issues show up as "unresolved"/"conflict" rows in `summary` instead. */
      error: { code: string; message: string } | null;
    };
  };
  "addons.importAddonList": {
    /** Installs every "new" row from the same import string's preview, through the normal install pipeline. */
    params: { importString: string; installationId: string };
    result: {
      operations: OperationResult[];
      error: { code: string; message: string } | null;
    };
  };
  "providers.list": {
    params: Record<string, never>;
    result: { providers: ProviderInfo[] };
  };
  "providers.setEnabled": {
    params: { providerId: string; enabled: boolean };
    result: { providers: ProviderInfo[] };
  };
  "providers.testApiKey": {
    params: { providerId: string; apiKey?: string };
    result: {
      ok: boolean;
      httpStatus: number | null;
      message: string;
      /** False means this result is inconclusive (network/rate-limit/server issue) — never treat it as proof the key is bad. Omitted/true means a confirmed verdict. */
      confirmed?: boolean;
    };
  };
  "curseforge.authStatus": {
    /** The live bundled-vs-user key selection state, for Options' conditional UI and Diagnostics. */
    params: Record<string, never>;
    result: CurseForgeAuthStatus;
  };
  "curseforge.recheckBundledKey": {
    /**
     * The one supported way to return to a bundled key after it was
     * confirmed invalid and has since become usable again, without
     * waiting for an engine restart. Never auto-retried on a schedule —
     * no retry loop against a known-invalid key.
     */
    params: Record<string, never>;
    result: CurseForgeAuthStatus;
  };
  "settings.get": {
    params: Record<string, never>;
    result: { settings: PluginSettings };
  };
  /**
   * Addon updates per installation, for the Steam game-page section
   * (BEYOND-05). `refresh` first asks the providers for every installation
   * (like updateAll {allInstallations}); without it, the last known state.
   * `failures`: the sources that check couldn't ask, and why (#398); empty
   * without `refresh`.
   */
  "addons.updateSummary": {
    params: { refresh?: boolean; manual?: boolean };
    result: { installations: UpdateSummaryEntry[]; failures: SourceCheckFailure[] };
  };
  /**
   * Fails when the state file can't be written: the engine then keeps the
   * settings it had, so an answer always matches what a restart reads.
   */
  "settings.set": {
    params: { settings: Partial<PluginSettings> };
    result: { settings: PluginSettings };
  };
  "wtf.list": {
    params: { installationId: string };
    result: {
      wtfExists: boolean;
      backupDir: string;
      /** False when a user-chosen backup folder isn't there (e.g. SD card removed) — distinct from "no backups". */
      dirAvailable: boolean;
      backups: WtfBackupInfo[];
      totalBackupBytes: number;
      gameRunning: GameRunning;
      /** The running WTF job, if any, so a reopened UI can re-attach. */
      job: WtfJobSnapshot | null;
    };
  };
  "wtf.create": {
    /** Returns at once; progress arrives as `wtf.progress`, the outcome as `wtf.completed`. */
    params: { installationId: string };
    result: { jobId: string };
  };
  "wtf.restore": {
    /** Returns at once (see wtf.create). Always takes an automatic "pre-restore" safety backup first. */
    params: {
      installationId: string;
      fileName: string;
      /** Required for backups that don't record their game flavor (made by desktop WowUp). */
      acceptUnknownFlavor?: boolean;
      /** Keep this device's Config.wtf (graphics/display settings). Default false: the backup's own is restored. */
      keepCurrentConfig?: boolean;
    };
    result: { jobId: string };
  };
  "wtf.copySources": {
    /** Other versions with something to copy; empty when there is none (or the backup folder is unavailable). */
    params: { installationId: string };
    result: {
      dirAvailable: boolean;
      /**
       * Whether WoW is running. One state for every version: the process scan can't tell installations
       * apart, so WoW running blocks every copy, whichever version it is.
       */
      gameRunning: GameRunning;
      sources: WtfCopySource[];
    };
  };
  "wtf.copy": {
    /**
     * Settings copy: restore another version's backup into this installation (a job, see wtf.restore,
     * with the same safety backup, verification and swap). Plain wtf.restore keeps refusing other versions.
     * With `sourceInstallationId` instead it copies that installation's current settings: one job first backs
     * up its WTF into its own list (kept, as the record of what was copied), then restores it.
     * Refused with game_running while WoW runs at all, the source's WoW included.
     */
    params: {
      installationId: string;
      /** Flavor key of the version the settings belong to (WtfCopySource.flavor). */
      sourceFlavor: string;
      /**
       * Keep this device's Config.wtf (graphics/display settings). Default true when sourceFlavor is another
       * version (its Config.wtf describes another client); false when it is this installation's own, as for wtf.restore.
       */
      keepCurrentConfig?: boolean;
    } & (
      | {
          /** A backup of that version. */
          fileName: string;
          /** Required to copy a backup that doesn't record its game version (desktop WowUp), as for wtf.restore. */
          acceptUnknownFlavor?: boolean;
        }
      | {
          /** Copy the current settings of this installation of that version (WtfCopySource.installationId). */
          sourceInstallationId: string;
        }
    );
    result: { jobId: string };
  };
  "wtf.delete": {
    params: { installationId: string; fileName: string };
    result: { fileName: string };
  };
  "wtf.import": {
    /**
     * Add a backup zip from anywhere (copied into a backup folder after validation). A zip that records
     * another flavor goes into that flavor's folder, never this one's: it is then a Settings copy source.
     * Zips that record no flavor (desktop WowUp) go into this flavor's folder.
     */
    params: { installationId: string; path: string };
    result: {
      fileName: string;
      alreadyPresent: boolean;
      /** The other version the zip was filed under; null when it went into this installation's list. */
      otherVersion: { flavor: string; displayName: string } | null;
    };
  };
  "wtf.cancel": {
    /** Create can be cancelled any time; a restore only until it starts swapping folders (`too_late_to_cancel`). */
    params: { jobId: string };
    result: { cancelled: boolean };
  };
  "notifications.checkUpdateToast": {
    /**
     * Called once when the plugin loads and once each time the Deck
     * wakes from sleep (src/index.tsx). Internally
     * rate-limited to at most once per real day and gated by
     * `updateToastEnabled` — most calls return `toast: null`
     * immediately without doing any provider/network work at all. When
     * it does run, it refreshes every known installation (not just the
     * selected one) via the normal update-check pipeline. `toast` comes
     * worded (UpdateToastText): the frontend shows it as is.
     */
    params: Record<string, never>;
    result: { toast: { title: string; body: string } | null };
  };
}

export type MethodName = keyof MethodMap & string;

/**
 * Wire mirror of CurseForgeAuthService's own snapshot — the single
 * source of truth both Options' conditional key-entry UI and
 * Diagnostics read, rather than each reimplementing the bundled-vs-user
 * priority logic. Never carries a key value.
 */
export interface CurseForgeAuthStatus {
  activeSource: "bundled" | "user" | "none";
  bundledPresent: boolean;
  bundledStatus: "unvalidated" | "valid" | "invalid" | "unknown";
  userConfigured: boolean;
  userStatus: "unvalidated" | "valid" | "invalid" | "unknown";
}

export interface PluginSettings {
  selectedInstallationId: string | null;
  /**
   * Explicit launch target by Steam app ID: a Retail or Forever installation
   * id, CLASSIC_LAUNCH_TARGET or BATTLE_NET_LAUNCH_TARGET. A Mists, Classic
   * Era or Anniversary installation id saved by an earlier picker reads as
   * Classic. Engine-written.
   */
  steamLaunchTargets: Record<string, string>;
  enabledProviders: string[] | null;
  customWowPaths: string[];
  /** User-supplied CurseForge API key (never logged, never echoed in full). */
  curseApiKey: string | null;
  /** Optional GitHub personal access token — raises the unauthenticated rate limit; never logged, never echoed in full, never attached to downloads. */
  githubAccessToken: string | null;
  /**
   * When the player accepted ForeverWowCraft's consent dialog (epoch ms), or
   * null before. No version: the dialog lists categories and links the
   * service's own privacy page. Engine-written (foreverwowcraft.acceptConsent).
   */
  foreverWowCraftConsentAt: number | null;
  /**
   * Whether the SteamOS update-available toast
   * (checked on plugin load and on waking from sleep, at most once a
   * day — see notifications.checkUpdateToast / UpdateToastGate) is
   * allowed to fire at all. Independent of the WowUp companion-data
   * bridge, which has no setting and always runs when the companion
   * addon is detected. Default true (see updateToastEnabled in
   * wow/storage/settings.ts for the rationale).
   */
  updateToastEnabled: boolean;
  /**
   * Epoch ms of the last time the toast gate actually ran its
   * all-installations check (regardless of whether it found anything
   * to show) — not a user-facing preference, but persisted alongside
   * settings like `selectedInstallationId` already is. `null` before
   * the first check ever runs.
   */
  lastUpdateCheckAt: number | null;
  /**
   * The last completed look for a newer WoWDeck release (system.updateCheck):
   * what it answered and when it ran. Persisted like `lastUpdateCheckAt`, for
   * the at-most-daily cap — inside the interval this answers without a
   * network call. Null before the first successful check.
   */
  lastPluginUpdate: PluginUpdateSnapshot | null;
  /**
   * The WoWDeck release version the update toast was already shown for
   * (system.updateCheck's toastPending): exactly one toast per release
   * version, surviving restarts. Engine-written only — the engine marks
   * the version the moment it reports the toast pending; never a user
   * preference. Null before any toast fired.
   */
  pluginUpdateToastShownFor: string | null;
  /**
   * The failure backoff for system.updateCheck: how many consecutive
   * checks failed and when the last one ran. After a failure the next
   * network attempt waits 1h, 2h, then 4h (capped); any success clears
   * this and restores the daily cadence. Engine-written only, never a
   * user preference. Null while the last check succeeded (or none failed
   * yet).
   */
  pluginUpdateBackoff: PluginUpdateBackoff | null;
  /**
   * Which WoWDeck builds the update check offers, set through
   * system.setUpdateChannel (never settings.set, so a switch always runs its
   * check). Missing or unknown in the stored file means Stable.
   */
  pluginUpdateChannel: UpdateChannel;
  /**
   * The PR whose PR channel the owner is on (GLOSSARY: PR channel): set
   * when a PR build first runs, cleared when the owner picks Stable or
   * Beta or a build that is no PR build runs. Engine-written only; it
   * counts only while the running build is that PR's build.
   */
  pluginUpdatePrChannel: number | null;
  /**
   * Move to Stable after release (GLOSSARY: Update channel; default off):
   * when a stable release our updater staged first runs while Beta is
   * selected, select Stable instead of keeping Beta. Set through
   * settings.set from the channel modal, shown there only while Beta is
   * selected. Off leaves Beta selected, as before the toggle existed.
   */
  pluginMoveToStableAfterRelease: boolean;
  /** Last engine-start version; engine-written only. Null before the first start. */
  pluginUpdateLastRunVersion: string | null;
  /** Last successfully verified updater package; engine-written only. */
  pluginUpdateStagedVersion: string | null;
  /** User-chosen folder for WTF backups (e.g. on an SD card); null = the plugin's own data folder. */
  wtfBackupDir: string | null;
  /** The folder the last Ledger export went to (tradeskillmaster.ledgerExport); engine-written only. Null before the first export. */
  tsmLedgerExportFolder: string | null;
  /** How many automatic pre-restore safety backups to keep per game version (1-10). */
  wtfKeepSnapshots: number;
  /**
   * Show in Steam (default on): the master switch for everything WoWDeck
   * adds to Steam's pages and for `launch.*`. Off keeps the linked games.
   * Replaces `steamAutoLink` (false there starts this off). Does not enable
   * automatic updates.
   */
  steamEnabled: boolean;
  /**
   * The games the player added (GLOSSARY: Linked game). Engine-written
   * through linkedGames.add and linkedGames.remove, never settings.set.
   * Replaces the hand-made `steamGame` link.
   */
  steamAddedGames: SteamGameLink[];
  /**
   * The found games the player removed: automatic scans leave them
   * unlinked. Engine-written through linkedGames.remove, linkedGames.add
   * (takes one off) and linkedGames.find (clears it), never settings.set.
   * Every scan forgets added and removed games whose app id no longer
   * appears in any Steam user's shortcuts.
   */
  steamRemovedGames: SteamGameLink[];
  /** Check for addon updates in the background when the linked game's page or tile appears (at most every 15 min). */
  steamAutoCheck: boolean;
  /** Badge on the linked game's tile on Steam's home screen; off = a kill switch if a Steam update breaks it. */
  steamBadge: boolean;
  /**
   * WoWDeck's launch target choice on Steam's Play button on the linked game
   * page (#284, ADR 0016); the off switch is #286. Off: Steam's own Play button and "Play from…"
   * menu, and the addons section drops its launch lines. A kill switch if a
   * Steam update breaks the patch. `steamLaunchTargets` is kept while off.
   */
  steamLaunchMenu: boolean;
  /**
   * The player has opened Play's "Play from…" menu at least once (#484).
   * Until then its chevron pulses on the linked game page, so the choice
   * of Battle.net, Retail, Classic and Forever gets noticed. Set by the UI
   * on the first press, never cleared.
   */
  playFromMenuOpened: boolean;
  /** My Addons hides libraries (addons installed only as another's dependency, WF-22). */
  hideLibraries: boolean;
  /** My Addons hides unmanaged addons (installed manually, never updated). */
  hideUnmanaged: boolean;
  /** Keep each addon's previous version after an update, for rollback (BEYOND-02). */
  keepPreviousVersions: boolean;
  /**
   * Update addons automatically when a check finds updates (WF-02; default
   * off): after the daily check (plugin load, wake) and the Steam page/tile
   * background check. Never while WoW is running.
   */
  autoUpdate: boolean;
  /** The last automatic update run, for Options; null before the first. */
  lastAutoUpdate: AutoUpdateResult | null;
  /**
   * How long an updated addon counts as newly updated (PC-07), in hours.
   * Not user-facing: no Options row, only the engine settings file;
   * settings.set ignores it.
   */
  newlyUpdatedHours: number;
}

export interface TradeSkillMasterDiagnostics {
  enabled: boolean;
  signedIn: boolean;
  tier: "free" | "gold" | "platinum" | null;
  connected: boolean;
  lastPush: number | null;
  followedCount: number;
}

export interface Diagnostics {
  tradeSkillMaster?: TradeSkillMasterDiagnostics;
  foreverWowCraft?: ForeverWowCraftDiagnostics;
  backendVersion: string;
  protocolVersion: number;
  platform: string;
  /** decky-loader's own version, when the host environment exposes it. */
  deckyVersion: string | null;
  /** This plugin's version, from package.json, as reported by decky-loader's environment. */
  pluginVersion: string | null;
  installations: {
    id: string;
    clientLabel: string;
    path: string;
    /** Whether the real WowUp companion addon was found for this installation (not a secret, safe alongside clientLabel). */
    companionAddonDetected: boolean;
  }[];
  providers: ProviderInfo[];
  recentErrors: { time: string; method: string; message: string }[];
  /**
   * The actual active CurseForge key source/status — never the key
   * value, never a prefix/suffix/hash of it. Mirrors CurseForgeAuthStatus
   * so Diagnostics and Options' UI agree.
   */
  curseForgeAuth: CurseForgeAuthStatus;
  /**
   * Whether a GitHub personal access token is configured — GitHub has
   * no validity concept of its own (the token
   * is optional and, when present, always in effect), so "configured"
   * and "active" are the same thing here, unlike CurseForge's
   * bundled/user distinction. Never the token value itself.
   */
  githubTokenConfigured: boolean;
}

/**
 * Everything Options › About shows, in one answer (about.get). The
 * frontend decides which About rows appear from it (src/about.ts).
 */
export interface AboutInfo {
  /**
   * THIRD_PARTY_NOTICES.md from the installed plugin, as Markdown the
   * project wrote (rendered with the frontend's Markdown renderer). Null
   * when the file can't be read (a development run without a plugin dir,
   * a damaged install); the Third-party notices row still shows.
   */
  notices: string | null;
  /**
   * The Funding links (GLOSSARY), in FUNDING.yml's order. From
   * .github/FUNDING.yml on `next` (ADR-0005), the last copy fetched or else
   * the snapshot in the zip. Every url is `https://` or, for a Bitcoin
   * link, `bitcoin:<address>`; every name is plain text the engine picked,
   * and the engine caps the count. Empty hides the Support WoWDeck row.
   */
  funding: FundingLink[];
  /**
   * The Supporters (GLOSSARY) to credit, in display order (alphabetical),
   * as plain text: never Markdown or HTML. From SUPPORTERS.md on `next`
   * (ADR-0005), the last copy fetched or else the snapshot in the zip. The
   * engine caps the count and each name's length. Empty hides the row.
   */
  supporters: string[];
}

/** One way to fund WoWDeck (GLOSSARY: Funding link), shown as a QR code. */
export interface FundingLink {
  /**
   * `web`: a page A opens in Steam's browser. `bitcoin`: an address for a
   * wallet app to scan, with nothing to open.
   */
  kind: "web" | "bitcoin";
  /** The platform's display name ("Ko-fi", "PayPal", "Bitcoin"), else the link's bare hostname. */
  name: string;
  /**
   * `web`: an `https://` URL. `bitcoin`: `bitcoin:<address>` with no
   * parameters, the address's checksum verified.
   */
  url: string;
}

// ---------------------------------------------------------------------------
// Events emitted by the engine
// ---------------------------------------------------------------------------

/**
 * The WoWDeck update channels the owner can pick (GLOSSARY: Update
 * channel). The PR channel is not one of them: a PR build joins it by
 * running, never by a pick (ServedChannel).
 */
export const UPDATE_CHANNELS = ["stable", "beta"] as const;
export type UpdateChannel = (typeof UPDATE_CHANNELS)[number];

/**
 * One PR build (GLOSSARY: PR build) as the PR builds modal lists it: a
 * build of an open pull request a maintainer labeled `pr-build`, published
 * by CI beside the list the engine reads (ADR 0010). Every field comes
 * from that list, which is untrusted data: `title` is the PR title as its
 * author wrote it and is shown as plain text only.
 */
export interface PrBuild {
  /** The pull request number. */
  number: number;
  /** The PR title, as written; never rendered as markup. */
  title: string;
  /** The PR author's GitHub login. */
  author: string;
  /** X.Y.Z-pr.N or X.Y.Z-pr.N.K (the Kth build of the PR). */
  version: string;
  /** The 40-hex commit the build was made from. */
  headSha: string;
  /** When CI built it, ISO 8601 UTC. */
  builtAt: string;
  /** The zip's size in bytes. */
  zipSize: number;
}

/**
 * The update channel an answer served (system.updateCheck's `channel`):
 * Stable or Beta, or the PR channel of the running PR build (GLOSSARY: PR
 * channel) with its PR's number and title. `title` is the PR builds list's
 * untrusted text, shown as plain text only; null until the list has named
 * the PR.
 */
export type ServedChannel =
  | { kind: UpdateChannel }
  | { kind: "pr"; number: number; title: string | null };

/**
 * Where the PR channel's PR stood when its answer was stored
 * (PluginUpdateSnapshot.pr): still on the PR builds list, merged, closed
 * without merging, or open but unlisted (its label was removed).
 */
export type PrChannelState = "listed" | "merged" | "closed" | "unlisted";

/** The PR channel's part of a stored answer (PluginUpdateSnapshot.pr). */
export interface PrChannelSnapshot {
  /** The pull request's number. */
  number: number;
  /** The PR's title from the list; null when the list never named it. */
  title: string | null;
  state: PrChannelState;
}

/** The kinds a PR channel offer can take (PluginUpdateOffer.kind). */
export const PR_CHANNEL_OFFER_KINDS = ["prUpdate", "prMergedBeta", "prMergedBuilding", "prClosed", "prUnlisted"] as const;

/**
 * A WoWDeck release offered by system.updateCheck, with its text decided
 * engine-side. "update" offers a newer build; "switchToStable" offers the
 * latest stable, older than the running beta, to an owner who left Beta;
 * "leaveTest" offers the channel's newest build, older or not, to an owner
 * running a test build (X.Y.Z-test.N, or a PR build off its PR channel),
 * the way out of a test build. The PR
 * channel's kinds (PR_CHANNEL_OFFER_KINDS): "prUpdate" offers a newer
 * listed build of the running PR build's own PR. "prMergedBeta" offers
 * the beta containing its merge as an update, even below the running
 * version; "prMergedBuilding" is informational and never installable.
 * `prClosed` and `prUnlisted` offer the stored channel's newest build,
 * older or not, keeping the PR channel.
 */
export interface PluginUpdateOffer {
  kind: "update" | "switchToStable" | "leaveTest" | (typeof PR_CHANNEL_OFFER_KINDS)[number];
  /** X.Y.Z, X.Y.Z-beta.N or (on the PR channel) X.Y.Z-pr.N.K, without a leading v. */
  version: string;
  /** The toast's and the update panel's line: "WoWDeck X available" or "Switch to stable X". */
  headline: string;
  /** The panel's button: "Update" or "Switch to stable X". */
  buttonLabel: string;
  /** The toast's second line, saying where to go: "Update in Options" or "Install it in Options". */
  toastBody: string;
  /** The Options → Updates row's label: "WoWDeck update available" or "Switch to stable X". */
  rowLabel: string;
  /**
   * The release notes as plain text (ADR-0004: trusted CHANGELOG text, so
   * the engine strips the Markdown); still shown as a text node, never
   * HTML. Null when the release has none.
   */
  releaseNotes: string | null;
  /** The release page; the releases page when GitHub named none. */
  releaseUrl: string;
  /**
   * The release has its WoWDeck.zip, so Update can install it. Without it
   * the Updates row still names the release, but there is no panel, dot or
   * toast (the engine re-asks hourly until the zip is attached).
   */
  installable: boolean;
}

/** The last completed WoWDeck release check, as persisted (see PluginSettings.lastPluginUpdate). */
export interface PluginUpdateSnapshot {
  /** Epoch ms of the check that produced this answer. */
  checkedAt: number;
  /** The update channel that answered; absent in answers stored before channels, which were Stable's. */
  channel?: UpdateChannel;
  /** The offered build's version (X.Y.Z or X.Y.Z-beta.N), without a leading v. */
  latestVersion: string;
  /** Running PR version whose merge was confirmed in this Beta answer. */
  mergedFromPr?: string;
  /** The release page to point the user at. */
  releaseUrl: string | null;
  /** The release's WoWDeck.zip asset, when the release published one. */
  downloadUrl: string | null;
  /** The release notes (the GitHub release body, Markdown); absent when it has none. */
  releaseNotes?: string;
  /**
   * Set exactly when the PR channel answered (GLOSSARY: PR channel): its
   * PR and where it stood. A listed PR's latestVersion is its listed
   * build; otherwise the fields above are the stored channel's newest
   * build. Such an answer serves only that PR's channel.
   */
  pr?: PrChannelSnapshot;
}

/**
 * The WoWDeck release check's failure backoff, as persisted (see
 * PluginSettings.pluginUpdateBackoff): after consecutive failures, the
 * spacing the next network attempt waits out.
 */
export interface PluginUpdateBackoff {
  /** Epoch ms of the most recent failed attempt. */
  failedAt: number;
  /** How many consecutive attempts have failed (1 = the first backoff step). */
  failures: number;
}

/** One automatic update run (WF-02). */
export interface AutoUpdateResult {
  /** Epoch ms. */
  at: number;
  /** Names of addons updated. */
  updated: string[];
  /** Names of addons whose update failed. */
  failed: string[];
  /** Why nothing was updated although updates were waiting ("WoW was running"); null when it ran. */
  skipped: string | null;
}

/**
 * How far an Update all run has got (addons.updateAllProgress, #253). Each
 * candidate is an equal share; its turn ends whatever the outcome.
 */
export type UpdateAllProgress = {
  /** Candidates whose turn has ended: updated, current, failed, thrown or skipped. Only goes up. */
  done: number;
  /** Candidates, fixed when the run starts: one count across every installation for allInstallations. */
  total: number;
  /** Turns so far that ended in a failure (failed or thrown); current and skipped ones aren't failures. */
  failed: number;
  /** The candidate now being worked on; null once the last one is done. */
  addonName: string | null;
};

/** Updates waiting in one installation (addons.updateSummary). */
export interface UpdateSummaryEntry {
  installationId: string;
  displayName: string;
  updates: number;
}

/**
 * Why a source's update check failed (#398): no answer in time, HTTP 429,
 * a 5xx answer, no connection (DNS, refused), or anything else.
 */
export type SourceCheckFailureReason = "timeout" | "rate_limited" | "server" | "offline" | "error";

/** A source an update check couldn't ask in one installation: how many addons it left unchecked, and why. */
export interface SourceCheckFailure {
  installationId: string;
  providerId: string;
  addons: number;
  reason: SourceCheckFailureReason;
}

export interface EventMap {
  /**
   * Cards with WoWDeck's marker this machine hasn't adopted are in, after a
   * drive was mounted or unmounted (install.adoptable's answer). Not sent
   * when there are none, nor on DroidDeck.
   */
  "install.adoptable": { cards: AdoptableCard[] };
  /** The adopted cards getting ready changed: a setup started or ended (install.cardsGettingReady's answer). */
  "install.cardsGettingReady": { cards: CardGettingReady[] };
  /**
   * A card shortcut points at its card's old mount path, after a drive was
   * mounted (install.cardsMoved's answer). Not sent when there are none.
   */
  "install.cardsMoved": { cards: MovedCard[] };
  /** WoWDeck's client download changed (InstallDownload): its phase, progress or error. */
  "install.download": InstallDownload;
  /** WoWDeck's install run changed (InstallRunState): its step, or how it ended. */
  "install.run": InstallRunState;
  "launch.completed": LaunchCompletion;
  /** Preferred artwork became available for this target. No image payload. */
  "launch.iconChanged": { appId: number; targetId: string };
  /** The linked games or Show in Steam changed: after a scan, an add, a remove or a switch change. */
  "linkedGames.changed": LinkedGames;
  /** An automatic update ran and updated or failed something (WF-02). */
  "addons.autoUpdated": { result: AutoUpdateResult };
  /**
   * An update check pass (AddonUpdates) started or ended, whoever asked for
   * it: My Addons' refresh, the Steam page's check, the daily check,
   * installation discovery or a card coming back (#399). `installationIds`
   * are the installations this pass checks. Once it ends, addons.list and
   * addons.updateSummary answer with what it found.
   */
  "addons.checking": { running: boolean; installationIds: string[] };
  /**
   * Where a running check pass is (#398), for the progress line: sent when
   * it starts an installation, and when each source's call starts
   * (`providerId`) and ends (null). One per call, never per addon.
   * `elapsedMs` is the pass's running time when sent, so a surface that
   * joins a pass late shows the right time.
   */
  "addons.checkProgress": { installationId: string; displayName: string; providerId: string | null; elapsedMs: number };
  /**
   * TradeSkillMaster state moved. `account` is the account's follows and
   * allowance when they changed, so viewers take it without reading the
   * TradeSkillMaster API again; it is absent when only auction data moved.
   */
  "tradeskillmaster.changed": { account?: TradeSkillMasterAccount };
  /**
   * ForeverWowCraft's state moved (consent accepted, the old-name scanner
   * replaced, a look for routes done): read foreverwowcraft.state again.
   */
  "foreverwowcraft.changed": Record<string, never>;
  /** Saved Ledger records or the WoW running state changed for the active installation. */
  "tradeskillmaster.ledgerChanged": { installationId: string };
  /**
   * These addons changed, or their source was turned on or off or got or
   * lost its key, in any installation. No ids: the engine can't say which.
   */
  "addons.changed": { addonIds: string[] };
  /**
   * An installation's availability flipped: a drive was mounted or
   * unmounted under the removable media folder (/run/media), or a read
   * found a folder come or go. Also sent once Install WoW's download
   * registered its installation (InstallDownload "registering"). The whole
   * list, as installations.list answers it. Not sent when nothing flipped.
   */
  "installations.changed": { installations: Installation[] };
  /**
   * Update all (addons.updateAll) progress, in order: one when the total is
   * known (done 0, the first candidate), then one as each candidate's turn
   * ends, the last with done equal to total. None when nothing qualifies.
   */
  "addons.updateAllProgress": UpdateAllProgress;
  "wtf.progress": { job: WtfJobSnapshot };
  /**
   * Bytes of the WoWDeck download in flight (system.updateStage,
   * system.installPrBuild), in order: one at the start (received 0), at
   * most one per percent while it runs, and one when the last byte lands.
   * `total` is null when the size isn't known.
   */
  "system.downloadProgress": { version: string; received: number; total: number | null };
  "wtf.completed": {
    jobId: string;
    kind: WtfJobKind;
    installationId: string;
    /** create: the new backup; restore/copy: the backup that was restored (for current settings, the source's new backup). */
    fileName: string | null;
    /** restore/copy: the automatic safety backup of the settings that were replaced. */
    snapshotFileName: string | null;
    /** copy only: the display name of the version the settings came from. */
    sourceName: string | null;
    error: { code: string; message: string } | null;
  };
}

export type EventName = keyof EventMap & string;

/** An engine event as main.py relays it to the frontend. */
export type EngineEvent = { [K in EventName]: { event: K; params: EventMap[K] } }[EventName];

/**
 * Methods main.py answers itself instead of forwarding to the engine. Decky
 * passes their arguments positionally, so each names them in `args`.
 * tools/test_main_bridge.py fails when main.py's Plugin and this map differ.
 */
export interface BridgeMethodMap {
  /** Health probe. Never fails: a dead or missing engine answers `ok: false`. */
  get_status: {
    args: [];
    result:
      | ({ ok: true } & MethodMap["system.getStatus"]["result"])
      | { ok: false; code: string; message: string };
  };
  /** Reads a small text file the user picked (Import Addon List's "Load from file"). */
  read_text_file: {
    args: [path: string];
    result: { ok: boolean; content: string | null; message: string };
  };
  /**
   * Writes `content` as a new file in `directory` (Export Addon List's "Save
   * to file"). Never overwrites: a taken name gets " (n)" before the extension.
   */
  save_text_file: {
    args: [directory: string, filename: string, content: string];
    result: { ok: boolean; path: string | null; message: string };
  };
  /**
   * The Recovery screen's check (GLOSSARY: Recovery screen), without the
   * engine: GitHub's latest release and its release list, as published.
   * The frontend chooses each channel's build (api/version.ts). Never fails:
   * a list that could not be read is null.
   */
  recover_releases: {
    args: [];
    result: {
      /** The installed WoWDeck version (Decky's), null when Decky doesn't say. */
      current: string | null;
      /** releases/latest: one release, or none. */
      latest: RecoveryRelease[] | null;
      /** The release list, newest first, drafts included. */
      releases: RecoveryRelease[] | null;
      /**
       * When GitHub's rate limit lets the next check through (epoch ms), when
       * a list failed for that reason; null otherwise.
       */
      retryAt: number | null;
    };
  };
  /**
   * Download and verify a build recover_releases listed (GLOSSARY: Recovery
   * updater) and stage it for Decky's installer. Writes no engine settings.
   * Never fails: a refused or failed stage answers `ok: false`.
   */
  recover_stage: {
    args: [url: string, version: string, digest: string];
    result:
      | { ok: true; artifact: string; version: string; sha256: string }
      | { ok: false; message: string };
  };
}

/** A GitHub release as recover_releases reports it. */
export interface RecoveryRelease {
  /** The tag as published, e.g. "v1.5.2". */
  tag: string;
  draft: boolean;
  /** The WoWDeck.zip asset with GitHub's "sha256:…" digest; null when none is attached. */
  zip: { url: string; digest: string | null } | null;
}

export type BridgeMethodName = keyof BridgeMethodMap & string;

/** Events main.py emits through `decky.emit`, by name. */
export interface BridgeEventMap {
  backend_event: EngineEvent;
  /**
   * The engine process ended by itself: whatever it had running (an update
   * check, a job) sends no more events. Once per exit, without a payload,
   * and not when main.py stops the engine (unload, uninstall). The next
   * request starts a new engine.
   */
  engine_exited: undefined;
}

export type BridgeEventName = keyof BridgeEventMap & string;
