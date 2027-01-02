/** Domain error types for the addon engine. */

import { PROVIDER_ID, providerDisplayName } from "../api/providers";
import type { WowClientType } from "./types";
import { getClientTypeLabel } from "./utils/gametype";

/**
 * What a user reads when something is not found (copy rule C06: no ids, no
 * internal names). `what` and `id` stay on the error for logs and tests.
 */
const NOT_FOUND_TEXT: Record<string, string> = {
  addon: "That addon isn't in your list any more. Refresh and try again",
  installation: "That WoW installation isn't available. Check Options",
  "addon on provider": "This addon is no longer available from its source",
  "addon for url": "No addon was found at that address",
  provider: "That addon source isn't available",
  "provider for addon": "This addon's source isn't available",
  "addon folders for": "This addon's folders weren't found",
  "Ledger account": "That WoW account's TradeSkillMaster records are gone. Refresh and try again",
};

export class NotFoundError extends Error {
  constructor(
    public what: string,
    public id: string,
  ) {
    super(NOT_FOUND_TEXT[what] ?? "That wasn't found");
    this.name = "NotFoundError";
  }
}

/**
 * A system error as a user sentence (C06): the two cases a person can act on
 * keep their meaning, everything else gets `fallback`. Logs the raw error.
 */
export function plainSystemError(err: unknown, fallback: string, context: string): string {
  const raw = String(err);
  console.error(`[${context}] ${raw}`);
  if (/ENOSPC|no space left/i.test(raw)) {
    return "Not enough free space";
  }
  if (/EACCES|EPERM|read-only file system/i.test(raw)) {
    return "No permission to change the AddOns folder";
  }
  return fallback;
}

export { providerDisplayName };

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ValidationError";
  }
}

export class FileSystemError extends Error {
  constructor(message: string, public path?: string) {
    super(message);
    this.name = "FileSystemError";
  }
}

export class ProviderError extends Error {
  constructor(
    public provider: string,
    message: string,
    public code = "provider_error",
  ) {
    // No "[Curse]" prefix: this text reaches users (C05, C06); `provider`
    // stays on the error for logs.
    super(message);
    this.name = "ProviderError";
  }
}

/**
 * A source's answer without what was asked for. Read as an empty one it
 * would say the addon is gone. The player gets one plain sentence (C06);
 * `missing` is for the log.
 */
export function unreadableAnswer(provider: string, missing: string): ProviderError {
  const source = providerDisplayName(provider);
  console.error(`[providers] ${source}'s answer has no ${missing}`);
  return new ProviderError(provider, `${source} sent an answer WoWDeck can't read. Try again later`);
}

/**
 * The source, or the connection to it, never answered (#543): nothing is
 * known about the addon. Wire code `source_timeout`.
 */
export class SourceSilentError extends ProviderError {
  constructor(provider: string) {
    super(provider, `${providerDisplayName(provider)} didn't answer. Check your connection, or try again later`, "source_timeout");
    this.name = "SourceSilentError";
  }
}

/**
 * The source has the addon, but no release of it for this WoW version. An
 * addon the source doesn't have is a NotFoundError. Wire code
 * `no_version_for_client`.
 */
export class NoVersionError extends ProviderError {
  constructor(provider: string, clientType: WowClientType) {
    super(provider, `This addon has no version for ${getClientTypeLabel(clientType)}`, "no_version_for_client");
    this.name = "NoVersionError";
  }
}

/**
 * A download whose SHA-256 isn't the one its source published (a GitHub
 * release asset's digest): refused before anything is staged, so the
 * installed copy stays as it was. Wire code `digest_mismatch`.
 */
export class DigestMismatchError extends ProviderError {
  constructor(provider: string) {
    const source = providerDisplayName(provider);
    super(provider, `The download didn't match the file ${source} published, so nothing was changed. Try again later`, "digest_mismatch");
    this.name = "DigestMismatchError";
  }
}

export class InstallError extends Error {
  constructor(message: string, public addonId?: string) {
    super(message);
    this.name = "InstallError";
  }
}

/**
 * The stable wire codes for a local archive that can't be previewed or
 * installed (Manual Install's From a file; see `addons.inspectArchive`).
 */
export type ArchiveErrorCode =
  | "archive_not_supported"
  | "archive_no_addons"
  | "archive_unreadable"
  | "archive_extraction_failed";

/**
 * A local archive file the engine refused (project-owned, like the flow
 * it serves): a ProviderError of the File source whose code is the
 * stable envelope code, so `errorCodeFor` needs no case of its own.
 */
export class ArchiveError extends ProviderError {
  constructor(message: string, code: ArchiveErrorCode) {
    super(PROVIDER_ID.File, message, code);
    this.name = "ArchiveError";
  }
}

/**
 * Refused because the installation is recovery required (ADR 0006): an
 * addon transaction's undo stopped, and its recovery copies must stay as
 * they are until recovery. Wire code `recovery_required`.
 */
export class RecoveryRequiredError extends Error {
  constructor(
    readonly installationId: string,
    displayName: string,
  ) {
    super(`${displayName} needs recovery first. Its addons can't change until then`);
    this.name = "RecoveryRequiredError";
  }
}

/**
 * The refusal per kind of unavailable, naming the card (a folder under
 * /run/media) or the folder. A toast's body: one sentence, no final period
 * (docs/ui/feedback.md C03).
 */
const UNAVAILABLE_WORDING = {
  notInserted: ({ displayName }: { displayName: string }) => `Insert the card that holds ${displayName} first`,
  unavailable: ({ displayName, location }: { displayName: string; location: string }) =>
    `Can't reach the folder of ${displayName} at ${location}`,
};

/**
 * Refused because the installation is unavailable (GLOSSARY: Unavailable
 * installation): its folder can't be reached right now, such as on an SD
 * card that's out, so its addon work waits until the folder is back. Takes
 * precedence over recovery required (ADR 0006). Wire code
 * `installation_unavailable`; the message is the player's text.
 */
export class InstallationUnavailableError extends Error {
  readonly installationId: string;

  constructor(
    installation: { id: string; displayName: string; location: string },
    availability: keyof typeof UNAVAILABLE_WORDING,
  ) {
    super(UNAVAILABLE_WORDING[availability](installation));
    this.installationId = installation.id;
    this.name = "InstallationUnavailableError";
  }
}

/**
 * Refused because DroidDeck starts this machine's Battle.net games, so
 * WoWDeck has no launch target to save (PlayOwner "droiddeck"). Wire code
 * `play_left_to_droiddeck`. The player's wording lives in the frontend.
 */
export class PlayLeftToDroidDeckError extends Error {
  constructor() {
    super("launch targets are off: DroidDeck owns Play on this machine");
    this.name = "PlayLeftToDroidDeckError";
  }
}
