/**
 * Install WoW's location page, engine side (install.wowFolders,
 * install.checkWowFolder): the WoW folders it offers and the free space on
 * the drive that would hold each. The folders are real ones in a temporary
 * home and media folder; only the drive each sits on is faked, by path
 * (DriveStats), since one temporary folder can't be an ext4 card and an
 * exFAT stick at once.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installHandlers } from "../src/api/handlers/install";
import { JsonlServer } from "../src/bridge/jsonl";
import { type DriveStats, FILESYSTEM, WowFolders } from "../src/wow/install/WowFolders";
import { subset } from "./helpers/subset";

const GB = 1_000_000_000;

let root: string;
let home: string;
let media: string;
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

/** A removable drive mounted at /run/media/deck/<name>. */
function card(name: string, type: number, free: number): string {
  const mount = join(media, "deck", name);
  mkdirSync(mount, { recursive: true });
  drives.set(mount, { type, free });
  return mount;
}

type Answer = { result: Record<string, unknown> | null; error: { code: string; message: string } | null };

function engine({ playOwner = "wowdeck" as "wowdeck" | "droiddeck" } = {}) {
  const wowFolders = new WowFolders({ homeDir: home, mediaRoot: media, playOwner, statfs });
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
    const sd = card("SD", FILESYSTEM.ext4, 58 * GB);
    card("STICK", FILESYSTEM.exfat, 30 * GB);
    card("WINDOWS", FILESYSTEM.ntfs3, 30 * GB);
    card("FUSED", FILESYSTEM.fuseblk, 30 * GB);

    const answer = await engine().list();

    expect(answer.result).toEqual({
      choices: [
        { folder: DEFAULT(), kind: "default", exists: false, freeBytes: 120 * GB },
        { folder: join(sd, "World of Warcraft"), kind: "card", card: "SD", exists: false, freeBytes: 58 * GB },
      ],
    });
  });
});

describe("install.checkWowFolder", () => {
  test("takes the player's own folder with its drive's free space", async () => {
    const picked = join(home, "Wow");
    mkdirSync(picked);

    const answer = await engine().check(picked);

    expect(answer).toEqual({ result: { choice: { folder: picked, kind: "custom", exists: true, freeBytes: 120 * GB } }, error: null });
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
