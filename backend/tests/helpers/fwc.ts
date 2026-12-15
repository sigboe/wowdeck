/**
 * The ForeverWowCraft source through the engine's RPC handlers, wired as
 * engine.ts wires it: real temporary game folders, recorded GitHub release
 * pages with synthetic scanner zips (fixtures/providers/github/
 * foreverwowcraft), a fake site serving synthetic documents at a host that
 * can't resolve, and manual timers. Nothing reaches GitHub or the project.
 */
import { zipSync } from "fflate";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { JsonlServer } from "../../src/bridge/jsonl";
import { addonsHandlers } from "../../src/api/handlers/addons";
import { providersHandlers } from "../../src/api/handlers/providers";
import { foreverWowCraftHandlers } from "../../src/api/handlers/foreverwowcraft";
import { systemHandlers } from "../../src/api/handlers/system";
import type { GameRunning } from "../../src/api/contracts";
import { AddonUpdates } from "../../src/wow/addons/AddonUpdates";
import { Catalogue } from "../../src/wow/catalogue/Catalogue";
import { DownloadService } from "../../src/wow/downloads/DownloadService";
import { ForeverWowCraft } from "../../src/wow/fwc/ForeverWowCraft";
import { ForeverWowCraftProvider, FWC_SCANNER_ID } from "../../src/wow/fwc/ForeverWowCraftProvider";
import { ForeverWowCraftHelper } from "../../src/wow/fwc/Helper";
import { FWC_PLANS_FOLDER, PlansLibrary } from "../../src/wow/fwc/plansLibrary";
import { Site } from "../../src/wow/fwc/site";
import { InstallationService } from "../../src/wow/installation/InstallationService";
import type { WowInstallation } from "../../src/wow/models";
import { NetworkError, type NetworkClient, type RequestOptions } from "../../src/wow/net/network";
import { FileProvider } from "../../src/wow/providers/file/FileProvider";
import { GitHubProvider } from "../../src/wow/providers/github/GitHubProvider";
import type { GhRelease } from "../../src/wow/providers/github/github-models";
import { ProviderRegistry } from "../../src/wow/providers/provider-registry";
import { createStateStore } from "../../src/wow/storage/StateStore";
import { SavedVariablesReader } from "../../src/wow/tsm/SavedVariables";
import { WowClientType } from "../../src/wow/types";
import { WtfBackupService } from "../../src/wow/wtf/WtfBackupService";
import { listZipEntries } from "../../src/wow/wtf/ZipReader";
import { Pipe } from "../../src/wow/fwc/pipe";
import { mockPipe, PIPE } from "./mockPipe";
import { subset } from "./subset";
import { addonService } from "./addon-service";

const FIXTURES = join(import.meta.dir, "../fixtures/providers/github/foreverwowcraft");
export const RELEASES: GhRelease[] = JSON.parse(readFileSync(join(FIXTURES, "releases.json"), "utf8"));
const REPO = JSON.parse(readFileSync(join(FIXTURES, "repo.json"), "utf8"));
const ARCHIVES = new Map(
  RELEASES.flatMap((r) => r.assets)
    .filter((a) => a.name.endsWith(".zip"))
    .map((a) => [a.browser_download_url, readFileSync(join(FIXTURES, a.name))]),
);
const API = "https://api.github.com/repos/ForeverWowCraft/ForeverWowCraft-Helper";
/** The fake site: `.invalid` never resolves, so nothing here can reach a real host. */
export const SITE = "https://site.fwc.invalid";
export const USER_AGENT = "WoWDeck/9.9.9 (Steam Deck)";
const enc = (s: string) => new TextEncoder().encode(s);

const roots: string[] = [];
/** Remove every fixture's folders (afterEach). */
export function cleanUpFixtures(): void {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
}

export function installationAt(root: string, id: string, clientType: WowClientType, folder: string): WowInstallation {
  const location = join(root, folder);
  mkdirSync(join(location, "Interface", "AddOns"), { recursive: true });
  return {
    id,
    clientType,
    location,
    label: folder,
    displayName: id,
    selected: false,
    defaultAddonChannelType: 0,
    source: "detected",
  };
}

type Task = () => void | Promise<void>;
/** Timers run by hand: `advance(ms)` runs every timer due by then, in order, awaiting each. */
export function manualTimers() {
  let now = 0;
  const tasks = new Map<Task, { delay: number; at: number }>();
  return {
    clock: {
      setTimeout(task: Task, ms: number) {
        tasks.set(task, { delay: ms, at: now + ms });
        return task;
      },
      clearTimeout(task: unknown) {
        tasks.delete(task as Task);
      },
    },
    /** The delays of the timers waiting. */
    pending: () => [...tasks.values()].map(({ at }) => at - now),
    /** Milliseconds advanced so far. */
    elapsed: () => now,
    async advance(ms: number) {
      const until = now + ms;
      for (;;) {
        const next = [...tasks].sort(([, a], [, b]) => a.at - b.at)[0];
        if (!next || next[1].at > until) break;
        const [task, { at }] = next;
        tasks.delete(task);
        now = at;
        await task();
      }
      now = until;
    },
  };
}

/** What the fake site serves at a path: a document (as JSON), raw text or bytes, or an HTTP status. */
export type Served = { json: unknown } | { text: string } | { bytes: Uint8Array } | { status: number };

/** The documents' sender, as the engine names it. */
export const HELPER = "WoWDeck 9.9.9 (Steam Deck)";

export function fwcFixture({
  forever = true,
  foreverCount = 1,
  start = Date.UTC(2026, 11, 15),
  reuse,
  pipeBase = PIPE,
}: {
  forever?: boolean;
  foreverCount?: number;
  /** Epoch ms when the fixture starts; the manual timers move it. */
  start?: number;
  /** An earlier fixture's folders: the engine starting again over what it left. */
  reuse?: string;
  /**
   * The pipe's address the engine is given (the mock pipe's by default). The
   * fake network still answers only the mock's, and records every address.
   */
  pipeBase?: string;
} = {}) {
  const root = reuse ?? mkdtempSync(join(tmpdir(), "wowdeck-fwc-"));
  roots.push(root);
  const foreverInstalls = Array.from({ length: foreverCount }, (_, i) =>
    installationAt(root, i ? `forever${i + 1}` : "forever", WowClientType.Forever, i ? `card${i}/_forever_` : "_forever_"),
  );
  const foreverInstall = foreverInstalls[0]!;
  const retail = installationAt(root, "retail", WowClientType.Retail, "_retail_");
  const site = {
    /** The releases GitHub lists, newest first. */
    releases: RELEASES.filter((r) => r.tag_name === "v1.8.11"),
    /** Downloads served as a broken archive, by url. */
    broken: new Set<string>(),
    /** Every url asked for. */
    requests: [] as string[],
    /** Every request to GitHub (API and downloads): its url and the headers it carried. */
    sent: [] as { url: string; headers: Record<string, string> }[],
  };
  /** The ForeverWowCraft site's documents, by path under it ("data/houses.json"). */
  const served = new Map<string, Served>();
  /** Every request the fake site received: its path and headers. */
  const siteRequests: { path: string; headers: Record<string, string> }[] = [];
  /** The mock pipe, behind the fake network: every request it gets is recorded. */
  const pipe = mockPipe();
  /** Every url the engine sent to (the pipe's requests), recorded before the fake network answers or refuses. */
  const sends: string[] = [];
  const network = {
    send: async (method: string, url: string, options: RequestOptions & { body?: string | Uint8Array } = {}) => {
      sends.push(url);
      if (!url.startsWith(`${PIPE}/`)) throw new Error(`unexpected ${method} ${url}`);
      return pipe.send(method, url, options);
    },
    getJson: async <T>(url: string, options: RequestOptions = {}): Promise<T> => {
      site.requests.push(url);
      site.sent.push({ url, headers: options.headers ?? {} });
      if (url === API) return REPO as T;
      if (url.startsWith(`${API}/releases`)) return site.releases as T;
      throw new Error(`unexpected GET ${url}`);
    },
    getText: async (url: string, options: RequestOptions = {}): Promise<string> => {
      site.requests.push(url);
      site.sent.push({ url, headers: options.headers ?? {} });
      throw new Error(`unexpected GET ${url}`);
    },
    getBytes: async (url: string, options: RequestOptions = {}): Promise<Uint8Array> => {
      if (!url.startsWith(`${SITE}/`)) throw new Error(`unexpected GET ${url}`);
      const path = url.slice(SITE.length + 1);
      siteRequests.push({ path, headers: options.headers ?? {} });
      const answer = served.get(path);
      if (!answer) throw new NetworkError(`HTTP 404`, 404, url);
      if ("status" in answer) throw new NetworkError(`HTTP ${answer.status}`, answer.status, url);
      const bytes = "json" in answer ? enc(JSON.stringify(answer.json)) : "text" in answer ? enc(answer.text) : answer.bytes;
      if (options.maxBytes !== undefined && bytes.length > options.maxBytes) throw new NetworkError("too large", undefined, url);
      return bytes;
    },
    downloadToFile: async (url: string, dest: string, options: RequestOptions = {}) => {
      site.requests.push(url);
      site.sent.push({ url, headers: options.headers ?? {} });
      const bytes = site.broken.has(url) ? enc("not a zip") : ARCHIVES.get(url);
      if (!bytes) throw new Error(`unexpected download ${url}`);
      writeFileSync(dest, bytes);
      return bytes.length;
    },
  } as unknown as NetworkClient;

  const store = createStateStore(join(root, "data"));
  store.setInstallations(forever ? [...foreverInstalls, retail] : [retail]);
  const installationService = new InstallationService(store, async () => {});
  const fwcRoot = join(root, "data", "foreverwowcraft");
  const plansLibrary = new PlansLibrary(fwcRoot, () => installationService.list());
  const registry = new ProviderRegistry();
  registry.register(new GitHubProvider(network));
  registry.register(
    new ForeverWowCraftProvider(network, () => undefined, () => store.settings.foreverWowCraftConsentAt !== null, USER_AGENT, plansLibrary),
  );
  registry.register(new FileProvider());
  registry.attachStore(store);
  const service = addonService(store, registry, new DownloadService(network, join(root, "dl")), {
    addonsChanged: () => {},
    operationResult: () => {},
  });
  const events: string[] = [];
  const game = { running: "not_running" as GameRunning };
  const timers = manualTimers();
  const now = () => start + timers.elapsed();
  /** The WTF backups' clock: each backup a second after the last. */
  let clock = start;
  const out = new Set<string>();
  /** The saved-file watch's folder subscriptions, fired by hand (`save`). */
  const watched = new Map<string, Set<(name: string | null) => void>>();
  const watchDirectory = (path: string, onChange: (name: string | null) => void) => {
    const listeners = watched.get(path) ?? new Set();
    watched.set(path, listeners);
    listeners.add(onChange);
    return { close: () => void listeners.delete(onChange) };
  };
  const helper = new ForeverWowCraftHelper({
    site: new Site(network, SITE, USER_AGENT),
    pipe: new Pipe({
      network,
      base: pipeBase,
      userAgent: USER_AGENT,
      helper: HELPER,
      identityFile: join(fwcRoot, "identity.json"),
      sourceOn: () => !!registry.usable("ForeverWowCraft"),
      now,
    }),
    helper: HELPER,
    watch: { watchDirectory, gameRunning: async () => game.running },
    root: fwcRoot,
    clock: timers.clock,
    now,
    on: () => !!registry.usable("ForeverWowCraft"),
    installations: () => installationService.list(),
    reachable: async (i) => !out.has(i.id),
    changed: () => events.push("foreverwowcraft.changed"),
    savedVariables: new SavedVariablesReader(),
  });
  registry.enabledListeners.add(() => helper.sync());
  service.onFoldersChanged = (_id, folders) => {
    if (folders.includes(FWC_PLANS_FOLDER)) helper.soon();
  };
  const wtf = new WtfBackupService({
    backupRoot: () => ({ path: join(root, "backups"), custom: false }),
    now: () => (clock += 1000),
    freeBytes: async () => null,
    gameStatus: async () => game.running,
  });
  const wtfTarget = (i: WowInstallation) => ({ wtfPath: join(i.location, "WTF"), flavor: "_forever_" });
  const fwc = new ForeverWowCraft({
    store,
    registry,
    installations: installationService,
    addons: service,
    changed: () => events.push("foreverwowcraft.changed"),
    gameStatus: () => wtf.gameStatus(),
    backupWtf: (i: WowInstallation) => wtf.createBackup(wtfTarget(i), { kind: "auto" }),
    routes: (id) => helper.routes(id),
    scans: (id) => helper.scans(id),
    identity: { has: () => helper.hasIdentity(), forget: () => helper.forgetIdentity() },
  });
  let response: { result?: any; error?: { code: string; message: string } } = {};
  const server = new JsonlServer((line) => {
    response = JSON.parse(line);
  });
  server.handle(providersHandlers(subset({ store, registry })));
  server.handle(
    addonsHandlers(
      subset({
        service,
        installationService,
        catalogue: new Catalogue(registry),
        addonUpdates: new AddonUpdates(service, registry, store),
      }),
    ),
  );
  server.handle(foreverWowCraftHandlers(subset({ fwc })));
  server.handle(
    systemHandlers(
      subset({
        fwc,
        tsmData: undefined,
        store,
        registry,
        backendVersion: "test",
        installationService,
        companionCoordinator: { isCompanionInstalled: async () => false },
        curseForgeAuth: { snapshot: () => ({}) as never },
        recentErrors: { list: () => [] },
      }),
    ),
  );
  /** One request through the JSONL server, as main.py forwards it. */
  const call = async (method: string, params: object = {}): Promise<any> => {
    await server.handleLine(JSON.stringify({ id: 1, method, params }));
    if (response.error) throw Object.assign(new Error(response.error.message), { code: response.error.code });
    return response.result;
  };
  const addonsDir = (i: WowInstallation) => join(i.location, "Interface", "AddOns");
  const savedDir = (i: WowInstallation, account: string) => join(i.location, "WTF", "Account", account, "SavedVariables");
  const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : null);
  /** Let async work started outside the timers (a watch binding, an RPC's follow-up) run. */
  const flush = async () => {
    for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r));
    await helper.settled();
  };
  return {
    pipe,
    sends,
    flush,
    /** What the engine's start does: follow the source as stored. */
    startHelper: () => helper.sync(),
    fwcRoot,
    /**
     * The game saves: the saved file is written, and the watch hears it.
     * `advance(1500)` then sends.
     */
    save: async (i: WowInstallation, text: string, { account = "ACCOUNT", file = "ForeverWowCraftScanner.lua" } = {}) => {
      await flush();
      mkdirSync(savedDir(i, account), { recursive: true });
      writeFileSync(join(savedDir(i, account), file), text);
      const at = new Date(now());
      utimesSync(join(savedDir(i, account), file), at, at);
      // Each watched folder on the way hears its child change, as a directory watch would.
      const chain = [dirname(i.location), i.location, join(i.location, "WTF"), join(i.location, "WTF", "Account")];
      chain.push(join(chain[3]!, account), savedDir(i, account), join(savedDir(i, account), file));
      for (let at = 0; at < chain.length - 1; at++) {
        for (const listener of watched.get(chain[at]!) ?? []) listener(basename(chain[at + 1]!));
      }
    },
    /** How many saved-file folders are watched. */
    watching: () => [...watched.values()].reduce((n, l) => n + l.size, 0),
    root,
    site,
    served,
    siteRequests,
    events,
    game,
    timers,
    /** Run the timers due in the next `ms` (0: those due now). */
    advance: (ms: number) => timers.advance(ms),
    out,
    call,
    now,
    /** A saved file under a WoW account, its modification time `minutesAgo` before the clock. */
    putSaved: (i: WowInstallation, account: string, file: string, text: string, minutesAgo = 0) => {
      mkdirSync(savedDir(i, account), { recursive: true });
      const path = join(savedDir(i, account), file);
      writeFileSync(path, text);
      const at = new Date(now() - minutesAgo * 60_000);
      utimesSync(path, at, at);
    },
    saved: (i: WowInstallation, account: string, file: string) => read(join(savedDir(i, account), file)),
    savedFiles: (i: WowInstallation, account: string) => readdirSync(savedDir(i, account)).sort(),
    /** The WTF backups made, and the files each holds. */
    backups: async (i: WowInstallation) => {
      const { backups } = await wtf.listBackups(wtfTarget(i));
      return Promise.all(
        backups.map(async (b) => ({
          kind: b.kind,
          files: (await listZipEntries(join(root, "backups", "_forever_", b.fileName))).map((e) => e.name),
        })),
      );
    },
    forever: foreverInstall,
    forevers: foreverInstalls,
    retail,
    publish: (tag: string) => {
      const at = RELEASES.find((r) => r.tag_name === tag)!.published_at!;
      site.releases = RELEASES.filter((r) => r.published_at! <= at);
    },
    urlOf: (tag: string) =>
      RELEASES.find((r) => r.tag_name === tag)!.assets.find((a) => a.name.startsWith("ForeverWowCraftScanner-"))!.browser_download_url,
    scannerLua: (i: WowInstallation) => readFileSync(join(addonsDir(i), "ForeverWowCraftScanner", "ForeverWowCraftScanner.lua"), "utf8"),
    folders: (i: WowInstallation, name: string) => existsSync(join(addonsDir(i), name)),
    /** A file in an addon folder, or null. */
    addonFile: (i: WowInstallation, folder: string, file: string) => read(join(addonsDir(i), folder, file)),
    /** The path of an addon folder's file. */
    addonPath: (i: WowInstallation, folder: string, file: string) => join(addonsDir(i), folder, file),
    /** WoWDeck's kept copy of a file (plugin data), or null. */
    kept: (i: WowInstallation, file: string) => read(join(fwcRoot, i.id, file)),
    keptPath: (i: WowInstallation, file: string) => join(fwcRoot, i.id, file),
    putConfigWtf: (i: WowInstallation, text: string) => {
      mkdirSync(join(i.location, "WTF"), { recursive: true });
      writeFileSync(join(i.location, "WTF", "Config.wtf"), text);
    },
    installScanner: (i: WowInstallation) =>
      call("addons.install", { providerId: "ForeverWowCraft", externalId: FWC_SCANNER_ID, installationId: i.id }),
    /** An addon folder put there by hand (or copied from another computer), with its .toc. */
    putFolder: (i: WowInstallation, name: string, toc: string, files: Record<string, string> = {}) => {
      const dir = join(addonsDir(i), name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `${name}.toc`), toc);
      for (const [file, text] of Object.entries(files)) {
        mkdirSync(join(dir, file, ".."), { recursive: true });
        writeFileSync(join(dir, file), text);
      }
    },
    listed: async (i: WowInstallation, folderName: string) =>
      ((await call("addons.list", { installationId: i.id })).addons as any[]).find((a) => a.folderName === folderName),
    downloads: () => site.requests.filter((u) => !u.startsWith("https://api.github.com")),
    fwcSource: async () => ((await call("providers.list")).providers as any[]).find((p) => p.id === "ForeverWowCraft"),
    /** A zip of one addon folder with its .toc, to install from a file. */
    archive: (folder: string) => {
      const path = join(root, `${folder}.zip`);
      writeFileSync(path, zipSync({ [`${folder}/${folder}.toc`]: enc(`## Interface: 11508\n## Title: ${folder}\n## Version: 9.9\n`) }));
      return path;
    },
  };
}

export type FwcFixture = ReturnType<typeof fwcFixture>;
