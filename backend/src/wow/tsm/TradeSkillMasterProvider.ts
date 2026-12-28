/**
 * Protocol adapted from tsm-app-linux (MIT), tsm/api/socket.py and docs/api.md.
 * Commit: 1908e34930f742a3a9ce754faf4e1839431fff3a.
 * Bun transport and normal addon metadata; see docs/tsm-provenance.md.
 */
import { AddonProvider, type ScanMatch, type GetAllResult } from "../providers/addon-provider";
import type { AddonFolder, AddonSearchResult, WowInstallation } from "../models";
import { AddonChannelType, AddonDependencyType } from "../types";
import type { Toc } from "../toc/toc";
import { ProviderError } from "../errors";
import { reportAttempt } from "../net/attempts";
import { basename, dirname, join } from "node:path";
import { readFileSync, statSync } from "../fs/disk";
import type { TradeSkillMasterAuth } from "./TradeSkillMasterAuth";
import { tradeSkillMasterFolders } from "./TradeSkillMasterFolders";

interface Release {
  addon: string;
  channel: string;
  version: string;
  url: string;
}
const names = tradeSkillMasterFolders;

/** TSM's own news and release posts, for the Changelog's empty state. WoWDeck never fetches it. */
export const TSM_NEWS_URL = "https://tradeskillmaster.com/news";
/** Above the installed ChangeLog.md: which version's notes they are. */
export const INSTALLED_NOTE = "_Release notes of the installed version._";
/** A ChangeLog.md larger than this isn't TSM's (it holds one version's notes, about 1 KB). */
const CHANGELOG_LIMIT = 256 * 1024;

/** Details' Description of each addon, written by WoWDeck: TSM's zips ship none. */
const DESCRIPTIONS: Record<string, string> = {
  TradeSkillMaster:
    "TradeSkillMaster helps you make gold at the auction house. It prices items from auction data, " +
    "posts and cancels your auctions, finds items worth buying, plans your crafting and records what " +
    "you buy and sell.\n\n" +
    "While you're signed in to TradeSkillMaster, WoWDeck brings it the auction data of the realms " +
    "you follow, as TradeSkillMaster's desktop app does.",
  TradeSkillMaster_AppHelper:
    "TradeSkillMaster_AppHelper carries data from TradeSkillMaster's servers into the game: auction " +
    "prices for the realms you follow, and TradeSkillMaster's news.\n\n" +
    "TradeSkillMaster needs it, so WoWDeck installs the two together. It shows nothing in the game " +
    "by itself.",
};
export class TradeSkillMasterProvider extends AddonProvider {
  override ownedFolders = tradeSkillMasterFolders;
  override allowReinstall = true;
  override allowChannelChange = true;
  readonly dataListeners = new Set<(name: string, payload: unknown) => void>();
  connected = false;
  reconnect = (): void => {};
  #socket?: WebSocket;
  #retry?: unknown;
  #idle?: unknown;
  #attempt = 0;
  #serverBackoff = false;
  #ready?: Promise<void>;
  #finish?: () => void;
  #waiting?: unknown;
  #releases: Release[] = [];
  /** On needs a session: the current one, or the remembered account resumed. */
  override async onEnable(): Promise<void> {
    if (!this.auth.signedIn && !(await this.auth.resume())) {
      throw new Error("Sign in to TradeSkillMaster first");
    }
  }

  /** Off keeps the account (pause); Sign out forgets it. */
  override onDisable(): void {
    this.auth.pause();
  }

  constructor(private auth: TradeSkillMasterAuth) {
    super();
    this.name = "TradeSkillMaster";
    const connect = (token: string | null) => {
      auth.sessionClock.clearTimeout(this.#retry);
      auth.sessionClock.clearTimeout(this.#idle);
      this.connected = false;
      const old = this.#socket;
      this.#socket = undefined;
      old?.close();
      if (!token) {
        this.#releases = [];
        this.#finish?.();
      }
      if (token && auth.socketUrl && !this.#releases.length && !this.#ready) {
        this.#ready = new Promise<void>((resolve) => {
          this.#finish = () => {
            auth.sessionClock.clearTimeout(this.#waiting);
            this.#ready = undefined;
            resolve();
          };
          this.#waiting = auth.sessionClock.setTimeout(this.#finish, 15000);
        });
      }
      if (!token || !auth.socketUrl) return;
      const socket = new WebSocket(auth.socketUrl, {
        headers: { Authorization: token, "User-Agent": auth.userAgent },
      });
      this.#socket = socket;
      socket.onmessage = (event) => {
        if (this.#socket !== socket) return;
        const frame = String(event.data);
        auth.sessionClock.clearTimeout(this.#idle);
        this.#idle = auth.sessionClock.setTimeout(() => socket.close(), 45000);
        if (frame.startsWith("0")) socket.send("40");
        else if (frame.startsWith("40")) { this.#attempt = 0; this.#serverBackoff = false; this.connected = true; }
        else if (frame === "2") socket.send("3");
        else if (frame.startsWith("42")) {
          try {
            const [name, payload] = JSON.parse(frame.slice(2));
            for (const listener of this.dataListeners) listener(name, payload);
            if (name === "addon" && Array.isArray(payload?.data)) {
              this.#releases = payload.data.filter(
                (r: Release) =>
                  names.includes(r.addon) &&
                  ["release", "beta"].includes(r.channel) &&
                  typeof r.version === "string" &&
                  typeof r.url === "string",
              );
              this.#finish?.();
            }
          } catch {
            /* Malformed remote frames cannot replace the catalogue. */
          }
        } else if (frame === "41" || frame.startsWith("44")) { this.#serverBackoff = true; socket.close(); }
      };
      socket.onclose = () => {
        if (this.#socket !== socket) return;
        this.connected = false;
        auth.sessionClock.clearTimeout(this.#idle);
        this.#retry = auth.sessionClock.setTimeout(
          () => connect(token),
          Math.min(this.#serverBackoff ? 300000 : 60000, 5000 * 2 ** Math.min(20, this.#attempt++)) * (this.#serverBackoff ? 0.8 + (auth.sessionClock.random?.() ?? Math.random()) * 0.2 : 1),
        );
      };
      socket.onerror = () => {}; // Never expose credential-bearing transport errors.
    };
    auth.sessionListeners.add((token) => {
      this.reconnect = () => connect(token);
      connect(token);
    });
  }
  override async scan(installation: WowInstallation, folders: AddonFolder[]): Promise<Map<string, ScanMatch>> {
    const matches = new Map<string, ScanMatch>();
    for (const folder of folders) {
      if (folder.ignoreReason || !names.includes(folder.name)) continue;
      const addon = await this.getById(folder.name, installation);
      const latestFile = addon?.files?.find((file) => file.channelType === AddonChannelType.Stable);
      if (addon && latestFile) matches.set(folder.name, { addon, latestFile });
    }
    return matches;
  }
  override normalizeVersion(version: string): string { return version.replace(/^[vV]/, ""); }
  override getDescription(addonId: string): Promise<string | undefined> {
    return Promise.resolve(DESCRIPTIONS[addonId]);
  }
  /**
   * The installed TradeSkillMaster's ChangeLog.md, read from disk (signed
   * out and offline too): the installed version's notes, not a waiting
   * update's. Text only, rendered as Markdown by the modal's sanitiser.
   * AppHelper ships none.
   */
  override getChangelog(addonId: string, installation: WowInstallation): Promise<string | undefined> {
    if (addonId !== "TradeSkillMaster") return Promise.resolve(undefined);
    const path = join(installation.location, "Interface/AddOns/TradeSkillMaster/ChangeLog.md");
    try {
      const stat = statSync(path);
      if (!stat.isFile() || stat.size > CHANGELOG_LIMIT) return Promise.resolve(undefined);
      const text = readFileSync(path, "utf8");
      // Said first, so the notes aren't taken for a waiting update's.
      return Promise.resolve(text.trim() ? `${INSTALLED_NOTE}\n\n${text}` : undefined);
    } catch {
      return Promise.resolve(undefined); // Not installed, or out of reach.
    }
  }
  override notesUrl(addonId: string): string | undefined {
    return this.isValidAddonId(addonId) ? TSM_NEWS_URL : undefined;
  }
  override permittedChannels(): AddonChannelType[] {
    return this.auth.status().channels?.includes("beta")
      ? [AddonChannelType.Stable, AddonChannelType.Beta]
      : [AddonChannelType.Stable];
  }
  override isConfigured(): boolean {
    return this.auth.signedIn;
  }
  override isValidAddonId(id: string): boolean {
    return names.includes(id);
  }
  /**
   * Change source (Catalogue.findSources) finds TradeSkillMaster by its folder:
   * it has no search, and its TOCs carry no project id.
   */
  override tocId(toc: Toc): string | undefined {
    const folder = basename(dirname(toc.filePath));
    return names.includes(folder) ? folder : undefined;
  }
  override async getAll(installation: WowInstallation, ids: string[]): Promise<GetAllResult> {
    await this.#catalogue();
    const results = await Promise.all(ids.map(async (id) => ({ id, result: await this.getById(id, installation) })));
    return { searchResults: results.flatMap((r) => r.result ?? []), gone: results.filter((r) => !r.result).map((r) => r.id) };
  }

  /**
   * TradeSkillMaster's addon list, once the socket has brought it. Without
   * one there is no answer, so this throws: an empty list would say both
   * addons are gone. The update check's trace hears it as a source out of
   * reach (sourceCall.ts), as a failed request would be.
   */
  async #catalogue(): Promise<Release[]> {
    await this.#ready;
    if (!this.auth.signedIn || !this.#releases.length) {
      reportAttempt({ attempt: 1, of: 1, durationMs: 0, outcome: { kind: "network" }, willRetry: false });
      throw new ProviderError(this.name, "Couldn't get TradeSkillMaster's addon list. Try again later", "tsm_list_unavailable");
    }
    return this.#releases;
  }

  override async getById(
    id: string,
    _installation: WowInstallation,
  ): Promise<AddonSearchResult | undefined> {
    if (!this.isValidAddonId(id)) return undefined;
    const catalogue = await this.#catalogue();
    const channels = this.auth.status().channels ?? ["release"];
    const releases = catalogue
      .filter((r) => r.addon === id && channels.includes(r.channel))
      .sort((a, b) => Number(b.channel === "beta") - Number(a.channel === "beta"));
    if (!releases.length) return undefined;
    return {
      allowedChannels: this.permittedChannels(),
      externalId: id,
      name: id,
      author: "TradeSkillMaster",
      providerName: this.name,
      externalUrl: "https://www.tradeskillmaster.com",
      files: releases.map((r) => ({
        externalId: `${r.channel}/${r.version}`,
        channelType: r.channel === "beta" ? AddonChannelType.Beta : AddonChannelType.Stable,
        version: r.version.replace(/^[vV]/, ""),
        folders: [id],
        gameVersion: "",
        downloadUrl: r.url,
        releaseDate: "",
        dependencies:
          id === "TradeSkillMaster"
            ? [{ externalAddonId: names[1]!, type: AddonDependencyType.Required }]
            : [],
      })),
    };
  }
}
