/**
 * Record ownership after a scan (project-owned): which record owns each
 * scanned folder a source matched, and what the scan changes in the
 * installation's records. The scan picks the source for each folder
 * (AddonService.scanInstallation, folderOwnership.ts); this decides which
 * record the match lands on, the record to create when none fits, and the
 * folder state. It reads plain data and returns the changes as data; the
 * addon service writes them.
 */
import type { AddonFolder, WowAddon, WowInstallation } from "../models";
import { newAddonRecord } from "../models";
import { AddonChannelType } from "../types";
import type { Toc } from "../toc/toc";
import type { ScanMatch } from "../providers/addon-provider";
import { getTocForGameType2 } from "../utils/toc";
import { retainsFolder } from "../tsm/TradeSkillMasterFolders";
import type { AddonPatch, AddonRecord } from "./AddonRecords";
import { folderStatePatch } from "./wire";

/** What a scan's record changes need to know about a source (the provider registry's entry). */
export interface OwnershipSource {
  name: string;
  /** The folders the source owns (AddonProvider.ownedFolders). */
  ownedFolders: readonly string[];
  /** The source's own form of a TOC version (AddonProvider.normalizeVersion). */
  normalizeVersion?(version: string): string;
}

export interface OwnershipInput {
  installation: Pick<WowInstallation, "id" | "clientType">;
  /** The folders in AddOns, as the scan read them. */
  folders: readonly AddonFolder[];
  /** The installation's records. */
  records: readonly AddonRecord[];
  /** Each matched folder's match: the one source the scan chose for it. */
  matches: ReadonlyMap<string, ScanMatch>;
  /** Every registered source, usable or not. */
  sources: readonly OwnershipSource[];
}

/** The record changes a scan makes: one merged patch per changed record, and the records to create. */
export interface OwnershipChanges {
  patches: { id: string; patch: AddonPatch }[];
  create: WowAddon[];
}

/**
 * Whether an incoming scan match takes a record over from another source:
 * a match of a source that owns folders, replacing a record that isn't its
 * own. The record keeps its ID and the user's choices; its source, release
 * and archive identity become the match's.
 */
export function takesOverRecord(
  incoming: ScanMatch,
  recordProvider: string | undefined,
  sources: readonly Pick<OwnershipSource, "name" | "ownedFolders">[],
): boolean {
  const name = incoming.addon.providerName;
  return name !== recordProvider && sources.some((p) => p.name === name && p.ownedFolders.length > 0);
}

/** An addon's identity across sources: its source and that source's id. */
function addonKey(addon: { providerName?: string; externalId?: string }): string {
  return `${addon.providerName}:${addon.externalId}`;
}

/** The record changes a scan makes (see the module header). */
export function ownershipChanges({ installation, folders, records, matches, sources }: OwnershipInput): OwnershipChanges {
  // Two groups can land on the same record (folder overlap): each sees the
  // other's changes, and all of them are returned merged.
  const pending = new Map<string, AddonPatch>();
  const current = (record: AddonRecord): AddonRecord => ({ ...record, ...pending.get(record.id) });
  const change = (id: string, patch: AddonPatch) => pending.set(id, { ...pending.get(id), ...patch });
  const create: WowAddon[] = [];
  const normalized = (providerName: string, version: string): string | undefined =>
    sources.find((s) => s.name === providerName)?.normalizeVersion?.(version);

  // group matched folders by provider+externalId
  const groups = new Map<string, { folders: AddonFolder[]; match: ScanMatch }>();
  for (const folder of folders) {
    const match = matches.get(folder.name);
    if (!match) {
      continue;
    }
    const key = addonKey(match.addon);
    const group = groups.get(key);
    if (group) {
      group.folders.push(folder);
    } else {
      groups.set(key, { folders: [folder], match });
    }
  }
  // A provider may match only the folder carrying its id (a TOC project id
  // sits in the main folder alone), while the release installs more: claim
  // the other folders it lists that are on disk and matched by no one else
  // (DEVICE 2026-10-21: Raider.IO's 15 RaiderIO_DB_* folders were listed as
  // unmanaged). Ignored folders (git checkouts, Raider.IO client) and
  // folders another addon's record owns stay out.
  const folderByName = new Map(folders.map((f) => [f.name, f]));
  const claimed = new Set(matches.keys());
  for (const [key, group] of groups) {
    const release = group.match.installedFile ?? group.match.latestFile;
    for (const name of release.folders) {
      const folder = folderByName.get(name);
      const ownedByOther = records.some(
        (r) => addonKey(r) !== key && r.installedFolderList?.includes(name),
      );
      if (folder && !claimed.has(name) && !ownedByOther && folder.ignoreReason === undefined) {
        claimed.add(name);
        group.folders.push(folder);
      }
    }
  }

  for (const [key, { folders: groupFolders, match }] of groups) {
    const folderNames = groupFolders.map((f) => f.name);
    const found =
      records.find((r) => addonKey(r) === key) ??
      records.find((r) => current(r).installedFolderList?.some((f) => folderNames.includes(f)));

    const toc = pickToc(installation, groupFolders);

    if (found) {
      const existing = current(found);
      const retainedFolders = (existing.installedFolderList ?? []).filter((name) => retainsFolder(match, name, matches));
      const installedFolderList = [...new Set([...folderNames, ...retainedFolders])];
      const takesOver = takesOverRecord(match, existing.providerName, sources);
      change(existing.id, {
        ...(takesOver
          ? { providerName: match.addon.providerName, externalId: match.addon.externalId,
              installedExternalReleaseId: undefined, downloadUrl: match.latestFile.downloadUrl,
              latestVersion: match.latestFile.version, externalLatestReleaseId: match.latestFile.externalId,
              dependencies: match.latestFile.dependencies ?? [], installedArchiveHash: undefined }
          : {}),
        // The files say which release is on disk: that replaces what
        // the record knew, as when another tool updated the folders.
        // Only the record's own source's: another source's release id
        // means nothing to it (TradeSkillMaster's folder is a
        // CurseForge release too).
        ...(match.installedFile && (takesOver || match.addon.providerName === existing.providerName)
          ? { installedExternalReleaseId: match.installedFile.externalId }
          : {}),
        installedFolderList,
        installedFolders: installedFolderList.join(", "),
        installedVersion: normalized(match.addon.providerName, toc?.version ?? existing.installedVersion ?? "") ?? toc?.version ?? existing.installedVersion,
        name: match.addon.name || existing.name,
        author: match.addon.author ?? existing.author,
        thumbnailUrl: match.addon.thumbnailUrl ?? existing.thumbnailUrl,
        externalUrl: match.addon.externalUrl ?? existing.externalUrl,
        updatedAt: Date.now(),
      });
    } else {
      const record = scannedAddonRecord(match, installation, groupFolders, toc);
      record.installedVersion = normalized(match.addon.providerName, record.installedVersion ?? "") ?? record.installedVersion;
      create.push(record);
    }
  }

  const present = new Set(folders.map((f) => f.name));
  for (const record of records) {
    const patch = folderStatePatch(current(record), present);
    if (patch) {
      change(record.id, patch);
    }
  }
  return { patches: [...pending].map(([id, patch]) => ({ id, patch })), create };
}

/** The TOC a group's record takes its version from: the first of its folders' for the client. */
function pickToc(installation: Pick<WowInstallation, "clientType">, folders: readonly AddonFolder[]): Toc | undefined {
  for (const folder of folders) {
    const toc = getTocForGameType2(folder, installation.clientType);
    if (toc) {
      return toc;
    }
  }
  return undefined;
}

/** A new record for an unmanaged addon a provider matched (folders: its matched folders). */
export function scannedAddonRecord(
  match: ScanMatch,
  installation: Pick<WowInstallation, "id">,
  folders: readonly AddonFolder[],
  toc: Toc | undefined,
): WowAddon {
  const { addon, latestFile, installedFile } = match;
  const folderNames = folders.map((f) => f.name);
  return newAddonRecord({
    channelType: AddonChannelType.Stable,
    installationId: installation.id,
    providerName: addon.providerName,
    externalId: addon.externalId,
    externalUrl: addon.externalUrl,
    name: addon.name,
    author: addon.author,
    thumbnailUrl: addon.thumbnailUrl,
    summary: addon.summary,
    downloadCount: addon.downloadCount,
    gameVersion: toc?.interface.join(", "),
    installedAt: folders[0]?.fileStats?.birthtimeMs,
    installedFolderList: folderNames,
    installedFolders: folderNames.join(", "),
    installedVersion: toc?.version ?? installedFile?.version ?? "",
    installedExternalReleaseId: installedFile?.externalId,
    downloadUrl: latestFile.downloadUrl,
    latestVersion: latestFile.version,
    externalLatestReleaseId: latestFile.externalId,
    dependencies: latestFile.dependencies ?? [],
    releasedAt: latestFile.releaseDate ? new Date(latestFile.releaseDate).getTime() : undefined,
    updatedAt: Date.now(),
    ...(match.library ? { isDependency: true } : {}),
  });
}
