/**
 * The installation list: detection, manual adds, removal and the one active
 * installation. Persisted in the state store; addon records are touched only
 * to drop those of a removed installation. A removed installation stays out
 * of the startup scan until Find WoW installations or a manual add brings it
 * back (GLOSSARY: Removed installation).
 */

import type { FoundInstallation, Installation, InstallationAvailability, InstallationPreferences } from "../../api/contracts";
import type { ClientFolder, UnfinishedClient } from "../install/ClientDownloadRunner";
import type { RemovedInstallation, WowInstallation } from "../models";
import type { StateStore } from "../storage/StateStore";
import { WowClientType } from "../types";
import { type FolderMove, movedPath } from "../cards/FolderMove";
import { Presence } from "../cards/Presence";
import { InstallationUnavailableError, NotFoundError, ValidationError } from "../errors";
import { homedir } from "node:os";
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

/** A user-typed folder path without trailing slashes. */
function normalizePath(path: string): string {
  return path.trim().replace(/\/+$/, "");
}

function noMarkersError(dir: string): ValidationError {
  return new ValidationError(`no WoW installation markers found in ${dir} (no executable, .build.info, Data or Interface)`);
}

function noAnswerError(): ValidationError {
  return new ValidationError("The drive this folder is on doesn't answer");
}

function unfinishedError({ state }: UnfinishedClient): ValidationError {
  return new ValidationError(
    state === "removing"
      ? "This WoW client's download didn't finish, and WoWDeck still has to remove its files"
      : "WoWDeck is still downloading this WoW client. It's added when the download finishes",
  );
}

/** A manual installation in a folder whose name says no game type; #identify gives it its id. */
function customInstallation(location: string, clientType: WowClientType): WowInstallation {
  return {
    id: "",
    clientType,
    location,
    label: location.replace(/\\/g, "/").split("/").pop() ?? location,
    displayName: getClientTypeLabel(clientType),
    selected: false,
    defaultAddonChannelType: 0,
    source: "manual",
  };
}

/**
 * Merge found installations into the stored list by id: a known one takes
 * the new client type, location, card and version (plus `update`'s changes), a new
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
      if (f.cardId !== undefined) prior.cardId = f.cardId;
      prior.version = f.version;
      update(prior, f);
    } else {
      byId.set(f.id, f);
    }
  }
  return [...byId.values()].sort((a, b) => a.clientType - b.clientType);
}

function removedEntry({ id, location, cardId, displayName, clientType, autoUpdateEnabled, hidden }: WowInstallation): RemovedInstallation {
  return { id, location, ...(cardId !== undefined && { cardId }), displayName, clientType, autoUpdateEnabled, hidden };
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
    /** What is there now, and on which card. */
    private presence: Pick<Presence, "folder" | "cardOn" | "driveOf" | "drives" | "realPath"> = new Presence({ homeDir: homedir() }),
    /** Install WoW's clients that aren't whole (ClientDownloadRunner.unfinishedClients): none is added to the list. */
    private unfinishedClients: () => Promise<UnfinishedClient[]> = async () => [],
  ) {}

  /** The installations last found unreachable, each logged once until its folder is back. */
  readonly #unreachable = new Set<string>();

  /** Each installation's availability as last read, and which read it was: an older read never overrides a newer one. */
  readonly #known = new Map<string, { availability: InstallationAvailability; read: number }>();
  #reads = 0;

  /**
   * The drives scans left out because they didn't answer, each with what
   * those scans would have brought back from it: once it answers, recheck
   * scans again.
   */
  readonly #unread = new Map<string, { homeDir: string; restore: (found: WowInstallation) => boolean }>();

  /** How many scans started, and the latest started of those that saved what they found. */
  #scans = 0;
  #savedScan = 0;

  /**
   * Told when an installation's availability flips (a card out or back),
   * whoever's read noticed it: the mount watch, a list answer or background
   * work. Not told on an installation's first read.
   */
  readonly availabilityListeners = new Set<(installation: WowInstallation, availability: InstallationAvailability) => void>();

  /**
   * Whether the installation's folder can be reached now, on its own card
   * (GLOSSARY: Unavailable installation). Never stored. The first time it's found
   * unreachable, and again when it's back, says so once in the log, so
   * work that skips it on every run doesn't.
   */
  async availabilityOf(installation: WowInstallation): Promise<InstallationAvailability> {
    const read = ++this.#reads;
    // As stored now: whoever asks may hold a copy from before it learned its card, or moved with it.
    const stored = this.store.installations.find((i) => i.id === installation.id) ?? installation;
    const availability = await this.presence.folder(stored.location, (cardId) => this.#isOn(stored, cardId));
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

  /**
   * Look again, after a drive was mounted, unmounted or answered late: read
   * every installation's availability (flips reach the availability
   * listeners), and scan when a drive answers now that a scan had to leave
   * out. Answers whether it scanned.
   */
  async recheck(): Promise<boolean> {
    await Promise.all(this.list().map((i) => this.availabilityOf(i)));
    await this.#learnCards();
    if (this.#unread.size === 0) return false;
    const { answering, silent } = await this.presence.drives();
    const back = answering.map((drive) => this.#unread.get(drive)).filter((scan) => scan !== undefined);
    // An unmounted drive is a new one when it comes back; what is still silent is asked again next time.
    for (const drive of this.#unread.keys()) if (!silent.includes(drive)) this.#unread.delete(drive);
    if (back.length === 0) return false;
    await this.#scan(back[0]!.homeDir, (found) => back.some(({ restore }) => restore(found)));
    return true;
  }

  /** Throws InstallationUnavailableError when the installation's folder can't be reached now. */
  async requireAvailable(installation: WowInstallation): Promise<void> {
    const availability = await this.availabilityOf(installation);
    if (availability !== "available") {
      throw new InstallationUnavailableError(installation, availability);
    }
  }

  /** What `read` finds in the installation's folder; `otherwise` while it can't be reached, without reading its drive. */
  async readIfAvailable<T>(installation: WowInstallation, read: (installation: WowInstallation) => T | Promise<T>, otherwise: T): Promise<T> {
    return (await this.availabilityOf(installation)) === "available" ? read(installation) : otherwise;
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
    const { restored } = await this.#scan(homeDir, () => true);
    return { installations: await this.listed(), restored };
  }

  /**
   * Install WoW downloaded a client into `folder` through Battle.net
   * shortcut `appId`: remember the folder for that shortcut, so every scan
   * from now on searches it and links what it holds to the shortcut, then
   * run the automatic scan. A removed installation in `clientFolder` comes
   * back: the player just installed it there, as adding its folder by hand
   * would. Answers the installation in `clientFolder`, null when detection
   * doesn't recognise it, or undefined when its drive doesn't answer: ask
   * again after the next recheck. Detects into the same list as every
   * scan, so a known installation is updated, never added twice.
   */
  async register(homeDir: string, download: ClientFolder): Promise<Installation | null | undefined> {
    const at = normalizePath(join(download.folder, download.clientFolder)).toLowerCase();
    this.store.addInstallWowFolder({ appId: download.appId, folder: normalizePath(download.folder) });
    const { found, silent } = await this.#scan(homeDir, (installation) => installation.location.toLowerCase() === at);
    const id = found.find((i) => i.location.toLowerCase() === at)?.id;
    const installation = this.store.installations.find((i) => i.id === id);
    if (installation) return this.#wire(installation);
    return silent.has(this.presence.driveOf(download.folder)) ? undefined : null;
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
   * removed, in one of the `moves`' folders is at the new path from now on,
   * but for another card's. It keeps its id, so its addon records,
   * selection and links stay with it, and detection at the new path finds
   * it, not a new one (#identify).
   */
  move(moves: FolderMove[]): void {
    const follow = <T extends WowInstallation | RemovedInstallation>(entry: T): T => {
      const location = movedPath(entry.location, moves, (move) => this.#isOn(entry, move.cardId));
      return location === null ? entry : { ...entry, location };
    };
    this.store.setInstallations(this.store.installations.map(follow), this.store.removedInstallations.map(follow));
  }

  /**
   * The card with no marker mounted at `mount` got one (Cards.mark): what is
   * known to be on it, kept or removed, goes by its card id from now on.
   */
  marked({ mount, cardId }: { mount: string; cardId: string }): void {
    const mark = <T extends WowInstallation | RemovedInstallation>(entry: T): T =>
      entry.cardId === null && this.presence.driveOf(entry.location) === mount ? { ...entry, cardId } : entry;
    this.store.setInstallations(this.store.installations.map(mark), this.store.removedInstallations.map(mark));
  }

  /**
   * Whether `entry`, at its path, is on the card `cardId` (null: a card with
   * no marker, or no card at all). One that never saw its card is on
   * whichever is there, but for one its Steam shortcuts aren't recorded for
   * or one that another entry at the path is on.
   */
  #isOn(entry: WowInstallation | RemovedInstallation, cardId: string | null): boolean {
    if (entry.cardId !== undefined) return entry.cardId === cardId;
    if (!this.presence.driveOf(entry.location)) return cardId === null;
    if (this.#entriesAt(entry.location).some((other) => other.cardId === cardId)) return false;
    const links = "steamGames" in entry ? (entry.steamGames ?? []) : [];
    const linked = links.map(({ appId }) => this.store.installWowCard(appId)?.cardId).filter((id) => id !== undefined);
    return !linked.length || linked.some((id) => id === cardId);
  }

  /** Each installation at `location`, kept or removed: one per card that was mounted there. */
  #entriesAt(location: string): (WowInstallation | RemovedInstallation)[] {
    const key = location.toLowerCase();
    return [...this.store.installations, ...this.store.removedInstallations].filter((entry) => entry.location.toLowerCase() === key);
  }

  /** The card id `location` is on, null on a card with no marker, undefined off a card; "no_answer" when its drive doesn't answer. */
  async #cardIdAt(location: string): Promise<string | null | undefined | "no_answer"> {
    if (!this.presence.driveOf(location)) return undefined;
    const card = await this.presence.cardOn(location);
    return card === undefined ? "no_answer" : (card?.marker.cardId ?? null);
  }

  /**
   * Give an installation found on disk its card and its id. One kept or
   * removed at that path, on that card, is the same installation and keeps
   * its id, also after its card moved. Anything else is new, with an id no
   * other entry has. False when its drive doesn't say which card it is.
   */
  async #identify(found: WowInstallation): Promise<boolean> {
    const cardId = await this.#cardIdAt(found.location);
    if (cardId === "no_answer") return false;
    if (cardId !== undefined) found.cardId = cardId;
    const known = this.#entriesAt(found.location).find((entry) => this.#isOn(entry, cardId ?? null));
    const ids = new Set([...this.store.installations, ...this.store.removedInstallations].map((entry) => entry.id));
    found.id = known?.id ?? installationIdFor(found.location);
    for (let n = 2; !known && ids.has(found.id); n++) found.id = installationIdFor(`${found.location}\n${n}`);
    return true;
  }

  /** A path to compare with another: its links followed, in lower case as an installation's id is. */
  async #place(location: string): Promise<string> {
    return (await this.presence.realPath(location)).toLowerCase();
  }

  /**
   * Tells of a location which of Install WoW's unfinished clients is there,
   * as of now. `byHand`: for a folder the player adds, so not a stranded one:
   * it may be finished in Battle.net since, and nothing else would add it.
   */
  async #unfinished(byHand = false): Promise<(location: string) => Promise<UnfinishedClient | undefined>> {
    const clients = (await this.unfinishedClients()).filter(({ state }) => !(byHand && state === "stranded"));
    const places = await Promise.all(clients.map((client) => this.#place(client.location)));
    return async (location) => {
      if (clients.length === 0) return undefined;
      const place = await this.#place(location);
      return clients.find((_, n) => places[n] === place);
    };
  }

  /**
   * The listed installations that are the client of an Install WoW download,
   * on the card of its shortcut, or off a card for any other shortcut.
   */
  async #listedAs({ appId, folder, clientFolder }: ClientFolder): Promise<WowInstallation[]> {
    const at = await this.#place(join(folder, clientFolder));
    const cardId = this.store.installWowCard(appId)?.cardId ?? null;
    const places = new Map(await Promise.all(this.store.installations.map(async (i) => [i.id, await this.#place(i.location)] as const)));
    return this.store.installations.filter((i) =>
      places.get(i.id) === at && (this.presence.driveOf(i.location) === null || this.#isOn(i, cardId)));
  }

  /** Whether Install WoW's client is in the list. */
  async lists(client: ClientFolder): Promise<boolean> {
    return (await this.#listedAs(client)).length > 0;
  }

  /**
   * Install WoW gave its client up, and its files: take it off the list with
   * its addon records, as if it had never been added. So it isn't kept as a
   * removed installation, and a client installed there later is found as any
   * other. Answers whether it was in the list.
   */
  async forget(client: ClientFolder): Promise<boolean> {
    const listed = await this.#listedAs(client);
    for (const { id } of listed) await this.#drop(id, () => undefined);
    return listed.length > 0;
  }

  #isListed(id: string): boolean {
    return this.store.installations.some((i) => i.id === id);
  }

  /**
   * Tell each installation on a drive that never saw its card, and can be
   * reached now, which one it is on: an entry from before card ids, also one
   * no scan finds (added by hand, with only addon data in its folder).
   */
  async #learnCards(): Promise<void> {
    const cards = new Map<string, string | null>();
    for (const i of await this.reachable(this.store.installations.filter((i) => i.cardId === undefined && this.presence.driveOf(i.location)))) {
      const cardId = await this.#cardIdAt(i.location);
      if (cardId !== undefined && cardId !== "no_answer") cards.set(i.id, cardId);
    }
    if (cards.size) this.store.setInstallations(this.store.installations.map((i) => (cards.has(i.id) ? { ...i, cardId: cards.get(i.id) } : i)));
  }

  /**
   * Detect into the list; `restore` says which removed installations found
   * come back, of those removed before the scan began. Install WoW's
   * unfinished client is added only once it finished; one already listed
   * stays. Answers how many came back, all it found, and the drives it left
   * out because they didn't answer.
   */
  async #scan(
    homeDir: string,
    restore: (found: WowInstallation) => boolean = () => false,
  ): Promise<{ restored: number; found: WowInstallation[]; silent: ReadonlySet<string | null> }> {
    const scan = ++this.#scans;
    // What the player removes from now on stays removed, also when a drive left out here answers later.
    const removedBefore = new Set(this.store.removedInstallations.map((r) => r.id));
    const wanted = (f: WowInstallation) => removedBefore.has(f.id) && restore(f);
    await this.#learnCards();
    // Before the disk is read: a client a cancel removes meanwhile still counts as unfinished.
    const unfinished = await this.#unfinished();
    const drives = await this.presence.drives();
    const silent = new Set<string | null>(drives.silent);
    const detector = new InstallationDetector({
      homeDir,
      customPaths: this.store.settings.customWowPaths,
      shortcutFolders: this.store.installWowFolders(),
      drives,
    });
    const found: WowInstallation[] = [];
    for (const installation of await detector.detect()) {
      // A drive that stopped answering leaves what is stored as it was.
      if (!(await this.#identify(installation))) {
        silent.add(this.presence.driveOf(installation.location));
        continue;
      }
      if (!this.#isListed(installation.id) && (await unfinished(installation.location))) continue;
      // Shortcuts of two cards that had the same path both name this folder: only its own card's start it.
      if (this.presence.driveOf(installation.location)) {
        installation.steamGames = installation.steamGames?.filter(({ appId }) => {
          const card = this.store.installWowCard(appId)?.cardId;
          return card === undefined || card === installation.cardId;
        });
      }
      found.push(installation);
    }
    for (const drive of silent) {
      if (drive === null) continue;
      const earlier = this.#unread.get(drive);
      this.#unread.set(drive, { homeDir, restore: (f) => wanted(f) || (earlier?.restore(f) ?? false) });
    }
    // Keep installations through an unmounted drive, but never keep stale
    // shortcut links: one found takes the links found now, one reachable
    // but not found loses its links, and an unavailable one, or one on a
    // drive left out, keeps them, so its card's shortcut still reads
    // "Insert card" (#431).
    const foundIds = new Set(found.map((f) => f.id));
    const keepLinks = new Set((await Promise.all(this.store.installations
      .filter((i) => !foundIds.has(i.id))
      .map(async (i) => (await this.availabilityOf(i)) === "available" && !silent.has(this.presence.driveOf(i.location)) ? null : i.id)))
      .filter((id) => id !== null));
    // A scan that began later has saved what it found: this one's look at the disk is older, so it looks again.
    if (this.#savedScan > scan) return this.#scan(homeDir, wanted);
    this.#savedScan = scan;
    // The removed list as of now, with no wait before the save: the player may have removed one while this scan ran.
    const removed = this.store.removedInstallations;
    const removedIds = new Set(removed.map((r) => r.id));
    const restored = new Set(found.filter((f) => removedIds.has(f.id) && wanted(f)).map((f) => f.id));
    const kept = restorePreferences(found.filter((f) => !removedIds.has(f.id) || restored.has(f.id)), removed);
    this.store.setInstallations(
      mergeInstallations(this.store.installations.map((i) => keepLinks.has(i.id) ? { ...i } : { ...i, steamGames: [] }), kept,
        (prior, current) => { prior.steamGames = current.steamGames ?? []; }),
      // One from before card ids is now known by the card it was found on.
      removed.filter((r) => !restored.has(r.id)).map((r) => {
        const cardId = r.cardId === undefined ? found.find((f) => f.id === r.id)?.cardId : r.cardId;
        return cardId !== undefined ? { ...r, cardId } : r;
      }),
    );
    await this.#found();
    return { restored: restored.size, found, silent };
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
    // A drive that doesn't answer isn't read: it would block.
    if (!normalized.startsWith("/") || (await this.#cardIdAt(normalized)) === "no_answer") {
      return [];
    }
    const found: (FoundInstallation & { fresh: boolean; unfinished: boolean })[] = [];
    const removed = this.store.removedInstallations;
    const unfinished = await this.#unfinished(true);
    for (const dir of await findFlavorDirs(normalized).catch(() => [] as string[])) {
      const installation = await createInstallationForFlavorDir(dir).catch(() => undefined);
      if (installation && (await this.#identify(installation))) {
        const saved = removed.find((entry) => entry.id === installation.id);
        found.push({
          gameType: getGameTypeForClientType(installation.clientType),
          displayName: saved?.displayName ?? installation.displayName,
          fresh: !this.#isListed(installation.id),
          unfinished: (await unfinished(dir)) !== undefined,
        });
      }
    }
    // Custom layouts have no detectable flavor. Reuse the player's saved
    // game type only while the same folder still has WoW markers.
    const here = customInstallation(normalized, WowClientType.None);
    const custom = !found.length && (await this.#identify(here)) ? removed.find((entry) => entry.id === here.id) : undefined;
    if (custom && await classifyFlavorDir(normalized).catch(() => "invalid") !== "invalid") {
      return [{ gameType: getGameTypeForClientType(custom.clientType), displayName: custom.displayName }];
    }
    // As addManual: an unfinished client is left out beside a new one; alone it is offered, so adding it says why it can't be.
    const addsOther = found.some((f) => f.fresh && !f.unfinished);
    return found
      .filter((f) => !(addsOther && f.fresh && f.unfinished))
      .map(({ gameType, displayName }) => ({ gameType, displayName }));
  }

  /**
   * Add installations manually. The path may be a WoW root, a flavor dir,
   * or a prefix root (same resolution as custom scan paths).
   *
   * Validity rules (docs/installation-detection.md): confirmed/likely are
   * accepted silently; addon-data (e.g. an Interface/-only streamed install)
   * is accepted because the user explicitly confirmed it; invalid
   * directories are rejected with a useful error. A clientType override is
   * allowed for non-flavor directory layouts. Install WoW's unfinished
   * client that isn't listed is left out beside another new one, and
   * refused otherwise.
   */
  async addManual(path: string, opts: { displayName?: string; clientType?: number } = {}): Promise<Installation[]> {
    const normalized = normalizePath(path);
    if (!normalized.startsWith("/")) {
      throw new ValidationError("Enter the full folder path");
    }
    if ((await this.#cardIdAt(normalized)) === "no_answer") throw noAnswerError();
    const flavorDirs = await findFlavorDirs(normalized);
    const unfinished = await this.#unfinished(true);
    /** An unfinished client left out: the reason to refuse the add when nothing else is new. */
    let leftOut: UnfinishedClient | undefined;

    let created: WowInstallation[];
    if (flavorDirs.length > 0) {
      created = [];
      for (const dir of flavorDirs) {
        const installation = await createInstallationForFlavorDir(dir);
        if (installation && !(await this.#identify(installation))) throw noAnswerError();
        const client = installation && !this.#isListed(installation.id) && (await unfinished(dir));
        if (client) {
          leftOut = client;
          continue;
        }
        if ((await classifyFlavorDir(dir)) === "invalid") {
          throw noMarkersError(dir);
        }
        if (installation) {
          installation.source = "manual";
          created.push(installation);
        }
      }
    } else if (opts.clientType !== undefined && opts.clientType >= 0) {
      // custom layout: user-supplied directory + forced client type
      if (!(await isDirectory(normalized))) {
        throw new ValidationError("That isn't a folder");
      }
      const custom = customInstallation(normalized, opts.clientType);
      if (!(await this.#identify(custom))) throw noAnswerError();
      const client = this.#isListed(custom.id) ? undefined : await unfinished(normalized);
      if (client) throw unfinishedError(client);
      if ((await classifyFlavorDir(normalized)) === "invalid") {
        throw noMarkersError(normalized);
      }
      created = [custom];
    } else {
      throw new ValidationError(
        `${normalized} does not contain a WoW flavor directory (like _retail_); set the game type explicitly for custom layouts`,
      );
    }

    if (leftOut && created.every((c) => this.#isListed(c.id))) throw unfinishedError(leftOut);
    created = restorePreferences(created, this.store.removedInstallations);

    // A parent with one new installation is the same naming choice as a
    // single flavor directory. Never rename its already registered siblings.
    const fresh = created.filter(c => !this.store.installations.some(i => i.id === c.id));
    const named = created.length === 1 ? created[0] : fresh.length === 1 ? fresh[0] : undefined;
    const name = named ? opts.displayName : undefined;
    if (name && named) {
      named.displayName = name;
    }
    // Idempotent by location and card; a known installation keeps its display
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
    await this.#drop(id, () => {
      const gone = this.store.installations.find((i) => i.id === id);
      const removed = this.store.removedInstallations.filter((r) => r.id !== id);
      if (gone) removed.push(removedEntry(gone));
      return removed;
    });
  }

  /** Take `id` off the list with its addon records; `removed` answers the removed installations from then on, undefined for no change. */
  async #drop(id: string, removed: () => RemovedInstallation[] | undefined): Promise<void> {
    await this.removeGuarded(id, () => {
      const list = removed();
      this.store.setInstallations(this.store.installations.filter((i) => i.id !== id), list);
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
