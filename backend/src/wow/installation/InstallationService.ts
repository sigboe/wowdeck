/**
 * The installation list: detection, manual adds, removal and the one active
 * installation. Persisted in the state store; addon records are touched only
 * to drop those of a removed installation. A removed installation stays out
 * of the startup scan until Find WoW installations or a manual add brings it
 * back (GLOSSARY: Removed installation).
 */

import type { FoundInstallation, Installation, InstallationAvailability, InstallationPreferences } from "../../api/contracts";
import type { RemovedInstallation, WowInstallation } from "../models";
import type { StateStore } from "../storage/StateStore";
import { type FolderMove, movedPath } from "../cards/FolderMove";
import { InstallationUnavailableError, NotFoundError, ValidationError } from "../errors";
import { join } from "node:path";
import { isDirectory } from "../fs/safe-fs";
import {
  getClientFullName,
  getClientTypeLabel,
  getGameTypeForClientType,
  isLegacyAutoDisplayName,
} from "../utils/gametype";
import {
  InstallationDetector,
  classifyFlavorDir,
  createInstallationForFlavorDir,
  findFlavorDirs,
  getAddonsPath,
  installationIdFor,
} from "./InstallationDetector";
import { availabilityOf, type AvailabilityProbe } from "./availability";

/** A user-typed folder path without trailing slashes. */
function normalizePath(path: string): string {
  return path.trim().replace(/\/+$/, "");
}

function noMarkersError(dir: string): ValidationError {
  return new ValidationError(`no WoW installation markers found in ${dir} (no executable, .build.info, Data or Interface)`);
}

/**
 * Merge found installations into the stored list by id: a known one takes
 * the new client type, location and version (plus `update`'s changes), a new
 * one is added. Nothing is ever dropped here: removal is an explicit user
 * action (WowUp's importWowInstallations), so flaky detection (an unmounted
 * SD card) never loses a selection or its addon records.
 */
function mergeInstallations(
  existing: WowInstallation[],
  found: WowInstallation[],
  update: (prior: WowInstallation, found: WowInstallation) => void = () => {},
): WowInstallation[] {
  const byId = new Map(existing.map((e) => [e.id, { ...e }]));
  for (const f of found) {
    const prior = byId.get(f.id);
    if (prior) {
      prior.clientType = f.clientType;
      prior.location = f.location;
      prior.version = f.version;
      update(prior, f);
    } else {
      byId.set(f.id, f);
    }
  }
  return [...byId.values()].sort((a, b) => a.clientType - b.clientType);
}

function removedEntry({ id, location, displayName, clientType, autoUpdateEnabled, hidden }: WowInstallation): RemovedInstallation {
  return { id, location, displayName, clientType, autoUpdateEnabled, hidden };
}

/** Restore only player choices; detection supplies current disk and Steam metadata. */
function restorePreferences(found: WowInstallation[], removed: RemovedInstallation[]): WowInstallation[] {
  const byId = new Map(removed.map((entry) => [entry.id, entry]));
  return found.map((installation) => {
    const saved = byId.get(installation.id);
    return saved ? {
      ...installation,
      displayName: saved.displayName,
      autoUpdateEnabled: saved.autoUpdateEnabled ?? true,
      hidden: saved.hidden ?? false,
    } : installation;
  });
}

export class InstallationService {
  constructor(
    /** Settings and installations; addon records change only in AddonService's gate. */
    private store: Omit<StateStore, "addons">,
    /**
     * Removes an installation: AddonService.removeInstallation, one guarded
     * turn of the addon gate (after any running or queued addon change) that
     * refuses a recovery-required one (InstallationRecovery), then runs
     * `removeEntry` and drops its addon records. One turn, so no addon
     * change can stop in the installation between the check and the removal.
     */
    private removeGuarded: (installationId: string, removeEntry: () => void) => Promise<void>,
    /** Called after an installation (and its addon records) was removed. */
    private onRemoved: () => void = () => {},
    /** Reads whether a folder can be reached now, and names the removable media folder Find WoW looks for cards in; the real filesystem, bounded by a timeout, unless tests say otherwise. */
    private probe: AvailabilityProbe = availabilityOf,
  ) {}

  /** The installations last found unreachable, each logged once until its folder is back. */
  readonly #unreachable = new Set<string>();

  /** Each installation's availability as last read, and which read it was: an older read never overrides a newer one. */
  readonly #known = new Map<string, { availability: InstallationAvailability; read: number }>();
  #reads = 0;

  /**
   * Told when an installation's availability flips (a card out or back),
   * whoever's read noticed it: the mount watch, a list answer or background
   * work. Not told on an installation's first read.
   */
  readonly availabilityListeners = new Set<(installation: WowInstallation, availability: InstallationAvailability) => void>();

  /**
   * Whether the installation's folder can be reached now (GLOSSARY:
   * Unavailable installation). Never stored. The first time it's found
   * unreachable, and again when it's back, says so once in the log, so
   * work that skips it on every run doesn't.
   */
  async availabilityOf(installation: WowInstallation): Promise<InstallationAvailability> {
    const read = ++this.#reads;
    const availability = await this.probe(installation.location);
    this.#noticed(installation, availability, read);
    const name = `${installation.displayName} (${installation.id})`;
    if (availability === "available") {
      if (this.#unreachable.delete(installation.id)) {
        console.error(`[installations] ${name} can be reached again: its addon work resumes`);
      }
    } else if (!this.#unreachable.has(installation.id)) {
      this.#unreachable.add(installation.id);
      console.error(`[installations] ${name} is unavailable (${availability}): its addon work is paused`);
    }
    return availability;
  }

  #noticed(installation: WowInstallation, availability: InstallationAvailability, read: number): void {
    const known = this.#known.get(installation.id);
    if (known && known.read > read) {
      return;
    }
    this.#known.set(installation.id, { availability, read });
    if (known && known.availability !== availability) {
      for (const listener of this.availabilityListeners) {
        listener(installation, availability);
      }
    }
  }

  /** Read every installation's availability again (a drive was mounted or unmounted); flips reach the availability listeners. */
  async recheck(): Promise<void> {
    await Promise.all(this.list().map((i) => this.availabilityOf(i)));
  }

  /** Throws InstallationUnavailableError when the installation's folder can't be reached now. */
  async requireAvailable(installation: WowInstallation): Promise<void> {
    const availability = await this.availabilityOf(installation);
    if (availability !== "available") {
      throw new InstallationUnavailableError(installation, availability);
    }
  }

  /** The ones of these installations whose folders can be reached now: the ones background work runs in. */
  async reachable(installations: WowInstallation[]): Promise<WowInstallation[]> {
    const availability = await Promise.all(installations.map((i) => this.availabilityOf(i)));
    return installations.filter((_, n) => availability[n] === "available");
  }

  /**
   * Called after a detection scan or a manual add: the list may hold an
   * installation with no update metadata yet.
   */
  readonly foundListeners = new Set<() => void | Promise<void>>();

  /** Tell every found listener, and wait for the ones that answer with a promise. */
  async #found(): Promise<void> {
    await Promise.all([...this.foundListeners].map((listener) => listener()));
  }

  /**
   * The automatic scan (engine start, Find games): detect installations into
   * the list, leaving out removed ones; the whole list after.
   */
  async scan(homeDir: string): Promise<Installation[]> {
    await this.#scan(homeDir);
    return await this.listed();
  }

  /**
   * Find WoW installations: detect, bringing back every removed
   * installation found. One whose folder isn't found (an unmounted drive, a
   * deleted folder) stays removed. `restored` counts those brought back.
   */
  async find(homeDir: string): Promise<{ installations: Installation[]; restored: number }> {
    const restored = await this.#scan(homeDir, () => true);
    return { installations: await this.listed(), restored };
  }

  /**
   * Install WoW downloaded a client into `folder` through Battle.net
   * shortcut `appId`: remember the folder for that shortcut, so every scan
   * from now on searches it and links what it holds to the shortcut, then
   * run the automatic scan. A removed installation in `clientFolder` comes
   * back: the player just installed it there, as adding its folder by hand
   * would. Answers the installation in `clientFolder`, or null when
   * detection doesn't recognise it. Detects into the same list as every
   * scan, so a known installation is updated, never added twice.
   */
  async register(homeDir: string, download: { appId: number; folder: string; clientFolder: string }): Promise<Installation | null> {
    const id = this.#idAt(normalizePath(join(download.folder, download.clientFolder)));
    this.store.addInstallWowFolder({ appId: download.appId, folder: normalizePath(download.folder) });
    await this.#scan(homeDir, (found) => found === id);
    const installation = this.store.installations.find((i) => i.id === id);
    return installation ? this.#wire(installation) : null;
  }

  /**
   * Adopt (GLOSSARY) gave the card's WoW folder `folder` the Battle.net
   * shortcut `appId`: remember the folder for that shortcut, as register
   * does, so every scan links what it holds to the shortcut, then run the
   * automatic scan. A removed installation there stays removed.
   */
  async link(homeDir: string, shortcut: { appId: number; folder: string }): Promise<void> {
    this.store.addInstallWowFolder({ appId: shortcut.appId, folder: normalizePath(shortcut.folder) });
    await this.#scan(homeDir);
  }

  /**
   * A card at a new mount path (Cards.follow): every installation, kept or
   * removed, in one of the `moves`' folders is at the new path from now on.
   * It keeps its id, so its addon records, selection and links stay with
   * it, and detection at the new path finds it, not a new one (#idAt).
   */
  move(moves: FolderMove[]): void {
    const installations = this.store.installations.map((i) => ({ ...i, location: movedPath(i.location, moves) ?? i.location }));
    const removed = this.store.removedInstallations.map((r) => ({ ...r, location: movedPath(r.location, moves) ?? r.location }));
    this.store.setInstallations(installations, removed);
  }

  /**
   * The id of the installation, kept or removed, at `location`. An
   * installation's id comes from the path it was first found at; one that
   * moved with its card keeps it at the new path.
   */
  #idAt(location: string): string {
    const key = location.toLowerCase();
    const known = [...this.store.installations, ...this.store.removedInstallations]
      .find((i) => i.location.toLowerCase() === key);
    return known?.id ?? installationIdFor(location);
  }

  /** Detect into the list; `restore` says which removed installations found come back. */
  async #scan(homeDir: string, restore: (id: string) => boolean = () => false): Promise<number> {
    const detector = new InstallationDetector({
      homeDir,
      customPaths: this.store.settings.customWowPaths,
      shortcutFolders: this.store.installWowFolders(),
      removableMediaRoot: this.probe.removableMedia,
    });
    const found = (await detector.detect()).map((f) => ({ ...f, id: this.#idAt(f.location) }));
    const removed = this.store.removedInstallations;
    const removedIds = new Set(removed.map((r) => r.id));
    const restored = new Set(found.filter((f) => removedIds.has(f.id) && restore(f.id)).map((f) => f.id));
    const kept = restorePreferences(found.filter((f) => !removedIds.has(f.id) || restored.has(f.id)), removed);
    // Keep installations through an unmounted drive, but never keep stale
    // shortcut links: one found takes the links found now, one reachable
    // but not found loses its links, and an unavailable one keeps them, so
    // its card's shortcut still reads "Insert card" (#431).
    const foundIds = new Set(kept.map((f) => f.id));
    const unavailable = new Set((await Promise.all(this.store.installations
      .filter((i) => !foundIds.has(i.id))
      .map(async (i) => (await this.availabilityOf(i)) === "available" ? null : i.id)))
      .filter((id) => id !== null));
    this.store.setInstallations(
      mergeInstallations(this.store.installations.map((i) => unavailable.has(i.id) ? { ...i } : { ...i, steamGames: [] }), kept,
        (prior, current) => { prior.steamGames = current.steamGames ?? []; }),
      restored.size ? removed.filter((r) => !restored.has(r.id)) : undefined,
    );
    await this.#found();
    return restored.size;
  }

  /** The list in wire form (installations.list), each with its availability as of now. */
  listed(): Promise<Installation[]> {
    return Promise.all(this.list().map((i) => this.#wire(i)));
  }

  async #wire(i: WowInstallation): Promise<Installation> {
    return {
      autoUpdateEnabled: i.autoUpdateEnabled ?? true,
      hidden: i.hidden ?? false,
      id: i.id,
      gameType: getGameTypeForClientType(i.clientType),
      path: i.location,
      availability: await this.availabilityOf(i),
      addonsPath: getAddonsPath(i),
      displayName: i.displayName,
      clientName: getClientTypeLabel(i.clientType),
      clientFullName: getClientFullName(i.clientType),
      source: i.source ?? "detected",
      selected: i.id === this.selectedId(),
      version: i.version ?? null,
      steamGames: i.steamGames ?? [],
    };
  }

  /**
   * The stored list, migrating any legacy auto-generated `displayName` (see
   * isLegacyAutoDisplayName) to the current short name on every read, not
   * just after a detection scan: My Addons' Refresh never detects, so a fix
   * that only lived there would never reach most users. A name the user set
   * is never touched.
   */
  list(): WowInstallation[] {
    const list = this.store.installations;
    let changed = false;
    for (const i of list) {
      if (i.autoUpdateEnabled === undefined || i.hidden === undefined) {
        i.autoUpdateEnabled ??= true;
        i.hidden ??= false;
        changed = true;
      }
      if (isLegacyAutoDisplayName(i.displayName, i.clientType)) {
        i.displayName = getClientTypeLabel(i.clientType);
        changed = true;
      }
    }
    if (changed) {
      this.store.setInstallations(list);
    }
    return list;
  }

  /** The installations a folder would add, including saved restore choices, registering nothing. */
  async inspect(path: string): Promise<FoundInstallation[]> {
    const normalized = normalizePath(path);
    if (!normalized.startsWith("/")) {
      return [];
    }
    const found: FoundInstallation[] = [];
    const removed = this.store.removedInstallations;
    for (const dir of await findFlavorDirs(normalized).catch(() => [] as string[])) {
      const installation = await createInstallationForFlavorDir(dir).catch(() => undefined);
      if (installation) {
        installation.id = this.#idAt(installation.location);
        const saved = removed.find((entry) => entry.id === installation.id);
        found.push({
          gameType: getGameTypeForClientType(installation.clientType),
          displayName: saved?.displayName ?? installation.displayName,
        });
      }
    }
    // Custom layouts have no detectable flavor. Reuse the player's saved
    // game type only while the same folder still has WoW markers.
    const custom = removed.find((entry) => entry.id === this.#idAt(normalized));
    if (!found.length && custom && await classifyFlavorDir(normalized).catch(() => "invalid") !== "invalid") {
      found.push({ gameType: getGameTypeForClientType(custom.clientType), displayName: custom.displayName });
    }
    return found;
  }

  /**
   * Add installations manually. The path may be a WoW root, a flavor dir,
   * or a prefix root (same resolution as custom scan paths).
   *
   * Validity rules (docs/installation-detection.md): confirmed/likely are
   * accepted silently; addon-data (e.g. an Interface/-only streamed install)
   * is accepted because the user explicitly confirmed it; invalid
   * directories are rejected with a useful error. A clientType override is
   * allowed for non-flavor directory layouts.
   */
  async addManual(path: string, opts: { displayName?: string; clientType?: number } = {}): Promise<Installation[]> {
    const normalized = normalizePath(path);
    if (!normalized.startsWith("/")) {
      throw new ValidationError("Enter the full folder path");
    }
    const flavorDirs = await findFlavorDirs(normalized);

    let created: WowInstallation[];
    if (flavorDirs.length > 0) {
      created = [];
      for (const dir of flavorDirs) {
        if ((await classifyFlavorDir(dir)) === "invalid") {
          throw noMarkersError(dir);
        }
        const installation = await createInstallationForFlavorDir(dir);
        if (installation) {
          installation.id = this.#idAt(installation.location);
          installation.source = "manual";
          created.push(installation);
        }
      }
    } else if (opts.clientType !== undefined && opts.clientType >= 0) {
      // custom layout: user-supplied directory + forced client type
      if (!(await isDirectory(normalized))) {
        throw new ValidationError("That isn't a folder");
      }
      if ((await classifyFlavorDir(normalized)) === "invalid") {
        throw noMarkersError(normalized);
      }
      const label = normalized.replace(/\\/g, "/").split("/").pop() ?? normalized;
      created = [
        {
          id: this.#idAt(normalized),
          clientType: opts.clientType,
          location: normalized,
          label,
          displayName: getClientTypeLabel(opts.clientType),
          selected: false,
          defaultAddonChannelType: 0,
          source: "manual",
        },
      ];
    } else {
      throw new ValidationError(
        `${normalized} does not contain a WoW flavor directory (like _retail_); set the game type explicitly for custom layouts`,
      );
    }

    created = restorePreferences(created, this.store.removedInstallations);

    // A parent with one new installation is the same naming choice as a
    // single flavor directory. Never rename its already registered siblings.
    const fresh = created.filter(c => !this.store.installations.some(i => i.id === c.id));
    const named = created.length === 1 ? created[0] : fresh.length === 1 ? fresh[0] : undefined;
    const name = named ? opts.displayName : undefined;
    if (name && named) {
      named.displayName = name;
    }
    // Idempotent by location hash; a known installation keeps its display
    // name unless this add names it. Adding a removed one brings it back.
    const removed = this.store.removedInstallations;
    const remaining = removed.filter((r) => !created.some((c) => c.id === r.id));
    this.store.setInstallations(
      mergeInstallations(this.store.installations, created, (prior) => {
        prior.source = "manual";
        if (name && prior.id === named?.id) {
          prior.displayName = name;
        }
      }),
      remaining.length !== removed.length ? remaining : undefined,
    );
    await this.#found();
    return Promise.all(created.map((c) => this.#wire(this.store.installations.find((e) => e.id === c.id)!)));
  }

  /** Each installation for diagnostics only: `clientLabel` is a display string, never an identity. */
  summaries(): { id: string; clientLabel: string; path: string }[] {
    return this.list().map((i) => ({ id: i.id, clientLabel: getClientTypeLabel(i.clientType), path: i.location }));
  }

  /**
   * Remove an installation record (never touches WoW files). Addon records
   * belonging to it are dropped; if it was selected the selection falls
   * back to the first remaining installation. It goes on the removed list in
   * the same write, so the startup scan never adds it back.
   */
  async remove(id: string): Promise<void> {
    const installations = this.store.installations;
    if (!installations.some((i) => i.id === id)) {
      throw new NotFoundError("installation", id);
    }
    await this.removeGuarded(id, () => {
      const gone = this.store.installations.find((i) => i.id === id);
      const removed = this.store.removedInstallations.filter((r) => r.id !== id);
      if (gone) removed.push(removedEntry(gone));
      this.store.setInstallations(this.store.installations.filter((i) => i.id !== id), removed);
    });
    this.#known.delete(id);
    if (this.store.settings.selectedInstallationId === id) {
      this.store.updateSettings({ selectedInstallationId: null });
      this.ensureSelection();
    }
    this.onRemoved();
  }

  /**
   * The canonical active installation. One source of truth: the persisted
   * `selectedInstallationId`. When it is unset or stale the first
   * installation that isn't hidden is selected (the first one when all are)
   * and the choice persisted (mirrors WowUp's SessionService fallback) so
   * the engine and UI always agree. A hidden active installation would leave
   * My Addons' and Get Addons' pickers on a list the player hid (#338).
   */
  ensureSelection(): WowInstallation | null {
    const installations = this.store.installations;
    if (installations.length === 0) {
      return null;
    }
    const found = installations.find((i) => i.id === this.store.settings.selectedInstallationId);
    if (found) {
      return found;
    }
    const fallback = installations.find((i) => !i.hidden) ?? installations[0]!;
    this.store.updateSettings({ selectedInstallationId: fallback.id });
    return fallback;
  }

  update(id: string, changes: InstallationPreferences): Promise<Installation> {
    const installation = this.require(id);
    for (const key of ["autoUpdateEnabled", "hidden"] as const) {
      if (changes[key] !== undefined && typeof changes[key] !== "boolean") throw new ValidationError(key + " must be a boolean");
    }
    if (changes.autoUpdateEnabled !== undefined) installation.autoUpdateEnabled = changes.autoUpdateEnabled;
    if (changes.hidden !== undefined) installation.hidden = changes.hidden;
    this.store.setInstallations(this.store.installations);
    return this.#wire(installation);
  }

  /** Installations receiving automatic checks and updates. */
  automatic(): WowInstallation[] {
    return this.list().filter((i) => i.autoUpdateEnabled !== false && !i.hidden);
  }

  selectedId(): string | null {
    return this.ensureSelection()?.id ?? null;
  }

  select(id: string): Promise<Installation> {
    const installation = this.store.installations.find((i) => i.id === id);
    if (!installation) {
      throw new NotFoundError("installation", id);
    }
    this.store.updateSettings({ selectedInstallationId: id });
    return this.#wire(installation);
  }

  /**
   * The installation with this id. A missing or empty id is refused, never
   * read as the selected installation: each caller names the one it means.
   */
  require(id: string): WowInstallation {
    if (typeof id !== "string" || id === "") {
      throw new ValidationError("No WoW installation chosen. Check Options");
    }
    const installation = this.store.installations.find((i) => i.id === id);
    if (!installation) {
      throw new NotFoundError("installation", id);
    }
    return installation;
  }
}
