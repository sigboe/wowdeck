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
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  const fwc = new ForeverWowCraft({
    store,
    registry,
    installations: installationService,
    addons: service,
    changed: () => events.push("foreverwowcraft.changed"),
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
  return {
    root,
    site,
    events,
    call,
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
