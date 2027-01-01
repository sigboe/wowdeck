/**
 * The clients a cancel or a handoff removed from a WoW folder that
 * Blizzard's Agent still holds (#435, #436; GLOSSARY: Cancel, Handoff;
 * ADR 0022). WoWDeck's cleanup stops the Agent mid-job and removes the
 * partial client's files, but the Agent keeps three things the cleanup
 * can't reach (DEVICE, kaptan 2026-12-06,
 * docs/hardware/2026-12-06-435-agent-leftovers):
 * - its own record of the client, from which it recreates the client folder
 *   empty at every start;
 * - the interrupted operation, which it takes up again at its next start
 *   for about ten seconds (a new install's progress reads 1202 meanwhile);
 * - the client's rows in the WoW folder's `.product.db` and `.build.info`.
 *   With another client left in the folder, those stay with the shared
 *   files, and the next install of the client fails at once (1200, error
 *   5016).
 *
 * So the Agent forgets each such client at its next start in that
 * Battle.net, before the install form: `POST /uninstall {uid,
 * run_compaction: true}`, the one call of Battle.net's own uninstall
 * WoWDeck makes. Every freshly started Agent on kaptan took it. It then
 * removes the client's folder, records and rows, and leaves two files in
 * the client folder (LEFTOVERS), which WoWDeck removes, with the folder
 * once it is empty. `Data` stays as it is.
 *
 * The Agent refuses `/uninstall` while it has a job (spike #366: error
 * 2410). The ask comes after the start, so the job can only be the
 * operation it took up again, which it ends within seconds: the ask is
 * repeated until the Agent takes it. The Agent may hold the uninstall
 * behind its own update (T3b: not begun 39 s after it was taken), and its
 * next start then completes it within seconds (T3c). So the wait is
 * bounded (FORGET_POLLS): a client not forgotten by then stays recorded,
 * and `forget` answers it as held. While the Agent holds one, it answers a
 * new install of any client with state 0 and never begins it (#447), so
 * the install run starts the Agent once more and asks again, and the run
 * starts no download while one is still held
 * (ClientDownloadRunner.startForgetting).
 *
 * A cleanup that couldn't reach the WoW folder (its SD card out, #450)
 * removed nothing: its record keeps `filesLeft` until `removeFiles` finds
 * the folder back and removes the partial client as the cleanup would
 * have, if something still says it is the one the Agent left: another
 * machine may have finished it meanwhile (#531,
 * ClientDownloadRunner's #leftFiles). Until that is settled, the Agent isn't
 * asked to forget it: its uninstall removes the client folder too. Nor is
 * it started at all while another drive is at that path (InterruptedClients).
 *
 * Two drives can have the same path (#532), so a Battle.net can have several
 * records of one client: one per WoW folder and drive that still holds its
 * files, and at most one without files, for the client as the Agent knows it.
 *
 * A record also says what the next download into that folder finds there
 * (`find`): the shared root entries the earlier download made, the Agent put
 * back (T4a, q4), so the download counts them as its own. Of the client
 * folder that holds only as far as the record's `agent` says
 * (ClientDownloadRunner's #putBack).
 *
 * Paths are personal data: never logged.
 */

import { lstat, readdir, rmdir, unlink } from "../fs/disk";
import { join } from "node:path";
import { type Filesystem, isFilesystem } from "../cards/Filesystem";
import { type FolderMove, movedPath } from "../cards/FolderMove";
import { installableWowClient } from "../clients";
import { type ClientFiles, hasPlayerData, isClientFiles } from "./ClientFiles";
import { errorCode, log } from "./InstallCommon";
import { NotAFolder, removePartialClient, SHARED_ROOT_ENTRIES } from "./PartialClient";
import { type AgentAnswer, isFolder, isRecord, isShortcutAppId } from "./Shapes";

/**
 * A client a cleanup removed. `agent`: "left" while no Agent start of
 * WoWDeck's has seen it since; "asked" once one asked the Agent to forget
 * it without seeing it gone; "forgot" once the Agent no longer holds it.
 */
export interface LeftClient {
  appId: number;
  versionUid: string;
  wowFolder: string;
  clientFolder: string;
  /** The shared root entries there before the download that left it (DownloadTarget `sharedExisted`). */
  sharedExisted: string[];
  agent: "left" | "asked" | "forgot";
  /** The cleanup couldn't reach the WoW folder (its card out): the partial client is still in it, for removeFiles. Absent once it isn't. */
  filesLeft?: true;
  /** The filesystem the download went to (DownloadTarget `filesystem`). */
  filesystem?: Filesystem;
  /** With `filesLeft`: the client's files as the Agent left them (DownloadTarget `files`); absent when they weren't read. */
  files?: ClientFiles;
  /** With `filesLeft`: the client was in the installation list before the download (DownloadTarget `listed`), so it stays there. */
  listed?: true;
}

/** Where the records are kept across engine restarts (StateStore `installWowLeftClients`). */
export interface LeftClientStore {
  load(): LeftClient[];
  save(clients: LeftClient[]): void;
}

/**
 * What to do with files a cleanup couldn't reach (removeFiles): "out" while
 * the WoW folder isn't there, or is another drive's, which leaves them for the next call; "wait"
 * for the next call; "remove"; or keep them for good, and why:
 * - "agent_running": something runs in the client's prefix, as the cleanup
 *   keeps them (the player may carry the client on in Battle.net);
 * - KeepFiles.
 */
export type LeftFiles = "out" | "wait" | "remove" | { keep: "agent_running" | KeepFiles };

/**
 * Why a client's files may be the player's by now, so nothing deletes them:
 * - what that Battle.net's `product.db` says (clientListed): the client is
 *   installed, isn't listed there, or the file can't be read;
 * - what the files say (ClientFiles): they hold the player's settings or
 *   addons, or changed since the Agent left them;
 * - "files_unknown": the drive was away, and nothing says what the Agent
 *   left on it.
 */
export type KeepFiles = "client_installed" | "client_not_listed" | "product_db_unreadable" | "player_data" | "files_changed" | "files_unknown";

type AgentCall = (method: string, path: string, body?: string) => Promise<AgentAnswer>;

/** DEVICE (#435, S6 on kaptan): the files of the client folder the Agent's uninstall left behind. */
const LEFTOVERS: readonly string[] = ["libxell.dll", "WowClassic_loader.dll"].map((name) => name.toLowerCase());

/**
 * How long an Agent start waits for the Agent to forget: asks or reads
 * FORGET_POLL_MS apart, FORGET_WAIT_MS in all. The operation it took up
 * again ended within ten seconds on kaptan, and a taken uninstall
 * completed within a second once it ran. An Agent call that never answers
 * (AgentHelper AGENT_CALL_MS) ends the wait. A card's start takes up to
 * AgentHelper CARD_START_MS: all three fit within the bridge's deadline
 * for a resume (main.py AGENT_START_TIMEOUT).
 */
const FORGET_POLL_MS = 2000;
export const FORGET_WAIT_MS = 50_000;
const FORGET_POLLS = FORGET_WAIT_MS / FORGET_POLL_MS;
/** The read before which the connection is asked about: after twice those ten seconds, so a start that only takes its time doesn't hang on the answer. */
const CONNECTION_POLL = 20_000 / FORGET_POLL_MS;

/** The Agent's error codes for `/uninstall`: 2410 it has a job (spike #366), 2421 it holds no such client (spike #366, #435). */
const BUSY = 2410;
const NOT_INSTALLED = 2421;

const STATES: readonly LeftClient["agent"][] = ["left", "asked", "forgot"];

/** Stored records as saved, any malformed one dropped. */
export function readLeftClients(stored: unknown): LeftClient[] {
  if (!Array.isArray(stored)) return [];
  return stored.flatMap((entry): LeftClient[] => {
    if (!isRecord(entry)) return [];
    const { appId, versionUid, wowFolder, clientFolder, sharedExisted, agent, filesLeft, filesystem, files, listed } = entry;
    const client = installableWowClient(versionUid);
    if (!isShortcutAppId(appId) || !client || client.folder !== clientFolder || !isFolder(wowFolder)) return [];
    if (!Array.isArray(sharedExisted) || !sharedExisted.every((name) => SHARED_ROOT_ENTRIES.includes(name))) return [];
    if (!STATES.includes(agent as LeftClient["agent"])) return [];
    if (filesLeft !== undefined && filesLeft !== true) return [];
    if (filesystem !== undefined && !isFilesystem(filesystem)) return [];
    if (files !== undefined && !isClientFiles(files)) return [];
    if (listed !== undefined && listed !== true) return [];
    const read: LeftClient = { appId, versionUid: client.versionUid, wowFolder, clientFolder: client.folder, sharedExisted: [...sharedExisted], agent: agent as LeftClient["agent"] };
    return [
      {
        ...read,
        ...(filesLeft ? { filesLeft } : {}),
        ...(filesystem === undefined ? {} : { filesystem }),
        ...(files ? { files: { digest: files.digest, newest: files.newest } } : {}),
        ...(listed ? { listed } : {}),
      },
    ];
  });
}

/** What the Agent answered to an ask or a read: gone, taken (working on it), busy with a job, or anything else. */
type Answer = "gone" | "taken" | "busy" | "unexpected";

function body(answer: AgentAnswer): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(answer.body);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** `POST /uninstall`: 200 with the operation to follow, or 200 with an error code (#435, leftovers.json). */
function readAsk(answer: AgentAnswer, versionUid: string): Answer {
  const parsed = answer.status === 200 ? body(answer) : null;
  if (parsed?.response_uri === `/uninstall/${versionUid}`) return "taken";
  if (parsed?.error === NOT_INSTALLED) return "gone";
  if (parsed?.error === BUSY) return "busy";
  return "unexpected";
}

/**
 * `GET /uninstall/<uid>`: 200 with its progress while it is held or runs,
 * 404 once it is done (#435). `uninstall_complete` true was never
 * recorded; it is read as done too.
 */
function readFollow(answer: AgentAnswer): Answer {
  if (answer.status === 404) return "gone";
  const parsed = answer.status === 200 ? body(answer) : null;
  if (parsed?.uninstall_complete === true) return "gone";
  if (typeof parsed?.progress === "number") return "taken";
  return "unexpected";
}

async function entries(path: string): Promise<string[] | null> {
  const stats = await lstat(path).catch(() => null);
  if (!stats?.isDirectory()) return null;
  return readdir(path);
}

/** A client folder's entries are the uninstall's leftover files at most. */
export function onlyLeftovers(names: readonly string[]): boolean {
  return names.every((name) => LEFTOVERS.includes(name.toLowerCase()));
}

/** Of `clients`, those of `appId`'s Battle.net its Agent may still list: not yet forgotten (its next start forgets them). */
export function heldClients(clients: readonly LeftClient[], appId: number): string[] {
  return clients.filter((client) => client.appId === appId && client.agent !== "forgot").map((client) => client.versionUid);
}

/** A client of one Battle.net, by its shortcut and version UID. */
export const clientKey = ({ appId, versionUid }: LeftClient) => `${appId} ${versionUid}`;

/** Two records of one client of one Battle.net. */
function sameClient(a: LeftClient, b: LeftClient): boolean {
  return a.appId === b.appId && a.versionUid === b.versionUid;
}

/** Two records of one WoW folder on one drive, as far as they say. */
function samePlace(a: LeftClient, b: LeftClient): boolean {
  return a.wowFolder === b.wowFolder && a.filesystem === b.filesystem;
}

/** Finds `client`'s record while its files still wait. */
const waits = (client: LeftClient) => (other: LeftClient) => other.filesLeft === true && sameClient(other, client) && samePlace(other, client);

export class LeftClients {
  #memory: LeftClient[] = [];
  /** The clients whose WoW folder `check` couldn't look at before this Agent start, by appid and version UID: this start doesn't ask for them. */
  #unchecked = new Set<string>();

  constructor(
    private deps: {
      wait: (ms: number) => Promise<void>;
      store?: LeftClientStore;
      /** Whether the drive the client's download went to is the one at its WoW folder now (Cards.onFilesystem). Absent: always. */
      onItsDrive?: (client: LeftClient) => Promise<boolean>;
      /** The Agent no longer holds the client. */
      forgotten?: (client: LeftClient) => void;
    },
  ) {}

  #load(): LeftClient[] {
    return this.deps.store ? this.deps.store.load() : this.#memory.map((client) => ({ ...client, sharedExisted: [...client.sharedExisted] }));
  }

  #save(clients: LeftClient[]): void {
    if (this.deps.store) this.deps.store.save(clients);
    else this.#memory = clients;
  }

  /** Replace `client`'s record with its `change`, or drop it for null. Another one whose files wait elsewhere stays. */
  #update(client: LeftClient, change: Partial<LeftClient> | null): void {
    const rest = this.#load().filter((other) => !sameClient(other, client) || (other.filesLeft && !samePlace(other, client)));
    this.#save(change ? [...rest, { ...client, ...change }] : rest);
  }

  /** The clients of `appId`'s Battle.net its Agent may still hold. */
  recorded(appId: number): LeftClient[] {
    return this.#load().filter((client) => client.appId === appId && client.agent !== "forgot");
  }

  /** The cancelled clients whose files still wait to be removed (`filesLeft`). */
  waiting(): LeftClient[] {
    return this.#load().filter((client) => client.filesLeft);
  }

  /**
   * A cleanup removed `client` from its WoW folder, or, with `filesLeft`,
   * couldn't reach the folder to: the Agent still holds it. Replaces an
   * earlier record of it in that Battle.net (#update).
   */
  left(client: Omit<LeftClient, "agent" | "filesLeft">, filesLeft = false): void {
    const { files, listed, ...rest } = client;
    const record: LeftClient = { ...rest, sharedExisted: [...client.sharedExisted], agent: "left" };
    this.#update(filesLeft ? { ...record, filesLeft: true, ...(files ? { files } : {}), ...(listed ? { listed } : {}) } : record, {});
    log({ left: "recorded", client: client.versionUid, filesLeft });
  }

  /** The files of `client` as the Agent left them, read after its record was made. */
  know(client: LeftClient, files: ClientFiles): void {
    const clients = this.#load();
    const found = clients.find(waits(client));
    if (!found) return;
    found.files = files;
    this.#save(clients);
  }

  /**
   * Remove the partial clients a cleanup couldn't reach (`filesLeft`) whose
   * WoW folder is back, as the cleanup would have (PartialClient). `may`
   * says what to do with each now; `removed` hears of each that went. One
   * whose folder is a link now keeps its files for good. One kept because
   * its files may be the player's (KeepFiles) loses its record: no Agent
   * start may have the Agent uninstall them, and no later download may take
   * them for its own. So does one removed when a newer record says what the
   * Agent holds. Never throws: one that fails stays for the next call.
   */
  async removeFiles(may: (client: LeftClient) => Promise<LeftFiles>, removed: (client: LeftClient) => Promise<void>): Promise<void> {
    for (const loaded of this.#load()) {
      // As it is by this one's turn: its files may be known since (`know`).
      const client = this.#load().find(waits(loaded));
      if (!client) continue;
      const now = await may(client);
      if (now === "out" || (await entries(client.wowFolder)) === null) continue;
      if (now === "wait") {
        log({ cleanup: "waiting", client: client.versionUid });
        continue;
      }
      const keep = now === "remove" ? null : now.keep;
      if (keep) {
        log({ cleanup: "kept", reason: keep, client: client.versionUid });
      } else {
        try {
          const { removed: entries } = await removePartialClient(client.wowFolder, client.clientFolder, client.sharedExisted);
          log({ cleanup: "removed_later", client: client.versionUid, entries });
          await removed(client);
        } catch (err) {
          if (!(err instanceof NotAFolder)) {
            log({ cleanup: "failed_later", client: client.versionUid, code: (err as NodeJS.ErrnoException).code ?? "unknown" });
            continue;
          }
          log({ cleanup: "kept", reason: err.code, client: client.versionUid });
        }
      }
      // Read again, so what changed meanwhile (a move, the Agent's forget, a new download's record) stays.
      const clients = this.#load();
      const fresh = clients.find(waits(client));
      if (!fresh) continue;
      const { filesLeft: _, files: __, listed: ___, ...done } = fresh;
      const newer = clients.some((other) => !other.filesLeft && sameClient(other, client));
      if ((keep && keep !== "agent_running") || newer) this.#save(clients.filter((other) => other !== fresh));
      // Kept files may be a client the player carried on: as one no start has seen, `check` looks before any uninstall is asked for.
      else this.#update(done, keep ? { agent: "left" } : {});
    }
  }

  /** The record of an earlier download of `versionUid` into `wowFolder`, on the drive there now, through `appId`'s Battle.net, or null. */
  async find(appId: number, versionUid: string, wowFolder: string): Promise<LeftClient | null> {
    for (const client of this.#load()) {
      if (client.appId === appId && client.versionUid === versionUid && client.wowFolder === wowFolder && (await this.#onItsDrive(client))) return client;
    }
    return null;
  }

  /** The clients of `appId`'s Battle.net a cleanup removed that its Agent may still list (heldClients). */
  held(appId: number): string[] {
    return heldClients(this.#load(), appId);
  }

  /**
   * A download of `versionUid` into `wowFolder` started through `appId`'s
   * Battle.net: it replaces the record of an earlier one, except one whose
   * files still wait (`filesLeft`) in another WoW folder, or on another drive
   * at the same path.
   */
  async drop(appId: number, versionUid: string, wowFolder: string): Promise<void> {
    await this.#dropEach(
      async (client) =>
        client.appId === appId && client.versionUid === versionUid && !(client.filesLeft && (client.wowFolder !== wowFolder || !(await this.#onItsDrive(client)))),
    );
  }

  /**
   * A download finished the client in `clientFolder` of `wowFolder`: what is
   * there is whole, so no Battle.net's record of it may remove it, have its
   * Agent uninstall it, or keep it out of the installation list. Only one
   * that is surely about another drive at that path stays (`elsewhere`).
   */
  finished(wowFolder: string, clientFolder: string, elsewhere: (client: LeftClient) => Promise<boolean>): Promise<void> {
    return this.#dropEach(async (client) => client.wowFolder === wowFolder && client.clientFolder === clientFolder && !(await elsewhere(client)));
  }

  async #dropEach(goes: (client: LeftClient) => Promise<boolean>): Promise<void> {
    for (const client of this.#load()) {
      if (!(await goes(client))) continue;
      this.#save(this.#load().filter((other) => !(sameClient(other, client) && samePlace(other, client) && other.filesLeft === client.filesLeft)));
    }
  }

  /** A card at a new mount path (Cards.follow): records of its WoW folders follow it. */
  move(moves: readonly FolderMove[]): void {
    const clients = this.#load();
    let moved = false;
    for (const client of clients) {
      const to = movedPath(client.wowFolder, moves, (move) => move.appIds.includes(client.appId));
      if (to === null) continue;
      client.wowFolder = to;
      moved = true;
    }
    if (moved) this.#save(clients);
  }

  /**
   * A card's shortcut `to` took the place of its removed ones, `from`
   * (CardAdopt): the same Battle.net, so its records are `to`'s now. Of two
   * for one client, the one whose files are still there stays; two whose
   * files are in different places both do.
   */
  replace(from: readonly number[], to: number): void {
    const clients = this.#load();
    if (!clients.some((client) => from.includes(client.appId))) return;
    const kept: LeftClient[] = [];
    for (const client of clients) {
      const record = from.includes(client.appId) ? { ...client, appId: to } : client;
      const same = kept.findIndex((other) => sameClient(other, record) && !(other.filesLeft && record.filesLeft && !samePlace(other, record)));
      if (same < 0) kept.push(record);
      else if (!kept[same]!.filesLeft) kept[same] = record;
    }
    this.#save(kept);
  }

  /**
   * Before an Agent start in `appId`'s Battle.net, while the Agent can't
   * put anything back yet: a client folder that holds more than the
   * uninstall's leftovers holds a client again (the player installed it in
   * Battle.net after a handoff), so the Agent's record of it is theirs now
   * and its record here goes. After a start that saw the record, what is
   * there may be the Agent's own (T4a), so then only the player's settings
   * or addons say so. One whose drive isn't there, or doesn't answer, can't
   * be looked at, so this start doesn't ask the Agent to forget it: the drive
   * may come back with a client finished elsewhere.
   */
  async check(appId: number): Promise<void> {
    this.#unchecked.clear();
    for (const client of this.#load()) {
      if (client.appId !== appId || client.agent === "forgot" || client.filesLeft) continue;
      const folder = join(client.wowFolder, client.clientFolder);
      const players = async () => {
        if (client.agent !== "left") return hasPlayerData(folder);
        const names = await entries(folder);
        return names !== null && !onlyLeftovers(names);
      };
      const there = (await this.#onItsDrive(client)) ? await players().catch(() => null) : null;
      if (there === null) this.#unchecked.add(clientKey(client));
      if (!there) continue;
      this.#update(client, null);
      log({ forget: "kept", reason: "client_there", client: client.versionUid });
    }
  }

  /**
   * A fresh Agent start in `appId`'s Battle.net, before the form: have the
   * Agent forget every client recorded for it but `running` (the client
   * download's own), within FORGET_POLLS. Answers the clients the Agent
   * still holds: it took the uninstall but hasn't done it, or kept
   * refusing it as busy. Never throws: a client not forgotten stays
   * recorded for the next start, and so does one not asked for because
   * another drive, or none, is at its WoW folder, `check` couldn't look
   * there, or its files still wait (`filesLeft`): the Agent would remove the
   * client folder there. One whose answer was unexpected, or an
   * Agent call that failed, isn't counted as held: nothing says the Agent
   * holds it.
   * Without a connection an Agent holds them all the time (kaptan,
   * 2027-01-01), so once they took longer than they do with one, `connected`
   * is asked about one of them, and its false ends the wait.
   */
  async forget(appId: number, call: AgentCall, running: string | null, connected: (versionUid: string) => Promise<boolean>): Promise<string[]> {
    const pending = new Map<string, { client: LeftClient; step: "ask" | "follow" }>();
    for (const client of this.#load()) {
      if (client.appId !== appId || client.agent === "forgot" || client.versionUid === running) continue;
      if (client.filesLeft || this.#unchecked.has(clientKey(client))) log({ forget: "skipped", reason: client.filesLeft ? "files_left" : "drive_not_confirmed", client: client.versionUid });
      else {
        pending.set(client.versionUid, { client, step: "ask" });
      }
    }
    if (pending.size === 0) return [];
    try {
      for (let poll = 0; poll < FORGET_POLLS && pending.size > 0; poll++) {
        if (poll > 0) await this.deps.wait(FORGET_POLL_MS);
        if (poll === CONNECTION_POLL && !(await connected([...pending.keys()][0]!))) break;
        for (const [uid, entry] of pending) {
          if (entry.step === "ask" && !(await this.#onItsDrive(entry.client))) {
            log({ forget: "skipped", reason: "drive_not_confirmed", client: uid });
            pending.delete(uid);
            continue;
          }
          const answer =
            entry.step === "ask"
              ? readAsk(await call("POST", "/uninstall", JSON.stringify({ uid, run_compaction: true })), uid)
              : readFollow(await call("GET", `/uninstall/${uid}`));
          if (entry.client.agent === "left") {
            this.#update(entry.client, { agent: "asked" });
            entry.client = { ...entry.client, agent: "asked" };
          }
          if (answer === "taken") entry.step = "follow";
          if (answer === "unexpected") {
            log({ forget: "unexpected", client: uid, step: entry.step });
            pending.delete(uid);
          }
          if (answer === "gone") {
            pending.delete(uid);
            await this.#forgot(entry.client);
          }
        }
      }
    } catch (err) {
      log({ forget: "failed", code: errorCode(err) });
      return [];
    }
    return [...pending.keys()];
  }

  #onItsDrive(client: LeftClient): Promise<boolean> {
    return this.deps.onItsDrive?.(client) ?? Promise.resolve(true);
  }

  /** The Agent no longer holds `client`: take away what its uninstall left in the client folder, and the folder once empty. */
  async #forgot(client: LeftClient): Promise<void> {
    this.#update(client, { agent: "forgot" });
    this.deps.forgotten?.(client);
    const folder = join(client.wowFolder, client.clientFolder);
    try {
      // Another drive mounted meanwhile: what is there is that drive's.
      const names = (await this.#onItsDrive(client)) ? await entries(folder) : null;
      if (names !== null && onlyLeftovers(names)) {
        for (const name of names) {
          // A leftover name that is a folder isn't the Agent's leftover file.
          if ((await lstat(join(folder, name))).isDirectory()) return;
        }
        for (const name of names) await unlink(join(folder, name));
        await rmdir(folder);
      }
      log({ forget: "forgot", client: client.versionUid, removed: names?.length ?? 0 });
    } catch (err) {
      log({ forget: "forgot", client: client.versionUid, cleanup: (err as NodeJS.ErrnoException).code ?? "unknown" });
    }
  }
}
