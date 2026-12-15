/**
 * The ForeverWowCraft source (#474) through the engine's RPC handlers:
 * consent, the scanner installed and updated into real temporary game
 * folders from recorded GitHub release pages with synthetic scanner zips
 * (fixtures/providers/github/foreverwowcraft), the Forever-only rule and
 * the folders the source owns. The fake network serves only those
 * fixtures: nothing reaches GitHub or the project's site.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { zipSync } from "fflate";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JsonlServer } from "../src/bridge/jsonl";
import { addonsHandlers } from "../src/api/handlers/addons";
import { providersHandlers } from "../src/api/handlers/providers";
import { foreverWowCraftHandlers } from "../src/api/handlers/foreverwowcraft";
import { AddonUpdates } from "../src/wow/addons/AddonUpdates";
import { Catalogue } from "../src/wow/catalogue/Catalogue";
import { DownloadService } from "../src/wow/downloads/DownloadService";
import { ForeverWowCraft } from "../src/wow/fwc/ForeverWowCraft";
import { ForeverWowCraftProvider, FWC_SCANNER_ID } from "../src/wow/fwc/ForeverWowCraftProvider";
import { InstallationService } from "../src/wow/installation/InstallationService";
import type { WowInstallation } from "../src/wow/models";
import type { NetworkClient } from "../src/wow/net/network";
import { FileProvider } from "../src/wow/providers/file/FileProvider";
import { GitHubProvider } from "../src/wow/providers/github/GitHubProvider";
import type { GhRelease } from "../src/wow/providers/github/github-models";
import { ProviderRegistry } from "../src/wow/providers/provider-registry";
import { createStateStore } from "../src/wow/storage/StateStore";
import { WowClientType } from "../src/wow/types";
import { WtfBackupService } from "../src/wow/wtf/WtfBackupService";
import { listZipEntries } from "../src/wow/wtf/ZipReader";
import type { GameRunning } from "../src/api/contracts";
import { subset } from "./helpers/subset";
import { addonService } from "./helpers/addon-service";

const FIXTURES = join(import.meta.dir, "fixtures/providers/github/foreverwowcraft");
const RELEASES: GhRelease[] = JSON.parse(readFileSync(join(FIXTURES, "releases.json"), "utf8"));
const REPO = JSON.parse(readFileSync(join(FIXTURES, "repo.json"), "utf8"));
const ARCHIVES = new Map(
  RELEASES.flatMap((r) => r.assets)
    .filter((a) => a.name.endsWith(".zip"))
    .map((a) => [a.browser_download_url, readFileSync(join(FIXTURES, a.name))]),
);
const API = "https://api.github.com/repos/ForeverWowCraft/ForeverWowCraft-Helper";
const enc = (s: string) => new TextEncoder().encode(s);

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

function installationAt(root: string, id: string, clientType: WowClientType, folder: string): WowInstallation {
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

function fixture({ forever = true }: { forever?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), "wowdeck-fwc-"));
  roots.push(root);
  const foreverInstall = installationAt(root, "forever", WowClientType.Forever, "_forever_");
  const retail = installationAt(root, "retail", WowClientType.Retail, "_retail_");
  const site = {
    /** The releases GitHub lists, newest first. */
    releases: RELEASES.filter((r) => r.tag_name === "v1.8.11"),
    /** Downloads served as a broken archive, by url. */
    broken: new Set<string>(),
    /** Every url asked for. */
    requests: [] as string[],
  };
  const network = {
    getJson: async <T>(url: string): Promise<T> => {
      site.requests.push(url);
      if (url === API) return REPO as T;
      if (url.startsWith(`${API}/releases`)) return site.releases as T;
      throw new Error(`unexpected GET ${url}`);
    },
    getText: async (url: string): Promise<string> => {
      site.requests.push(url);
      throw new Error(`unexpected GET ${url}`);
    },
    downloadToFile: async (url: string, dest: string) => {
      site.requests.push(url);
      const bytes = site.broken.has(url) ? enc("not a zip") : ARCHIVES.get(url);
      if (!bytes) throw new Error(`unexpected download ${url}`);
      writeFileSync(dest, bytes);
      return bytes.length;
    },
  } as unknown as NetworkClient;

  const store = createStateStore(join(root, "data"));
  store.setInstallations(forever ? [foreverInstall, retail] : [retail]);
  const registry = new ProviderRegistry();
  registry.register(new GitHubProvider(network));
  registry.register(new ForeverWowCraftProvider(network, () => undefined, () => store.settings.foreverWowCraftConsentAt !== null));
  registry.register(new FileProvider());
  registry.attachStore(store);
  const service = addonService(store, registry, new DownloadService(network, join(root, "dl")), {
    addonsChanged: () => {},
    operationResult: () => {},
  });
  const installationService = new InstallationService(store, async () => {});
  const events: string[] = [];
  const game = { running: "not_running" as GameRunning };
  let clock = Date.UTC(2026, 11, 15);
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
  });
  let response: { result?: any; error?: { code: string; message: string } } = {};
  const server = new JsonlServer((line) => {
    response = JSON.parse(line);
  });
  server.handle(providersHandlers(subset({ store, registry })));
  server.handle(addonsHandlers(subset({
    service,
    installationService,
    catalogue: new Catalogue(registry),
    addonUpdates: new AddonUpdates(service, registry, store),
  })));
  server.handle(foreverWowCraftHandlers(subset({ fwc })));
  /** One request through the JSONL server, as main.py forwards it. */
  const call = async (method: string, params: object = {}): Promise<any> => {
    await server.handleLine(JSON.stringify({ id: 1, method, params }));
    if (response.error) throw Object.assign(new Error(response.error.message), { code: response.error.code });
    return response.result;
  };
  const addonsDir = (i: WowInstallation) => join(i.location, "Interface", "AddOns");
  const savedDir = (i: WowInstallation, account: string) => join(i.location, "WTF", "Account", account, "SavedVariables");
  return {
    root,
    site,
    events,
    game,
    call,
    /** A saved file under a WoW account, its modification time `minutesAgo` before the clock. */
    putSaved: (i: WowInstallation, account: string, file: string, text: string, minutesAgo: number) => {
      mkdirSync(savedDir(i, account), { recursive: true });
      const path = join(savedDir(i, account), file);
      writeFileSync(path, text);
      const at = new Date(clock - minutesAgo * 60_000);
      utimesSync(path, at, at);
    },
    saved: (i: WowInstallation, account: string, file: string) => {
      const path = join(savedDir(i, account), file);
      return existsSync(path) ? readFileSync(path, "utf8") : null;
    },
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
    retail,
    publish: (tag: string) => {
      const at = RELEASES.find((r) => r.tag_name === tag)!.published_at!;
      site.releases = RELEASES.filter((r) => r.published_at! <= at);
    },
    urlOf: (tag: string) =>
      RELEASES.find((r) => r.tag_name === tag)!.assets.find((a) => a.name.startsWith("ForeverWowCraftScanner-"))!.browser_download_url,
    scannerLua: (i: WowInstallation) => readFileSync(join(addonsDir(i), "ForeverWowCraftScanner", "ForeverWowCraftScanner.lua"), "utf8"),
    folders: (i: WowInstallation, name: string) => existsSync(join(addonsDir(i), name)),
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
  };
}

describe("ForeverWowCraft consent", () => {
  test("the source is off by default, listed for Options, and never a search or list source", async () => {
    const f = fixture();
    expect(await f.fwcSource()).toMatchObject({
      enabled: false,
      allowEdit: true,
      catalogSearch: false,
      discovers: false,
    });
    expect(await f.call("foreverwowcraft.state", { installationId: f.forever.id })).toMatchObject({ consented: false });
  });

  test("turning it on without consent is refused and leaves it off", async () => {
    const f = fixture();
    await expect(f.call("providers.setEnabled", { providerId: "ForeverWowCraft", enabled: true })).rejects.toThrow();
    expect((await f.fwcSource()).enabled).toBe(false);
  });

  test("accepting consent turns it on and remembers it, so off and on again needs no consent", async () => {
    const f = fixture();
    const { providers } = await f.call("foreverwowcraft.acceptConsent");
    expect(providers.find((p: any) => p.id === "ForeverWowCraft")).toMatchObject({ enabled: true, available: true });
    expect(f.events).toEqual(["foreverwowcraft.changed"]);
    expect(await f.call("foreverwowcraft.state", { installationId: f.forever.id })).toMatchObject({ consented: true });

    await f.call("providers.setEnabled", { providerId: "ForeverWowCraft", enabled: false });
    expect((await f.fwcSource()).enabled).toBe(false);
    await f.call("providers.setEnabled", { providerId: "ForeverWowCraft", enabled: true });
    expect((await f.fwcSource()).enabled).toBe(true);
  });
});

describe("the scanner, from GitHub releases", () => {
  test("installs the newest scanner into the Forever installation, and the Scanner view shows its version", async () => {
    const f = fixture();
    await f.call("foreverwowcraft.acceptConsent");
    const { operation } = await f.installScanner(f.forever);
    expect(operation.status).toBe("installed");
    expect(f.scannerLua(f.forever)).toBe("-- ForeverWowCraftScanner 1.8.11 (fixture)\n");
    // Only the scanner's asset: never the helper application's zip or installer.
    expect(f.site.requests.filter((u) => !u.startsWith("https://api.github.com"))).toEqual([f.urlOf("v1.8.11")]);

    const state = await f.call("foreverwowcraft.state", { installationId: f.forever.id });
    expect(state).toMatchObject({ client: "forever" });
    expect(state.scanner).toMatchObject({
      folderName: "ForeverWowCraftScanner",
      providerId: "ForeverWowCraft",
      version: "1.8.11",
      updateAvailable: false,
    });
  });

  test("a newer release shows as an update in the Scanner view and in My Addons, and updates", async () => {
    const f = fixture();
    await f.call("foreverwowcraft.acceptConsent");
    await f.installScanner(f.forever);
    f.publish("v1.8.12");
    await f.call("addons.refresh", { installationId: f.forever.id });

    const state = await f.call("foreverwowcraft.state", { installationId: f.forever.id });
    expect(state.scanner).toMatchObject({ version: "1.8.11", updateAvailable: true, availableVersion: "1.8.12" });
    const listed = (await f.call("addons.list", { installationId: f.forever.id })).addons;
    expect(listed.find((a: any) => a.folderName === "ForeverWowCraftScanner")).toMatchObject({ updateAvailable: true });

    const { operation } = await f.call("addons.update", { addonId: state.scanner.id });
    expect(operation.status).toBe("updated");
    expect(f.scannerLua(f.forever)).toBe("-- ForeverWowCraftScanner 1.8.12 (fixture)\n");
    expect((await f.call("foreverwowcraft.state", { installationId: f.forever.id })).scanner).toMatchObject({
      version: "1.8.12",
      updateAvailable: false,
    });
  });

  test("a failed update leaves the installed scanner as it was", async () => {
    const f = fixture();
    await f.call("foreverwowcraft.acceptConsent");
    const installed = await f.installScanner(f.forever);
    f.publish("v1.8.12");
    // No published digest, so the broken archive reaches extraction: the
    // install transaction, not the digest check, has to keep the old copy.
    f.site.releases = f.site.releases.map((r) => ({ ...r, assets: r.assets.map((a) => ({ ...a, digest: null })) }));
    f.site.broken.add(f.urlOf("v1.8.12"));
    await f.call("addons.refresh", { installationId: f.forever.id });

    const { operation } = await f.call("addons.update", { addonId: installed.addon.id });
    expect(operation.status).toBe("failed");
    expect(operation.errorCode).not.toBe("digest_mismatch");
    expect(f.scannerLua(f.forever)).toBe("-- ForeverWowCraftScanner 1.8.11 (fixture)\n");
  });
});

describe("Forever only", () => {
  test("another client gets no scanner, and the Scanner view says it's for Forever", async () => {
    const f = fixture();
    await f.call("foreverwowcraft.acceptConsent");
    await expect(f.installScanner(f.retail)).rejects.toThrow();
    expect(f.folders(f.retail, "ForeverWowCraftScanner")).toBe(false);
    expect(await f.call("foreverwowcraft.state", { installationId: f.retail.id })).toMatchObject({
      client: "otherClient",
      scanner: null,
    });
  });

  test("with no Forever installation, the Scanner view says there is none", async () => {
    const f = fixture({ forever: false });
    expect(await f.call("foreverwowcraft.state", { installationId: f.retail.id })).toMatchObject({
      client: "noForever",
      scanner: null,
    });
  });

  test("Search by name never asks it", async () => {
    const f = fixture();
    await f.call("foreverwowcraft.acceptConsent");
    const { results } = await f.call("addons.search", { installationId: f.forever.id, query: "ForeverWowCraft", providerId: "ForeverWowCraft" });
    expect(results).toEqual([]);
    expect(f.site.requests).toEqual([]);
  });
});

describe("the folders ForeverWowCraft owns", () => {
  const archive = (root: string, folder: string) => {
    const path = join(root, `${folder}.zip`);
    writeFileSync(path, zipSync({ [`${folder}/${folder}.toc`]: enc(`## Interface: 11508\n## Title: ${folder}\n## Version: 9.9\n`) }));
    return path;
  };

  for (const folder of ["ForeverWowCraftScanner", "ForeverWowCraftPlans"]) {
    test(`another source can't install ${folder} while ForeverWowCraft is usable`, async () => {
      const f = fixture();
      await f.call("foreverwowcraft.acceptConsent");
      const { operation } = await f.call("addons.install", { providerId: "File", externalId: archive(f.root, folder), installationId: f.forever.id });
      expect(operation.status).toBe("failed");
      expect(operation.error).toBe("ForeverWowCraft installs this addon");
      expect(f.folders(f.forever, folder)).toBe(false);
    });
  }

  test("with ForeverWowCraft off, another source may install them", async () => {
    const f = fixture();
    const { operation } = await f.call("addons.install", { providerId: "File", externalId: archive(f.root, "ForeverWowCraftScanner"), installationId: f.forever.id });
    expect(operation.status).toBe("installed");
  });
});

const scannerToc = (version: string, title = "ForeverWowCraft Scanner") =>
  `## Interface: 11508\n## Title: ${title}\n## Version: ${version}\n## SavedVariables: FWCS_DB\n\nForeverWowCraftScanner.lua\n`;

describe("adopting a scanner already on disk", () => {
  test("a ForeverWowCraftScanner folder is recorded as ForeverWowCraft's with no download, and updates from there", async () => {
    const f = fixture();
    await f.call("foreverwowcraft.acceptConsent");
    f.putFolder(f.forever, "ForeverWowCraftScanner", scannerToc("1.8.11"), { "ForeverWowCraftScanner.lua": "-- by hand\n" });
    await f.call("addons.refresh", { installationId: f.forever.id });

    expect(await f.listed(f.forever, "ForeverWowCraftScanner")).toMatchObject({ providerId: "ForeverWowCraft", version: "1.8.11" });
    expect(f.downloads()).toEqual([]);
    expect(f.scannerLua(f.forever)).toBe("-- by hand\n");
    expect((await f.call("foreverwowcraft.state", { installationId: f.forever.id })).scanner).toMatchObject({ version: "1.8.11" });

    f.publish("v1.8.12");
    await f.call("addons.refresh", { installationId: f.forever.id });
    const scanner = await f.listed(f.forever, "ForeverWowCraftScanner");
    expect(scanner).toMatchObject({ updateAvailable: true, availableVersion: "1.8.12" });
    expect((await f.call("addons.update", { addonId: scanner.id })).operation.status).toBe("updated");
    expect(f.scannerLua(f.forever)).toBe("-- ForeverWowCraftScanner 1.8.12 (fixture)\n");
  });

  test("a scanner another source installed becomes ForeverWowCraft's", async () => {
    const f = fixture();
    const zip = join(f.root, "scanner.zip");
    writeFileSync(zip, zipSync({ "ForeverWowCraftScanner/ForeverWowCraftScanner.toc": enc(scannerToc("1.8.11")) }));
    const { addon } = await f.call("addons.install", { providerId: "File", externalId: zip, installationId: f.forever.id });
    await f.call("foreverwowcraft.acceptConsent");
    await f.call("addons.refresh", { installationId: f.forever.id });
    expect(await f.listed(f.forever, "ForeverWowCraftScanner")).toMatchObject({ id: addon.id, providerId: "ForeverWowCraft" });
  });

  test("a folder of that name whose .toc title is another addon's isn't adopted", async () => {
    const f = fixture();
    await f.call("foreverwowcraft.acceptConsent");
    f.putFolder(f.forever, "ForeverWowCraftScanner", scannerToc("1.8.11", "Something Else"));
    await f.call("addons.refresh", { installationId: f.forever.id });
    expect((await f.listed(f.forever, "ForeverWowCraftScanner")).providerId).toBeFalsy();
  });

  test("with ForeverWowCraft off, the folder stays as it was", async () => {
    const f = fixture();
    f.putFolder(f.forever, "ForeverWowCraftScanner", scannerToc("1.8.11"));
    await f.call("addons.refresh", { installationId: f.forever.id });
    expect((await f.listed(f.forever, "ForeverWowCraftScanner")).providerId).toBeFalsy();
  });
});

describe("a developer copy of the scanner", () => {
  const copies = {
    "a git checkout": (f: ReturnType<typeof fixture>) =>
      f.putFolder(f.forever, "ForeverWowCraftScanner", scannerToc("1.8.11"), { ".git/HEAD": "ref: refs/heads/main\n" }),
    "a development version": (f: ReturnType<typeof fixture>) =>
      f.putFolder(f.forever, "ForeverWowCraftScanner", scannerToc("@project-version@")),
  };
  for (const [kind, put] of Object.entries(copies)) {
    test(`${kind} is never adopted or replaced`, async () => {
      const f = fixture();
      await f.call("foreverwowcraft.acceptConsent");
      put(f);
      await f.call("addons.refresh", { installationId: f.forever.id });
      expect((await f.listed(f.forever, "ForeverWowCraftScanner"))?.providerId ?? null).toBeNull();

      const { operation } = await f.installScanner(f.forever);
      expect(operation.status).toBe("failed");
      expect(operation.error).toBe("ForeverWowCraftScanner is a developer addon");
      expect(f.folders(f.forever, "ForeverWowCraftScanner/ForeverWowCraftScanner.lua")).toBe(false);
    });
  }
});

/** A synthetic saved file, as the scanner under its old name wrote it. Fixture: no real scans. */
const OLD_SAVED = (item: string) =>
  `\nFCS_DB = {\n["Fixture Realm|Alliance"] = {\n[4358] = { ["name"] = "${item}", ["t"] = 1790000000, ["l"] = { { 79, 20 } } },\n},\n}\n`;
const NEW_SAVED = 'FWCS_DB = {\n["Fixture Realm|Alliance"] = {\n[4358] = { ["name"] = "Newer Scan" },\n},\n}\n';

describe("the scanner under its old name, ForeverCraftScanner", () => {
  /** A Forever installation as an old install left it: the old addon, and saved files under two accounts. */
  async function oldInstall() {
    const f = fixture();
    await f.call("foreverwowcraft.acceptConsent");
    f.putFolder(
      f.forever,
      "ForeverCraftScanner",
      "## Interface: 11508\n## Title: ForeverCraft Scanner\n## Version: 1.7.0\n## SavedVariables: FCS_DB\n",
    );
    // Account A: only the old name's file. Account B: both, the old one newer.
    f.putSaved(f.forever, "A", "ForeverCraftScanner.lua", OLD_SAVED("Rough Dynamite"), 10);
    f.putSaved(f.forever, "B", "ForeverCraftScanner.lua", OLD_SAVED("Copper Bar"), 10);
    f.putSaved(f.forever, "B", "ForeverWowCraftScanner.lua", NEW_SAVED, 60);
    return f;
  }
  const replace = (f: ReturnType<typeof fixture>) =>
    f.call("foreverwowcraft.replaceOldScanner", { installationId: f.forever.id });

  test("is offered for replacement in the Scanner view", async () => {
    const f = await oldInstall();
    expect(await f.call("foreverwowcraft.state", { installationId: f.forever.id })).toMatchObject({
      client: "forever",
      scanner: null,
      oldScanner: { version: "1.7.0" },
    });
  });

  test("accepting backs up WTF first, installs the scanner, carries each account's saved file and removes the old folder", async () => {
    const f = await oldInstall();
    const result = await replace(f);
    expect(result).toMatchObject({ carried: 2 });
    expect(result.backupFileName).toEqual(expect.any(String));

    // The backup holds WTF as it was before anything changed.
    const [backup, ...more] = await f.backups(f.forever);
    expect(more).toEqual([]);
    expect(backup!.kind).toBe("auto");
    expect(backup!.files).toContain("Account/A/SavedVariables/ForeverCraftScanner.lua");
    expect(backup!.files).not.toContain("Account/A/SavedVariables/ForeverWowCraftScanner.lua");

    expect(f.folders(f.forever, "ForeverCraftScanner")).toBe(false);
    expect(f.scannerLua(f.forever)).toBe("-- ForeverWowCraftScanner 1.8.11 (fixture)\n");
    // Each account's scans under the new name and variable; the old file stays as it was.
    expect(f.saved(f.forever, "A", "ForeverWowCraftScanner.lua")).toBe(
      OLD_SAVED("Rough Dynamite").replace("FCS_DB", "FWCS_DB"),
    );
    expect(f.saved(f.forever, "B", "ForeverWowCraftScanner.lua")).toBe(OLD_SAVED("Copper Bar").replace("FCS_DB", "FWCS_DB"));
    expect(f.saved(f.forever, "A", "ForeverCraftScanner.lua")).toBe(OLD_SAVED("Rough Dynamite"));
    expect(f.savedFiles(f.forever, "B")).toEqual(["ForeverCraftScanner.lua", "ForeverWowCraftScanner.lua"]);

    expect(f.events.at(-1)).toBe("foreverwowcraft.changed");
    expect(await f.call("foreverwowcraft.state", { installationId: f.forever.id })).toMatchObject({
      oldScanner: null,
      scanner: { folderName: "ForeverWowCraftScanner", version: "1.8.11" },
    });
  });

  test("a saved file under the new name that is newer than the old one is kept", async () => {
    const f = await oldInstall();
    f.putSaved(f.forever, "B", "ForeverWowCraftScanner.lua", NEW_SAVED, 1);
    expect(await replace(f)).toMatchObject({ carried: 1 });
    expect(f.saved(f.forever, "B", "ForeverWowCraftScanner.lua")).toBe(NEW_SAVED);
  });

  test("a scanner already under the new name stays as it is, with no download", async () => {
    const f = await oldInstall();
    f.putFolder(f.forever, "ForeverWowCraftScanner", scannerToc("1.8.11"), { "ForeverWowCraftScanner.lua": "-- by hand\n" });
    await replace(f);
    expect(f.downloads()).toEqual([]);
    expect(f.scannerLua(f.forever)).toBe("-- by hand\n");
    expect(f.folders(f.forever, "ForeverCraftScanner")).toBe(false);
  });

  test("an install that fails leaves the old folder and the saved files as they were, and the backup exists", async () => {
    const f = await oldInstall();
    f.site.releases = f.site.releases.map((r) => ({ ...r, assets: r.assets.map((a) => ({ ...a, digest: null })) }));
    f.site.broken.add(f.urlOf("v1.8.11"));
    await expect(replace(f)).rejects.toThrow();

    expect(f.folders(f.forever, "ForeverCraftScanner")).toBe(true);
    expect(f.folders(f.forever, "ForeverWowCraftScanner")).toBe(false);
    expect(f.savedFiles(f.forever, "A")).toEqual(["ForeverCraftScanner.lua"]);
    expect(f.saved(f.forever, "B", "ForeverWowCraftScanner.lua")).toBe(NEW_SAVED);
    expect(await f.backups(f.forever)).toHaveLength(1);
    expect((await f.call("foreverwowcraft.state", { installationId: f.forever.id })).oldScanner).toEqual({
      version: "1.7.0",
    });
  });

  test("a saved file that can't be carried leaves every account's files and the old folder as they were", async () => {
    const f = await oldInstall();
    // Account C's old saved file can't be read: the carry fails after A's and B's.
    mkdirSync(join(f.forever.location, "WTF", "Account", "C", "SavedVariables", "ForeverCraftScanner.lua"), {
      recursive: true,
    });
    await expect(replace(f)).rejects.toThrow();

    expect(f.folders(f.forever, "ForeverCraftScanner")).toBe(true);
    expect(f.savedFiles(f.forever, "A")).toEqual(["ForeverCraftScanner.lua"]);
    expect(f.savedFiles(f.forever, "B")).toEqual(["ForeverCraftScanner.lua", "ForeverWowCraftScanner.lua"]);
    expect(f.saved(f.forever, "B", "ForeverWowCraftScanner.lua")).toBe(NEW_SAVED);
    expect(await f.backups(f.forever)).toHaveLength(1);
  });

  test("is refused while WoW runs, with nothing changed and no backup", async () => {
    const f = await oldInstall();
    f.game.running = "running";
    await expect(replace(f)).rejects.toMatchObject({ code: "game_running" });
    expect(f.folders(f.forever, "ForeverCraftScanner")).toBe(true);
    expect(f.savedFiles(f.forever, "A")).toEqual(["ForeverCraftScanner.lua"]);
    expect(await f.backups(f.forever)).toEqual([]);
  });

  test("a developer copy under the old name is neither offered nor replaced", async () => {
    const f = fixture();
    await f.call("foreverwowcraft.acceptConsent");
    f.putFolder(f.forever, "ForeverCraftScanner", "## Title: ForeverCraft Scanner\n## Version: 1.7.0\n", {
      ".git/HEAD": "ref: refs/heads/main\n",
    });
    expect((await f.call("foreverwowcraft.state", { installationId: f.forever.id })).oldScanner).toBeNull();
    await expect(
      f.call("foreverwowcraft.replaceOldScanner", { installationId: f.forever.id }),
    ).rejects.toMatchObject({ code: "invalid_request" });
    expect(f.folders(f.forever, "ForeverCraftScanner/.git")).toBe(true);
  });
});
