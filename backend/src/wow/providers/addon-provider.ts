/**
 * Extracted and adapted from WowUp (GPL-3.0).
 * Upstream: wowup/wowup-lib/src/addon-provider.ts
 * Commit: 4fdae600d94ad7dd187a6bc93b517e657100b01a
 * Modified: yes — trimmed to the capability surface this plugin uses
 *   (removed batch fetch, protocol/url search, ads); changelogs and
 *   categories kept as optional overrides (getChangelog, getCategories);
 *   DownloadAuth retained for authenticated downloads. Capabilities are
 *   optional methods, their flags derived from them; URL import is its own
 *   method (resolveUrl) instead of a mode of searchByQuery. scan() takes
 *   the provider's records and reports every addon that may own a folder
 *   (ScanMatch.candidates, ADR 0029). getAll() lists the ids the source
 *   doesn't have (gone) instead of reporting them as errors.
 * See docs/wowup-provenance.md.
 */

import type { AddonFolder, AddonScanResult, AddonSearchResult, AddonSearchResultFile, ProviderCategory, WowInstallation } from "../models";
import type { Toc } from "../toc/toc";
import type { AddonProviderType } from "../types";
import { getTocForGameType2 } from "../utils/toc";

/**
 * A source's answer for the ids it was asked about. An id in neither list
 * went unanswered: the source had trouble with it, and nothing may be
 * concluded about the addon. A source that can't answer for any of them
 * throws.
 */
export interface GetAllResult {
  /**
   * The addons the source has, each under the id it was asked for. A source
   * that knows an addon by a new id (a renamed GitHub repository) names that
   * one only in getById, whose answer an install writes to the record.
   */
  searchResults: AddonSearchResult[];
  /**
   * The ids the source answered it doesn't have, or has no release of for
   * the installation: what getById answers with undefined, or with no files. The update check
   * flags these as gone from the source.
   */
  gone: string[];
}

/**
 * What a provider knows about one scanned folder. The scan's record
 * ownership (recordOwnership.ts) lands it on a record or builds one
 * (scannedAddonRecord); providers never build records.
 */
export interface ScanMatch {
  addon: AddonSearchResult;
  /** The provider's newest release for the installation: the record's update baseline. */
  latestFile: AddonSearchResultFile;
  /**
   * The release on disk, identified from the folder's files (a fingerprint
   * match). A scan writes it over what a record of this source knew, so
   * another tool's update is seen (#497). Left out when the provider can only
   * tell which addon it is (a TOC project id): then the record keeps the
   * release WoWDeck installed, or none.
   */
  installedFile?: AddonSearchResultFile;
  /**
   * The folder is a library another addon of this source requires
   * (ForeverWowCraft's Plans library): a new record is marked installed as
   * a library, so it follows the library rules.
   */
  library?: boolean;
  /**
   * More releases of this addon that may be on disk, besides installedFile
   * and addon.files: a record's stored release (CurseForge's
   * `POST /v1/mods/files`). The scan's record ownership grades them all.
   */
  releases?: AddonSearchResultFile[];
  /**
   * The source's other addons that may own the folder: every addon whose
   * release has the folder's fingerprint, the one its TOC names, the one of
   * every record that lists it. The record ownership grades their releases
   * against the disk alike with this match's (#500); the source never
   * decides between them. This match is the one used when no release can be
   * graded.
   */
  candidates?: ScanMatch[];
}

/** One of the provider's records whose folders the scan passes it (AddonProvider.scan). */
export interface ScanRecord {
  /** The provider's id for the record's addon. */
  externalId: string;
  /** The release the record knows is installed. */
  installedExternalReleaseId?: string;
  folders: readonly string[];
}

/** One scanned folder a provider has tied to one of its addons (scanMatches). */
export interface ScanClaim {
  folder: AddonFolder;
  /** The provider's id for the addon. */
  id: string;
  /** The release on disk, when the folder's files identify it (ScanMatch.installedFile). */
  installedFile?: AddonSearchResultFile;
}

/** Get Addons' browse lists (Catalogue.discover). */
export type DiscoverList = "latest" | "popular";

export interface DiscoverPage {
  results: AddonSearchResult[];
  /** Length of this provider's whole list. */
  totalCount: number;
}

export interface ApiKeyTestResult {
  ok: boolean;
  httpStatus: number | null;
  message: string;
  /**
   * Whether `ok: false` is a *confirmed*
   * rejection (bad/revoked credential — safe to refuse saving it,
   * mark it invalid) versus merely inconclusive (network error, rate
   * limit, server hiccup — must NOT be treated as proof the key is
   * bad). Omitted (or `true`) for a confirmed result either way;
   * `false` only when the provider genuinely couldn't tell. Providers
   * that have no such distinction (e.g. GitHub, whose only non-200
   * outcome it specifically checks for is already an unambiguous 401)
   * simply never set this field — a missing field reads as confirmed,
   * preserving every existing caller's current behavior unchanged.
   */
  confirmed?: boolean;
}

export interface DownloadAuth {
  headers?: Record<string, string>;
  queryParams?: Record<string, string>;
  /**
   * Hosts `headers` may be sent to, including across a redirect —
   * forwarded straight through to
   * NetworkClient's `trustedHostsForHeaders` (see its own doc comment
   * for why a plain `redirect: "follow"` isn't safe for a credential-
   * bearing header). Omit for a provider whose download headers carry
   * nothing worth protecting.
   */
  trustedHostsForHeaders?: string[];
}

export abstract class AddonProvider {
  public name: AddonProviderType = "Unknown";
  public enabled = false;
  public normalizeVersion(version: string): string { return version; }
  public allowReinstall = false;
  public allowChannelChange = false;
  public permittedChannels?(): import("../types").AddonChannelType[];
  /**
   * Whether this provider's `enabled` flag can be toggled by the user
   * at all — ported from upstream. Upstream's Options UI filters its provider
   * list on exactly this flag (`allowEdit`/`canEdit`), and
   * `setProviderEnabled()` refuses to flip a provider where this is
   * false. GitHub sets this to `false` (always available, never a
   * settings toggle); every other provider keeps the default `true`.
   */
  public allowEdit = true;
  public authRequired = false;
  /**
   * Addon folders this source owns while it is usable (project-owned, not
   * upstream): no other source may install, adopt, switch to or scan-match
   * them (folderOwnership.ts). TradeSkillMaster owns its two, ForeverWowCraft
   * its scanner and Plans folders.
   */
  public ownedFolders: readonly string[] = [];

  /**
   * Runs before the registry turns this provider on, on every path that
   * does (the Sources toggle, a sign-in). Rejecting refuses: the provider
   * stays off and the choice is not stored.
   */
  public onEnable(): Promise<void> {
    return Promise.resolve();
  }

  /** Runs when the registry turns this provider off, on every path that does. */
  public onDisable(): void {}

  /*
   * Capabilities: a provider has one when it implements the method behind
   * it. The flags below are read from the methods, never set, so a
   * provider cannot advertise a list or a search it does not have
   * (ADR-0002: Get Addons builds its browse bar from them).
   */

  /**
   * Fetch current metadata for a set of managed addons (update checks, scan
   * by TOC id). A direct link or a local file has nothing to ask: update
   * checks skip it rather than flag every such addon as gone from its
   * source. Upstream forced those addons to ignored instead (`forceIgnore`),
   * which here would hide them from My Addons.
   */
  public getAll?(installation: WowInstallation, addonIds: string[]): Promise<GetAllResult>;

  /**
   * Search the catalog by name (Get Addons' Search, finding sources).
   * GitHub, WowInterface and direct links have no catalog to search: a URL
   * is their only way in (resolveUrl). Upstream's WowInterface is likewise
   * toggleable and scanned but never searched.
   */
  public searchByQuery?(query: string, installation: WowInstallation): Promise<AddonSearchResult[]>;

  /** The addon a pasted URL names (Install from URL), or undefined when it names none of this provider's. */
  public resolveUrl?(url: string, installation: WowInstallation): Promise<AddonSearchResult | undefined>;

  /**
   * `count` items of this provider's Latest or Popular list from `offset`,
   * in its own order; upstream's getFeaturedAddons. Addons without a
   * release for the installation's game version are left out, so a page
   * can come back short. `categoryId` is a CurseForge category
   * (addons.getCategories): a provider without that category has nothing
   * in it.
   */
  public getDiscoverPage?(
    list: DiscoverList,
    installation: WowInstallation,
    offset: number,
    count: number,
    categoryId?: string,
  ): Promise<DiscoverPage>;

  /**
   * Addon categories this provider's catalog can be filtered by, never
   * invented for a provider without a category system of its own. An empty
   * list is a valid answer.
   */
  public getCategories?(installation: WowInstallation): Promise<ProviderCategory[]>;

  /** In the generic name search (ProviderInfo.catalogSearch). */
  public get catalogSearch(): boolean {
    return !!this.searchByQuery;
  }

  /** Has Get Addons' Latest and Popular lists (ProviderInfo.discovers). */
  public get discovers(): boolean {
    return !!this.getDiscoverPage;
  }

  /**
   * Fetch one addon by its provider id. Undefined: the source answered that
   * it doesn't have it. An empty `files`: it has the addon, but no release
   * for the installation. Update flags both as gone (GetAllResult.gone) and
   * tells the player which it was. A source that couldn't answer throws, and
   * so does GitHub when none of the newest releases it looks at fits
   * (NoVersionError): that flags nothing.
   */
  public getById(
    _addonId: string,
    _installation: WowInstallation,
  ): Promise<AddonSearchResult | undefined> {
    return Promise.resolve(undefined);
  }

  /**
   * The folder fingerprint scan() matches by, computed for every folder
   * before the scan while this provider is usable (folderFingerprints.ts).
   */
  public readonly scanFingerprint?: AddonScanResult["source"];

  /**
   * Match scanned addon folders against the provider catalog (by
   * fingerprint or TOC ids), keyed by folder name. The folders are the ones
   * no provider earlier in the scan order has matched; `records` are this
   * provider's records, so a provider can report their releases too
   * (ScanMatch.candidates).
   */
  public scan(
    _installation: WowInstallation,
    _addonFolders: AddonFolder[],
    _records: readonly ScanRecord[] = [],
  ): Promise<Map<string, ScanMatch>> {
    return Promise.resolve(new Map());
  }

  /**
   * This provider's id for the addon, from the TOC tag its authors set
   * (X-Curse-Project-ID, X-WoWI-ID, X-Tukui-ProjectID); upstream's
   * ADDON_PROVIDER_TOC_EXTERNAL_ID_MAP, kept with each provider. Undefined
   * when the TOC names none or the provider has no tag.
   */
  public tocId(_toc: Toc): string | undefined {
    return undefined;
  }

  /**
   * The folders whose TOC names one of this provider's addons (tocId).
   * Load-on-demand TOCs don't count, as upstream. A project id names the
   * addon, never the release on disk.
   */
  protected tocIdClaims(installation: WowInstallation, addonFolders: AddonFolder[]): ScanClaim[] {
    return addonFolders.flatMap((folder) => {
      if (!folder.tocs.some((toc) => !!this.tocId(toc) && toc.loadOnDemand !== "1")) {
        return [];
      }
      const toc = getTocForGameType2(folder, installation.clientType);
      const id = toc && this.tocId(toc);
      return id ? [{ folder, id }] : [];
    });
  }

  /** scan()'s answer for the claimed folders: one getAll for every addon they name. */
  protected async scanMatches(installation: WowInstallation, claims: ScanClaim[]): Promise<Map<string, ScanMatch>> {
    const matches = new Map<string, ScanMatch>();
    if (!claims.length || !this.getAll) {
      return matches;
    }
    const { searchResults } = await this.getAll(installation, [...new Set(claims.map((c) => c.id))]);
    for (const { folder, id, installedFile } of claims) {
      const addon = searchResults.find((sr) => sr.externalId === id);
      const latestFile = addon?.files?.[0];
      if (addon && latestFile) {
        matches.set(folder.name, { addon, latestFile, installedFile });
      }
    }
    return matches;
  }

  /** scan() by the project id in the folder's TOC (tocIdClaims). */
  protected scanByTocId(installation: WowInstallation, addonFolders: AddonFolder[]): Promise<Map<string, ScanMatch>> {
    return this.scanMatches(installation, this.tocIdClaims(installation, addonFolders));
  }

  /** Whether this provider can manage the given scanned addon. */
  public isValidAddonId(_addonId: string): boolean {
    return false;
  }

  /**
   * The archive this provider makes on this Deck for a release whose
   * `downloadUrl` names no network address (ForeverWowCraft's Plans
   * library): a local file the install copies in, as a picked file.
   * Undefined for a download.
   */
  public localArchive(_downloadUrl: string): Promise<string> | undefined {
    return undefined;
  }

  /** Extra auth applied to the download request for this provider. */
  public getDownloadAuth(): Promise<DownloadAuth | undefined> {
    return Promise.resolve(undefined);
  }

  /** True when required configuration (API key, token) is present. */
  public isConfigured(): boolean {
    return true;
  }

  /** Validate a candidate API key/token against the provider (optional). */
  public testApiKey(_apiKey: string): Promise<ApiKeyTestResult> {
    return Promise.resolve({ ok: false, httpStatus: null, message: "provider does not use API keys" });
  }

  /**
   * Full rich-text description for the Details modal.
   * `undefined` means "this provider doesn't support it" — a distinct,
   * non-error state from "supported but empty" (`null`/`""`).
   */
  public getDescription(_addonId: string): Promise<string | undefined> {
    return Promise.resolve(undefined);
  }

  /**
   * Most recent release's changelog for the Details modal. Same
   * `undefined`-means-unsupported convention as above.
   */
  public getChangelog(_addonId: string, _installation: WowInstallation): Promise<string | undefined> {
    return Promise.resolve(undefined);
  }

  /**
   * Where the player reads an addon's release notes when getChangelog has
   * none: an https page the Changelog's empty state offers. None by default.
   */
  public notesUrl(_addonId: string): string | undefined {
    return undefined;
  }
}
