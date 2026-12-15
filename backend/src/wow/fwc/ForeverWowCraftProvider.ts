/**
 * The ForeverWowCraft source's addon provider (project-owned): the GitHub
 * provider fixed to the ForeverWowCraft/ForeverWowCraft-Helper repository,
 * whose releases carry the helper application and the scanner addon side by
 * side. It takes only the scanner's asset, answers only for the Forever
 * client, and is never searched or listed: the ForeverWowCraft destination
 * offers the scanner. Release reading, the token, rate limits, the digest
 * check and the install transaction stay the shared GitHub code.
 */
import { FWC_SCANNER_ID, PROVIDER_ID } from "../../api/providers";
import { ValidationError } from "../errors";
import type { AddonFolder, AddonSearchResult, WowInstallation } from "../models";
import type { NetworkClient } from "../net/network";
import type { GetAllResult, ScanMatch } from "../providers/addon-provider";
import type { Toc } from "../toc/toc";
import { GitHubProvider } from "../providers/github/GitHubProvider";
import type { GhRelease, GhReleaseAsset } from "../providers/github/github-models";
import { WowClientType, type AddonProviderType } from "../types";

export { FWC_SCANNER_ID };
/** The scanner addon's folder. */
export const FWC_SCANNER_FOLDER = "ForeverWowCraftScanner";
/** The folder the official helper writes routes, prices and lists into (the Plans library, #476). */
export const FWC_PLANS_FOLDER = "ForeverWowCraftPlans";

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

/** The scanner's `.toc`: its title is "ForeverWowCraft Scanner" (colour codes already stripped). */
const isScannerToc = (toc: Toc) => toc.title?.replace(/\s+/g, "").toLowerCase() === "foreverwowcraftscanner";

export class ForeverWowCraftProvider extends GitHubProvider {
  override name: AddonProviderType = PROVIDER_ID.ForeverWowCraft;
  // Off until the player turns it on through the consent dialog.
  override enabled = false;
  // A toggle in Options' Helpers section, unlike GitHub's.
  override allowEdit = true;
  override ownedFolders = [FWC_SCANNER_FOLDER, FWC_PLANS_FOLDER];

  constructor(
    network: NetworkClient,
    tokenProvider: () => string | undefined,
    /** Whether the player accepted the consent dialog (settings foreverWowCraftConsentAt). */
    private consented: () => boolean,
  ) {
    super(network, tokenProvider, pickScannerAsset);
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
    return addonId === FWC_SCANNER_ID;
  }

  /** The scanner for a Forever installation; nothing for any other client. */
  override async getById(addonId: string, installation: WowInstallation): Promise<AddonSearchResult | undefined> {
    if (!isForever(installation) || !this.isValidAddonId(addonId)) {
      return undefined;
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
    const folder = folders.find((f) => f.name === FWC_SCANNER_FOLDER && f.tocs.some(isScannerToc));
    if (!folder || !isForever(installation)) {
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
    return isForever(installation) ? super.getAll(installation, addonIds) : Promise.resolve({ searchResults: [], errors: [] });
  }

  override normalizeVersion(version: string): string {
    return version.replace(/^v/i, "");
  }
}
