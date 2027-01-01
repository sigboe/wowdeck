/**
 * The client downloads WoWDeck gave up before their end, as Blizzard's Agent
 * still holds them (#532; GLOSSARY: Cancel, Handoff; ADR 0022): which Battle.net's,
 * and the WoW folder and drive each was going to. The Agent takes such a
 * download up again by itself at its next start and writes at that path,
 * whatever drive is mounted there by then (DEVICE, kaptan 2027-01-01, 3 of 3:
 * it replaced files of the client on another drive). It does so before it
 * answers its first call, so no call can stop it, and WoWDeck starts no Agent
 * there meanwhile (ClientDownloadRunner's #refuseAnotherDrive).
 *
 * LeftClients can't say this: it holds the clients whose files a cleanup
 * removed or still has to, and a client whose files stay for good (the
 * player's, or an installed one) has no record there, though the Agent holds
 * it all the same.
 *
 * A record goes once the Agent forgot the client, or took a new download of
 * it, and once its `product.db` no longer names the client: an Agent started
 * with no drive at the path drops it. That is read only when the record would
 * refuse a start. A client the player finishes in Battle.net keeps its record, which
 * then refuses a start only while another drive is in its drive's place. One
 * through a card's own Battle.net gets none: that Battle.net goes where the
 * card goes, so its Agent never meets another drive there.
 *
 * Paths are personal data: never logged.
 */

import { type Filesystem, isFilesystem } from "../cards/Filesystem";
import { installableWowClient } from "../clients";
import { isFolder, isRecord, isShortcutAppId } from "./Shapes";

export interface InterruptedClient {
  appId: number;
  versionUid: string;
  wowFolder: string;
  /** The filesystem the download went to (DownloadTarget `filesystem`). */
  filesystem?: Filesystem;
}

/** Where the records are kept across engine restarts (StateStore `installWowInterrupted`). */
export interface InterruptedClientStore {
  load(): InterruptedClient[];
  save(clients: InterruptedClient[]): void;
}

/** Stored records as saved, any malformed one dropped. */
export function readInterruptedClients(stored: unknown): InterruptedClient[] {
  if (!Array.isArray(stored)) return [];
  return stored.flatMap((entry): InterruptedClient[] => {
    if (!isRecord(entry)) return [];
    const { appId, versionUid, wowFolder, filesystem } = entry;
    const client = installableWowClient(versionUid);
    if (!isShortcutAppId(appId) || !client || !isFolder(wowFolder)) return [];
    if (filesystem !== undefined && !isFilesystem(filesystem)) return [];
    return [{ appId, versionUid: client.versionUid, wowFolder, ...(filesystem === undefined ? {} : { filesystem }) }];
  });
}

/** The records, in `store`, or in memory without one. */
export class InterruptedClients {
  #memory: InterruptedClient[] = [];

  constructor(private store?: InterruptedClientStore) {}

  /** Those of shortcut `appId`'s Battle.net. */
  of(appId: number): InterruptedClient[] {
    return this.#load().filter((client) => client.appId === appId);
  }

  /** The download of `client` was given up; an earlier one elsewhere stays, since the Agent may not have taken this one. */
  add(client: InterruptedClient): void {
    const { appId, versionUid, wowFolder, filesystem } = client;
    const others = this.#load().filter(
      (other) => !(other.appId === appId && other.versionUid === versionUid && other.wowFolder === wowFolder && other.filesystem === filesystem),
    );
    this.#save([...others, { appId, versionUid, wowFolder, ...(filesystem === undefined ? {} : { filesystem }) }]);
  }

  /** The Agent of `appId`'s Battle.net forgot or dropped `versionUid`, or took a new download of it. */
  drop(appId: number, versionUid: string): void {
    const clients = this.#load();
    const rest = clients.filter((client) => !(client.appId === appId && client.versionUid === versionUid));
    if (rest.length !== clients.length) this.#save(rest);
  }

  #load(): InterruptedClient[] {
    return this.store ? this.store.load() : this.#memory;
  }

  #save(clients: InterruptedClient[]): void {
    if (this.store) this.store.save(clients);
    else this.#memory = clients;
  }
}
