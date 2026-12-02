/**
 * Wire types come from backend/src/api/contracts.ts (the single source of
 * truth). Type-only imports: nothing from the engine ends up in the bundle.
 */

import type {
  BridgeEventMap,
  BridgeMethodMap,
  EventMap,
  MethodMap,
  SearchResult,
} from "../backend/src/api/contracts";

export type {
  AboutInfo,
  Addon,
  ArchivePreview,
  AutoUpdateResult,
  UpdateAllProgress,
  CurseForgeAuthStatus,
  Diagnostics,
  FoundInstallation,
  FundingLink,
  GameRunning,
  GameType,
  ImportComparison,
  ImportState,
  ImportSummary,
  Installation,
  InstallationAvailability,
  InstallationPreferences,
  InstallationRecoveryDetails,
  RecoveryRetryResult,
  RecoveryVerifyResult,
  InstallationRecoveryStatus,
  StateFileRecoveryStatus,
  RecoveryOperationDetails,
  InstallationSource,
  OperationResult,
  PluginSettings,
  PrBuild,
  ServedChannel,
  ProviderCategory,
  ProviderErrors,
  ProviderInfo,
  ReleaseChannel,
  SearchResult,
  SearchResultScreenshot,
  UpdateChannel,
  WtfBackupInfo,
  WtfCopySource,
  WtfBackupKind,
  WtfJobKind,
  WtfJobSnapshot,
  WtfPhase,
} from "../backend/src/api/contracts";

export type WtfListResult = MethodMap["wtf.list"]["result"];
export type WtfCopySourcesResult = MethodMap["wtf.copySources"]["result"];
export type WtfImportResult = MethodMap["wtf.import"]["result"];

/** An addon's folders and the running file manager (addons.folders, WF-20). */
export type AddonFolders = MethodMap["addons.folders"]["result"];

/** Payload of the `wtf.completed` event. */
export type WtfCompleted = EventMap["wtf.completed"];

/** An engine event as main.py relays it (`backend_event`). */
export type BackendEvent = BridgeEventMap["backend_event"];

/**
 * What the Details modal shows: a search result, or one built from an
 * installed addon (My Addons), which has none of the search-only fields.
 */
export type DetailsResult = Omit<
  SearchResult,
  "channelReleases" | "requiredDependencies" | "relationships" | "favoriteCount"
>;

/** `get_status` from main.py: the bridge's own health probe, not an engine method. */
export type StatusInfo = BridgeMethodMap["get_status"]["result"];
