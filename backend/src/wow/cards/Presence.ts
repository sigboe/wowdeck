/**
 * What is there now (GLOSSARY: Card, Unavailable installation; ADR 0025):
 * the engine's one answer to whether a folder can be reached, and, on a
 * card, whether that is the card it belongs to. The installations, the
 * client download, Play, the card module and Find WoW all ask here.
 *
 * **Which card.** A card is known by the card id in its marker, never by
 * its mount path: another card mounted in its place isn't it. A folder on a
 * drive without a marker has only its path, except for a cleanup: what it
 * deletes is told by the drive's filesystem (`filesystem`, #532).
 *
 * **In time.** A card pulled without unmounting can leave a dead mount
 * whose reads block. So each read gets a time limit from its own start, and
 * what hasn't answered by then is no answer, which is never the same as "no
 * marker". One read is under way per drive: a blocked read holds one of the
 * engine's file threads until it answers, and there is only one per CPU.
 * The others wait their turn, off the clock. When a read runs out, whoever
 * waits for that drive gets no answer too, and so does whoever asks while it
 * still blocks. A drive mounted anew at the same path is another drive.
 * Whoever reads an installation's or a shortcut's files asks here first and
 * leaves them unread without an answer (#556), or reads through here
 * (`canonical`): many such calls would hold every file thread.
 *
 * **Late.** A drive that answers after its limit was slow, not dead: onLate
 * hears it, whatever the answer, so whoever took it for out looks again. It
 * gets twice the time from then on (up to SLOW_DRIVE_TIMEOUT_MS), or a drive
 * that is always a little too slow would be looked at again without end.
 *
 * Nothing here logs a path, a card id or a marker (AGENTS.md rule 8).
 */

import { basename, dirname, join, resolve } from "node:path";
import type { InstallationAvailability } from "../../api/contracts";
import { lstat, readlink, realpath } from "../fs/disk";
import { isDirectory, listDirectory } from "../fs/safe-fs";
import { systemClock, type Clock } from "../utils/clock";
import { findCardMarker, type ReadCardMarker } from "./CardMarker";
import { CARD_DEVICES, type CardDevices, mountIdAt } from "./CardName";
import { type Filesystem, filesystemAt, realPathOf, UNKNOWN } from "./Filesystem";

/** Where removable drives mount (SteamOS: /run/media/<user>/<label>, older builds /run/media/mmcblk0p1). */
export const REMOVABLE_MEDIA_ROOT = "/run/media";

/** How long a drive gets to answer a read. */
export const AVAILABILITY_TIMEOUT_MS = 2_000;
/** The most a drive that answered late before gets. */
export const SLOW_DRIVE_TIMEOUT_MS = 16_000;

export interface PresenceOptions {
  /** The user's home folder: its name is the user's folder in the removable media folder. */
  homeDir: string;
  /** The removable media folder (default /run/media). */
  removableMedia?: string;
  /** What a folder is read with, how long a read gets, and its timers; the real ones unless tests say otherwise. */
  isDirectory?: (path: string) => Promise<boolean>;
  timeoutMs?: number;
  clock?: Clock;
  /** The id of the mount `path` is on, new for each mount; the kernel's (mountIdAt) unless tests say otherwise. */
  mountId?: (path: string) => Promise<string | null>;
  /** Where the mount table and udev's UUID links are read; the system's own unless tests say otherwise. */
  devices?: Pick<CardDevices, "mountinfo" | "byUuid">;
}

/** A card in now with WoWDeck's marker, by its mount path, with its WoW folder. */
export interface CardIn {
  mount: string;
  wowFolder: string;
  marker: ReadCardMarker;
}

/** The folders a removable drive may be mounted at, by path, by whether the drive answered (Presence.drives). */
export interface Drives {
  answering: string[];
  /** Also each link to a drive that didn't answer. */
  silent: string[];
  /** Whether `path` can be read without blocking: on a drive that answered, or on no removable drive. */
  readable(path: string): boolean;
}

export class Presence {
  readonly #media: string;
  readonly #user: string;
  /** Each drive read so far, by mount id and path. */
  readonly #drives = new Map<string, DriveReads>();
  readonly #lateListeners = new Set<() => void>();
  /** A drive answered late while nobody listened. */
  #untold = false;

  constructor(private readonly options: PresenceOptions) {
    this.#media = (options.removableMedia ?? REMOVABLE_MEDIA_ROOT).replace(/\/+$/, "");
    this.#user = basename(options.homeDir);
  }

  /**
   * The availability of `folder` now. With `owns`, only while the card
   * mounted there is one it accepts, by card id; null is a card with no
   * marker, and a folder on no card.
   */
  async folder(folder: string, owns?: (cardId: string | null) => boolean): Promise<InstallationAvailability> {
    // The folder first: a mount that lands between the two reads is then seen by the one that tells its card.
    if ((await this.#ask(folder, `folder ${folder}`, () => (this.options.isDirectory ?? isDirectory)(folder))) === true) {
      const card = owns && (await this.cardOn(folder));
      if (!owns || (card !== undefined && owns(card?.marker.cardId ?? null))) return "available";
    }
    return folder.startsWith(`${this.#media}/`) ? "notInserted" : "unavailable";
  }

  /** Whether anything, also a dangling link, is at `path`; undefined when its drive doesn't answer. */
  async exists(path: string): Promise<boolean | undefined> {
    return this.#ask(path, `exists ${path}`, () => lstat(path).then(() => true, () => false));
  }

  /** The card `path` is on; null off a card or on one with no marker, undefined when the drive doesn't answer. */
  async cardOn(path: string): Promise<CardIn | null | undefined> {
    const mount = this.driveOf(path);
    if (mount === null) return null;
    // A link and the drive it leads to are one drive: each path has its own answer.
    return this.#ask(mount, `card ${mount}`, async () => {
      const found = await findCardMarker(mount);
      return found && { mount, ...found };
    });
  }

  /** The filesystem `path` is on (Filesystem); "unknown" when its drive doesn't answer. */
  async filesystem(path: string): Promise<Filesystem> {
    const places = { homeDir: this.options.homeDir, media: this.#media, devices: this.options.devices ?? CARD_DEVICES };
    return (await this.#ask(path, `filesystem ${path}`, () => filesystemAt(path, places))) ?? UNKNOWN;
  }

  /** `path` with its links followed as far as it is there, to compare with another; `path` itself when its drive doesn't answer. */
  async realPath(path: string): Promise<string> {
    return (await this.#ask(path, `real path ${path}`, () => realPathOf(path))) ?? path;
  }

  /** The canonical path of `path`; undefined when nothing is there or its drive doesn't answer. */
  async canonical(path: string): Promise<string | undefined> {
    return this.#ask(path, `canonical ${path}`, () => realpath(path));
  }

  /** Each card in now that answers, by mount path. Read all at once, so dead mounts cost one time limit together. */
  async cards(): Promise<CardIn[]> {
    const found = await Promise.all((await this.#mounts()).map((mount) => this.cardOn(mount)));
    return found.filter((card) => card != null);
  }

  /**
   * Each folder a removable drive may be mounted at, by whether that drive
   * answers. SteamOS links the SD card's older mount path
   * (/run/media/mmcblk0p1, or /run/media/<label>) to where it mounts the
   * card now, and a shortcut can still name it: what is behind a link is
   * readable when the drive it leads to is.
   */
  async drives(): Promise<Drives> {
    const [mounts, links] = await Promise.all([this.#mounts(), this.#links()]);
    const answered = await Promise.all(mounts.map((mount) => this.#ask(mount, "drive", async () => (await listDirectory(mount), true))));
    const answering = mounts.filter((_, i) => answered[i]);
    const readable = (path: string): boolean => {
      const drive = this.#driveBehind(path, links);
      return drive === null || answering.includes(drive);
    };
    return {
      answering,
      silent: [...mounts.filter((_, i) => !answered[i]), ...[...links.keys()].filter((link) => !readable(link))],
      readable,
    };
  }

  /**
   * Call `listener` whenever a drive answers after its time ran out, until
   * the returned function is called; at once when one did while nobody
   * listened (a slow card at engine start).
   */
  onLate(listener: () => void): () => void {
    this.#lateListeners.add(listener);
    if (this.#untold) {
      this.#untold = false;
      listener();
    }
    return () => void this.#lateListeners.delete(listener);
  }

  /**
   * The answer of `read` from the drive `path` is on (DriveReads.ask); a
   * path on no removable drive has only itself to wait for. A path through a
   * link waits for the drive behind it: the link's own mount is /run's, which
   * stays the same when another drive is mounted there.
   */
  async #ask<T>(path: string, question: string, read: () => Promise<T>): Promise<T | undefined> {
    const drive = this.driveOf(path) && this.#driveBehind(path, await this.#links());
    const key = drive ? `${await this.#mountId(drive)} ${drive}` : path;
    let reads = this.#drives.get(key);
    if (!reads) {
      reads = new DriveReads(this.options.clock ?? systemClock, this.options.timeoutMs ?? AVAILABILITY_TIMEOUT_MS, () => this.#late());
      this.#drives.set(key, reads);
    }
    return reads.ask(question, read);
  }

  #mountId(drive: string): Promise<string | null> {
    return this.options.mountId?.(drive) ?? mountIdAt(drive, (this.options.devices ?? CARD_DEVICES).mountinfo);
  }

  #late(): void {
    console.error(JSON.stringify({ component: "presence", drive: "slow" }));
    if (this.#lateListeners.size === 0) this.#untold = true;
    for (const listener of this.#lateListeners) listener();
  }

  /** The folder the removable drive `path` is on mounts at; null for a path off removable drives. Reads nothing. */
  driveOf(path: string): string | null {
    if (!path.startsWith(`${this.#media}/`)) return null;
    const [first, second] = path.slice(this.#media.length + 1).split("/");
    if (first !== this.#user) return first ? join(this.#media, first) : null;
    return second ? join(this.#media, first, second) : null;
  }

  /** driveOf, with the `links` (#links) followed: one may lead to another. A loop ends at one of its links. */
  #driveBehind(path: string, links: Map<string, string>): string | null {
    let drive = this.driveOf(path);
    const followed = new Set<string>();
    while (drive !== null && links.has(drive) && !followed.has(drive)) {
      followed.add(drive);
      drive = this.driveOf(links.get(drive)!);
    }
    return drive;
  }

  /**
   * Each link in the user's media folder or straight in the media folder,
   * with the path it leads to. The links are on /run's tmpfs, so reading
   * them reads no drive.
   */
  async #links(): Promise<Map<string, string>> {
    const entries = await Promise.all([this.#media, join(this.#media, this.#user)].map((folder) => listDirectory(folder)));
    const links = new Map<string, string>();
    for (const { path } of entries.flat().filter((entry) => entry.isSymlink)) {
      const target = await readlink(path).catch(() => null);
      if (target !== null) links.set(path, resolve(dirname(path), target));
    }
    return links;
  }

  /**
   * Each folder a drive may be mounted at: in the user's media folder or
   * straight in the media folder (older SteamOS), sorted. Not every one
   * holds a mounted drive: one with nothing mounted is an empty folder on
   * /run's tmpfs. Listing the media folder itself reads no drive.
   */
  async #mounts(): Promise<string[]> {
    const userMedia = join(this.#media, this.#user);
    const mounts = [...(await listDirectory(userMedia)), ...(await listDirectory(this.#media)).filter(({ path }) => path !== userMedia)];
    return mounts.filter((entry) => entry.isDirectory).map(({ path }) => path).sort();
  }
}

interface Waiting {
  question: string;
  read: () => Promise<unknown>;
  answer: Promise<unknown>;
  resolve: (answer: unknown) => void;
}

/** One drive's reads: one under way at a time, each with the whole time limit (see the file's comment). */
class DriveReads {
  #waiting: Waiting[] = [];
  #reading = false;
  /** The read under way ran out and still blocks. */
  #silent = false;

  constructor(
    private readonly clock: Clock,
    private limitMs: number,
    private readonly late: () => void,
  ) {}

  /**
   * What `read` answers; undefined when it fails or the drive doesn't
   * answer in time. A `question` already waiting its turn is read once for
   * everyone who asked it. One under way isn't joined: it may have read
   * what changed since.
   */
  ask<T>(question: string, read: () => Promise<T>): Promise<T | undefined> {
    if (this.#silent) return Promise.resolve(undefined);
    let asked = this.#waiting.find((other) => other.question === question);
    if (!asked) {
      const { promise, resolve } = Promise.withResolvers<unknown>();
      asked = { question, read, answer: promise, resolve };
      this.#waiting.push(asked);
      if (!this.#reading) void this.#readAll();
    }
    return asked.answer as Promise<T | undefined>;
  }

  async #readAll(): Promise<void> {
    this.#reading = true;
    for (let next = this.#waiting.shift(); next; next = this.#waiting.shift()) await this.#readOne(next);
    this.#reading = false;
  }

  async #readOne({ read, resolve }: Waiting): Promise<void> {
    const timer = this.clock.setTimeout(() => {
      this.#silent = true;
      resolve(undefined);
      for (const waiting of this.#waiting.splice(0)) waiting.resolve(undefined);
    }, this.limitMs);
    const answer = await read().catch(() => undefined);
    this.clock.clearTimeout(timer);
    if (!this.#silent) return resolve(answer);
    this.#silent = false;
    this.limitMs = Math.max(this.limitMs, Math.min(this.limitMs * 2, SLOW_DRIVE_TIMEOUT_MS));
    this.late();
  }
}
