/**
 * The ForeverWowCraft source's addon provider (project-owned): the GitHub
 * provider fixed to the ForeverWowCraft/ForeverWowCraft-Helper repository,
 * whose releases carry the helper application and the scanner addon side by
 * side. It takes only the scanner's asset, answers only for the Forever
 * client, and is never searched or listed: the ForeverWowCraft destination
 * offers the scanner. Its requests name WoWDeck in their User-Agent. Release
 * reading, the token, rate limits, the digest check and the install
 * transaction stay the shared GitHub code.
 */
import { FWC_PLANS_ID, FWC_SCANNER_ID, PROVIDER_ID } from "../../api/providers";
import { ValidationError } from "../errors";
import type { AddonFolder, AddonSearchResult, WowInstallation } from "../models";
import type { NetworkClient } from "../net/network";
import type { GetAllResult, ScanMatch } from "../providers/addon-provider";
import type { Toc } from "../toc/toc";
import { GitHubProvider } from "../providers/github/GitHubProvider";
import type { GhRelease, GhReleaseAsset } from "../providers/github/github-models";
import { AddonChannelType, AddonDependencyType, WowClientType, type AddonProviderType } from "../types";
import { PORTED_FROM } from "./plans";
import { FWC_PLANS_FOLDER, FWC_SCANNER_FOLDER, type PlansLibrary } from "./plansLibrary";

export { FWC_PLANS_FOLDER, FWC_PLANS_ID, FWC_SCANNER_FOLDER, FWC_SCANNER_ID };
/** Details' Description of the Plans library (GLOSSARY: Plans library), which nobody publishes. */
const PLANS_DESCRIPTION =
  "ForeverWowCraftPlans is a library WoWDeck makes on your Deck for ForeverWowCraftScanner. The " +
  "scanner needs it, so WoWDeck installs the two together.\n\n" +
  "It holds what the scanner reads from ForeverWowCraft: routes and prices, how fresh each auction " +
  "house's data is, and the lists of items to scan. WoWDeck fetches them and writes the library " +
  "anew when they change. Nobody publishes it, so it has no releases and no changelog.";

/** The generated library's one release: it never updates from the source. */
const PLANS_RELEASE = "generated";

/** The scanner's release asset, `ForeverWowCraftScanner-<version>.zip`; never the helper's zip or installers. */
const SCANNER_ASSET = /^ForeverWowCraftScanner-\d+(?:\.\d+)*\.zip$/;

/** The scanner's asset in a release, for the Forever client only. */
export function pickScannerAsset(
  release: GhRelease,
  _releaseJson: unknown,
  clientType: WowClientType,
): GhReleaseAsset | undefined {
  return clientType === WowClientType.Forever ? release.assets.find((a) => SCANNER_ASSET.test(a.name)) : undefined;
}

const isForever = (installation: WowInstallation) => installation.clientType === WowClientType.Forever;

/** A `.toc` whose title is `name` spelt with spaces or none (colour codes already stripped). */
const titled = (name: string) => (toc: Toc) => toc.title?.replace(/\s+/g, "").toLowerCase() === name.toLowerCase();
const isScannerToc = titled(FWC_SCANNER_FOLDER);
const isPlansToc = titled(FWC_PLANS_FOLDER);

export class ForeverWowCraftProvider extends GitHubProvider {
  override name: AddonProviderType = PROVIDER_ID.ForeverWowCraft;
  // Off until the player turns it on through the consent dialog.
  override enabled = false;
  // A toggle in Options' Helpers section, unlike GitHub's.
  override allowEdit = true;
  override ownedFolders = [FWC_SCANNER_FOLDER, FWC_PLANS_FOLDER];
  // The project writes no release notes: the Changelog still names each release.
  protected override listsReleasesWithoutNotes = true;

  constructor(
    network: NetworkClient,
    tokenProvider: () => string | undefined,
    /** Whether the player accepted the consent dialog (settings foreverWowCraftConsentAt). */
    private consented: () => boolean,
    /** "WoWDeck/<plugin version> (Steam Deck)": on every request to GitHub, as on the pipe's and the site's. */
    userAgent: string,
    /** The Plans library the scanner requires; without it the scanner lists none. */
    private plansLibrary?: PlansLibrary,
  ) {
    super(network, tokenProvider, pickScannerAsset, userAgent);
  }

  /** On needs consent: foreverwowcraft.acceptConsent stores it first. */
  override onEnable(): Promise<void> {
    return this.consented()
      ? Promise.resolve()
      : Promise.reject(new ValidationError("Agree to what ForeverWowCraft shares before turning it on"));
  }

  /** Usable only with consent, whatever the stored on/off list says. */
  override isConfigured(): boolean {
    return this.consented();
  }

  override isValidAddonId(addonId: string): boolean {
    return addonId === FWC_SCANNER_ID || (addonId === FWC_PLANS_ID && !!this.plansLibrary);
  }

  /**
   * The scanner for a Forever installation, with the Plans library as a
   * required library, or the Plans library itself; neither has a release
   * for any other client.
   */
  override async getById(addonId: string, installation: WowInstallation): Promise<AddonSearchResult | undefined> {
    if (!this.isValidAddonId(addonId)) {
      return undefined;
    }
    if (!isForever(installation)) {
      const name = addonId === FWC_PLANS_ID ? FWC_PLANS_FOLDER : FWC_SCANNER_FOLDER;
      return { externalId: addonId, name, author: "ForeverWowCraft", providerName: this.name, externalUrl: "", files: [] };
    }
    if (addonId === FWC_PLANS_ID) {
      return this.#plansResult(installation);
    }
    const result = await super.getById(addonId, installation);
    return (
      result && {
        ...result,
        name: FWC_SCANNER_FOLDER,
        files: result.files?.map((file) => ({
          ...file,
          // Tags are "v1.8.12"; the scanner's TOC says "1.8.12".
          version: this.normalizeVersion(file.version),
          folders: [FWC_SCANNER_FOLDER],
          dependencies: this.plansLibrary ? [{ externalAddonId: FWC_PLANS_ID, type: AddonDependencyType.Required }] : [],
        })),
      }
    );
  }

  /**
   * Adoption: a ForeverWowCraftScanner folder already on disk (installed by
   * hand, or copied from a computer with the official helper) whose `.toc`
   * title is the scanner's becomes this source's, with no download. The
   * addon service never offers it a developer copy.
   */
  override async scan(installation: WowInstallation, folders: AddonFolder[]): Promise<Map<string, ScanMatch>> {
    const matches = new Map<string, ScanMatch>();
    if (!isForever(installation)) {
      return matches;
    }
    // A Plans folder the official helper wrote (copied over, say) is adopted as the library, never replaced.
    const plans = folders.find((f) => f.name === FWC_PLANS_FOLDER && f.tocs.some(isPlansToc));
    if (plans && this.plansLibrary) {
      const addon = this.#plansResult(installation);
      const file = addon.files![0]!;
      matches.set(plans.name, { addon, latestFile: file, installedFile: file, library: true });
    }
    const folder = folders.find((f) => f.name === FWC_SCANNER_FOLDER && f.tocs.some(isScannerToc));
    if (!folder) {
      return matches;
    }
    const addon = await this.getById(FWC_SCANNER_ID, installation);
    const latestFile = addon?.files?.[0];
    if (addon && latestFile) {
      matches.set(folder.name, { addon, latestFile });
    }
    return matches;
  }

  override getAll(installation: WowInstallation, addonIds: string[]): Promise<GetAllResult> {
    return isForever(installation) ? super.getAll(installation, addonIds) : Promise.resolve({ searchResults: [], gone: addonIds });
  }

  /** The scanner's Description is the project's README; the Plans library's is WoWDeck's own. */
  override getDescription(addonId: string): Promise<string | undefined> {
    return addonId === FWC_PLANS_ID ? Promise.resolve(PLANS_DESCRIPTION) : super.getDescription(addonId);
  }

  /** The Plans library never has releases: Details shows no Changelog for it. */
  override getChangelog(addonId: string, installation: WowInstallation): Promise<string | undefined> {
    return addonId === FWC_PLANS_ID ? Promise.resolve(undefined) : super.getChangelog(addonId, installation);
  }

  /** The Plans library's archive, made from WoWDeck's kept files when it is installed. */
  override localArchive(downloadUrl: string): Promise<string> | undefined {
    return this.plansLibrary?.generates(downloadUrl) ? this.plansLibrary.archive(downloadUrl) : undefined;
  }

  /** The Plans library as this source lists it: one release that never changes, made on this Deck. */
  #plansResult(installation: WowInstallation): AddonSearchResult {
    return {
      externalId: FWC_PLANS_ID,
      name: FWC_PLANS_FOLDER,
      author: "ForeverWowCraft",
      providerName: this.name,
      externalUrl: "https://github.com/ForeverWowCraft/ForeverWowCraft-Helper",
      summary: "The routes, prices and lists WoWDeck fetches for ForeverWowCraftScanner",
      files: [
        {
          externalId: PLANS_RELEASE,
          channelType: AddonChannelType.Stable,
          version: PORTED_FROM,
          folders: [FWC_PLANS_FOLDER],
          gameVersion: "",
          downloadUrl: this.plansLibrary!.downloadUrl(installation),
          releaseDate: "",
        },
      ],
    };
  }

  override normalizeVersion(version: string): string {
    return version.replace(/^v/i, "");
  }
}
