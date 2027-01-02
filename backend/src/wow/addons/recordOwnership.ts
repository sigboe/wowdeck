/**
 * Record ownership after a scan (project-owned): which records own each
 * scanned folder a source matched, and what the scan changes in the
 * installation's records. The scan picks the source for each folder
 * (AddonService.scanInstallation, folderOwnership.ts); within that source,
 * the releases on disk decide (#500, ADR 0029). The source reports every
 * addon that may own a folder with its releases (ScanMatch.candidates).
 * Each release is graded against the folders' fingerprints (a present
 * release), every addon with a release on disk has a record, and a record
 * whose addon has nothing on disk moves to the addon whose release is on
 * its folders. A match whose releases list no fingerprints (a TOC project
 * id, TradeSkillMaster, a source with no fingerprint) lands on the record
 * keyed to it, then by folder overlap. This reads plain data and returns
 * the changes as data; the addon service writes them.
 */
import type { AddonFolder, AddonScanResult, AddonSearchResultFile, WowAddon, WowInstallation } from "../models";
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
  /** The fingerprint its releases list their folders by (AddonProvider.scanFingerprint); without one, none of its releases is graded. */
  scanFingerprint?: AddonScanResult["source"];
  /** The source's addon id a TOC names (AddonProvider.tocId). */
  tocId?(toc: Toc): string | undefined;
}

export interface OwnershipInput {
  installation: Pick<WowInstallation, "id" | "clientType">;
  /** The folders in AddOns, as the scan read them, fingerprints included. */
  folders: readonly AddonFolder[];
  /** The installation's records. */
  records: readonly AddonRecord[];
  /** Each matched folder's match: the one source the scan chose for it. */
  matches: ReadonlyMap<string, ScanMatch>;
  /** Every registered source, usable or not. */
  sources: readonly OwnershipSource[];
}

/** The record changes a scan makes. */
export interface OwnershipChanges {
  /** One merged patch per changed record. */
  patches: { id: string; patch: AddonPatch }[];
  create: WowAddon[];
  /** Records to delete: other addons' records own every folder they had. */
  remove: string[];
  /** Records whose kept previous version holds another addon's files now (moved or deleted): drop the copy (RollbackCache.dropPrevious). */
  dropPrevious: string[];
}

/** How much of a release is on disk: every folder with its fingerprint, some of them, or none. A folder name alone never counts. */
type Presence = "present" | "partly present" | "absent";

/**
 * A release graded against the disk. `fingerprintOf` gives a folder's
 * fingerprint, or undefined when the folder isn't there (or isn't the
 * source's to grade). A release that lists no fingerprints can't be graded.
 */
function releasePresence(
  release: Pick<AddonSearchResultFile, "folderFingerprints">,
  fingerprintOf: (folderName: string) => string | undefined,
): { presence: Presence; folders: string[] } | undefined {
  const listed = Object.entries(release.folderFingerprints ?? {});
  if (!listed.length) {
    return undefined;
  }
  const folders = listed.filter(([name, fingerprint]) => fingerprintOf(name) === fingerprint).map(([name]) => name);
  const presence = folders.length === listed.length ? "present" : folders.length ? "partly present" : "absent";
  return { presence, folders };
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

/** One addon the scan's source reported, with every release of it that may be on disk. */
interface Project {
  key: string;
  source: string;
  externalId: string;
  /** The addon, its latest release and library flag, as first reported. */
  match: ScanMatch;
  releases: AddonSearchResultFile[];
  /** Some release lists its folders' fingerprints, of the kind the source scans by. */
  graded: boolean;
  /** Its record's release lists no fingerprints (CurseForge is still processing it), and no other release is wholly on disk: the record's may be. */
  recordUngraded?: boolean;
  /** The release on disk: the best present or partly present one. */
  installed?: AddonSearchResultFile;
  /** The installed release is only partly present. */
  partly?: boolean;
  /** The installed release's folders on disk with its fingerprints, in disk order. */
  owned: string[];
}

/** The folders one record lands on, and the match it lands with. */
interface Group {
  key: string;
  match: ScanMatch;
  /** The addon's graded release on disk; undefined for a match whose release can't be graded or isn't there. */
  project?: Project;
  folders: AddonFolder[];
}

/** Every addon the matches report, each folder's candidates included, in folder order. */
function scannedProjects(folders: readonly AddonFolder[], matches: ReadonlyMap<string, ScanMatch>): Map<string, Project> {
  const projects = new Map<string, Project>();
  for (const folder of folders) {
    const match = matches.get(folder.name);
    for (const reported of match ? [match, ...(match.candidates ?? [])] : []) {
      const key = addonKey(reported.addon);
      const project = projects.get(key) ?? {
        key, source: reported.addon.providerName, externalId: reported.addon.externalId,
        match: reported, releases: [], graded: false, owned: [],
      };
      projects.set(key, project);
      // The release the files identified comes first: it wins a tie.
      for (const release of [reported.installedFile, ...(reported.releases ?? []), ...(reported.addon.files ?? [])]) {
        if (release && !project.releases.some((r) => r === release || (r.externalId !== undefined && r.externalId === release.externalId))) {
          project.releases.push(release);
        }
      }
    }
  }
  return projects;
}

const RANK: Record<Presence, number> = { present: 2, "partly present": 1, absent: 0 };

/** The record changes a scan makes (see the module header). */
export function ownershipChanges({ installation, folders, records, matches, sources }: OwnershipInput): OwnershipChanges {
  // Two groups can land on the same record (folder overlap): each sees the
  // other's changes, and all of them are returned merged.
  const pending = new Map<string, AddonPatch>();
  const current = (record: AddonRecord): AddonRecord => ({ ...record, ...pending.get(record.id) });
  const change = (id: string, patch: AddonPatch) => pending.set(id, { ...pending.get(id), ...patch });
  const create: WowAddon[] = [];
  const remove: string[] = [];
  const dropped: string[] = [];
  const sourceOf = (name: string | undefined) => sources.find((s) => s.name === name);
  const normalized = (providerName: string, version: string): string | undefined =>
    sourceOf(providerName)?.normalizeVersion?.(version);
  const folderByName = new Map(folders.map((f) => [f.name, f]));

  // Grade every reported release. A folder counts for a source when the
  // scan matched it to that source, or matched it to none and nothing keeps
  // it out of the scan (a git checkout, an ignored record's folder).
  const ignoredFolders = new Set(records.filter((r) => r.isIgnored).flatMap((r) => r.installedFolderList ?? []));
  const projects = scannedProjects(folders, matches);
  for (const project of projects.values()) {
    const kind = sourceOf(project.source)?.scanFingerprint;
    if (!kind) {
      continue;
    }
    const fingerprintOf = (name: string): string | undefined => {
      const folder = folderByName.get(name);
      const match = matches.get(name);
      const counts = match
        ? match.addon.providerName === project.source
        : folder?.ignoreReason === undefined && !ignoredFolders.has(name);
      return counts ? folder?.scanResults?.[kind]?.fingerprint : undefined;
    };
    let best: { release: AddonSearchResultFile; presence: Presence; folders: string[] } | undefined;
    for (const release of project.releases) {
      const graded = releasePresence(release, fingerprintOf);
      if (!graded) {
        continue;
      }
      project.graded = true;
      if (!best || RANK[graded.presence] > RANK[best.presence] ||
        (RANK[graded.presence] === RANK[best.presence] && graded.folders.length > best.folders.length)) {
        best = { release, ...graded };
      }
    }
    const recorded = records.find((r) => addonKey(r) === project.key)?.installedExternalReleaseId;
    project.recordUngraded = recorded !== undefined && best?.presence !== "present" &&
      project.releases.some((r) => r.externalId === recorded && !releasePresence(r, fingerprintOf));
    if (best && best.presence !== "absent" && !project.recordUngraded) {
      const hits = best.folders;
      project.installed = best.release;
      project.partly = best.presence === "partly present";
      project.owned = folders.filter((f) => hits.includes(f.name)).map((f) => f.name);
    }
  }
  // A partly present release whose every folder on disk another present
  // release of its source has (BugSack's copy of a standalone !BugGrabber)
  // gets no record of its own: only one it already has.
  for (const project of projects.values()) {
    const present = [...projects.values()].filter((p) => p !== project && p.source === project.source && p.installed && !p.partly);
    if (project.partly && !records.some((r) => addonKey(r) === project.key) &&
      project.owned.every((name) => present.some((p) => p.owned.includes(name)))) {
      project.installed = undefined;
      project.owned = [];
    }
  }
  const onDisk = [...projects.values()].filter((p) => p.installed);
  /** The addons of `source` whose release on disk has the folder: the choice between sources stays the scan's. */
  const owners = (folderName: string, source: string | undefined) =>
    onDisk.filter((p) => p.source === source && p.owned.includes(folderName));
  /** A record whose addon was graded and has nothing on disk. */
  const hasNothingOnDisk = (record: AddonRecord): boolean => {
    const project = projects.get(addonKey(record));
    return !record.isIgnored && !!project?.graded && !project.installed && !project.recordUngraded;
  };
  /** A folder's TOC names the addon. */
  const tocNames = (folder: AddonFolder, source: string | undefined, externalId: string | undefined): boolean =>
    folder.tocs.some((toc) => sourceOf(source)?.tocId?.(toc) === externalId);
  /** One of the record's folders has a TOC naming its addon: the author's TOC outranks the fingerprint answer. */
  const tocNamesRecord = (record: AddonRecord): boolean =>
    (record.installedFolderList ?? []).some((name) => {
      const folder = folderByName.get(name);
      return !!folder && tocNames(folder, record.providerName, record.externalId);
    });

  // The groups: a folder goes to every addon whose release on disk has it;
  // a folder no graded release has, to its match's addon.
  const groups = new Map<string, Group>();
  const join = (key: string, match: ScanMatch, folder: AddonFolder) => {
    const project = projects.get(key);
    const group = groups.get(key) ?? { key, match, project: project?.installed ? project : undefined, folders: [] };
    groups.set(key, group);
    group.folders.push(folder);
  };
  for (const folder of folders) {
    const match = matches.get(folder.name);
    // A folder no source matched counts for the release that has it (ignored ones never do).
    const own = match ? owners(folder.name, match.addon.providerName) : onDisk.filter((p) => p.owned.includes(folder.name));
    if (own.length) {
      own.forEach((p) => join(p.key, p.match, folder));
    } else if (match) {
      join(addonKey(match.addon), match, folder);
    }
  }
  // A provider may match only the folder carrying its id (a TOC project id
  // sits in the main folder alone), while the release installs more: claim
  // the other folders it lists that are on disk and matched by no one else
  // (DEVICE 2026-10-21: Raider.IO's 15 RaiderIO_DB_* folders were listed as
  // unmanaged). Ignored folders (git checkouts, Raider.IO client) and
  // folders another addon's record owns stay out. A graded release on disk
  // has its folders already.
  const claimed = new Set([...matches.keys(), ...onDisk.flatMap((p) => p.owned)]);
  for (const [key, group] of groups) {
    if (group.project) {
      continue;
    }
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

  // A record whose addon has nothing on disk moves to the addon whose
  // release is on its folders, when that addon has no record yet. It keeps
  // its id, channel and pause; its kept previous version is the old addon's.
  const movedTo = new Map<string, AddonRecord>();
  const moved = new Set<string>();
  for (const project of onDisk) {
    if (records.some((r) => addonKey(r) === project.key)) {
      continue;
    }
    const mover = records.find((r) =>
      r.providerName === project.source && !moved.has(r.id) && hasNothingOnDisk(r) && !tocNamesRecord(r) &&
      (r.installedFolderList ?? []).some((name) => project.owned.includes(name)));
    if (mover) {
      movedTo.set(project.key, mover);
      moved.add(mover.id);
    }
  }
  // A graded addon's record follows its own grading: another match of its
  // source never takes it by folder overlap.
  const gradedKeys = new Set([...projects.values()].filter((p) => p.graded).map((p) => p.key));
  /** Another addon's release on disk, or another record, has the folder too. */
  const sharedElsewhere = (name: string, key: string, source: string): boolean =>
    owners(name, source).some((p) => p.key !== key) ||
    records.some((r) => addonKey(r) !== key && !moved.has(r.id) && r.installedFolderList?.includes(name));
  const landed = new Set<string>();

  for (const { key, match, project, folders: groupFolders } of groups.values()) {
    const folderNames = groupFolders.map((f) => f.name);
    const byKey = records.find((r) => addonKey(r) === key);
    if (byKey && moved.has(byKey.id)) {
      // The record moved to another addon and keeps these folders (retained below).
      continue;
    }
    const found =
      byKey ??
      movedTo.get(key) ??
      records.find((r) => !(r.providerName === match.addon.providerName && gradedKeys.has(addonKey(r))) &&
        current(r).installedFolderList?.some((f) => folderNames.includes(f)));
    const installedFile = project ? project.installed : projects.get(key)?.recordUngraded ? undefined : match.installedFile;
    const toc = project
      ? preferredToc(installation, groupFolders, (folder) => tocNames(folder, project.source, project.externalId), (name) => sharedElsewhere(name, key, project.source))
      : pickToc(installation, groupFolders);

    if (found) {
      landed.add(found.id);
      const existing = current(found);
      const moves = movedTo.get(key) === found;
      // A folder another addon's release on disk has leaves the record.
      const retainedFolders = (existing.installedFolderList ?? []).filter((name) =>
        retainsFolder(match, name, matches) && !owners(name, match.addon.providerName).some((p) => p.key !== key));
      const installedFolderList = [...new Set([...folderNames, ...retainedFolders])];
      const takesOver = moves || takesOverRecord(match, existing.providerName, sources);
      const ownSource = takesOver || match.addon.providerName === existing.providerName;
      if (moves) {
        dropped.push(found.id);
      }
      change(existing.id, {
        ...(takesOver
          ? { providerName: match.addon.providerName, externalId: match.addon.externalId,
              installedExternalReleaseId: undefined, downloadUrl: match.latestFile.downloadUrl,
              latestVersion: match.latestFile.version, externalLatestReleaseId: match.latestFile.externalId,
              dependencies: match.latestFile.dependencies ?? [], installedArchiveHash: undefined }
          : {}),
        ...(moves ? { rollbackVersion: undefined } : {}),
        // The files say which release is on disk: that replaces what
        // the record knew, as when another tool updated the folders.
        // Only the record's own source's: another source's release id
        // means nothing to it (TradeSkillMaster's folder is a
        // CurseForge release too).
        ...(installedFile && ownSource ? { installedExternalReleaseId: installedFile.externalId } : {}),
        // A graded addon with nothing on disk: the release the record knew isn't there.
        ...(!project && ownSource && gradedKeys.has(key) && !projects.get(key)?.recordUngraded ? { installedExternalReleaseId: undefined } : {}),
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
      const record = scannedAddonRecord({ ...match, installedFile }, installation, groupFolders, toc);
      record.installedVersion = normalized(match.addon.providerName, record.installedVersion ?? "") ?? record.installedVersion;
      create.push(record);
    }
  }

  // A record whose addon has nothing on disk, its folders given to other
  // addons' records above. A TOC naming its addon keeps it whole, with the
  // release unknown; otherwise those folders leave it, and with none left
  // it goes.
  for (const record of records) {
    if (landed.has(record.id) || moved.has(record.id) || !hasNothingOnDisk(record)) {
      continue;
    }
    const keepsAll = tocNamesRecord(record);
    const remaining = (current(record).installedFolderList ?? []).filter((name) =>
      keepsAll || owners(name, record.providerName).length === 0);
    if (!remaining.length) {
      remove.push(record.id);
      dropped.push(record.id);
      continue;
    }
    const toc = preferredToc(
      installation,
      remaining.flatMap((name) => folderByName.get(name) ?? []),
      (folder) => tocNames(folder, record.providerName, record.externalId),
      (name) => owners(name, record.providerName).length > 0,
    );
    change(record.id, {
      installedExternalReleaseId: undefined,
      installedFolderList: remaining,
      installedFolders: remaining.join(", "),
      ...(toc ? { installedVersion: normalized(record.providerName ?? "", toc.version ?? "") ?? toc.version } : {}),
      updatedAt: Date.now(),
    });
  }

  const present = new Set(folders.map((f) => f.name));
  for (const record of records) {
    const patch = remove.includes(record.id) ? null : folderStatePatch(current(record), present);
    if (patch) {
      change(record.id, patch);
    }
  }
  return { patches: [...pending].map(([id, patch]) => ({ id, patch })), create, remove, dropPrevious: dropped };
}

/** The TOC a group's record takes its version from: the first of its folders' for the client. */
export function pickToc(installation: Pick<WowInstallation, "clientType">, folders: readonly AddonFolder[]): Toc | undefined {
  for (const folder of folders) {
    const toc = getTocForGameType2(folder, installation.clientType);
    if (toc) {
      return toc;
    }
  }
  return undefined;
}

/**
 * The TOC a graded addon's record takes its version from: a folder whose
 * TOC names the addon, then a folder no other record owns, then its first.
 * Lore Forever's Narration reads its own folder, not the language pack it
 * shares with Lore Forever - Ukrainian.
 */
function preferredToc(
  installation: Pick<WowInstallation, "clientType">,
  folders: readonly AddonFolder[],
  names: (folder: AddonFolder) => boolean,
  shared: (name: string) => boolean,
): Toc | undefined {
  const rank = (folder: AddonFolder) => (names(folder) ? 0 : shared(folder.name) ? 2 : 1);
  return pickToc(installation, [...folders].sort((a, b) => rank(a) - rank(b)));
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
