/**
 * The Plans library (GLOSSARY), ForeverWowCraftPlans (project-owned, adapted
 * from ForeverWowCraft-Helper v1.8.12, addon/ForeverWowCraftPlans/
 * ForeverWowCraftPlans.toc and fwchelper/scan.py: install_addon, MIT): the
 * folder the scanner reads its routes, freshness and lists from. Nobody
 * publishes it: the official helper makes it, and so does WoWDeck, as an
 * archive its ForeverWowCraft source installs as a library of the scanner.
 *
 * The archive holds upstream's `.toc` (the Interface line taken from the
 * installed scanner's) and Plans.lua, Fresh.lua and Queue.lua: WoWDeck's kept
 * copy of each when it has one, else the scanner's own stub.
 *
 * Changes from upstream: the folder is installed through the addon
 * service's library rules (an existing folder is never replaced; once the
 * scanner is removed, the library stays until the player removes it), and a
 * file neither kept nor stubbed is written as a comment, so it sets nothing
 * the scanner set first.
 */
import { createHash } from "node:crypto";
import { join } from "node:path";
import { zipSync } from "fflate";
import { readFile } from "../fs/disk";
import { writeFileAtomic } from "../fs/safe-fs";
import { getAddonsPath } from "../installation/InstallationDetector";
import type { WowInstallation } from "../models";
import { PORTED_FROM } from "./plans";
import { FWC_PLANS_ID } from "../../api/providers";

/** The scanner's folder (ForeverWowCraftProvider re-exports it). */
export const FWC_SCANNER_FOLDER = "ForeverWowCraftScanner";
/** The Plans library's folder, and its id with the ForeverWowCraft source. */
export const FWC_PLANS_FOLDER = FWC_PLANS_ID;
/** What WoWDeck writes into the Plans library, and keeps a copy of. */
export const PLANS_FILES = ["Plans.lua", "Fresh.lua", "Queue.lua"] as const;
/** The download address of a generated library: no network address, the installation's id after it. */
const GENERATED = "wowdeck-generated:ForeverWowCraftPlans/";

/** Upstream's Interface line, for a scanner whose `.toc` can't be read. */
const UPSTREAM_INTERFACE = "16001, 11509, 120100";

/** ForeverWowCraftPlans.toc as upstream ships it, with the scanner's Interface line. */
export function plansToc(interfaceLine: string): string {
  return [
    `## Interface: ${interfaceLine}`,
    "## Title: ForeverWowCraft Plans",
    "## Notes: What the helper on this PC fetched for ForeverWowCraft Scanner: the routes /fwc shows, the lists to scan, and when each auction house was last scanned. Written by the helper; nothing to set. Never on CurseForge: an update of the scanner there leaves this folder alone.",
    "## Author: ForeverWowCraft",
    `## Version: ${PORTED_FROM}`,
    `## Dependencies: ${FWC_SCANNER_FOLDER}`,
    "## IconTexture: Interface\\AddOns\\ForeverWowCraftScanner\\icon",
    "",
    ...PLANS_FILES,
    "",
  ].join("\n");
}

/**
 * Where WoWDeck keeps an installation's files (plugin data): the kept copies,
 * what it last fetched from the site, and the generated archive.
 */
export function keptDir(root: string, installationId: string): string {
  const name = /^[A-Za-z0-9_-]{1,64}$/.test(installationId)
    ? installationId
    : createHash("sha256").update(installationId).digest("hex").slice(0, 32);
  return join(root, name);
}

const readText = (path: string) => readFile(path, "utf8").then((text) => text, () => null);

export class PlansLibrary {
  constructor(
    /** The kept files' root, `<plugin data>/foreverwowcraft`. */
    private root: string,
    private installations: () => WowInstallation[],
  ) {}

  /** The download address of an installation's generated library. */
  downloadUrl(installation: WowInstallation): string {
    return `${GENERATED}${installation.id}`;
  }

  /** Whether `downloadUrl` names a generated library. */
  generates(downloadUrl: string): boolean {
    return downloadUrl.startsWith(GENERATED);
  }

  /** Make the library's archive for the installation `downloadUrl` names; its path. */
  async archive(downloadUrl: string): Promise<string> {
    const id = downloadUrl.slice(GENERATED.length);
    const installation = this.installations().find((i) => i.id === id);
    if (!this.generates(downloadUrl) || !installation) {
      throw new Error("No such installation for the Plans library");
    }
    const scanner = join(getAddonsPath(installation), FWC_SCANNER_FOLDER);
    const toc = await readText(join(scanner, `${FWC_SCANNER_FOLDER}.toc`));
    const interfaceLine = toc?.match(/^## Interface:[ \t]*(.+?)[ \t]*\r?$/m)?.[1] ?? UPSTREAM_INTERFACE;
    const kept = keptDir(this.root, installation.id);
    const files: Record<string, Uint8Array> = {
      [`${FWC_PLANS_FOLDER}/${FWC_PLANS_FOLDER}.toc`]: new TextEncoder().encode(plansToc(interfaceLine)),
    };
    for (const name of PLANS_FILES) {
      const text =
        (await readText(join(kept, name))) ??
        (await readText(join(scanner, name))) ??
        `-- Nothing here yet: WoWDeck writes ${name} when it has something for the scanner.\n`;
      files[`${FWC_PLANS_FOLDER}/${name}`] = new TextEncoder().encode(text);
    }
    const path = join(kept, `${FWC_PLANS_FOLDER}.zip`);
    await writeFileAtomic(path, zipSync(files));
    return path;
  }
}
