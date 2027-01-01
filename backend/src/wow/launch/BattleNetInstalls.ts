/**
 * Battle.net's own list of installed games in a Wine prefix (project-owned).
 *
 * The Agent keeps it in `drive_c/ProgramData/Battle.net/Agent/product.db`, a
 * protobuf message. Only the fields read here are decoded; their numbers were
 * checked against Battle.net 2.53.8 on Steam Deck and Linux (2026-11-19):
 *
 *   Database        1: ProductInstall (repeated)   3: Operation, the unfinished one (#435's snapshots)
 *   ProductInstall  1: uid ("wow_classic_era")   3: UserSettings
 *                   4: CachedProductState
 *   UserSettings    1: install path ("Z:/home/deck/Applications/World of Warcraft")
 *                  13: game subfolder ("_classic_era_")
 *   Operation       3: its paths ("/install/wow_classic", "/update/wow_classic")
 *   CachedProductState 1: BaseProductState   BaseProductState 1: installed
 *
 * DEVICE (kaptan, 2026-12-03, #407): a client download cancelled before it
 * finished stays listed with `installed` 0, and the Agent takes a new
 * install of it; an installed client has 1, and the Agent refuses a second
 * (error 2410, #406). The flag turns 1 long before a download ends, though:
 * clients cancelled at 1.7 to 11 % read 1, those at 1.1 % and less 0 (kaptan,
 * 2026-12-06, docs/hardware/2026-12-06-435-agent-leftovers). So 0 says a
 * client never finished, and 1 doesn't say that it did.
 *
 * Paths and file contents are personal data: never log them.
 */
import { lstat, readFile, readlink, realpath, stat } from "../fs/disk";
import { dirname, join, resolve } from "node:path";

export interface BattleNetInstall {
  uid: string;
  /** The client folder, canonical. */
  path: string;
}

export interface ProductDbInstall {
  uid: string;
  installPath: string;
  subfolder: string;
  /** BaseProductState's `installed`: false only for a client that never finished, true from 1 to 2 % of its download on (DEVICE, above). */
  installed: boolean;
}

/** Far above a real product.db (a few KiB); guards against reading junk. */
const MAX_BYTES = 4 * 1024 * 1024;

const PRODUCT_DB = "drive_c/ProgramData/Battle.net/Agent/product.db";

/**
 * The game clients Battle.net has installed in this prefix. Null when the
 * prefix has no readable product.db; an empty list when it lists no client.
 * A client can be on another drive than the prefix, which may not answer:
 * `canonical` (Presence.canonical) follows its path, undefined for none.
 */
export async function battleNetInstalls(
  prefix: string,
  canonical: (path: string) => Promise<string | undefined>,
): Promise<BattleNetInstall[] | null> {
  let installs: ProductDbInstall[];
  try {
    const file = join(prefix, PRODUCT_DB);
    if ((await stat(file)).size > MAX_BYTES) return null;
    installs = parseProductDb(await readFile(file));
  } catch {
    return null;
  }
  const resolved = await Promise.all(installs.map(async ({ uid, installPath, subfolder }) => {
    // A subfolder is one folder name; Battle.net never writes a path there.
    if (!subfolder || /[\\/]/.test(subfolder) || subfolder === "." || subfolder === "..") return;
    const root = await linuxPath(prefix, installPath);
    const path = root && await canonical(join(root, subfolder));
    return path ? { uid, path } : undefined;
  }));
  return resolved.filter((install) => install !== undefined);
}

/**
 * The uid of every product Battle.net counts installed in this prefix's
 * product.db, also those whose folder is gone; an empty list when it can't
 * be read.
 */
export async function installedProducts(prefix: string): Promise<string[]> {
  try {
    const file = join(prefix, PRODUCT_DB);
    if ((await stat(file)).size > MAX_BYTES) return [];
    return parseProductDb(await readFile(file))
      .filter(({ installed }) => installed)
      .map(({ uid }) => uid);
  } catch {
    return [];
  }
}

/**
 * What this prefix's Battle.net says of the client in `clientFolder` of
 * `wowFolder`: "installed"; "unfinished", a download of `uid` that never
 * finished; "not_listed" there; or "unreadable", also while a
 * `product.db.new` lies beside it. Only "unfinished" says the files aren't
 * the player's.
 */
export async function clientListed(
  prefix: string,
  uid: string,
  wowFolder: string,
  clientFolder: string,
): Promise<"installed" | "unfinished" | "not_listed" | "unreadable"> {
  let installs: ProductDbInstall[];
  let folder: string;
  try {
    installs = parseProductDb(await wholeProductDb(prefix));
    folder = await realpath(wowFolder);
  } catch {
    return "unreadable";
  }
  let listed: "unfinished" | "not_listed" = "not_listed";
  for (const install of installs) {
    if (install.subfolder !== clientFolder) continue;
    const root = windowsPath(prefix, install.installPath);
    if (!root || (await realpath(root).catch(() => null)) !== folder) continue;
    if (install.installed) return "installed";
    if (install.uid === uid) listed = "unfinished";
  }
  return listed;
}

/**
 * Whether this prefix's Agent surely holds nothing of client `uid`: its
 * `product.db` neither lists the client, wherever, nor stores an operation
 * of it. DEVICE (kaptan, 2027-01-01): an Agent started while a client's
 * drive was out took it off the list (4 of 4), and with the drive back in
 * never went on with its download (3 of 3). False when the file can't be read.
 */
export async function agentDropped(prefix: string, uid: string): Promise<boolean> {
  try {
    const bytes = await wholeProductDb(prefix);
    const operations = [...fields(bytes)].flatMap((field) => (field.number === 3 && field.bytes ? [...fields(field.bytes)] : []));
    return (
      !parseProductDb(bytes).some((install) => install.uid === uid) &&
      !operations.some(({ number, bytes: path }) => number === 3 && path !== undefined && text(path).endsWith(`/${uid}`))
    );
  } catch {
    return false;
  }
}

/** This prefix's `product.db`. Throws when it can't be read, or the Agent's last write of it was cut short. */
async function wholeProductDb(prefix: string): Promise<Uint8Array> {
  const file = join(prefix, PRODUCT_DB);
  // The Agent looks for a `product.db.new` at its start (E-24's Agent log): one lying there is taken for a write cut short.
  if (await lstat(`${file}.new`).then(() => true, missing)) throw new Error("product.db was being written");
  if ((await stat(file)).size > MAX_BYTES) throw new Error("product.db is too large");
  return readFile(file);
}

/** For a catch: false for a file that isn't there; any other error says nothing, so it is thrown on. */
function missing(err: NodeJS.ErrnoException): false {
  if (err.code === "ENOENT") return false;
  throw err;
}

/** A drive-letter path through the prefix's own dosdevices links. */
function windowsPath(prefix: string, path: string): string | undefined {
  const parts = driveLetter(prefix, path);
  return parts && join(parts.link, parts.rest);
}

/** The same path with its letter's link followed, by reading the link only: it then names the drive it is on. */
async function linuxPath(prefix: string, path: string): Promise<string | undefined> {
  const parts = driveLetter(prefix, path);
  if (!parts) return;
  const target = await readlink(parts.link).catch(() => parts.link);
  return join(resolve(dirname(parts.link), target), parts.rest);
}

/** A drive-letter path's link in the prefix's dosdevices, and the path below it. */
function driveLetter(prefix: string, path: string): { link: string; rest: string } | undefined {
  const match = /^([a-z]):(?:[\\/](.*))?$/i.exec(path);
  if (!match) return;
  return { link: join(prefix, "dosdevices", `${match[1]!.toLowerCase()}:`), rest: (match[2] ?? "").replaceAll("\\", "/") };
}

/** Throws on malformed input. */
export function parseProductDb(bytes: Uint8Array): ProductDbInstall[] {
  const installs: ProductDbInstall[] = [];
  for (const field of fields(bytes)) {
    if (field.number !== 1 || !field.bytes) continue;
    let uid = "";
    let installPath = "";
    let subfolder = "";
    let installed = false;
    for (const install of fields(field.bytes)) {
      if (install.number === 1 && install.bytes) uid = text(install.bytes);
      if (install.number === 4 && install.bytes) installed = isInstalled(install.bytes);
      if (install.number !== 3 || !install.bytes) continue;
      for (const setting of fields(install.bytes)) {
        if (setting.number === 1 && setting.bytes) installPath = text(setting.bytes);
        if (setting.number === 13 && setting.bytes) subfolder = text(setting.bytes);
      }
    }
    if (uid) installs.push({ uid, installPath, subfolder, installed });
  }
  return installs;
}

/** CachedProductState's BaseProductState `installed` flag. */
function isInstalled(cached: Uint8Array): boolean {
  for (const state of fields(cached)) {
    if (state.number !== 1 || !state.bytes) continue;
    for (const flag of fields(state.bytes)) {
      if (flag.number === 1 && flag.value !== undefined) return flag.value !== 0;
    }
  }
  return false;
}

const decoder = new TextDecoder("utf-8", { fatal: true });
const text = (bytes: Uint8Array) => decoder.decode(bytes);

interface Field {
  number: number;
  /** Set for length-delimited fields only. */
  bytes?: Uint8Array;
  /** Set for varint fields only. */
  value?: number;
}

function* fields(bytes: Uint8Array): Generator<Field> {
  let offset = 0;
  const varint = (): number => {
    let value = 0;
    for (let shift = 1; ; shift *= 128) {
      if (offset >= bytes.length || shift > 2 ** 63) throw new Error("Truncated protobuf varint");
      const byte = bytes[offset++]!;
      value += (byte & 0x7f) * shift;
      if (byte < 0x80) return value;
    }
  };
  const skip = (length: number) => {
    if (length > bytes.length - offset) throw new Error("Truncated protobuf field");
    offset += length;
  };
  while (offset < bytes.length) {
    const key = varint();
    const number = Math.floor(key / 8);
    switch (key % 8) {
      case 0:
        yield { number, value: varint() };
        break;
      case 1:
        skip(8);
        yield { number };
        break;
      case 2: {
        const length = varint();
        const start = offset;
        skip(length);
        yield { number, bytes: bytes.subarray(start, offset) };
        break;
      }
      case 5:
        skip(4);
        yield { number };
        break;
      default:
        throw new Error("Unsupported protobuf wire type");
    }
  }
}
