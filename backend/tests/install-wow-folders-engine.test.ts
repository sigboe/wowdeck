/**
 * Install WoW's location page, engine side (install.wowFolders,
 * install.checkWowFolder): the WoW folders it offers and the free space on
 * the drive that would hold each. The folders are real ones in a temporary
 * home and media folder; only the drive each sits on is faked, by path
 * (DriveStats), since one temporary folder can't be an ext4 card and an
 * exFAT stick at once. Which device each card is and its label come from
 * a fixture mountinfo and /dev/disk/by-label, as udev and the kernel lay
 * them out.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installHandlers } from "../src/api/handlers/install";
import { JsonlServer } from "../src/bridge/jsonl";
import { cardName } from "../src/wow/cards/CardName";
import { Cards } from "../src/wow/cards/Cards";
import { Presence } from "../src/wow/cards/Presence";
import { type DriveStats, FILESYSTEM, WowFolders } from "../src/wow/install/WowFolders";
import { StateStore } from "../src/wow/storage/StateStore";
import { subset } from "./helpers/subset";

const GB = 1_000_000_000;

let root: string;
let home: string;
let media: string;
/** Where the fixture's mount table and udev's label links are. */
let devices: { mountinfo: string; byLabel: string };
/** The drives mounted at a path, by mount path: the deepest one holding a path is its drive. */
let drives: Map<string, { type: number; free: number }>;
/** Every path the free space was read on. */
let statted: string[];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "wowdeck-wow-folders-"));
  home = join(root, "home/deck");
  media = join(root, "run/media");
  mkdirSync(home, { recursive: true });
  mkdirSync(join(media, "deck"), { recursive: true });
  drives = new Map([
    ["/", { type: FILESYSTEM.ext4, free: 900 * GB }],
    [home, { type: FILESYSTEM.ext4, free: 120 * GB }],
    // /run is tmpfs, as is the user's media folder holding the mounts.
    [join(root, "run"), { type: 0x01021994, free: 8 * GB }],
  ]);
  statted = [];
  devices = { mountinfo: join(root, "proc/self/mountinfo"), byLabel: join(root, "dev/disk/by-label") };
  mkdirSync(join(root, "proc/self"), { recursive: true });
  mkdirSync(devices.byLabel, { recursive: true });
  writeFileSync(
    devices.mountinfo,
    "22 1 0:21 / / rw,relatime shared:1 - btrfs /dev/nvme0n1p8 rw\n" +
      "25 22 0:23 / /run rw,nosuid,nodev shared:5 - tmpfs tmpfs rw,mode=755\n",
  );
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** statfs over the fake drives; a missing path fails as statfs does. */
async function statfs(path: string): Promise<DriveStats> {
  statted.push(path);
  await Bun.file(path).stat(); // throws ENOENT for a missing path
  const mount = [...drives.keys()].filter((m) => path === m || path.startsWith(m === "/" ? "/" : `${m}/`)).sort((a, b) => b.length - a.length)[0]!;
  const drive = drives.get(mount)!;
  return { type: drive.type, bavail: drive.free / 4096, bsize: 4096 };
}

/** mountinfo's escape for a path: space, tab, newline and backslash as octal. */
const mountinfoPath = (path: string) => path.replace(/[ \t\n\\]/g, (c) => `\\${c.charCodeAt(0).toString(8).padStart(3, "0")}`);

/** udev's escape for a label link's name (by-label): unsafe bytes as \xNN. */
const labelLink = (label: string) => label.replace(/[ /\\]/g, (c) => `\\x${c.charCodeAt(0).toString(16)}`);

/**
 * A removable drive on `device` (sda1, mmcblk0p1) mounted at
 * /run/media/deck/<name>, or at `at`; with a label, udev links it in
 * /dev/disk/by-label.
 */
function card(name: string, type: number, free: number, { device = "sda1", label = name as string | null, at = join(media, "deck", name) } = {}): string {
  mkdirSync(at, { recursive: true });
  drives.set(at, { type, free });
  appendFileSync(devices.mountinfo, `98 25 8:1 / ${mountinfoPath(at)} rw,nosuid,nodev,relatime shared:60 - ext4 /dev/${device} rw\n`);
  if (label !== null) symlinkSync(`../../${device}`, join(devices.byLabel, labelLink(label)));
  return at;
}

/** WowFolders over the fixture's drives, which the card module lists and names from the fixture's mount table and labels. */
function wowFoldersOver(playOwner: "wowdeck" | "droiddeck" = "wowdeck"): WowFolders {
  const cards = new Cards({
    heldClients: () => [],
    store: new StateStore(join(root, "state.json")),
    presence: new Presence({ homeDir: home, removableMedia: media, mountId: async () => null }),
    cardName: (mount) => cardName(mount, devices),
    runner: { run: async () => ({ status: "exited", code: 0 }) },
    shortcuts: { find: async () => null },
    gettingReadyChanged: () => {},
  });
  return new WowFolders({ homeDir: home, playOwner, statfs, cards });
}

type Answer = { result: Record<string, unknown> | null; error: { code: string; message: string } | null };

function engine({ playOwner = "wowdeck" as "wowdeck" | "droiddeck" } = {}) {
  const wowFolders = wowFoldersOver(playOwner);
  const call = async (method: string, params: unknown = {}) => {
    let response: { result?: unknown } = {};
    const rpc = new JsonlServer((line) => {
      response = JSON.parse(line);
    });
    rpc.handle(installHandlers(subset<Parameters<typeof installHandlers>[0]>({ wowFolders })));
    await rpc.handleLine(JSON.stringify({ id: 1, method, params }));
    return response.result as Answer;
  };
  return {
    list: () => call("install.wowFolders"),
    check: (folder: unknown) => call("install.checkWowFolder", { folder }),
  };
}

const DEFAULT = () => join(home, "Games/World of Warcraft");

describe("install.wowFolders", () => {
  test("offers ~/Games/World of Warcraft before it exists, with the free space of its nearest existing parent", async () => {
    const answer = await engine().list();

    expect(answer).toEqual({
      result: { choices: [{ folder: DEFAULT(), kind: "default", exists: false, freeBytes: 120 * GB }] },
      error: null,
    });
    expect(statted).not.toContain(DEFAULT());
  });

  test("offers ~/Games/World of Warcraft when it is there, with the free space of its own drive", async () => {
    mkdirSync(DEFAULT(), { recursive: true });
    // The folder links nothing, but sits on another drive than the home (a mount).
    drives.set(DEFAULT(), { type: FILESYSTEM.btrfs, free: 300 * GB });

    const answer = await engine().list();

    expect(answer.result).toEqual({ choices: [{ folder: DEFAULT(), kind: "default", exists: true, freeBytes: 300 * GB }] });
  });

  test("offers a WoW folder at the top of an ext4 card, and leaves exFAT, NTFS and FUSE drives out", async () => {
    const sd = card("SD", FILESYSTEM.ext4, 58 * GB, { device: "mmcblk0p1" });
    card("STICK", FILESYSTEM.exfat, 30 * GB, { device: "sda1" });
    card("WINDOWS", FILESYSTEM.ntfs3, 30 * GB, { device: "sdb1" });
    card("FUSED", FILESYSTEM.fuseblk, 30 * GB, { device: "sdc1" });

    const answer = await engine().list();

    expect(answer.result).toEqual({
      choices: [
        { folder: DEFAULT(), kind: "default", exists: false, freeBytes: 120 * GB },
        { folder: join(sd, "World of Warcraft"), kind: "card", card: "SD", battleNet: { kind: "new", refused: null }, exists: false, freeBytes: 58 * GB },
      ],
    });
  });
});

describe("naming a card (GLOSSARY: Card)", () => {
  const cards = async () => ((await engine().list()).result!.choices as { kind: string; card?: string; folder: string }[]).filter((c) => c.kind === "card");

  test("an unlabelled SD card, mounted by its UUID, shows as SD card", async () => {
    const sd = card("3f2a9c1e-5b7d-4e08-9a61-c0d2b4e6f810", FILESYSTEM.ext4, 58 * GB, { device: "mmcblk0p1", label: null });

    expect(await cards()).toEqual([{ folder: join(sd, "World of Warcraft"), kind: "card", card: "SD card", battleNet: { kind: "new", refused: null }, exists: false, freeBytes: 58 * GB }] as never);
  });

  test("an unlabelled USB drive, mounted by its UUID, shows as USB drive", async () => {
    card("7c1e0b44-2f9a-4d3b-8e55-9a0f6c2d1b37", FILESYSTEM.ext4, 30 * GB, { device: "sdb1", label: null });

    expect((await cards()).map((c) => c.card)).toEqual(["USB drive"]);
  });

  test("a card shows by its label, also one udev and the mount table escape", async () => {
    card("WoWCard", FILESYSTEM.ext4, 58 * GB, { device: "mmcblk0p1" });
    card("My WoW", FILESYSTEM.btrfs, 30 * GB, { device: "sda1" });

    expect((await cards()).map((c) => c.card)).toEqual(["My WoW", "WoWCard"]);
  });

  test("on older SteamOS's /run/media/mmcblk0p1, an unlabelled SD card shows as SD card and a labelled one by its label", async () => {
    card("", FILESYSTEM.ext4, 58 * GB, { device: "mmcblk0p1", label: null, at: join(media, "mmcblk0p1") });

    expect((await cards()).map((c) => c.card)).toEqual(["SD card"]);

    rmSync(devices.byLabel, { recursive: true });
    mkdirSync(devices.byLabel);
    symlinkSync("../../mmcblk0p1", join(devices.byLabel, "WoWCard"));
    expect((await cards()).map((c) => c.card)).toEqual(["WoWCard"]);
  });
});

describe("install.checkWowFolder", () => {
  test("takes the player's own folder with its drive's free space", async () => {
    const picked = join(home, "Wow");
    mkdirSync(picked);

    const answer = await engine().check(picked);

    expect(answer).toEqual({ result: { choice: { folder: picked, kind: "custom", exists: true, freeBytes: 120 * GB } }, error: null });
  });

  test("names the card a folder the player picked on an ext4 card is on; a folder on an exFAT drive is no card's", async () => {
    const mount = card("WoWCard", FILESYSTEM.ext4, 60 * GB);
    const stick = card("Stick", FILESYSTEM.exfat, 30 * GB, { device: "sdb1" });

    expect((await engine().check(join(mount, "Games/WoW"))).result).toEqual({
      choice: { folder: join(mount, "Games/WoW"), kind: "custom", card: "WoWCard", battleNet: { kind: "new", refused: null }, exists: false, freeBytes: 60 * GB },
    });
    expect((await engine().check(join(stick, "Games/WoW"))).result).toEqual({
      choice: { folder: join(stick, "Games/WoW"), kind: "custom", exists: false, freeBytes: 30 * GB },
    });
  });

  test("refuses a folder inside a Proton prefix, also through a link, saying why", async () => {
    const pfx = join(home, ".local/share/Steam/steamapps/compatdata/3434826859/pfx");
    mkdirSync(join(pfx, "drive_c/Games"), { recursive: true });
    symlinkSync(join(pfx, "drive_c"), join(home, "c-drive"));

    for (const folder of [join(pfx, "drive_c/Games"), join(pfx, "drive_c/Games/World of Warcraft"), join(home, "c-drive/Games")]) {
      const answer = await engine().check(folder);
      expect(answer.result).toBeNull();
      expect(answer.error?.code).toBe("in_prefix");
    }
  });

  test("refuses a symlink and a file, as install.download does", async () => {
    mkdirSync(join(home, "Real"));
    symlinkSync(join(home, "Real"), join(home, "Linked"));
    writeFileSync(join(home, "notes.txt"), "");

    for (const folder of [join(home, "Linked"), join(home, "notes.txt")]) {
      const answer = await engine().check(folder);
      expect(answer.result).toBeNull();
      expect(answer.error?.code).toBe("not_a_folder");
    }
  });

  test("refuses a path that isn't an absolute folder", async () => {
    expect((await engine().check("Games/World of Warcraft")).error?.code).toBe("invalid_request");
    expect((await engine().check(42)).error?.code).toBe("invalid_request");
  });
});

describe("refused folders on the list", () => {
  test("leaves out a default that is a link and a card whose WoW folder is a file", async () => {
    mkdirSync(join(home, "Games"));
    mkdirSync(join(home, "Elsewhere"));
    symlinkSync(join(home, "Elsewhere"), DEFAULT());
    const sd = card("SD", FILESYSTEM.ext4, 58 * GB);
    writeFileSync(join(sd, "World of Warcraft"), "");

    expect((await engine().list()).result).toEqual({ choices: [] });
  });
});

test("DroidDeck refuses both, since its store sets up WoW", async () => {
  const droidDeck = engine({ playOwner: "droiddeck" });
  expect((await droidDeck.list()).error?.code).toBe("not_on_droiddeck");
  expect((await droidDeck.check(DEFAULT())).error?.code).toBe("not_on_droiddeck");
});

describe("the card a new Battle.net goes on (WowFolders.card, ADR 0025)", () => {
  const wowFolders = () => wowFoldersOver();
  /** The card a folder is on, as its mount and name. */
  const cardOf = async (folder: string) => {
    const card = await wowFolders().card(folder);
    return card && { mount: card.battleNet.mount, name: card.name };
  };

  test("a card's WoW folder the location page offers: the card's Battle.net at its mount, and its name", async () => {
    const mount = card("WoWCard", FILESYSTEM.ext4, 60 * GB);

    expect(await cardOf(join(mount, "World of Warcraft"))).toEqual({ mount, name: "WoWCard" });
  });

  test("a folder the player picked elsewhere on a card is that card's too: a WoW folder on a card gets the card's Battle.net", async () => {
    const mount = card("WoWCard", FILESYSTEM.ext4, 60 * GB);

    expect(await cardOf(join(mount, "Games/World of Warcraft"))).toEqual({ mount, name: "WoWCard" });
  });

  test("the default folder, a folder a card refuses and a card the page leaves out are no card's", async () => {
    const mount = card("WoWCard", FILESYSTEM.ext4, 60 * GB);
    const stick = card("Stick", FILESYSTEM.exfat, 60 * GB, { device: "sdb1" });
    mkdirSync(join(mount, "Real"));
    symlinkSync(join(mount, "Real"), join(mount, "Linked"));

    expect(await cardOf(DEFAULT())).toBeNull();
    expect(await cardOf(join(mount, "Linked"))).toBeNull();
    expect(await cardOf(join(stick, "World of Warcraft"))).toBeNull();
    expect(await cardOf(join(stick, "Games/World of Warcraft"))).toBeNull();
  });
});
