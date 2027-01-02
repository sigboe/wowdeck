/**
 * The one card fixture every card test uses (GLOSSARY: Card, WoWDeck's
 * marker; ADR 0025): a card in a temporary media folder, as Install WoW
 * leaves it, with its Battle.net in `WoWDeck/prefix`, WoWDeck's marker in
 * its WoW folder and the W: drive linking to the card's root. It mounts,
 * unmounts and relabels the way udisks does (the card's folder appears,
 * goes or moves under `<media>/<user>/`), and tells a fake media watch
 * when one is given, as inotify would.
 *
 * `mediaWatch` is the fake mount watch and its clock: the engine's
 * `removableMedia` option, with timers that run only when the test
 * advances them (AGENTS.md rule 7).
 */

import { existsSync, mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import type { Clock } from "../../src/wow/utils/clock";
import { waitUntil } from "./wait-until";

/** The card id in the fixture card's marker, unless a test names another. */
export const CARD_ID = "5f0c1d2e-8a4b-4c6d-9e7f-0a1b2c3d4e5f";

const BATTLE_NET_DIR = "pfx/drive_c/Program Files (x86)/Battle.net";
/** Battle.net's settings file, from the prefix. */
export const BATTLE_NET_CONFIG = "pfx/drive_c/users/steamuser/AppData/Roaming/Battle.net/Battle.net.config";
const PRODUCT: Record<Flavor, string> = { _retail_: "wow", _classic_era_: "wow_classic_era" };
const VERSION: Record<Flavor, string> = { _retail_: "11.0.2", _classic_era_: "1.15.7" };
const ADDON: Record<Flavor, string> = { _retail_: "RetailOnly", _classic_era_: "EraOnly" };

type Flavor = "_retail_" | "_classic_era_";

export interface CardOptions {
  /** The folder the media folder (`run/media`) and the card's away place are made in. */
  root: string;
  /** The user folder in the media folder, named after the home folder (SteamOS: /run/media/deck). */
  user?: string;
  /** Mounted straight in the media folder, as older SteamOS mounts the SD card (/run/media/mmcblk0p1), not in the user's folder. */
  straightInMedia?: boolean;
  /** The card's filesystem label: its mount folder's name. */
  label?: string;
  cardId?: string;
  /**
   * WoWDeck's marker: extra fields over a valid one, the file's text as
   * written, or null for a card with none (set up by hand or by another tool).
   */
  marker?: Record<string, unknown> | string | null;
  /** Where on the card the WoW folder is when the player picked it through Custom: the card's Battle.net names it as DefaultInstallPath. */
  wowAt?: string;
  /** Battle.net's launcher in the card's prefix (default true); false: a card with no Battle.net. */
  battleNet?: boolean;
  /** WoW clients in the WoW folder, each with one addon (RetailOnly, EraOnly). */
  clients?: Flavor[];
  /** Start with the card out: it lies at `away` until `mount`. */
  out?: boolean;
  /** Told of every mount, unmount and relabel, as inotify tells the engine's watch. */
  watch?: MediaWatch;
}

export interface TestCard {
  /** The media folder (`<root>/run/media`) and the user's folder in it. */
  readonly media: string;
  readonly userMedia: string;
  /** Where the card is mounted now, or would be: `<media>/<user>/<label>`. */
  readonly mount: string;
  readonly label: string;
  readonly cardId: string;
  /** The card's WoW folder, its Battle.net's prefix and launcher, at the mount now. */
  readonly wowFolder: string;
  readonly prefix: string;
  readonly launcher: string;
  /** The launch option that sets the card Battle.net's prefix at the mount now. */
  readonly launchOptions: string;
  /** Where the card's folder lies while it is out. */
  readonly away: string;
  readonly isIn: boolean;
  /** This machine's record of the card with shortcut `appId` (StateStore installWowCards), at the mount now. */
  record(appId: number, name?: string): { appId: number; mount: string; cardId: string; name?: string };
  /** Unmount the card: its folder goes from the media folder. `tell: false`: the watch misses it, as with no engine running. */
  unmount(options?: { tell?: boolean }): void;
  /** Mount the card, at `label` (its label so far unless given). */
  mountAt(label?: string, options?: { tell?: boolean }): string;
  /** Unmount and mount again under `label`, as a relabel does. */
  relabel(label: string, options?: { tell?: boolean }): string;
  /** Write the card's files again at its mount: a card inserted for the first time. */
  write(): void;
}

/** A card per `options`, written to disk: mounted, or out when `options.out`. */
export function card(options: CardOptions): TestCard {
  const media = join(options.root, "run/media");
  const userMedia = join(media, options.user ?? "deck");
  let label = options.label ?? "WoWCard";
  const cardId = options.cardId ?? CARD_ID;
  const wowAt = options.wowAt ?? "World of Warcraft";
  const away = join(options.root, `${label}.out`);
  let isIn = !options.out;
  const at = (mount: string) => ({
    wowFolder: join(mount, wowAt),
    prefix: join(mount, "WoWDeck/prefix"),
  });
  const mountOf = () => join(options.straightInMedia ? media : userMedia, label);

  function writeAt(base: string): void {
    const { wowFolder, prefix } = at(base);
    mkdirSync(wowFolder, { recursive: true });
    if (options.battleNet !== false) {
      mkdirSync(join(prefix, BATTLE_NET_DIR), { recursive: true });
      writeFileSync(join(prefix, BATTLE_NET_DIR, "Battle.net Launcher.exe"), "MZ");
      // The card's W: drive is the card itself, through a link that moves with it (ADR 0025).
      mkdirSync(join(prefix, "pfx/dosdevices"), { recursive: true });
      if (!existsSync(join(prefix, "pfx/dosdevices/w:"))) symlinkSync("../../../..", join(prefix, "pfx/dosdevices/w:"));
      if (options.wowAt) {
        mkdirSync(dirname(join(prefix, BATTLE_NET_CONFIG)), { recursive: true });
        writeFileSync(join(prefix, BATTLE_NET_CONFIG), JSON.stringify({ Client: { Install: { DefaultInstallPath: `W:/${wowAt}` } } }));
      }
    }
    const clients = options.clients ?? [];
    for (const flavor of clients) {
      const addon = join(wowFolder, flavor, "Interface/AddOns", ADDON[flavor]);
      mkdirSync(addon, { recursive: true });
      writeFileSync(join(addon, `${ADDON[flavor]}.toc`), `## Title: ${ADDON[flavor]}\n## Interface: 110002\n`);
      writeFileSync(join(wowFolder, flavor, ".flavor.info"), `Product Flavor!STRING:0\n${PRODUCT[flavor]}\n`);
    }
    if (clients.length > 0) {
      const rows = clients.map((flavor) => `${PRODUCT[flavor]}|${VERSION[flavor]}`).join("\n");
      writeFileSync(join(wowFolder, ".build.info"), `Product!STRING:0|Version!STRING:0\n${rows}\n`);
    }
    if (options.marker === null) return;
    const marker = typeof options.marker === "string"
      ? options.marker
      : JSON.stringify({
        branding: "world-of-warcraft-classic",
        artworkSet: "horde",
        prefix: relative(wowFolder, prefix),
        cardId,
        ...options.marker,
      });
    writeFileSync(join(wowFolder, "wowdeck.json"), marker);
  }

  mkdirSync(userMedia, { recursive: true });
  writeAt(isIn ? mountOf() : away);

  const tell = (path: string) => options.watch?.notify(path);

  return {
    media,
    userMedia,
    get mount() {
      return mountOf();
    },
    get label() {
      return label;
    },
    cardId,
    get wowFolder() {
      return at(mountOf()).wowFolder;
    },
    get prefix() {
      return at(mountOf()).prefix;
    },
    get launcher() {
      return join(at(mountOf()).prefix, BATTLE_NET_DIR, "Battle.net Launcher.exe");
    },
    get launchOptions() {
      return `STEAM_COMPAT_DATA_PATH="${at(mountOf()).prefix}" %command%`;
    },
    away,
    get isIn() {
      return isIn;
    },
    record(appId, name) {
      return { appId, mount: mountOf(), cardId, ...(name === undefined ? {} : { name }) };
    },
    unmount({ tell: telling = true } = {}) {
      if (!isIn) throw new Error("the card is already out");
      renameSync(mountOf(), away);
      isIn = false;
      if (telling) tell(mountOf());
    },
    mountAt(to = label, { tell: telling = true } = {}) {
      if (isIn) throw new Error("the card is already in");
      label = to;
      renameSync(away, mountOf());
      isIn = true;
      if (telling) tell(mountOf());
      return mountOf();
    },
    relabel(to, options) {
      this.unmount(options);
      return this.mountAt(to, options);
    },
    write() {
      if (isIn) rmSync(mountOf(), { recursive: true, force: true });
      rmSync(away, { recursive: true, force: true });
      writeAt(mountOf());
      isIn = true;
      tell(mountOf());
    },
  };
}

type Task = () => void | Promise<void>;

export interface MediaWatch {
  /** The engine's `removableMedia` option: the media folder, the fake directory watch and its clock. */
  readonly removableMedia: {
    root: string;
    clock: Clock;
    watchDirectory: (path: string, onChange: (name: string | null) => void) => { close(): void };
    watchMountTable: (onChange: (target: string) => void) => { close(): void };
  };
  readonly clock: Clock;
  /** Whether a folder is watched now. */
  watches(path: string): boolean;
  /** Timers still waiting. */
  pending(): number;
  /** Tell the watch on `path`'s folder that `path` changed, as inotify would. */
  notify(path: string): void;
  /** Tell the mount table's followers that a file system was mounted or unmounted at `path`, as findmnt --poll would. */
  mountTable(path: string): void;
  /** Run the timers due within `ms`, letting what each starts settle. */
  advance(ms: number): Promise<void>;
  /** Let the watch's checks after a mount or unmount run (MOUNT_SETTLE_MS, then MOUNT_FOLLOW_UP_MS). */
  settle(): Promise<void>;
  /** Wait until the engine's watch watches `path` (it looks at the media folder first). */
  ready(path: string): Promise<void>;
}

/** A fake mount watch over `<root>/run/media`, and timers that run only when advanced. */
export function mediaWatch(root: string): MediaWatch {
  let now = 0;
  const tasks = new Map<Task, number>();
  const watched = new Map<string, (name: string | null) => void>();
  const tableFollowers = new Set<(target: string) => void>();
  const clock: Clock = {
    setTimeout(task: Task, ms: number) {
      tasks.set(task, now + ms);
      return task;
    },
    clearTimeout(task: unknown) {
      tasks.delete(task as Task);
    },
  };
  const watch: MediaWatch = {
    removableMedia: {
      root: join(root, "run/media"),
      clock,
      watchDirectory: (path, onChange) => {
        watched.set(path, onChange);
        return { close: () => watched.delete(path) };
      },
      watchMountTable: (onChange) => {
        tableFollowers.add(onChange);
        return { close: () => tableFollowers.delete(onChange) };
      },
    },
    clock,
    watches: (path) => watched.has(path),
    pending: () => tasks.size,
    notify(path) {
      watched.get(dirname(path))?.(basename(path));
    },
    mountTable(path) {
      for (const follower of tableFollowers) follower(path);
    },
    async advance(ms) {
      const until = now + ms;
      for (;;) {
        const next = [...tasks].sort(([, a], [, b]) => a - b)[0];
        if (!next || next[1] > until) break;
        tasks.delete(next[0]);
        now = next[1];
        await next[0]();
        // Let the probes and the announcements they start settle.
        for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
      }
      now = until;
    },
    settle: () => watch.advance(10_000),
    async ready(path) {
      // The engine looks at the folders on disk first; on a busy machine that
      // takes a while. Unready, a notify would reach nobody, so say so.
      await waitUntil(() => watched.has(path));
      if (!watched.has(path)) throw new Error(`the engine never watched ${path}`);
    },
  };
  return watch;
}
