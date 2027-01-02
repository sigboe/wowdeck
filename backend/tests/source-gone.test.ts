/**
 * What an update check and Update make of each source's own answer, over
 * the real providers and a local server: an addon the source no longer has
 * is flagged "not on" it and isn't a failed check; one the source couldn't
 * answer for keeps the warning it had. Fakes can't show this: the sources
 * used to report a gone addon as an error, and the check read any error as
 * the source having trouble.
 */

import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zipSync } from "fflate";
import { AddonUpdates } from "../src/wow/addons/AddonUpdates";
import type { AddonRecord } from "../src/wow/addons/AddonRecords";
import { needsUpdate } from "../src/wow/addons/addonStatus";
import { latestFile } from "../src/wow/addons/releaseChannel";
import { WARNING_NOT_ON_PROVIDER } from "../src/wow/addons/wire";
import { DownloadService } from "../src/wow/downloads/DownloadService";
import type { WowAddon, WowInstallation } from "../src/wow/models";
import { NetworkClient, type RequestOptions } from "../src/wow/net/network";
import type { AddonProvider } from "../src/wow/providers/addon-provider";
import { CurseForgeProvider } from "../src/wow/providers/curseforge/CurseForgeProvider";
import { ForeverWowCraftProvider, FWC_SCANNER_ID } from "../src/wow/fwc/ForeverWowCraftProvider";
import { GitHubProvider } from "../src/wow/providers/github/GitHubProvider";
import { ProviderRegistry } from "../src/wow/providers/provider-registry";
import { TukUiAddonProvider } from "../src/wow/providers/tukui/TukUiAddonProvider";
import { WowInterfaceProvider } from "../src/wow/providers/wowinterface/WowInterfaceProvider";
import { WowUpHubProvider } from "../src/wow/providers/wowup-hub/WowUpHubProvider";
import { createStateStore } from "../src/wow/storage/StateStore";
import { TradeSkillMasterAuth, TradeSkillMasterProvider } from "../src/wow/tsm/TradeSkillMasterAuth";
import { WowClientType } from "../src/wow/types";
import { addonService } from "./helpers/addon-service";

/** Path (without its query) → status and body; anything else is 404, as the sources answer for what they don't have. */
let answers: Record<string, { status?: number; body?: unknown; redirect?: string; file?: Uint8Array; unreachable?: true }>;
let server: ReturnType<typeof Bun.serve>;
const roots: string[] = [];
let quiet: ReturnType<typeof spyOn>;

beforeEach(() => {
  answers = {};
  server = Bun.serve({
    port: 0,
    fetch: (req) => {
      const answer = answers[new URL(req.url).pathname] ?? { status: 404 };
      if (answer.redirect) return new Response(null, { status: 301, headers: { Location: answer.redirect } });
      if (answer.file) return new Response(answer.file);
      return Response.json(answer.body === undefined ? {} : answer.body, { status: answer.status ?? 200 });
    },
  });
  quiet = spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  quiet.mockRestore();
  server.stop(true);
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** The real client, every host answered by the local server, without retries. */
class LocalNetwork extends NetworkClient {
  #local(url: string): string {
    const { pathname, search } = new URL(url);
    if (answers[pathname]?.unreachable) return `http://127.0.0.1:1${pathname}`;
    return `http://127.0.0.1:${server.port}${pathname}${search}`;
  }
  override getJson<T>(url: string, options: RequestOptions = {}): Promise<T> {
    return super.getJson<T>(this.#local(url), { ...options, retries: 0 });
  }
  override postJson<T>(url: string, options: RequestOptions = {}): Promise<T> {
    return super.postJson<T>(this.#local(url), { ...options, retries: 0 });
  }
}

/** An installation (Retail unless said) with one addon per id from `provider`, all at 1.0. */
function stack(provider: AddonProvider, ids: string[], clientType = WowClientType.Retail) {
  const root = mkdtempSync(join(tmpdir(), "wowdeck-source-gone-"));
  roots.push(root);
  const location = join(root, "_retail_");
  mkdirSync(join(location, "Interface", "AddOns"), { recursive: true });
  const retail: WowInstallation = {
    id: "retail",
    clientType,
    location,
    label: "_retail_",
    displayName: "Retail",
    selected: false,
    defaultAddonChannelType: 0,
    source: "detected",
  };
  const store = createStateStore(join(root, "data"));
  store.setInstallations([retail]);
  for (const id of ids) {
    store.addons.create({
      id: `record ${id}`,
      name: id,
      installationId: "retail",
      providerName: provider.name,
      externalId: id,
      installedVersion: "1.0",
    } as WowAddon as AddonRecord);
  }
  const registry = new ProviderRegistry();
  registry.register(provider);
  provider.enabled = true;
  const service = addonService(store, registry, new DownloadService(new NetworkClient(), join(root, "dl")), {
    addonsChanged: () => {},
    operationResult: () => {},
  });
  service.scanInstallation = async () => [];
  const updates = new AddonUpdates(service, registry, store, {});
  updates.companion.regenerate = async () => {};
  const warning = (id: string) => store.addons.get(`record ${id}`)!.warningType;
  const flag = (id: string) => store.addons.patch(`record ${id}`, { warningType: WARNING_NOT_ON_PROVIDER });
  const records = () => store.addons.forInstallation("retail");
  const install = (externalId: string) => service.install({ intent: "install", providerId: provider.name, externalId, installation: retail });
  return { retail, service, install, check: () => updates.refresh(retail), warning, flag, records };
}

const HUB = "https://hub.example";
const release = {
  id: 1,
  tag_name: "1.0",
  name: "1.0",
  draft: false,
  prerelease: false,
  published_at: "2026-06-01T00:00:00Z",
  assets: [{ id: 2, name: "Kept.zip", browser_download_url: "https://example.org/Kept.zip", content_type: "application/zip", size: 1 }],
};

/**
 * Each source holding `kept` and not `gone`; `down` makes the request that
 * asks for them fail. `name`: as the player reads it. `noneKnown`: its
 * answer to a request that names only `gone`, where that differs.
 */
const sources: {
  name: string;
  make: () => AddonProvider;
  kept: string;
  gone: string;
  have: () => void;
  down: () => void;
  noneKnown?: () => void;
}[] = [
  {
    name: "GitHub",
    make: () => new GitHubProvider(new LocalNetwork()),
    kept: "dev/Kept",
    gone: "dev/Gone",
    have: () => {
      answers["/repos/dev/Kept"] = { body: { id: 1, name: "Kept", full_name: "dev/Kept", owner: { login: "dev" }, html_url: "https://github.com/dev/Kept" } };
      answers["/repos/dev/Kept/releases"] = { body: [release] };
    },
    down: () => {
      answers["/repos/dev/Kept"] = answers["/repos/dev/Gone"] = { status: 500 };
    },
  },
  {
    name: "CurseForge",
    make: () => new CurseForgeProvider(new LocalNetwork(), () => "key"),
    kept: "5",
    gone: "6",
    have: () => {
      const file = {
        id: 50, modId: 5, displayName: "1.0", fileName: "Kept-1.0.zip", releaseType: 1, fileDate: "2026-06-01T00:00:00Z",
        downloadUrl: "https://example.org/Kept.zip", gameVersions: ["11.0.2"], dependencies: [], modules: [{ name: "Kept", fingerprint: 1 }],
        sortableGameVersions: [{ gameVersionTypeId: 517, gameVersion: "11.0.2", gameVersionName: "11.0.2" }],
      };
      const mod = { id: 5, name: "Kept", authors: [], latestFiles: [file], links: {}, screenshots: [] };
      answers["/v1/mods"] = { body: { data: [mod] } };
      answers["/v1/mods/5"] = { body: { data: mod } };
      answers["/v1/mods/5/files"] = { body: { data: [file] } };
    },
    down: () => {
      answers["/v1/mods"] = answers["/v1/mods/6"] = { status: 500 };
    },
    // Seen on kaptan, 2026-12-28: 404 for the whole batch, not an empty list.
    noneKnown: () => {
      answers["/v1/mods"] = { status: 404 };
    },
  },
  {
    name: "WoWInterface",
    make: () => new WowInterfaceProvider(new LocalNetwork()),
    kept: "5",
    gone: "6",
    have: () => {
      const details = { id: 5, title: "Kept", version: "1.0", author: "Dev", checksum: "c", downloadUri: "https://example.org/Kept.zip", lastUpdate: 1780272000000 };
      answers["/v4/game/WOW/filedetails/5,6.json"] = { body: [details] };
      answers["/v4/game/WOW/filedetails/5.json"] = { body: [details] };
    },
    down: () => {
      for (const v of ["v3", "v4"]) for (const ids of ["5,6", "6"]) answers[`/${v}/game/WOW/filedetails/${ids}.json`] = { status: 500 };
    },
  },
  {
    name: "TukUI",
    make: () => new TukUiAddonProvider(new LocalNetwork()),
    kept: "5",
    gone: "6",
    have: () => {
      answers["/v1/addons"] = {
        body: [{ id: 5, name: "Kept", author: "Dev", version: "1.0", url: "https://example.org/Kept.zip", web_url: "", screenshot_url: "", small_desc: "", last_update: "2026-06-01", directories: ["Kept"], patch: ["11.0.2"] }],
      };
    },
    down: () => {
      answers["/v1/addons"] = { status: 500 };
    },
  },
  {
    name: "WowUp Hub",
    make: () => new WowUpHubProvider(HUB, HUB, new LocalNetwork()),
    kept: "5",
    gone: "6",
    have: () => {
      const addon = {
        id: 5, repository_name: "Kept", owner_name: "Dev", total_download_count: 1,
        releases: [{ id: 50, tag_name: "1.0", download_url: "https://example.org/Kept.zip", published_at: "2026-06-01T00:00:00Z", prerelease: false, game_versions: [{ game_type: "retail", interface: "110002", version: "1.0" }] }],
      };
      answers["/addons/batch/retail"] = { body: { addons: [addon] } };
      answers["/addons/5"] = { body: { addon } };
    },
    down: () => {
      answers["/addons/batch/retail"] = answers["/addons/6"] = { status: 500 };
    },
  },
];

describe.each(sources.map((s) => [s.name, s] as const))("%s", (_name, source) => {
  test("a check flags the addon the source no longer has, and only that one", async () => {
    source.have();
    const { check, warning } = stack(source.make(), [source.kept, source.gone]);
    const answer = await check();
    expect(warning(source.gone)).toBe(WARNING_NOT_ON_PROVIDER);
    expect(warning(source.kept)).toBeUndefined();
    // The source answered: nothing for the "Couldn't check" toast.
    expect(answer.failures).toEqual([]);
    expect(answer.failed).toBe(0);
  });

  test("a check flags an installation's only addon from the source when it is gone", async () => {
    source.have();
    source.noneKnown?.();
    const { check, warning } = stack(source.make(), [source.gone]);
    const answer = await check();
    expect(warning(source.gone)).toBe(WARNING_NOT_ON_PROVIDER);
    expect(answer.failures).toEqual([]);
  });

  test("a check the source can't answer leaves every warning as it was, and is a failure", async () => {
    source.down();
    const { check, warning, flag } = stack(source.make(), [source.kept, source.gone]);
    flag(source.kept);
    const answer = await check();
    expect(warning(source.gone)).toBeUndefined();
    expect(warning(source.kept)).toBe(WARNING_NOT_ON_PROVIDER);
    expect(answer.failures).toMatchObject([{ addons: 2, reason: "server" }]);
  });

  test("a check clears the warning of an addon that is back", async () => {
    source.have();
    const { check, warning, flag } = stack(source.make(), [source.kept, source.gone]);
    flag(source.kept);
    await check();
    expect(warning(source.kept)).toBeUndefined();
  });

  test("Update reads the source the way the check does", async () => {
    source.have();
    const { service, warning, flag } = stack(source.make(), [source.kept, source.gone]);
    const gone = await service.updateAddon(`record ${source.gone}`);
    expect(gone.operation.status).toBe("failed");
    expect(gone.operation.error).toBe(`addon no longer available on ${source.name}`);
    expect(warning(source.gone)).toBe(WARNING_NOT_ON_PROVIDER);

    flag(source.kept);
    const back = await service.updateAddon(`record ${source.kept}`);
    expect(back.operation.status).toBe("current");
    expect(warning(source.kept)).toBeUndefined();
  });

  test("an Update the source can't answer flags nothing", async () => {
    source.down();
    const { service, warning } = stack(source.make(), [source.gone]);
    const { operation } = await service.updateAddon(`record ${source.gone}`);
    expect(operation.status).toBe("failed");
    expect(warning(source.gone)).toBeUndefined();
  });
});

describe("CurseForge's file list can't be read (#533)", () => {
  const provider = () => new CurseForgeProvider(new LocalNetwork(), () => "key");
  const fileList = "/v1/mods/5/files";
  /** The addon is there; the project's own short list has no file for Retail. */
  const noneInShortList = () => {
    sources.find((s) => s.name === "CurseForge")!.have();
    const { data: mod } = answers["/v1/mods/5"]!.body as { data: object };
    answers["/v1/mods/5"] = { body: { data: { ...mod, latestFiles: [] } } };
  };

  const failures = [
    ["401", { status: 401 }, /HTTP 401/],
    ["429", { status: 429 }, /HTTP 429/],
    ["503", { status: 503 }, /HTTP 503/],
    ["no network", { unreachable: true }, /^request to .* failed: /],
    ["an answer without a list", { body: {} }, /^CurseForge sent an answer WoWDeck can't read\. Try again later$/],
  ] as const;

  test.each(failures)("%s: Update fails with that reason and leaves the mark as it was", async (_name, answer, reason) => {
    noneInShortList();
    answers[fileList] = answer;
    const { service, warning, flag } = stack(provider(), ["5"]);
    const { operation } = await service.updateAddon("record 5");
    expect(operation.status).toBe("failed");
    expect(operation.error).toMatch(reason);
    expect(warning("5")).toBeUndefined();

    flag("5");
    await service.updateAddon("record 5");
    expect(warning("5")).toBe(WARNING_NOT_ON_PROVIDER);
  });

  test.each(failures)("%s: Install fails with that reason", async (_name, answer, reason) => {
    noneInShortList();
    answers[fileList] = answer;
    const { install, records } = stack(provider(), []);
    await expect(install("5")).rejects.toThrow(reason);
    expect(records()).toEqual([]);
  });

  test.each(failures)("%s: Update uses a matching file of the short list", async (_name, answer) => {
    sources.find((s) => s.name === "CurseForge")!.have();
    answers[fileList] = answer;
    const { service, warning } = stack(provider(), ["5"]);
    const { operation } = await service.updateAddon("record 5");
    expect(operation).toMatchObject({ status: "current", error: null });
    expect(warning("5")).toBeUndefined();
  });

  test("a file list with nothing for the game version is an answer: Update still marks the addon", async () => {
    noneInShortList();
    answers[fileList] = { body: { data: [] } };
    const { service, warning } = stack(provider(), ["5"]);
    await service.updateAddon("record 5");
    expect(warning("5")).toBe(WARNING_NOT_ON_PROVIDER);
  });
});

test("CurseForge's answer without a project doesn't say the addon is gone", async () => {
  answers["/v1/mods/5"] = { body: {} };
  const { service, warning } = stack(new CurseForgeProvider(new LocalNetwork(), () => "key"), ["5"]);
  const { operation } = await service.updateAddon("record 5");
  expect(operation.status).toBe("failed");
  expect(warning("5")).toBeUndefined();
});

describe("CurseForge is still processing an addon's new release (#557)", () => {
  /** A Retail release of Kept; without folders it is one CurseForge is still processing (`modules: null`). */
  const file = (id: number, version: string, folders: string[] | null) => ({
    id, modId: 5, displayName: version, releaseType: 1, fileDate: `2026-06-${id - 40}T00:00:00Z`,
    downloadUrl: `http://127.0.0.1:${server.port}/${version}.zip`, gameVersions: ["11.0.2"],
    modules: folders?.map((name) => ({ name, foldername: name })) ?? null,
    sortableGameVersions: [{ gameVersionTypeId: 517, gameVersion: "11.0.2", name: "Retail" }],
  });
  /** `short`: the project's own short list; `list`: its whole file list, null when it can't be read. */
  const have = (short: object[], list: object[] | null) => {
    const mod = { id: 5, name: "Kept", authors: [], latestFiles: short };
    answers["/v1/mods/search"] = answers["/v1/mods"] = { body: { data: [mod] } };
    answers["/v1/mods/5"] = { body: { data: mod } };
    answers["/v1/mods/5/files"] = list ? { body: { data: list } } : { status: 503 };
    for (const version of ["1.0", "2.0", "3.0"]) {
      const toc = new TextEncoder().encode(`## Interface: 110002\n## Title: Kept\n## Version: ${version}\n`);
      answers[`/${version}.zip`] = { file: zipSync({ "Kept/Kept.toc": toc, "Kept_Options/Kept_Options.toc": toc }) };
    }
  };
  const folders = ["Kept", "Kept_Options"];
  const [old, finished, processing] = [() => file(51, "1.0", folders), () => file(52, "2.0", folders), () => file(53, "3.0", null)];

  const cases = [
    ["an older one is finished", () => have([processing(), finished()], [processing(), finished(), old()]), "2.0", folders],
    // CurseForge's short list holds few files: 2.0 may have left it for 3.0.
    ["the newest finished one is only in the file list", () => have([processing(), old()], [processing(), finished(), old()]), "2.0", folders],
    ["it is the only one", () => have([processing()], [processing()]), "3.0", []],
    // Offering 1.0 would take an addon at 2.0 back.
    ["the file list can't be read", () => have([processing(), old()], null), "3.0", []],
  ] as const;

  describe.each(cases)("%s", (_name, set, offered, listed) => {
    const setup = (ids: string[]) => {
      set();
      const provider = new CurseForgeProvider(new LocalNetwork(), () => "key");
      return { provider, ...stack(provider, ids) };
    };
    afterEach(() => {
      expect(quiet.mock.calls.flat().join("\n")).not.toContain("failed to map");
    });

    test("search lists the addon with that release", async () => {
      const { provider, retail } = setup([]);
      const [result, ...others] = await provider.searchByQuery("Kept", retail);
      expect(others).toEqual([]);
      expect(latestFile(result!.files, 0)).toMatchObject({ version: offered, folders: listed });
    });

    test("Install and Reinstall install that release, and the record has its folders", async () => {
      const { install, service, records } = setup([]);
      expect((await install("5")).operation).toMatchObject({ status: "installed", error: null });
      expect(records()).toMatchObject([{ installedVersion: offered }]);
      expect([...records()[0]!.installedFolderList!].sort()).toEqual(folders);

      expect((await service.reinstall(records()[0]!.id)).operation).toMatchObject({ status: "installed", error: null });
      expect(records()).toMatchObject([{ installedVersion: offered }]);
      expect([...records()[0]!.installedFolderList!].sort()).toEqual(folders);
    });

    test("a check and Update offer that release, and don't mark the addon as gone", async () => {
      const { check, service, warning, flag, records } = setup(["5"]);
      flag("5");
      expect((await check()).failures).toEqual([]);
      expect(warning("5")).toBeUndefined();
      expect(records()[0]).toMatchObject({ latestVersion: offered });

      expect((await service.updateAddon("record 5")).operation).toMatchObject({ status: "updated", error: null });
      expect(records()).toMatchObject([{ installedVersion: offered }]);
      expect([...records()[0]!.installedFolderList!].sort()).toEqual(folders);
      await check();
      expect(needsUpdate(records()[0]!)).toBe(false);
    });
  });
});

describe("an addon its source has, with no release for the WoW version (#558)", () => {
  const github = () => new GitHubProvider(new LocalNetwork());
  const { Forever, Retail } = WowClientType;
  /** `marked`: whether Update marks the addon, as the update check does. */
  const cases: [name: string, make: () => AddonProvider, id: string, client: WowClientType, version: string, marked: boolean, have: () => void][] = [
    ["CurseForge", () => new CurseForgeProvider(new LocalNetwork(), () => "key"), "5", Forever, "Forever", true, () =>
      sources.find((s) => s.name === "CurseForge")!.have()],
    ["WowUp Hub", () => new WowUpHubProvider(HUB, HUB, new LocalNetwork()), "5", Forever, "Forever", true, () => {
      sources.find((s) => s.name === "WowUp Hub")!.have();
      answers["/addons/batch/forever"] = { body: { addons: [] } };
    }],
    ["GitHub", github, "dev/Kept", Forever, "Forever", false, () => {
      sources.find((s) => s.name === "GitHub")!.have();
      answers["/repos/dev/Kept/releases"] = { body: [{ ...release, assets: [{ ...release.assets[0]!, name: "Kept-classic.zip" }] }] };
    }],
    ["GitHub, without any release", github, "dev/Kept", Forever, "Forever", true, () => {
      sources.find((s) => s.name === "GitHub")!.have();
      answers["/repos/dev/Kept/releases"] = { body: [] };
    }],
    ["ForeverWowCraft", () => new ForeverWowCraftProvider(new LocalNetwork(), () => undefined, () => true, "test"), FWC_SCANNER_ID, Retail, "Retail", true, () => {}],
  ];

  describe.each(cases)("%s", (_name, make, id, client, version, marked, have) => {
    const text = `This addon has no version for ${version}`;

    test("Install and Reinstall say so, and name the version", async () => {
      have();
      const { install, service, records } = stack(make(), [id], client);
      await expect(install(id)).rejects.toThrow(text);
      await expect(service.reinstall(`record ${id}`)).rejects.toThrow(text);
      expect(records()).toMatchObject([{ installedVersion: "1.0" }]);
    });

    test("Update says so, and marks the addon only if the check does", async () => {
      have();
      const { check, service, warning } = stack(make(), [id], client);
      const { operation } = await service.updateAddon(`record ${id}`);
      expect(operation).toMatchObject({ status: "failed", error: text, errorCode: "no_version_for_client" });
      const mark = marked ? WARNING_NOT_ON_PROVIDER : undefined;
      expect(warning(id)).toBe(mark);
      await check();
      expect(warning(id)).toBe(mark);
    });
  });

  test.each(sources.map((s) => [s.name, s] as const))("%s: an addon that is gone keeps its own text", async (_name, source) => {
    source.have();
    const { install } = stack(source.make(), []);
    await expect(install(source.gone)).rejects.toThrow("This addon is no longer available from its source");
  });
});

describe("a renamed GitHub repository (#518)", () => {
  /** GitHub's answer for dev/Old, now dev/New: a redirect to the repository by its number, which names it dev/New. */
  const renamed = () => {
    const zip = zipSync({ "Kept/Kept.toc": new TextEncoder().encode("## Interface: 110002\n## Title: Kept\n## Version: 2.0\n") });
    const url = `http://127.0.0.1:${server.port}/Kept.zip`;
    answers["/Kept.zip"] = { file: zip };
    answers["/repos/dev/Old"] = { redirect: "/repositories/1" };
    answers["/repositories/1"] = { body: { id: 1, name: "New", full_name: "dev/New", owner: { login: "dev" }, html_url: "https://github.com/dev/New" } };
    answers["/repos/dev/New/releases"] = {
      body: [{ ...release, id: 3, tag_name: "2.0", assets: [{ ...release.assets[0]!, id: 4, browser_download_url: url }] }],
    };
  };

  test("a check offers its newer release and sets no warning; a repository that is gone is still flagged", async () => {
    renamed();
    const { check, warning, records } = stack(new GitHubProvider(new LocalNetwork()), ["dev/Old", "dev/Gone"]);
    const answer = await check();
    expect(answer.failures).toEqual([]);
    expect(warning("dev/Old")).toBeUndefined();
    expect(warning("dev/Gone")).toBe(WARNING_NOT_ON_PROVIDER);
    const old = records().find((r) => r.id === "record dev/Old")!;
    expect(old).toMatchObject({ externalId: "dev/Old", installedVersion: "1.0", latestVersion: "2.0" });
    expect(needsUpdate(old)).toBe(true);
  });

  test("Update installs it into the same record, which then holds the new name", async () => {
    renamed();
    const { service, check, records } = stack(new GitHubProvider(new LocalNetwork()), ["dev/Old"]);
    await check();
    const { operation } = await service.updateAddon("record dev/Old");
    expect(operation).toMatchObject({ status: "updated", error: null });
    expect(records()).toHaveLength(1);
    expect(records()[0]).toMatchObject({ id: "record dev/Old", externalId: "dev/New", installedVersion: "2.0" });

    // The next check asks for the new name, and has nothing left to offer.
    answers["/repos/dev/New"] = answers["/repositories/1"]!;
    await check();
    expect(needsUpdate(records()[0]!)).toBe(false);
  });
});

describe("WoWInterface's v4 API leaves out an addon it still has", () => {
  // As it does for Deadly Boss Mods (8814), 2026-12-31: absent from a v4 batch, there in v3.
  const leftOut = (v3: { status?: number; body?: unknown }) => {
    const kept = { id: 5, title: "Kept", version: "1.0", author: "Dev", checksum: "c", downloadUri: "https://example.org/Kept.zip", lastUpdate: 1780272000000 };
    answers["/v4/game/WOW/filedetails/5,8814,6.json"] = { body: [kept] };
    answers["/v3/game/WOW/filedetails/8814,6.json"] = v3;
  };
  const dbm = {
    UID: "8814", UICATID: "45", UIName: "Deadly Boss Mods", UIVersion: "2.0", UIAuthorName: "Dev", UIMD5: "d", UIDate: 1780272000000,
    UIDownload: "https://example.org/DBM.zip", UIFileName: "DBM.zip", UIDescription: "", UIChangeLog: "", UIHitCount: "1", UIHitCountMonthly: "1", UIFavoriteTotal: "1",
  };

  test("a check asks v3 for it: only what v3 leaves out too is flagged, and its new release is offered", async () => {
    leftOut({ body: [dbm] });
    const { check, warning, flag, records } = stack(new WowInterfaceProvider(new LocalNetwork()), ["5", "8814", "6"]);
    flag("8814");
    expect((await check()).failures).toEqual([]);
    expect(warning("8814")).toBeUndefined();
    expect(warning("6")).toBe(WARNING_NOT_ON_PROVIDER);
    expect(needsUpdate(records().find((r) => r.externalId === "8814")!)).toBe(true);
  });

  test("with v3 out of reach, nothing v4 left out is flagged, and what v4 has is still checked", async () => {
    leftOut({ status: 500 });
    const { check, warning, flag } = stack(new WowInterfaceProvider(new LocalNetwork()), ["5", "8814", "6"]);
    flag("5");
    await check();
    expect(warning("5")).toBeUndefined();
    expect(warning("8814")).toBeUndefined();
    expect(warning("6")).toBeUndefined();
  });

  test.each([{}, null])("a v3 answer that is no list (%p) says nothing about them either", async (body) => {
    leftOut({ body });
    const { check, warning, flag } = stack(new WowInterfaceProvider(new LocalNetwork()), ["5", "8814", "6"]);
    flag("5");
    await check();
    expect(warning("5")).toBeUndefined();
    expect(warning("8814")).toBeUndefined();
    expect(warning("6")).toBeUndefined();
  });

  test("when neither answers with a list, nothing is flagged and the check failed", async () => {
    for (const v of ["v3", "v4"]) answers[`/${v}/game/WOW/filedetails/5.json`] = { body: {} };
    const { check, warning } = stack(new WowInterfaceProvider(new LocalNetwork()), ["5"]);
    expect((await check()).failures).toMatchObject([{ addons: 1 }]);
    expect(warning("5")).toBeUndefined();
  });
});

test.each(["/repos/dev/Kept", "/repos/dev/Kept/releases"])("GitHub answering null for %s doesn't say the addon is gone", async (path) => {
  sources.find((s) => s.name === "GitHub")!.have();
  answers[path] = { body: null };
  const { check, warning } = stack(new GitHubProvider(new LocalNetwork()), ["dev/Kept"]);
  await check();
  expect(warning("dev/Kept")).toBeUndefined();
});

describe("TradeSkillMaster", () => {
  test("a list that hasn't arrived flags nothing, in a check or an Update, and is a failure", async () => {
    // Signed in, with no socket to bring the list.
    const auth = new TradeSkillMasterAuth("/unused", new ProviderRegistry());
    Object.defineProperty(auth, "signedIn", { value: true });
    const { service, check, warning } = stack(new TradeSkillMasterProvider(auth), ["TradeSkillMaster", "TradeSkillMaster_AppHelper"]);
    const answer = await check();
    expect(warning("TradeSkillMaster")).toBeUndefined();
    expect(answer.failures).toEqual([{ installationId: "retail", providerId: "TradeSkillMaster", addons: 2, reason: "offline" }]);

    const { operation } = await service.updateAddon("record TradeSkillMaster");
    expect(operation.status).toBe("failed");
    expect(warning("TradeSkillMaster")).toBeUndefined();
  });
});
