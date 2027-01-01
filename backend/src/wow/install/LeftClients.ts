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
 * have, if that Battle.net still lists it as unfinished: another machine may
 * have finished it meanwhile (#531). Until then its client folder holds WoWDeck's own files, so `check`
 * doesn't read them as a client the player installed.
 *
 * A record also says what the next download into that folder finds there
 * (`take`): whatever is in the client folder, or in the shared root
 * entries the earlier download made, the Agent put back (T4a, q4), so the
 * download counts it as its own.
 *
 * Paths are personal data: never logged.
 */

import { lstat, readdir, rmdir, unlink } from "../fs/disk";
import { join } from "node:path";
import { type Filesystem, isFilesystem } from "../cards/Filesystem";
import { type FolderMove, movedPath } from "../cards/FolderMove";
import { installableWowClient } from "../clients";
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
 * - what that Battle.net's `product.db` says (clientListed): the client is
 *   installed, isn't listed there, or the file can't be read.
 */
export type LeftFiles = "out" | "wait" | "remove" | { keep: "agent_running" | "client_installed" | "client_not_listed" | "product_db_unreadable" };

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

/** The Agent's error codes for `/uninstall`: 2410 it has a job (spike #366), 2421 it holds no such client (spike #366, #435). */
const BUSY = 2410;
const NOT_INSTALLED = 2421;

const STATES: readonly LeftClient["agent"][] = ["left", "asked", "forgot"];

/** Stored records as saved, any malformed one dropped. */
export function readLeftClients(stored: unknown): LeftClient[] {
  if (!Array.isArray(stored)) return [];
  return stored.flatMap((entry): LeftClient[] => {
    if (!isRecord(entry)) return [];
    const { appId, versionUid, wowFolder, clientFolder, sharedExisted, agent, filesLeft, filesystem } = entry;
    const client = installableWowClient(versionUid);
    if (!isShortcutAppId(appId) || !client || client.folder !== clientFolder || !isFolder(wowFolder)) return [];
    if (!Array.isArray(sharedExisted) || !sharedExisted.every((name) => SHARED_ROOT_ENTRIES.includes(name))) return [];
    if (!STATES.includes(agent as LeftClient["agent"])) return [];
    if (filesLeft !== undefined && filesLeft !== true) return [];
    if (filesystem !== undefined && !isFilesystem(filesystem)) return [];
    const read: LeftClient = { appId, versionUid: client.versionUid, wowFolder, clientFolder: client.folder, sharedExisted: [...sharedExisted], agent: agent as LeftClient["agent"] };
    return [{ ...read, ...(filesLeft ? { filesLeft } : {}), ...(filesystem === undefined ? {} : { filesystem }) }];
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
function onlyLeftovers(names: readonly string[]): boolean {
  return names.every((name) => LEFTOVERS.includes(name.toLowerCase()));
}

/** Of `clients`, those of `appId`'s Battle.net its Agent may still list: not yet forgotten (its next start forgets them). */
export function heldClients(clients: readonly LeftClient[], appId: number): string[] {
  return clients.filter((client) => client.appId === appId && client.agent !== "forgot").map((client) => client.versionUid);
}

export class LeftClients {
  #memory: LeftClient[] = [];

  constructor(
    private deps: {
      wait: (ms: number) => Promise<void>;
      store?: LeftClientStore;
      /** Whether the drive the client's download went to is the one at its WoW folder now (Cards.onFilesystem). Absent: always. */
      onItsDrive?: (client: LeftClient) => Promise<boolean>;
    },
  ) {}

  #load(): LeftClient[] {
    return this.deps.store ? this.deps.store.load() : this.#memory.map((client) => ({ ...client, sharedExisted: [...client.sharedExisted] }));
  }

  #save(clients: LeftClient[]): void {
    if (this.deps.store) this.deps.store.save(clients);
    else this.#memory = clients;
  }

  #update(client: LeftClient, change: Partial<LeftClient> | null): void {
    const same = (other: LeftClient) => other.appId === client.appId && other.versionUid === client.versionUid;
    const rest = this.#load().filter((other) => !same(other));
    this.#save(change ? [...rest, { ...client, ...change }] : rest);
  }

  /** The cancelled clients whose files still wait to be removed (`filesLeft`). */
  waiting(): LeftClient[] {
    return this.#load().filter((client) => client.filesLeft);
  }

  /**
   * A cleanup removed `client` from its WoW folder, or, with `filesLeft`,
   * couldn't reach the folder to: the Agent still holds it. Replaces an
   * earlier record of it in that Battle.net.
   */
  left(client: Omit<LeftClient, "agent" | "filesLeft">, filesLeft = false): void {
    const record: LeftClient = { ...client, sharedExisted: [...client.sharedExisted], agent: "left" };
    this.#update(filesLeft ? { ...record, filesLeft: true } : record, {});
    log({ left: "recorded", client: client.versionUid, filesLeft });
  }

  /**
   * Remove the partial clients a cleanup couldn't reach (`filesLeft`) whose
   * WoW folder is back, as the cleanup would have (PartialClient). `may`
   * says what to do with each now. One whose folder is a link now keeps its
   * files for good. One kept for what `product.db` says loses its record:
   * the files count as the player's, so no Agent start may have the Agent
   * uninstall them, and no later download may take them for its own.
   * Never throws: one that fails stays for the next call.
   */
  async removeFiles(may: (client: LeftClient) => Promise<LeftFiles>): Promise<void> {
    for (const client of this.#load()) {
      if (!client.filesLeft) continue;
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
          const { removed } = await removePartialClient(client.wowFolder, client.clientFolder, client.sharedExisted);
          log({ cleanup: "removed_later", client: client.versionUid, entries: removed });
        } catch (err) {
          if (!(err instanceof NotAFolder)) {
            log({ cleanup: "failed_later", client: client.versionUid, code: (err as NodeJS.ErrnoException).code ?? "unknown" });
            continue;
          }
          log({ cleanup: "kept", reason: err.code, client: client.versionUid });
        }
      }
      // Read again, so what changed meanwhile (a move, the Agent's forget, a new download's record) stays.
      const fresh = this.#load().find((other) => other.appId === client.appId && other.versionUid === client.versionUid);
      if (!fresh?.filesLeft || fresh.wowFolder !== client.wowFolder) continue;
      const { filesLeft: _, ...done } = fresh;
      if (keep && keep !== "agent_running") this.#update(done, null);
      // Kept files may be a client the player carried on: as one no start has seen, `check` looks before any uninstall is asked for.
      else this.#update(done, keep ? { agent: "left" } : {});
    }
  }

  /** The record of an earlier download of `versionUid` into `wowFolder` through `appId`'s Battle.net, or null. */
  find(appId: number, versionUid: string, wowFolder: string): LeftClient | null {
    return this.#load().find((client) => client.appId === appId && client.versionUid === versionUid && client.wowFolder === wowFolder) ?? null;
  }

  /** The clients of `appId`'s Battle.net a cleanup removed that its Agent may still list (heldClients). */
  held(appId: number): string[] {
    return heldClients(this.#load(), appId);
  }

  /**
   * A download of `versionUid` into `wowFolder` started through `appId`'s
   * Battle.net: it replaces the record of an earlier one, except one whose
   * files in another WoW folder still wait for their card (`filesLeft`).
   */
  drop(appId: number, versionUid: string, wowFolder: string): void {
    const found = this.#load().find((client) => client.appId === appId && client.versionUid === versionUid);
    if (found && !(found.filesLeft && found.wowFolder !== wowFolder)) this.#update(found, null);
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
   * for one client, the one whose files are still there stays.
   */
  replace(from: readonly number[], to: number): void {
    const clients = this.#load();
    if (!clients.some((client) => from.includes(client.appId))) return;
    const kept: LeftClient[] = [];
    for (const client of clients) {
      const record = from.includes(client.appId) ? { ...client, appId: to } : client;
      const same = kept.findIndex((other) => other.appId === record.appId && other.versionUid === record.versionUid);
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
   * and its record here goes. Only for records no start has seen: after
   * one, what is there may be the Agent's own (T4a).
   */
  async check(appId: number): Promise<void> {
    for (const client of this.#load()) {
      // Files a cleanup couldn't reach are WoWDeck's own, not a client the player installed.
      if (client.appId !== appId || client.agent !== "left" || client.filesLeft) continue;
      const names = await entries(join(client.wowFolder, client.clientFolder));
      if (names === null || onlyLeftovers(names)) continue;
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
   * another drive, or none, is at its WoW folder: the Agent would remove the
   * client folder there. One whose answer was unexpected, or an
   * Agent call that failed, isn't counted as held: nothing says the Agent
   * holds it.
   */
  async forget(appId: number, call: AgentCall, running: string | null): Promise<string[]> {
    const pending = new Map<string, { client: LeftClient; step: "ask" | "follow" }>();
    for (const client of this.#load()) {
      if (client.appId === appId && client.agent !== "forgot" && client.versionUid !== running) {
        pending.set(client.versionUid, { client, step: "ask" });
      }
    }
    if (pending.size === 0) return [];
    try {
      for (let poll = 0; poll < FORGET_POLLS && pending.size > 0; poll++) {
        if (poll > 0) await this.deps.wait(FORGET_POLL_MS);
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
