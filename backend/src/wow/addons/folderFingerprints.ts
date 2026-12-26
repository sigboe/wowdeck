/**
 * The folder fingerprints a scan's providers match by (AddonProvider
 * .scanFingerprint): each kind is computed once per folder, before the
 * providers scan, and only when a usable provider asks for it. WowUp Hub
 * matches by WowUp's md5 fingerprint, CurseForge by its murmur2 one.
 */

import type { AddonFolder, AddonScanResult } from "../models";
import { computeCurseFingerprints } from "./CurseFingerprintScanner";
import { computeWowUpFingerprints } from "./FingerprintScanner";

const SCANNERS: Record<AddonScanResult["source"], (folders: AddonFolder[]) => Promise<void>> = {
  wowup: computeWowUpFingerprints,
  curseforge: computeCurseFingerprints,
};

/** Attach each fingerprint kind in `kinds` to the folders (AddonFolder.scanResults). */
export async function computeFingerprints(folders: AddonFolder[], kinds: Iterable<AddonScanResult["source"]>): Promise<void> {
  for (const kind of new Set(kinds)) {
    await SCANNERS[kind](folders);
  }
}
