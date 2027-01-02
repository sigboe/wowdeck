/**
 * CurseForge provider, ported from WowUp's curse-addon-provider.ts
 * (GPL-3.0, commit 89a0981a). See docs/wowup-provenance.md.
 *
 * Upstream parity:
 * - GAME_TYPE_LISTS client-type → gameVersionTypeId mapping (verbatim).
 * - File compatibility: file.sortableGameVersions must contain the
 *   client's gameVersionTypeId; files with exposeAsAlternative are
 *   excluded; latest = highest file id (upstream getLatestFiles).
 * - Search: GET /v1/mods/search with sortField=1 (Featured), scoped by
 *   the installation's gameVersionTypeId (upstream getSearchResults).
 * - getAll: POST /v1/mods with modIds (upstream getAllIds); missing ids
 *   are reported as errors (SourceRemovedAddonError semantics).
 * - Downloads carry the X-Api-Key header (upstream getDownloadAuth).
 * - Each file's full gameVersions list is surfaced (upstream 3ee2c948,
 *   WowUp 2.25.4); the field is CurseForge's own wire API.
 *
 * Deviations (documented):
 * - The API key is user-supplied at runtime (upstream embeds it at build
 *   time in the WowUp.CF flavor); the key is never logged.
 * - scan() asks /v1/fingerprints/1 (WoW's game id, as the CurseForge app
 *   asks; upstream asks /v1/fingerprints), and a folder whose files match
 *   no release is still matched by its TOC's X-Curse-Project-ID, with the
 *   release on disk unknown (upstream leaves it unmanaged).
 * - scan() reports every project that may own a folder with its releases,
 *   and the scan's record ownership grades them against the disk (ADR
 *   0029); upstream keeps the first exact, then partial, match.
 * - files[] is ordered stable-first (channel asc, then file id desc) so
 *   the engine's files[0] convention equals upstream's
 *   getLatestFile(Stable).
 * - A file CurseForge is still processing (`modules: null`) is left out
 *   while the addon has another for the client; upstream throws on it.
 * - Search also asks a punctuated query with its punctuation as spaces
 *   (searchByQuery).
 */

import type { NetworkClient } from "../../net/network";
import { NetworkError, type RequestOptions } from "../../net/network";
import { askPart } from "../../net/silentSources";
import { curseForgeFileVersion } from "./fileVersion";
import type {
  AddonFolder,
  AddonSearchResult,
  AddonSearchResultFile,
  ProviderCategory,
  WowInstallation,
} from "../../models";
import type { Toc } from "../../toc/toc";
import { AddonProvider } from "../addon-provider";
import type {
  ApiKeyTestResult,
  DiscoverList,
  DiscoverPage,
  DownloadAuth,
  GetAllResult,
  ScanMatch,
  ScanRecord,
} from "../addon-provider";
import { AddonChannelType, AddonDependencyType, WowClientType } from "../../types";
import { ProviderError } from "../../errors";
import { CHANGELOG_ENTRY_COUNT, composeChangelog } from "../changelog";
import { classifyCurseForgeError } from "./CurseForgeKeyAuth";
import type {
  CfAddon,
  CfCategoriesResponse,
  CfChangelogResponse,
  CfDescriptionResponse,
  CfFile,
  CfFingerprintMatch,
  CfFingerprintMatchesResponse,
  CfGetFilesResponse,
  CfGetModResponse,
  CfPagination,
  CfSearchModsResponse,
} from "./curseforge-models";
import { PROVIDER_ID } from "../../../api/providers";
import type { GameVersionClient } from "../../../api/contracts";

const CF_API_BASE_DEFAULT = "https://api.curseforge.com/v1";
/** CurseForge's WoW "Addons" content class (gameId=1's only class, confirmed live via classesOnly=true). */
const WOW_ADDONS_CLASS_ID = 1;
/**
 * The only hosts `X-Api-Key` may ever be sent to,
 * including across a redirect — the API host itself, CurseForge's own
 * CDN domain (`forgecdn.net`; file.downloadUrl values live under
 * subdomains like `edge.forgecdn.net`/`mediafilez.forgecdn.net`,
 * confirmed live to be real, currently-serving hosts under that
 * domain), and `curseforge.com` itself (covers `www.curseforge.com`,
 * used by `websiteDownloadUrl` below). See network.ts's
 * `trustedHostsForHeaders` for why this is necessary at all: a custom
 * header like this one is not part of the Fetch spec's own
 * cross-origin-redirect header-stripping set.
 */
const CURSEFORGE_TRUSTED_HOSTS = ["api.curseforge.com", "forgecdn.net", "curseforge.com"];

/**
 * CurseForge's own website calls this unauthenticated endpoint to
 * trigger a file download for a logged-out visitor — confirmed live to
 * return the real file with no `X-Api-Key` at all. Used as a fallback
 * when the official API's `file.downloadUrl` is null, which happens
 * when the *API key* (not necessarily the mod) isn't granted
 * third-party distribution access: this path isn't gated by that grant
 * at all, since it's the same one a browser uses. Same approach as
 * github.com/julius-retzer/forever-addons's no-key CurseForge fallback.
 * Unofficial and could change without notice — if it ever breaks, the
 * official API's `downloadUrl` (when present) is still tried first.
 */
function websiteDownloadUrl(modId: number, fileId: number): string {
  return `https://www.curseforge.com/api/v1/mods/${modId}/files/${fileId}/download`;
}

/**
 * Upstream GAME_TYPE_LISTS (curse-addon-provider.ts L58-99, v2.24.1),
 * verbatim. Forever (`_forever_`) and Forever Beta (`_classic_beta_`) share
 * CurseForge's "WoW Forever" category (88568, slug "wow-forever"); the beta
 * slot was Mists until WowUp v2.24.0. Blizzard reuses that slot for whatever
 * Classic-flavor beta is currently running, so the beta's row can go stale
 * again: docs/wow-client-identity.md has the trace and the re-verification
 * steps (`GET /v1/games/1/version-types`).
 */
const GAME_TYPE_LISTS: Array<{ flavor: string; typeId: number; matches: WowClientType[] }> = [
  {
    flavor: "wow_classic",
    typeId: 67408,
    matches: [WowClientType.ClassicEra, WowClientType.ClassicEraPtr],
  },
  { flavor: "wow-wrath-classic", typeId: 73713, matches: [] },
  {
    flavor: "wow_retail",
    typeId: 517,
    matches: [WowClientType.Retail, WowClientType.RetailPtr, WowClientType.Beta, WowClientType.RetailXPtr],
  },
  {
    flavor: "wow-burning-crusade-classic",
    typeId: 73246,
    matches: [WowClientType.Anniversary],
  },
  { flavor: "wow-cataclysm-classic", typeId: 77522, matches: [] },
  {
    flavor: "wow-mists-of-pandaria-classic",
    typeId: 79434,
    matches: [WowClientType.Classic, WowClientType.ClassicPtr],
  },
  { flavor: "wow-wrath-titan", typeId: 81212, matches: [WowClientType.ClassicTitan] },
  { flavor: "wow-forever", typeId: 88568, matches: [WowClientType.Forever, WowClientType.ClassicBeta] },
];

/**
 * CurseForge's gameVersionTypeId → the client/flavor we name and color it
 * by. The ids are the ones in GAME_TYPE_LISTS above (upstream's list); the
 * flavor is what lets the Details header label a version by the client the
 * provider says it belongs to instead of guessing from its number. Adding a
 * patch ("3.80.3") needs no entry — the type id already covers it.
 */
const CURSEFORGE_CLIENT_TYPES: Record<number, GameVersionClient> = {
  517: "retail",
  67408: "classic_era",
  73246: "anniversary",
  73713: "wrath",
  77522: "cataclysm",
  79434: "mists",
  81212: "titan_reforged",
  88568: "forever",
};

/** The release's folders with their fingerprints (AddonSearchResultFile.folderFingerprints), when CurseForge lists them. */
function folderFingerprints(file: CfFile): Pick<AddonSearchResultFile, "folderFingerprints"> {
  const listed = (file.modules ?? []).filter((m) => m.fingerprint !== undefined);
  return listed.length ? { folderFingerprints: Object.fromEntries(listed.map((m) => [m.name, String(m.fingerprint)])) } : {};
}

/**
 * Whether CurseForge is done with the file. For some minutes after a
 * release it sends `modules: null`: the release's folders aren't known yet.
 */
function isProcessed(file: CfFile): boolean {
  return !!file.modules;
}

/**
 * Pair a file's versions with the clients CurseForge identified. The live
 * API's sortableGameVersions carry gameVersion and line up with
 * gameVersions; fixtures may omit gameVersion, in which case index order
 * is the same pairing.
 */
function gameVersionClients(file: CfFile): Record<string, GameVersionClient> | undefined {
  const clients: Record<string, GameVersionClient> = {};
  const sortable = file.sortableGameVersions ?? [];
  file.gameVersions.forEach((version, index) => {
    const client = sortable.find((sv) => sv.gameVersion === version) ?? sortable[index];
    const flavor = client ? CURSEFORGE_CLIENT_TYPES[client.gameVersionTypeId] : undefined;
    if (flavor) {
      clients[version] = flavor;
    }
  });
  return Object.keys(clients).length > 0 ? clients : undefined;
}

/** CurseForge FileRelationType → the dependency kinds we keep. */
const CF_RELATION: Record<number, AddonDependencyType | undefined> = {
  1: AddonDependencyType.Embedded,
  2: AddonDependencyType.Optional,
  3: AddonDependencyType.Required,
};

/** Upstream CF2FileReleaseType → channel. */
function channelForReleaseType(releaseType: number): AddonChannelType {
  switch (releaseType) {
    case 3:
      return AddonChannelType.Alpha;
    case 2:
      return AddonChannelType.Beta;
    default:
      return AddonChannelType.Stable;
  }
}

export function gameVersionTypeIdFor(clientType: WowClientType): number {
  const entry = GAME_TYPE_LISTS.find((gtl) => gtl.matches.includes(clientType));
  if (!entry) {
    throw new ProviderError(PROVIDER_ID.Curse, "CurseForge doesn't support this WoW version");
  }
  return entry.typeId;
}

export class CurseForgeProvider extends AddonProvider {
  override name = PROVIDER_ID.Curse;
  override enabled = false;
  override allowReinstall = true;
  override allowChannelChange = true;
  override allowEdit = true;
  override authRequired = true;

  /** Per-instance cache — see getCategories' doc comment for scope reasoning. */
  private categoriesCache: ProviderCategory[] | null = null;

  constructor(
    private network: NetworkClient,
    /**
     * Returns the currently *active* CurseForge API key (never
     * logged) — bundled or user, per CurseForgeAuthService's own
     * priority rules. A plain `() => key` closure (as every existing
     * test in curseforge-provider.test.ts already passes) still works
     * unchanged; this provider has no concept of "bundled vs user"
     * itself, only "whatever key I was handed."
     */
    private keyProvider: () => string | undefined,
    /** Overridable for tests. */
    private baseUrl: string = CF_API_BASE_DEFAULT,
    /**
     * Hears the outcome of every request but the key check, with the key
     * it was sent with: null for one CurseForge answered, else the error.
     * It feeds CurseForgeAuthService.recordNormalOutcome, so a rejected
     * bundled key gives way to the user's.
     */
    private reportOutcome: (key: string, err: unknown | null) => void = () => {},
  ) {
    super();
  }

  /** Usable only with a configured key. */
  isConfigured(): boolean {
    return !!this.keyProvider();
  }

  /**
   * Sends one request with the key in use now, and reports its outcome for
   * that key. Another key may be in use by the time the answer comes, so
   * the key stays with the request. A 404 counts as answered: CurseForge
   * took the key and doesn't have what was asked for.
   */
  private async withKey<T>(send: (auth: Pick<RequestOptions, "headers" | "trustedHostsForHeaders">) => Promise<T>): Promise<T> {
    const key = this.keyProvider();
    if (!key) {
      throw new ProviderError(PROVIDER_ID.Curse, "CurseForge isn't available. Check Options › CurseForge", "curse_no_api_key");
    }
    try {
      const answer = await send({ headers: { "X-Api-Key": key }, trustedHostsForHeaders: CURSEFORGE_TRUSTED_HOSTS });
      this.reportOutcome(key, null);
      return answer;
    } catch (err) {
      this.reportOutcome(key, err instanceof NetworkError && err.status === 404 ? null : err);
      throw err;
    }
  }

  // ---- file selection (upstream getLatestFiles/isCfFileCompatible) ----

  isCfFileCompatible(file: CfFile, clientType: WowClientType): boolean {
    if (Array.isArray(file.sortableGameVersions) && file.sortableGameVersions.length > 0) {
      const gameVersionTypeId = gameVersionTypeIdFor(clientType);
      return file.sortableGameVersions.some((sgv) => sgv.gameVersionTypeId === gameVersionTypeId);
    }
    return false;
  }

  getLatestFiles(addon: CfAddon, clientType: WowClientType): CfFile[] {
    const filtered = addon.latestFiles.filter(
      (f) => f.exposeAsAlternative !== true && this.isCfFileCompatible(f, clientType),
    );
    return filtered.sort((a, b) => b.id - a.id);
  }

  /**
   * `mod.latestFiles` is a denormalized snapshot CurseForge computes
   * and caches on the mod object. For an addon that publishes many
   * times a day (e.g. "Controller Forever", which has been observed to
   * publish 2-4 releases/day), this is exactly the kind of field most
   * exposed to server-side propagation lag. `/v1/mods/{id}/files` is
   * the dedicated, paginated file list, which returns the true newest
   * file immediately. Used for getById only (the path behind
   * both install and updateAddon's freshness check — the two places
   * accuracy matters most) and for an addon with a file still being
   * processed (latestProcessedFiles); search/getAll otherwise keep using
   * the snapshot to avoid an extra request per result. Falls back to the
   * snapshot if this call fails; when that has no file for the client
   * either, the failure is thrown. An empty list always means CurseForge
   * answered.
   *
   * Files still being processed are left out while there is another. The
   * snapshot keeps them: without them its newest file can be older than
   * the one installed.
   */
  private async getLatestFilesAuthoritative(
    addon: CfAddon,
    addonId: string,
    clientType: WowClientType,
  ): Promise<CfFile[]> {
    try {
      const response = await askPart("file lists", () => this.withKey((auth) => this.network.getJson<CfGetFilesResponse>(`${this.baseUrl}/mods/${addonId}/files`, {
        ...auth,
        query: {
          gameVersionTypeId: String(gameVersionTypeIdFor(clientType)),
          pageSize: "50",
        },
      })));
      if (!Array.isArray(response?.data)) {
        throw new ProviderError(PROVIDER_ID.Curse, "CurseForge's answer has no list");
      }
      const files = response.data.filter(
        (f) => f.exposeAsAlternative !== true && this.isCfFileCompatible(f, clientType),
      );
      if (files.length) {
        const processed = files.filter(isProcessed);
        return (processed.length ? processed : files).sort((a, b) => b.id - a.id);
      }
    } catch (err) {
      const listed = this.getLatestFiles(addon, clientType);
      if (!listed.length) {
        throw err;
      }
      return listed;
    }
    return this.getLatestFiles(addon, clientType);
  }

  /**
   * The snapshot's files for the client, or the file list's when one of
   * them is still being processed: the snapshot holds few files, and may
   * have dropped the newest processed one.
   */
  private async latestProcessedFiles(addon: CfAddon, clientType: WowClientType): Promise<CfFile[]> {
    const files = this.getLatestFiles(addon, clientType);
    return files.every(isProcessed) ? files : this.getLatestFilesAuthoritative(addon, String(addon.id), clientType);
  }

  /** The addons with a file for the client, in order. */
  private async toSearchResults(addons: CfAddon[], clientType: WowClientType): Promise<AddonSearchResult[]> {
    const results = await Promise.all(addons.map(async (addon) => {
      const files = await this.latestProcessedFiles(addon, clientType);
      return files.length ? this.toSearchResult(addon, files) : undefined;
    }));
    return results.filter((result) => result !== undefined);
  }

  // ---- Discover/Browse (CurseForge-specific, not part of the generic
  // AddonProvider surface: WowUpHub/TukUI have no equivalent, so these
  // live here rather than forcing meaningless stubs on every provider) ----

  /**
   * Shared GET /v1/mods/search request for Discover/Browse, differing
   * from searchByQuery only by sortField and real pagination params.
   * sortField semantics: 2 = Popularity (a CurseForge-internal,
   * not-purely-download-count metric), 3 = LastUpdated.
   * CurseForge's own `pagination.totalCount` is capped at 10000 for
   * broad queries — not treated as an exact total; callers should cap
   * displayed page counts against their own configured maximum too.
   */
  private async searchSorted(
    sortField: "2" | "3",
    installation: WowInstallation,
    index: number,
    pageSize: number,
    categoryId?: string,
  ): Promise<{ results: AddonSearchResult[]; pagination: CfPagination }> {
    const query: Record<string, string> = {
      gameId: "1",
      sortField,
      sortOrder: "desc",
      index: String(index),
      pageSize: String(pageSize),
      gameVersionTypeId: String(gameVersionTypeIdFor(installation.clientType)),
    };
    if (categoryId) {
      query.categoryId = categoryId;
    }
    const response = await this.withKey((auth) => this.network.getJson<CfSearchModsResponse & { pagination: CfPagination }>(
      `${this.baseUrl}/mods/search`,
      { ...auth, query },
    ));
    const results = await this.toSearchResults(response?.data ?? [], installation.clientType);
    return {
      results,
      pagination: response?.pagination ?? { index, pageSize, resultCount: results.length, totalCount: results.length },
    };
  }

  /** Discover / Latest Addons: sortField=3 (LastUpdated). */
  async getLatestAddons(
    installation: WowInstallation,
    index: number,
    pageSize: number,
  ): Promise<{ results: AddonSearchResult[]; pagination: CfPagination }> {
    return this.searchSorted("3", installation, index, pageSize);
  }

  /**
   * Browse / Popular: sortField=2 (Popularity — CurseForge's "current
   * popularity", not raw lifetime downloads). `categoryId` is
   * CurseForge's own numeric category id as a
   * string — passed straight through to /v1/mods/search's `categoryId`
   * param, the exact mechanism WowUp's curse-addon-provider.ts uses
   * (getCategoryAddons) alongside the same sortField/sortOrder, just via
   * a hardcoded category enum rather than the live endpoint below.
   */
  /** Latest is sorted by last update, Popular by CurseForge's popularity (see below). */
  override async getDiscoverPage(
    list: DiscoverList,
    installation: WowInstallation,
    offset: number,
    count: number,
    categoryId?: string,
  ): Promise<DiscoverPage> {
    const { results, pagination } =
      list === "latest"
        ? await this.getLatestAddons(installation, offset, count)
        : await this.getPopularAddons(installation, offset, count, categoryId);
    return { results, totalCount: pagination.totalCount };
  }

  async getPopularAddons(
    installation: WowInstallation,
    index: number,
    pageSize: number,
    categoryId?: string,
  ): Promise<{ results: AddonSearchResult[]; pagination: CfPagination }> {
    return this.searchSorted("2", installation, index, pageSize, categoryId);
  }

  /**
   * Addon categories for Browse/Popular filtering: GET
   * /v1/categories?gameId=1&classId=1 — classId=1 ("Addons") is WoW's
   * only content class, so this needs no other scoping; category lists
   * aren't gameVersionTypeId-scoped either (the same 31 top-level
   * categories apply regardless of selected flavor), so a single
   * per-provider-instance cache is the correct scope — not
   * per-installation.
   *
   * Only top-level categories are surfaced (parentCategoryId === the
   * classId): CurseForge's 72 categories include subcategories (e.g.
   * "Warrior" under "Class") that would make the filter list unusably
   * long for this panel's width; WowUp's own hardcoded AddonCategory
   * enum is similarly flat/top-level only, not a deep tree.
   *
   * Sorted alphabetically for scannability in a narrow, non-searchable
   * list — CurseForge's own `displayIndex` ordering is preserved
   * nowhere else in this plugin's UI, so there's no consistency
   * argument for keeping it.
   */
  override async getCategories(_installation: WowInstallation): Promise<ProviderCategory[]> {
    if (this.categoriesCache) {
      return this.categoriesCache;
    }
    const response = await this.withKey((auth) => this.network.getJson<CfCategoriesResponse>(`${this.baseUrl}/categories`, {
      ...auth,
      query: { gameId: "1", classId: String(WOW_ADDONS_CLASS_ID) },
    }));
    const categories = (response?.data ?? [])
      .filter((c) => c.parentCategoryId === WOW_ADDONS_CLASS_ID)
      .map((c) => ({ id: String(c.id), name: c.name }))
      .sort((a, b) => a.name.localeCompare(b.name));
    this.categoriesCache = categories;
    return categories;
  }

  // ---- AddonProvider surface ----

  /**
   * Deviation from upstream: a query with punctuation is also asked with
   * its punctuation as spaces, and those answers come first. CurseForge's
   * searchFilter finds nothing for some exact names ("LibSharedMedia-3.0",
   * "CallbackHandler-1.0") and only unrelated projects for others
   * ("LibCustomGlow-1.0"), while the spaced form finds the project
   * (DEVICE 2026-11-25).
   */
  override async searchByQuery(query: string, installation: WowInstallation): Promise<AddonSearchResult[]> {
    const spaced = query.replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    const filters = spaced && spaced !== query.trim() ? [spaced, query] : [query];
    const answers = await Promise.all(filters.map((filter) => this.searchMods(filter, installation)));
    const seen = new Set<number>();
    const addons = answers.flat().filter((addon) => !seen.has(addon.id) && seen.add(addon.id));
    return this.toSearchResults(addons, installation.clientType);
  }

  /** One GET /v1/mods/search by name, as upstream's getSearchResults asks it. */
  private async searchMods(searchFilter: string, installation: WowInstallation): Promise<CfAddon[]> {
    const response = await this.withKey((auth) => this.network.getJson<CfSearchModsResponse>(`${this.baseUrl}/mods/search`, {
      ...auth,
      query: {
        gameId: "1",
        searchFilter,
        sortField: "1", // Featured (upstream default)
        sortOrder: "desc",
        index: "0",
        gameVersionTypeId: String(gameVersionTypeIdFor(installation.clientType)),
      },
    }));
    return response?.data ?? [];
  }

  override async getById(addonId: string, installation: WowInstallation): Promise<AddonSearchResult | undefined> {
    let response: CfGetModResponse;
    try {
      response = await this.withKey((auth) => this.network.getJson<CfGetModResponse>(`${this.baseUrl}/mods/${addonId}`, auth));
    } catch (err) {
      if (err instanceof NetworkError && err.status === 404) {
        // No such project: the key worked, and getAll's batch leaves it out.
        return undefined;
      }
      throw err;
    }
    const addon = response?.data;
    if (!addon) {
      // Not an answer: read as one, it would say the addon is gone.
      throw new ProviderError(PROVIDER_ID.Curse, "CurseForge's answer has no addon");
    }
    return this.toSearchResult(addon, await this.getLatestFilesAuthoritative(addon, addonId, installation.clientType));
  }

  override async getAll(installation: WowInstallation, addonIds: string[]): Promise<GetAllResult> {
    if (!addonIds.length) {
      return { searchResults: [], gone: [] };
    }
    const listed = new Map(await Promise.all((await this.modsById(addonIds)).map(async (mod) =>
      [String(mod.id), { mod, files: await this.latestProcessedFiles(mod, installation.clientType) }] as const)));
    const searchResults: AddonSearchResult[] = [];
    const gone: string[] = [];
    for (const id of addonIds) {
      const found = listed.get(id);
      if (!found?.files.length) {
        gone.push(id);
        continue;
      }
      const result = this.toSearchResult(found.mod, found.files);
      if (result) {
        searchResults.push(result);
      }
    }
    return { searchResults, gone };
  }

  override readonly scanFingerprint = "curseforge";

  /**
   * As upstream and the CurseForge app: a folder's fingerprint names the
   * release on disk, whoever put it there. This reports every project that
   * may own a folder, with its releases, and never picks between them: the
   * scan's record ownership grades the releases against the disk (#500).
   * The candidates are every project in the fingerprint answer, exact and
   * partial, the project the folder's TOC names, and the project of every
   * record that lists the folder. A folder whose files match no release
   * (edited, or packaged elsewhere) is still the addon its TOC's project id
   * names.
   */
  override async scan(
    installation: WowInstallation,
    addonFolders: AddonFolder[],
    records: readonly ScanRecord[] = [],
  ): Promise<Map<string, ScanMatch>> {
    const matches = new Map<string, ScanMatch>();
    if (!this.isConfigured()) {
      return matches;
    }
    const answer = await this.fingerprintAnswer(addonFolders);
    const byTocId = new Map(this.tocIdClaims(installation, addonFolders).map((claim) => [claim.folder.name, claim.id]));
    const folders = addonFolders.flatMap((folder) => {
      const fingerprint = folder.scanResults?.curseforge?.fingerprintNum;
      const hasModule = (m: CfFingerprintMatch) =>
        fingerprint !== undefined && !!m.file?.modules?.some((module) => module.fingerprint === fingerprint);
      // Load-on-demand TOCs count here: they still name the folder's project.
      const named = [...new Set(folder.tocs.flatMap((toc) => this.tocId(toc) ?? []))].filter((id) => this.isValidAddonId(id));
      const first = (list: CfFingerprintMatch[]) => [
        ...list.filter((m) => named.includes(String(m.id))),
        ...list.filter((m) => !named.includes(String(m.id))),
      ];
      // An exact match from a file for this client first, then a partial one (upstream's rule).
      const answered = [
        ...first(answer.exactMatches.filter((m) => hasModule(m) && this.isCfFileCompatible(m.file, installation.clientType))),
        ...first(answer.partialMatches.filter(hasModule)),
      ];
      const tocId = byTocId.get(folder.name);
      const recorded = fingerprint === undefined ? [] : records.filter((r) => r.folders.includes(folder.name)).map((r) => r.externalId);
      // The match used when no release can be graded: the folder's own
      // files, then its TOC's project id, then a record's. A
      // load-on-demand TOC's project only joins as a candidate.
      const ids = [...new Set([...answered.map((m) => String(m.id)), ...(tocId ? [tocId] : []), ...recorded])];
      if (!ids.length) {
        return [];
      }
      const candidates = [...new Set([...ids, ...(fingerprint === undefined ? [] : named)])];
      return [{ folder, answered, candidates }];
    });
    if (!folders.length) {
      return matches;
    }

    const ids = [...new Set(folders.flatMap((f) => f.candidates))];
    const addons = await this.modsById(ids);
    const latest = new Map(await Promise.all(addons.map(async (mod) =>
      [mod, await this.latestProcessedFiles(mod, installation.clientType)] as const)));
    // A candidate the fingerprint answer doesn't list: its records' stored
    // releases, one request for all of them.
    const answeredIds = new Set([...answer.exactMatches, ...answer.partialMatches].map((m) => String(m.id)));
    const stored = await this.filesById(
      records.filter((r) => !answeredIds.has(r.externalId) && ids.includes(r.externalId)).flatMap((r) => r.installedExternalReleaseId ?? []),
    );

    for (const { folder, answered, candidates } of folders) {
      const reported = candidates.flatMap((id): ScanMatch[] => {
        const mod = addons.find((a) => String(a.id) === id);
        const compatible = (mod && latest.get(mod)) ?? [];
        // A record's addon with no release for this client is still graded
        // (Zbartender for Retail, its folder replaced by Zbartender Forever's).
        const listed = compatible.length || !records.some((r) => r.externalId === id)
          ? compatible
          : [...(mod?.latestFiles ?? [])].sort((a, b) => b.id - a.id);
        const addon = mod && listed.length ? this.toSearchResult(mod, listed) : undefined;
        const latestFile = addon?.files?.[0];
        if (!mod || !addon || !latestFile) {
          return [];
        }
        const identified = answered.find((m) => String(m.id) === id);
        // Whether a release is on disk doesn't depend on the client it's for.
        const releases = [...stored.filter((f) => String(f.modId) === id), ...mod.latestFiles.filter((f) => !listed.includes(f))]
          .map((f) => this.toFile(mod, f));
        return [{
          addon,
          latestFile,
          ...(identified ? { installedFile: this.toFile(mod, identified.file) } : {}),
          ...(releases.length ? { releases } : {}),
        }];
      });
      const [match, ...others] = reported;
      if (match) {
        matches.set(folder.name, others.length ? { ...match, candidates: others } : match);
      }
    }
    return matches;
  }

  /**
   * CurseForge's answer for the folders' fingerprints. Empty when the
   * request fails or CurseForge's index is rebuilding; the project ids
   * still match.
   */
  private async fingerprintAnswer(folders: AddonFolder[]): Promise<{ exactMatches: CfFingerprintMatch[]; partialMatches: CfFingerprintMatch[] }> {
    const none = { exactMatches: [], partialMatches: [] };
    const fingerprints = [...new Set(folders.flatMap((folder) => folder.scanResults?.curseforge?.fingerprintNum ?? []))];
    if (!fingerprints.length) {
      return none;
    }
    let data: CfFingerprintMatchesResponse["data"] | undefined;
    try {
      const response = await this.withKey((auth) =>
        this.network.postJson<CfFingerprintMatchesResponse>(`${this.baseUrl}/fingerprints/1`, {
          ...auth,
          body: { fingerprints },
        }),
      );
      data = response?.data;
    } catch (err) {
      console.error(`[curseforge] fingerprint match failed: ${String(err)}`);
      return none;
    }
    if (!data || data.isCacheBuilt === false) {
      console.error("[curseforge] fingerprint index not built; matching by project id only");
      return none;
    }
    return { exactMatches: data.exactMatches ?? [], partialMatches: data.partialMatches ?? [] };
  }

  /**
   * What CurseForge has of the ids in `body`. It leaves out the ids it
   * doesn't know, and answers 404 when it knows none of them.
   */
  private async batchById<T>(path: string, body: Record<string, number[]>): Promise<T[]> {
    let response: { data?: T[] };
    try {
      response = await this.withKey((auth) => this.network.postJson<{ data?: T[] }>(`${this.baseUrl}${path}`, {
        ...auth,
        body,
      }));
    } catch (err) {
      if (err instanceof NetworkError && err.status === 404) {
        return [];
      }
      throw err;
    }
    if (!Array.isArray(response?.data)) {
      // Not an answer: read as an empty list, it would say every addon is gone.
      throw new ProviderError(PROVIDER_ID.Curse, "CurseForge's answer has no list");
    }
    return response.data;
  }

  /** The mods with these ids (`POST /v1/mods`), every latest file kept. */
  private modsById(ids: string[]): Promise<CfAddon[]> {
    return this.batchById<CfAddon>("/mods", { modIds: ids.map((id) => parseInt(id, 10)) });
  }

  /** The files with these ids (`POST /v1/mods/files`); nothing to ask, no request. */
  private async filesById(fileIds: string[]): Promise<CfFile[]> {
    const ids = [...new Set(fileIds)].filter((id) => /^\d+$/.test(id)).map((id) => parseInt(id, 10));
    if (!ids.length) {
      return [];
    }
    const files = await this.batchById<CfFile>("/mods/files", { fileIds: ids });
    return files.filter((f) => f.modId !== undefined);
  }

  override tocId(toc: Toc): string | undefined {
    return toc.curseProjectId;
  }

  override isValidAddonId(addonId: string): boolean {
    return /^\d+$/.test(addonId);
  }

  /**
   * Validate an API key against the CurseForge API (cheap endpoint;
   * the dedicated health-check — `isKeyCheckEndpoint: true` below is
   * what makes this specific 403 trustworthy, see
   * classifyCurseForgeError's own doc comment). Distinguishes
   * confirmed edge rejections from merely-inconclusive failures
   * (network/rate-limit/server issues) via the same classifier
   * CurseForgeAuthService uses, and gives an actionable hint — users
   * frequently paste the key *id* (a UUID) instead of the key itself.
   */
  override async testApiKey(apiKey: string): Promise<ApiKeyTestResult> {
    const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const uuidHint = UUID_RE.test(apiKey.trim())
      ? " UUID-shaped values are unusual for API keys — make sure you copied the key value itself."
      : "";
    try {
      await this.network.getJson(`${this.baseUrl}/games`, {
        headers: { "X-Api-Key": apiKey.trim() },
        trustedHostsForHeaders: CURSEFORGE_TRUSTED_HOSTS,
        query: { pageSize: "1" },
      });
    } catch (err) {
      const code = err instanceof NetworkError ? err.status ?? null : null;
      const evidence = classifyCurseForgeError(err, true);
      if (evidence === "invalid_key") {
        return {
          ok: false,
          httpStatus: code,
          message: `CurseForge rejected this key (${code}).${uuidHint} Verified on-device: even real browsers get 403 for keys CurseForge's edge does not accept, so this is a key problem, not a network one.`,
          confirmed: true,
        };
      }
      return {
        ok: false,
        httpStatus: code,
        message: `Could not verify this key right now: ${err instanceof Error ? err.message : String(err)}. This may be a temporary network or CurseForge issue rather than an invalid key.`,
        confirmed: false,
      };
    }

    // Authenticating is not enough: CurseForge can accept a key yet withhold
    // downloads (`downloadUrl: null` on every file). A key that can download
    // nothing, officially or through websiteDownloadUrl(), counts as invalid,
    // so the UI offers the other key source.
    const downloadCapability = await this.testDownloadCapability(apiKey);
    if (downloadCapability === "failed") {
      return {
        ok: false,
        httpStatus: null,
        message:
          "This key is accepted by CurseForge, but neither the official download link nor the public-website fallback works for a real addon file right now — installs will fail. This usually means the key hasn't been granted (or has lost) third-party distribution access.",
        confirmed: true,
      };
    }
    return { ok: true, httpStatus: 200, message: "Key accepted by CurseForge." };
  }

  /**
   * Picks the single most popular WoW addon right now (self-selecting,
   * not a hardcoded id, so this never depends on one specific addon
   * staying available forever) and verifies a real download URL for it
   * resolves to something actually reachable — the official
   * `downloadUrl` if present, otherwise the `websiteDownloadUrl()`
   * fallback. A HEAD probe only, never downloads the actual file.
   */
  private async testDownloadCapability(apiKey: string): Promise<"ok" | "failed" | "inconclusive"> {
    try {
      const search = await this.network.getJson<CfSearchModsResponse>(`${this.baseUrl}/mods/search`, {
        headers: { "X-Api-Key": apiKey.trim() },
        trustedHostsForHeaders: CURSEFORGE_TRUSTED_HOSTS,
        query: {
          gameId: "1",
          classId: String(WOW_ADDONS_CLASS_ID),
          sortField: "2",
          sortOrder: "desc",
          pageSize: "1",
        },
      });
      const addon = search?.data?.[0];
      const file = addon?.latestFiles?.[0];
      if (!addon || !file) {
        return "inconclusive";
      }
      if (file.downloadUrl) {
        return "ok";
      }
      return await this.network.headOk(websiteDownloadUrl(addon.id, file.id), {
        trustedHostsForHeaders: CURSEFORGE_TRUSTED_HOSTS,
      });
    } catch (err) {
      return classifyCurseForgeError(err, false) === "invalid_key" ? "failed" : "inconclusive";
    }
  }

  /**
   * Details modal Description: GET /v1/mods/{id}/description — the
   * real client's own data source, not guessed from the public docs
   * alone. Returns the full HTML
   * description (richer than `summary`, which is the short plain-text
   * blurb already used elsewhere). An empty string is a genuine "no
   * description" — distinct from a thrown NetworkError, which the
   * caller must not collapse into the same state (CurseForge's Featured
   * endpoint returning 403 for an otherwise-valid key is the same class
   * of pitfall: a failure response must never be read as "no content").
   *
   * Returned raw, not flattened through richTextToPlain: the frontend
   * only used to render this as a plain React string child, so there
   * was nowhere for real markup to go, but it's since gained a real
   * Markdown/HTML renderer (src/markdown.ts, DOMPurify-sanitized) that
   * `marked` passes raw HTML blocks straight through to (`marked.parse
   * ("<p>x</p>")` returns `<p>x</p>` unchanged), so returning the real
   * HTML here now renders correctly instead of needing to be thrown
   * away first.
   */
  override async getDescription(addonId: string): Promise<string | undefined> {
    const response = await this.withKey((auth) => this.network.getJson<CfDescriptionResponse>(
      `${this.baseUrl}/mods/${addonId}/description`,
      auth,
    ));
    return response?.data ?? "";
  }

  /**
   * Details modal Changelog: GET /v1/mods/{id}/files/{fileId}/changelog,
   * same source as Description, for the CHANGELOG_ENTRY_COUNT most recent
   * compatible files. File ids aren't known to callers (SearchResult only
   * carries the addon id) — resolve the installation's compatible files
   * (newest first) via the same authoritative path getById already uses,
   * rather than duplicating that resolution logic here. See
   * getDescription's comment on returning raw HTML.
   */
  override async getChangelog(addonId: string, installation: WowInstallation): Promise<string | undefined> {
    const result = await this.getById(addonId, installation);
    // files[] is stable-first, not newest-first (see toSearchResult), so
    // order by file id here to get the genuinely most recent releases.
    const files = (result?.files ?? [])
      .filter((f) => f.externalId)
      .sort((a, b) => parseInt(b.externalId!, 10) - parseInt(a.externalId!, 10))
      .slice(0, CHANGELOG_ENTRY_COUNT);
    if (!files.length) {
      return "";
    }
    const bodies = await Promise.all(
      files.map(async (file) => {
        const response = await this.withKey((auth) => this.network.getJson<CfChangelogResponse>(
          `${this.baseUrl}/mods/${addonId}/files/${file.externalId}/changelog`,
          auth,
        ));
        return response?.data ?? "";
      }),
    );
    return composeChangelog(
      files.map((file, i) => ({
        title: file.version,
        channelType: file.channelType,
        releaseDate: file.releaseDate,
        body: bodies[i],
      })),
    );
  }

  /**
   * Uses the same `keyProvider()` every other method here reads from,
   * plus the same `trustedHostsForHeaders` allowlist, so a redirect
   * during the actual file download can never carry this key to an
   * untrusted host either. Download success/failure is deliberately
   * NOT fed back into auth-state reporting — a failed download is far
   * more likely a CDN/network issue, unrelated to API authentication,
   * than proof the key itself is bad, and DownloadService/
   * AddonInstaller have no hook back into this provider's outcome
   * reporting to begin with.
   */
  override getDownloadAuth(): Promise<DownloadAuth | undefined> {
    if (!this.isConfigured()) {
      return Promise.resolve(undefined);
    }
    return Promise.resolve({
      headers: { "X-Api-Key": this.keyProvider()! },
      trustedHostsForHeaders: CURSEFORGE_TRUSTED_HOSTS,
    });
  }

  // ---- mapping ----

  /** One CurseForge file as a release of `mod`. */
  private toFile(mod: Pick<CfAddon, "id" | "name">, f: CfFile): AddonSearchResultFile {
    return {
      channelType: channelForReleaseType(f.releaseType),
      version: curseForgeFileVersion(f.displayName, f.fileDate, mod.name),
      downloadUrl: f.downloadUrl ?? websiteDownloadUrl(mod.id, f.id),
      folders: (f.modules ?? []).map((m) => m.name),
      ...folderFingerprints(f),
      gameVersion: f.gameVersions[0] ?? "",
      // The full per-file list (CurseForge wire field): a multi-flavor
      // release targets retail and classic versions at once.
      gameVersions: f.gameVersions.length > 1 ? f.gameVersions : undefined,
      // Which client each listed version belongs to, from CurseForge's
      // own type ids — never guessed from the version number.
      gameVersionClients: gameVersionClients(f),
      releaseDate: f.fileDate,
      // CurseForge relationType: 1 embedded library, 2 optional, 3
      // required (4 tool, 5 incompatible, 6 include are not kept). Only
      // required ones are installed along (AddonService); the others are
      // shown on the Details Relationships page (WF-11).
      dependencies: (f.dependencies ?? []).flatMap((d) => {
        const type = CF_RELATION[d.relationType];
        return type ? [{ externalAddonId: String(d.modId), type }] : [];
      }),
      externalId: String(f.id),
    };
  }

  private toSearchResult(addon: CfAddon, files: CfFile[]): AddonSearchResult | undefined {
    try {
      const searchResultFiles: AddonSearchResultFile[] = files.map((f) => this.toFile(addon, f));
      // stable first, then newest file id — so files[0] equals upstream's
      // getLatestFile(Stable) which the engine's update flow expects
      searchResultFiles.sort(
        (a, b) =>
          a.channelType - b.channelType ||
          parseInt(b.externalId ?? "0", 10) - parseInt(a.externalId ?? "0", 10),
      );
      return {
        author: addon.authors
          .map((a) => a.name)
          .filter((n) => !n.toLowerCase().startsWith("_forgeuser"))
          .join(", "),
        externalId: String(addon.id),
        name: addon.name,
        thumbnailUrl: addon.logo?.thumbnailUrl ?? "",
        externalUrl: addon.links?.websiteUrl ?? "",
        providerName: this.name,
        files: searchResultFiles,
        downloadCount: addon.downloadCount,
        favoriteCount: addon.favoriteCount,
        summary: addon.summary,
        screenshots: (addon.screenshots ?? []).map((s) => ({
          url: s.url,
          thumbnailUrl: s.thumbnailUrl,
          title: s.title,
        })),
      };
    } catch (err) {
      console.error(`[curseforge] failed to map addon ${addon.id}: ${String(err)}`);
      return undefined;
    }
  }
}
