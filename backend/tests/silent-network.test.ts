/**
 * A network that accepts connections and never answers (#543): an update
 * check, an install and Update give up well inside main.py's 120 s limit on
 * a request and say the source didn't answer, and a source that does answer
 * keeps its result. The real providers, AddonService and AddonUpdates; only
 * `fetch` and the clock are stand-ins, so the times are exact and nothing
 * waits.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zipSync } from "fflate";
import type { AddonRecord } from "../src/wow/addons/AddonRecords";
import { scanAddons } from "../src/wow/addons/AddonScanner";
import type { AddonService } from "../src/wow/addons/AddonService";
import { AddonUpdates } from "../src/wow/addons/AddonUpdates";
import { computeFingerprints } from "../src/wow/addons/folderFingerprints";
import { DownloadService } from "../src/wow/downloads/DownloadService";
import type { WowAddon, WowInstallation } from "../src/wow/models";
import { NetworkClient } from "../src/wow/net/network";
import { CurseForgeProvider } from "../src/wow/providers/curseforge/CurseForgeProvider";
import { GitHubProvider } from "../src/wow/providers/github/GitHubProvider";
import { ProviderRegistry } from "../src/wow/providers/provider-registry";
import { TukUiAddonProvider } from "../src/wow/providers/tukui/TukUiAddonProvider";
import { WowInterfaceProvider } from "../src/wow/providers/wowinterface/WowInterfaceProvider";
import { WowUpHubProvider } from "../src/wow/providers/wowup-hub/WowUpHubProvider";
import { createStateStore } from "../src/wow/storage/StateStore";
import { WowClientType, type AddonProviderType } from "../src/wow/types";
import { addonService } from "./helpers/addon-service";
import { VirtualClock } from "./helpers/virtual-clock";

/** One request: what it asks, and its body when it has one. */
interface Asked {
  host: string;
  path: string;
  body: unknown;
}
type Answer = Response | "silent";

const roots: string[] = [];
let clock: VirtualClock;
let asked: Asked[];
/** How the network answers a request, `afterMs` on the clock after it was sent. */
let answer: (request: Asked) => Answer | { afterMs: number; answer: Response };
let spies: { mockRestore(): void }[];

beforeEach(() => {
  clock = new VirtualClock();
  asked = [];
  answer = () => "silent";
  const fetchStandIn = (input: string, init: RequestInit = {}) => {
    const url = new URL(input);
    const request = { host: url.hostname, path: url.pathname, body: typeof init.body === "string" ? JSON.parse(init.body) : undefined };
    asked.push(request);
    return new Promise<Response>((resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      const given = answer(request);
      if (given === "silent") return;
      if (given instanceof Response) resolve(given);
      else clock.setTimeout(() => resolve(given.answer), given.afterMs);
    });
  };
  spies = [
    spyOn(globalThis, "fetch").mockImplementation(fetchStandIn as unknown as typeof fetch),
    spyOn(console, "error").mockImplementation(() => {}),
  ];
});

afterEach(() => {
  for (const spy of spies) spy.mockRestore();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const HUB = "hub.example";
const CURSE = "api.curseforge.com";
const CURSE_FILES = "edge.forgecdn.net";
const TUKUI = "api.tukui.org";
const WOWI = "api.mmoui.com";
const GITHUB = "api.github.com";

/** An addon's folder on disk, with these TOC lines. */
type Folders = Record<string, string[]>;

/** `count` Retail installations, each with `folders`, and every source on. */
function stack({ count = 1, folders = {}, autoUpdate = false }: { count?: number; folders?: Folders; autoUpdate?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), "wowdeck-silent-network-"));
  roots.push(root);
  const installations = Array.from({ length: count }, (_, n): WowInstallation => {
    const location = join(root, `${n}`, "_retail_");
    const addons = join(location, "Interface", "AddOns");
    mkdirSync(addons, { recursive: true });
    for (const [name, lines] of Object.entries(folders)) {
      mkdirSync(join(addons, name));
      writeFileSync(join(addons, name, `${name}.toc`), ["## Interface: 120000", `## Title: ${name}`, "## Version: 1.0", ...lines, ""].join("\n"));
    }
    return {
      id: `i${n}`,
      clientType: WowClientType.Retail,
      location,
      label: "_retail_",
      displayName: `Retail ${n}`,
      selected: n === 0,
      defaultAddonChannelType: 0,
      source: "detected",
    };
  });
  const store = createStateStore(join(root, "data"));
  store.setInstallations(installations);
  store.updateSettings({ autoUpdate });
  const network = new NetworkClient(clock);
  const registry = new ProviderRegistry();
  for (const provider of [
    new WowUpHubProvider(`https://${HUB}`, `https://${HUB}`, network),
    new CurseForgeProvider(network, () => "key", `https://${CURSE}/v1`),
    new TukUiAddonProvider(network),
    new WowInterfaceProvider(network),
    new GitHubProvider(network),
  ]) {
    registry.register(provider);
    provider.enabled = true;
  }
  const service = addonService(store, registry, new DownloadService(network, join(root, "dl")), {
    addonsChanged: () => {},
    operationResult: () => {},
  }, join(root, "inspect"));
  service.clock = clock;
  const updates = new AddonUpdates(service, registry, store, {});
  updates.companion.regenerate = async () => {};
  const add = (providerName: AddonProviderType, externalId: string, folder: string, more: Partial<WowAddon> = {}) => {
    for (const { id } of installations) {
      store.addons.create({
        id: `${id} ${providerName} ${externalId}`,
        name: folder,
        installationId: id,
        providerName,
        externalId,
        installedVersion: "1.0",
        installedExternalReleaseId: "1",
        installedFolderList: [folder],
        installedFolders: folder,
        ...more,
      } as WowAddon as AddonRecord);
    }
  };
  const record = (providerName: AddonProviderType, externalId: string, installation = "i0") =>
    store.addons.get(`${installation} ${providerName} ${externalId}`)!;
  const first = installations[0]!;
  return {
    service,
    updates,
    add,
    record,
    first,
    check: () => clock.settle(updates.refresh(first, true)),
    install: (providerId: AddonProviderType, externalId: string) =>
      clock.settle(service.install({ intent: "install", providerId, externalId, installation: first })),
  };
}

/** An update offer an earlier check found. */
const OFFER = { latestVersion: "2.0", externalLatestReleaseId: "2" };

/** One addon from each source an update check asks, two from GitHub. */
function everySource(options: { count?: number; autoUpdate?: boolean } = {}) {
  const made = stack({
    ...options,
    folders: {
      Hubbed: [],
      Cursed: ["## X-Curse-Project-ID: 20"],
      Woven: ["## X-WoWI-ID: 30"],
      Gitted: [],
      Gitted2: [],
    },
  });
  made.add("WowUpHub", "10", "Hubbed", OFFER);
  made.add("Curse", "20", "Cursed", OFFER);
  made.add("WowInterface", "30", "Woven", OFFER);
  made.add("GitHub", "a/b", "Gitted", OFFER);
  made.add("GitHub", "a/c", "Gitted2", OFFER);
  return made;
}

/** CurseForge's project 20 with its release 2.0 for Retail, whose archive holds `folder`. */
const curseFile = (folder = "Cursed", modules: unknown = [{ name: folder, fingerprint: 1 }]) => ({
  id: 2,
  modId: 20,
  displayName: "2.0",
  fileName: `${folder}-2.0.zip`,
  releaseType: 1,
  fileDate: "2026-06-01T00:00:00Z",
  downloadUrl: `https://${CURSE_FILES}/files/${folder}-2.0.zip`,
  gameVersions: ["12.0.0"],
  sortableGameVersions: [{ gameVersionTypeId: 517 }],
  dependencies: [],
  modules,
  exposeAsAlternative: false,
});
const curseMod = (files: unknown[] = [curseFile()]) => ({
  id: 20,
  name: "Cursed",
  slug: "cursed",
  links: { websiteUrl: "https://www.curseforge.com/wow/addons/cursed" },
  summary: "",
  downloadCount: 1,
  authors: [{ name: "someone" }],
  logo: null,
  latestFiles: files,
  screenshots: [],
});
/** A release's archive: one folder with its TOC. */
const archiveOf = (folder: string) =>
  zipSync({ [`${folder}/${folder}.toc`]: new TextEncoder().encode(`## Interface: 120000\n## Title: ${folder}\n## Version: 2.0\n`) });
/** CurseForge with a project per id in `folders`, each with release 2.0 in its short list and its archive; `needs`: the ids project 20 requires. */
const curseWith = (folders: Record<string, string>, needs: number[] = []) => ({ host, path }: Asked): Response => {
  if (host === CURSE_FILES) return new Response(archiveOf(/files\/(.+)-2\.0\.zip/.exec(path)![1]!));
  const id = /^\/v1\/mods\/(\d+)/.exec(path)![1]!;
  const file = { ...curseFile(folders[id]), modId: Number(id), dependencies: id === "20" ? needs.map((modId) => ({ modId, relationType: 3 })) : [] };
  return Response.json({ data: path.endsWith("/files") ? [file] : { ...curseMod([file]), id: Number(id), name: folders[id] } });
};
const wowiFile = (id: number) => ({
  id,
  categoryId: 1,
  version: "2.0",
  lastUpdate: 1780000000000,
  checksum: "2",
  fileName: "Woven.zip",
  downloadUri: `https://cdn.wowinterface.com/${id}.zip`,
  title: "Woven",
  author: "someone",
  description: "",
  changeLog: "",
  downloads: 1,
  downloadsMonthly: 1,
  favorites: 1,
  images: [],
});
/** The same addon as WoWInterface's v3 address gives it. */
const WOVEN_V3 = {
  UID: "30", UICATID: "1", UIVersion: "2.0", UIDate: 1780000000000, UIMD5: "2", UIFileName: "Woven.zip",
  UIDownload: "https://cdn.wowinterface.com/30.zip", UIName: "Woven", UIAuthorName: "someone", UIDescription: "",
  UIChangeLog: "", UIHitCount: "1", UIHitCountMonthly: "1", UIFavoriteTotal: "1",
};
const hubAddon = (folder = "Hubbed", fingerprint = "f") => ({
  id: 10,
  repository_name: folder,
  owner_name: "someone",
  total_download_count: 1,
  description: "",
  releases: [
    {
      id: 2,
      tag_name: "2.0",
      published_at: "2026-06-01T00:00:00Z",
      prerelease: false,
      download_url: "https://example.org/hubbed.zip",
      addonFolders: [{ folder_name: folder, fingerprint }],
      game_versions: [{ game_type: "retail", interface: "120000", version: "2.0", title: folder, authors: "someone" }],
    },
  ],
});
const release = (assets: string[], id = 2, tag = "2.0") => ({
  id,
  tag_name: tag,
  name: tag,
  draft: false,
  prerelease: false,
  published_at: `2026-06-0${id}T00:00:00Z`,
  assets: assets.map((name, n) => ({ id: n, name, browser_download_url: `https://github.com/dl/${tag}/${name}`, content_type: "", size: 1 })),
});

/** Every source up, each with release 2.0 of the addon everySource has from it. */
function working({ host, path, body }: Asked): Response {
  switch (host) {
    case HUB: {
      const fingerprints = (body as { fingerprints?: string[] }).fingerprints;
      return Response.json(fingerprints ? { exactMatches: [] } : { addons: [hubAddon()] });
    }
    case CURSE:
      if (path === "/v1/fingerprints/1") return Response.json({ data: { isCacheBuilt: true, exactMatches: [], partialMatches: [] } });
      if (path === "/v1/mods/files") return Response.json({ data: [] });
      if (path === "/v1/mods/20") return Response.json({ data: curseMod() });
      if (path === "/v1/mods/20/files") return Response.json({ data: [curseFile()] });
      return Response.json({ data: [curseMod()] });
    case TUKUI:
      return Response.json([]);
    case WOWI:
      return Response.json([wowiFile(30)]);
    case GITHUB:
      return Response.json(
        path.endsWith("/releases")
          ? [release(["Gitted.zip"])]
          : { name: path.split("/")[3], full_name: path.slice("/repos/".length), owner: { login: "a", avatar_url: "" }, html_url: "", description: "" },
      );
    case CURSE_FILES:
      return new Response(archiveOf("Cursed"));
    default:
      return new Response("", { status: 404 });
  }
}

const SOURCES = [
  { name: "WowUp Hub", host: HUB, key: ["WowUpHub", "10"] },
  { name: "CurseForge", host: CURSE, key: ["Curse", "20"] },
  { name: "WoWInterface", host: WOWI, key: ["WowInterface", "30"] },
  { name: "GitHub", host: GITHUB, key: ["GitHub", "a/b"] },
] as const;
/** The plugin gives up on a request after this long (main.py REQUEST_TIMEOUT). */
const BRIDGE_LIMIT_MS = 120_000;

describe("an update check on a network that never answers (#543)", () => {
  test("one installation's check ends in under 90 s, names every source and changes no addon", async () => {
    const { check, record } = everySource();
    const { failures, updated } = await check();
    expect(clock.now).toBeLessThan(90_000);
    expect(updated).toBe(0);
    expect(failures).toEqual([
      { installationId: "i0", providerId: "WowUpHub", addons: 1, reason: "timeout" },
      { installationId: "i0", providerId: "Curse", addons: 1, reason: "timeout" },
      { installationId: "i0", providerId: "WowInterface", addons: 1, reason: "timeout" },
      { installationId: "i0", providerId: "GitHub", addons: 2, reason: "timeout" },
    ]);
    for (const { key } of SOURCES) {
      expect(record(key[0], key[1])).toMatchObject(OFFER);
      expect(record(key[0], key[1]).warningType).toBeUndefined();
    }
  });

  test("five installations, then automatic updates of what was on offer, take no longer than one", async () => {
    const { check, record } = everySource({ count: 5, autoUpdate: true });
    const { failures } = await check();
    expect(clock.now).toBeLessThan(90_000);
    expect(failures).toHaveLength(5 * 4);
    expect(record("Curse", "20", "i4")).toMatchObject({ ...OFFER, installedVersion: "1.0" });
  });

  test("a network that goes silent once the folder scan is done still ends the check in time", async () => {
    answer = (request) => {
      const scanning = asked.every(({ path, body }) => !path.startsWith("/addons/batch") || "fingerprints" in (body as object));
      return scanning ? working(request) : "silent";
    };
    const { check } = everySource();
    const { failures } = await check();
    expect(failures.map((f) => [f.providerId, f.reason])).toEqual(SOURCES.map(({ key }) => [key[0], "timeout"]));
    expect(clock.now).toBeLessThan(90_000);
  });

  test("the next check asks every source again", async () => {
    const { check, record } = everySource();
    await check();
    answer = working;
    expect((await check()).failures).toEqual([]);
    expect(record("Curse", "20").latestVersion).toBe("2.0");
  });
});

describe("an update check with one silent source (#543)", () => {
  for (const { name, host, key } of SOURCES) {
    test(`${name}: the other sources' results are used`, async () => {
      answer = (request) => (request.host === host ? "silent" : working(request));
      const { check, record } = everySource();
      const { failures } = await check();
      expect(failures).toEqual([{ installationId: "i0", providerId: key[0], addons: key[0] === "GitHub" ? 2 : 1, reason: "timeout" }]);
      for (const source of SOURCES) {
        const addon = record(source.key[0], source.key[1]);
        expect(addon.warningType).toBeUndefined();
        // What a source's answer leaves behind: when its release came out.
        expect(addon.releasedAt === undefined).toBe(source.host === host);
      }
      expect(clock.now).toBeLessThan(90_000);
    });
  }

  test("WoWInterface's older address isn't asked when the newer one never answers", async () => {
    answer = (request) => (request.path.startsWith("/v4/") ? "silent" : working(request));
    const { failures } = await everySource().check();
    expect(failures).toMatchObject([{ providerId: "WowInterface", reason: "timeout" }]);
    expect(asked.filter((a) => a.path.startsWith("/v3/"))).toEqual([]);
  });

  test("CurseForge's file lists (#557): an addon whose list never comes keeps its place, and the check ends", async () => {
    answer = (request) => {
      if (request.path === "/v1/mods/20/files") return "silent";
      if (request.path === "/v1/mods") return Response.json({ data: [curseMod([curseFile("Cursed", null)])] });
      return working(request);
    };
    const { check, record } = everySource();
    await check();
    expect(record("Curse", "20").warningType).toBeUndefined();
    expect(record("Curse", "20").externalLatestReleaseId).toBe("2");
    // Asked about in the scan and in the check, and waited for once.
    expect(asked.filter((a) => a.path === "/v1/mods/20/files")).toHaveLength(3);
    expect(clock.now).toBeLessThan(90_000);
  });

  test("GitHub: a release whose release.json never comes isn't passed over for an older one", async () => {
    answer = (request) => {
      if (request.host === "github.com") return "silent";
      if (request.path.endsWith("/releases")) {
        return Response.json([release(["Gitted-classic.zip", "release.json"], 3, "3.0"), release(["Gitted.zip"], 1, "1.5")]);
      }
      return working(request);
    };
    const { check, record } = everySource();
    const { failures } = await check();
    expect(failures).toEqual([{ installationId: "i0", providerId: "GitHub", addons: 2, reason: "timeout" }]);
    expect(record("GitHub", "a/b").latestVersion).toBe("2.0");
  });
});

describe("an update check on a working network (#543)", () => {
  const scanOf = (host: string) => asked.filter((a) => a.host === host);

  /** One folder both WowUp Hub (by its files) and CurseForge (by its TOC) know, and one only CurseForge knows. */
  async function contested(hubAfterMs: number, othersAfterMs: number) {
    const made = stack({ folders: { Shared: ["## X-Curse-Project-ID: 20"], Cursed: ["## X-Curse-Project-ID: 20"] } });
    const folders = await scanAddons(made.first);
    await computeFingerprints(folders, ["wowup"]);
    const shared = hubAddon("Shared", folders.find((f) => f.name === "Shared")!.scanResults!.wowup!.fingerprint);
    answer = (request) =>
      request.host === HUB
        ? {
            afterMs: hubAfterMs,
            answer: Response.json(
              request.path === "/addons/fingerprint" ? { exactMatches: [{ ...shared, matched_release: shared.releases[0] }] } : { addons: [shared] },
            ),
          }
        : { afterMs: othersAfterMs, answer: working(request) };
    return made;
  }
  const owners = (service: AddonService) =>
    Object.fromEntries(service.addonsFor("i0").map((a) => [a.installedFolders, a.providerName]));

  test("each source is asked once, CurseForge only about the folder WowUp Hub left", async () => {
    const { check, service } = await contested(1_000, 1_000);
    await check();
    expect(owners(service)).toEqual({ Cursed: "Curse", Shared: "WowUpHub" });
    expect(scanOf(HUB).map((a) => a.path)).toEqual(["/addons/fingerprint", "/addons/batch/retail"]);
    expect(scanOf(CURSE).map((a) => a.path)).toEqual(["/v1/fingerprints/1", "/v1/mods", "/v1/mods"]);
    expect((scanOf(CURSE)[0]!.body as { fingerprints: number[] }).fingerprints).toHaveLength(1);
    expect(scanOf(TUKUI)).toHaveLength(1);
  });

  for (const [order, hubAfterMs, othersAfterMs] of [
    ["last", 11_000, 0],
    ["first", 4_000, 9_000],
  ] as const) {
    test(`the same addons come out when WowUp Hub answers ${order}`, async () => {
      const { check, service } = await contested(hubAfterMs, othersAfterMs);
      const { failures } = await check();
      expect(failures).toEqual([]);
      expect(owners(service)).toEqual({ Cursed: "Curse", Shared: "WowUpHub" });
    });
  }

  test("sources that take 11 s for every answer still count", async () => {
    answer = (request) => ({ afterMs: 11_000, answer: working(request) });
    const { check, record } = everySource();
    expect((await check()).failures).toEqual([]);
    for (const { key } of SOURCES) expect(record(key[0], key[1]).releasedAt).toBeDefined();
  });
});

describe("an install from a source that never answers (#543)", () => {
  const SILENT = "CurseForge didn't answer. Check your connection, or try again later";

  for (const [provider, id, message] of [
    ["Curse", "20", SILENT],
    ["WowInterface", "30", "WoWInterface didn't answer. Check your connection, or try again later"],
    ["GitHub", "a/b", "GitHub didn't answer. Check your connection, or try again later"],
  ] as const) {
    test(`${provider}: gives up in under 40 s and says so`, async () => {
      await expect(stack().install(provider, id)).rejects.toThrow(message);
      expect(clock.now).toBeLessThan(40_000);
    });
  }

  test("an answer that begins in time may take 25 s to arrive", async () => {
    answer = (request) => {
      if (request.path !== "/v1/mods/20") return working(request);
      const body = new ReadableStream<Uint8Array>({
        start: (controller) =>
          void clock.setTimeout(() => {
            controller.enqueue(new TextEncoder().encode(JSON.stringify({ data: curseMod() })));
            controller.close();
          }, 25_000),
      });
      return new Response(body);
    };
    const { operation } = await stack().install("Curse", "20");
    expect(operation.status).toBe("installed");
  });

  test("the source goes silent after its first answer, and its archives too: still in time", async () => {
    answer = (request) => (request.path === "/v1/mods/20" ? working(request) : "silent");
    const { operation } = await stack().install("Curse", "20");
    expect(operation).toMatchObject({ status: "failed", error: SILENT, errorCode: "source_timeout" });
    expect(clock.now).toBeLessThan(BRIDGE_LIMIT_MS - 20_000);
  });

  test("Update fails the same way, and the addon is not marked as gone", async () => {
    const { service, add, record } = stack({ folders: { Cursed: [] } });
    add("Curse", "20", "Cursed", OFFER);
    const { operation } = await clock.settle(service.updateAddon("i0 Curse 20"));
    expect(operation).toMatchObject({ status: "failed", error: SILENT });
    expect(record("Curse", "20")).toMatchObject({ ...OFFER, installedVersion: "1.0" });
    expect(record("Curse", "20").warningType).toBeUndefined();
    expect(clock.now).toBeLessThan(40_000);
  });

  const LIBRARIES = { 20: "Cursed", 21: "LibOne", 22: "LibTwo" };

  test("Update works when only CurseForge's file list never comes and the short list has the release (#533)", async () => {
    answer = (request) => (request.path.endsWith("/files") ? "silent" : curseWith(LIBRARIES)(request));
    const { service, add, record } = stack({ folders: { Cursed: [] } });
    add("Curse", "20", "Cursed", OFFER);
    const { operation } = await clock.settle(service.updateAddon("i0 Curse 20"));
    expect(operation).toMatchObject({ status: "updated", error: null });
    expect(record("Curse", "20").installedExternalReleaseId).toBe("2");
    expect(clock.now).toBeLessThan(40_000);
  });

  test("so does an install with its libraries, and the list is waited for once", async () => {
    answer = (request) => (request.path.endsWith("/files") ? "silent" : curseWith(LIBRARIES, [21, 22])(request));
    const { operation } = await stack().install("Curse", "20");
    expect(operation).toMatchObject({ status: "installed" });
    expect(operation.followUps?.map((o) => o.status)).toEqual(["installed", "installed"]);
    expect(clock.now).toBeLessThan(40_000);
  });

  test("a library whose release is only in the file list fails as an unanswered one", async () => {
    answer = (request) => {
      if (request.path.endsWith("/files")) return "silent";
      if (request.path === "/v1/mods/21") return Response.json({ data: { ...curseMod([]), id: 21 } });
      return curseWith(LIBRARIES, [21])(request);
    };
    const { operation } = await stack().install("Curse", "20");
    expect(operation).toMatchObject({ status: "installed", missingRequiredDependencies: ["21"] });
    expect(operation.followUps).toMatchObject([{ status: "failed", error: SILENT, errorCode: "source_timeout" }]);
  });

  for (const [what, lists] of [
    ["the file list, the libraries' archives", /\/files$/],
    ["a library's archive, the next one's file list and archive", /2[23]\/files$/],
  ] as const) {
    test(`${what} and then CurseForge itself go silent: still in time`, async () => {
      answer = (request) => {
        if (lists.test(request.path) || request.path.includes("Lib") || request.path === "/v1/mods/23") return "silent";
        return curseWith({ ...LIBRARIES, 23: "LibThree" }, [21, 22, 23])(request);
      };
      const { operation } = await stack().install("Curse", "20");
      expect(operation).toMatchObject({ status: "installed", missingRequiredDependencies: ["21", "22", "23"] });
      expect(clock.now).toBeLessThan(BRIDGE_LIMIT_MS - 10_000);
    });
  }

  test("CurseForge answers Update once and never again: a failed update, not an error", async () => {
    answer = (request) => (asked.filter((a) => a.path === request.path).length > 1 || request.host === CURSE_FILES ? "silent" : working(request));
    const { service, add, record } = stack({ folders: { Cursed: [] } });
    add("Curse", "20", "Cursed", OFFER);
    const { operation } = await clock.settle(service.updateAddon("i0 Curse 20"));
    expect(operation).toMatchObject({ status: "failed", error: SILENT, errorCode: "source_timeout" });
    expect(record("Curse", "20")).toMatchObject({ ...OFFER, installedVersion: "1.0" });
  });

  test("WoWInterface: an install asks its older address when the newer one never answers", async () => {
    answer = ({ host, path }) => {
      if (host !== WOWI) return new Response(archiveOf("Woven"));
      return path.startsWith("/v4/") ? "silent" : Response.json([WOVEN_V3]);
    };
    const { operation } = await stack().install("WowInterface", "30");
    expect(operation).toMatchObject({ status: "installed" });
    expect(clock.now).toBeLessThan(40_000);
  });

  test("Update all waits for a silent source once, however many addons it has", async () => {
    const { updates, add, first } = stack({ folders: { A: [], B: [], C: [] } });
    add("Curse", "20", "A", OFFER);
    add("Curse", "21", "B", OFFER);
    add("Curse", "22", "C", OFFER);
    const operations = await clock.settle(updates.updateAll(first));
    expect(operations.map((o) => o.error)).toEqual([SILENT, SILENT, SILENT]);
    expect(clock.now).toBeLessThan(40_000);
  });
});

describe("an addon's download (#543)", () => {
  /** The archive in `pieces` pieces, one every `everyMs`; `stopAfter`: nothing comes after that many. */
  function trickle(pieces: number, everyMs: number, stopAfter = pieces): Response {
    const bytes = archiveOf("Cursed");
    const size = Math.ceil(bytes.length / pieces);
    let sent = 0;
    return new Response(
      new ReadableStream<Uint8Array>({
        pull: (controller) =>
          new Promise((resolve) => {
            if (sent === stopAfter && stopAfter < pieces) return;
            clock.setTimeout(() => {
              controller.enqueue(bytes.slice(sent * size, ++sent * size));
              if (sent === pieces) controller.close();
              resolve();
            }, everyMs);
          }),
      }),
    );
  }

  test("one that keeps arriving installs, however long it takes", async () => {
    answer = (request) => (request.host === CURSE_FILES ? trickle(40, 15_000) : working(request));
    const { operation } = await stack().install("Curse", "20");
    expect(operation.status).toBe("installed");
    expect(clock.now).toBeGreaterThanOrEqual(40 * 15_000);
  });

  test("one that stops halfway fails after 20 s of silence and leaves the addon as it was", async () => {
    answer = (request) => (request.host === CURSE_FILES ? trickle(10, 1_000, 5) : working(request));
    const { service, add, record } = stack({ folders: { Cursed: [] } });
    add("Curse", "20", "Cursed", OFFER);
    const { operation } = await clock.settle(service.updateAddon("i0 Curse 20"));
    expect(operation).toMatchObject({ status: "failed", errorCode: "source_timeout" });
    expect(record("Curse", "20").installedVersion).toBe("1.0");
    expect(clock.now).toBeLessThan(30_000);
  });

  const FIVE = { 20: "A", 21: "B", 22: "C", 23: "D", 24: "E" };
  /** Five CurseForge addons with an update each, all of them updated in one run. */
  async function updateFive() {
    const { updates, add, first } = stack({ folders: Object.fromEntries(Object.values(FIVE).map((name) => [name, []])) });
    for (const [id, name] of Object.entries(FIVE)) add("Curse", id, name, OFFER);
    return (await clock.settle(updates.updateAll(first))).map((o) => o.status);
  }
  const archive = (...names: string[]) => (request: Asked) => names.some((name) => request.path.endsWith(`/${name}-2.0.zip`));

  for (const [how, stalled] of [
    ["stops halfway", () => trickle(10, 1_000, 5)],
    ["never begins", () => "silent" as const],
  ] as const) {
    test(`Update all: one that ${how} fails its own addon, not the ones after it`, async () => {
      answer = (request) => (archive("B", "D")(request) ? stalled() : curseWith(FIVE)(request));
      expect(await updateFive()).toEqual(["updated", "failed", "updated", "failed", "updated"]);
    });
  }

  test("Update all: two in a row that never come end the waiting for the rest", async () => {
    answer = (request) => (request.host === CURSE_FILES ? "silent" : curseWith(FIVE)(request));
    expect(await updateFive()).toEqual(Array(5).fill("failed"));
    expect(new Set(asked.filter((a) => a.host === CURSE_FILES).map((a) => a.path)).size).toBe(2);
    expect(clock.now).toBeLessThan(90_000);
  });
});

describe("work that a check sets off (#543)", () => {
  for (const [what, start] of [
    ["a returned card's catch-up check", (updates: AddonUpdates) => updates.resume("i1")],
    ["a check after a scan found an installation", (updates: AddonUpdates) => updates.checkAll()],
  ] as const) {
    test(`${what} asks a source again that was silent in that check`, async () => {
      const { updates, service, record, first } = everySource({ count: 2 });
      const second = service.installations.list()[1]!;
      // The second installation's card is out for a check.
      renameSync(second.location, `${second.location}-out`);
      answer = working;
      await clock.settle(updates.checkAll());
      renameSync(`${second.location}-out`, second.location);
      expect(record("Curse", "20", "i1").releasedAt).toBeUndefined();

      // CurseForge goes silent, then the card's return is noticed from inside the check.
      let follow: Promise<unknown> | undefined;
      answer = (request) => {
        if (follow) return working(request);
        if (request.host === GITHUB) follow = start(updates);
        return request.host === CURSE ? "silent" : working(request);
      };
      await clock.settle(updates.refresh(first));
      await clock.settle(follow!);
      expect(record("Curse", "20", "i1").releasedAt).toBeDefined();
    });
  }
});
