/**
 * The GitHub release asset digest through the real install transaction:
 * a GitHub addon installed and updated by the addon service into real
 * temporary game folders, from recorded release pages and archives
 * (fixtures/providers/github/digest). The fake network serves those
 * fixtures, or a tampered archive in place of one. No network.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { zipSync } from "fflate";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addonService } from "./helpers/addon-service";
import { createStateStore } from "../src/wow/storage/StateStore";
import { ProviderRegistry } from "../src/wow/providers/provider-registry";
import { GitHubProvider } from "../src/wow/providers/github/GitHubProvider";
import type { GhRelease } from "../src/wow/providers/github/github-models";
import { NetworkClient } from "../src/wow/net/network";
import { DownloadService } from "../src/wow/downloads/DownloadService";
import type { WowInstallation } from "../src/wow/models";
import { WowClientType } from "../src/wow/types";

const FIXTURES = join(import.meta.dir, "fixtures/providers/github/digest");
const RELEASES: GhRelease[] = JSON.parse(readFileSync(join(FIXTURES, "releases.json"), "utf8"));
const REPO = JSON.parse(readFileSync(join(FIXTURES, "repo.json"), "utf8"));
const ARCHIVES = new Map(
  RELEASES.flatMap((r) => r.assets).map((a) => [a.browser_download_url, readFileSync(join(FIXTURES, a.name))]),
);
/** A download whose bytes are not the published asset's: a valid addon archive all the same. */
const TAMPERED = zipSync({
  "MockAddon/MockAddon.toc": new TextEncoder().encode("## Interface: 110205\n## Title: MockAddon\n## Version: 6.6\n\nMockAddon.lua\n"),
  "MockAddon/MockAddon.lua": new TextEncoder().encode("-- MockAddon 6.6\n"),
});

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "wowdeck-gh-digest-"));
  roots.push(root);
  const location = join(root, "_retail_");
  const addonsPath = join(location, "Interface", "AddOns");
  mkdirSync(addonsPath, { recursive: true });
  const installation: WowInstallation = {
    id: "retail",
    clientType: WowClientType.Retail,
    location,
    label: "_retail_",
    displayName: "Retail",
    selected: false,
    defaultAddonChannelType: 0,
    source: "detected",
  };
  const site = {
    /** The releases GitHub lists, newest first. */
    releases: RELEASES.filter((r) => r.tag_name === "v1.0"),
    /** Downloads served in place of the recorded archive, by url. */
    tampered: new Set<string>(),
  };
  const network = {
    getJson: async <T>(url: string): Promise<T> => {
      if (url === "https://api.github.com/repos/mockauthor/MockAddon") return REPO as T;
      if (url.startsWith("https://api.github.com/repos/mockauthor/MockAddon/releases")) return site.releases as T;
      throw new Error(`unexpected GET ${url}`);
    },
    downloadToFile: async (url: string, dest: string) => {
      const bytes = site.tampered.has(url) ? TAMPERED : ARCHIVES.get(url);
      if (!bytes) throw new Error(`unexpected download ${url}`);
      writeFileSync(dest, bytes);
      return bytes.length;
    },
  } as unknown as NetworkClient;
  const registry = new ProviderRegistry();
  registry.register(new GitHubProvider(network));
  const store = createStateStore(join(root, "data"));
  store.setInstallations([installation]);
  const downloadDir = join(root, "dl");
  const service = addonService(store, registry, new DownloadService(network, downloadDir), {
    addonsChanged: () => {},
    operationResult: () => {},
  });
  return {
    site,
    service,
    install: () => service.install({ intent: "install", providerId: "GitHub", externalId: "mockauthor/MockAddon", installation }),
    installedLua: () => readFileSync(join(addonsPath, "MockAddon", "MockAddon.lua"), "utf8"),
    hasAddonFolder: () => existsSync(join(addonsPath, "MockAddon")),
    downloadsLeft: () => (existsSync(downloadDir) ? readdirSync(downloadDir) : []),
    publish: (tag: string) => {
      site.releases = RELEASES.filter((r) => r.published_at! <= RELEASES.find((x) => x.tag_name === tag)!.published_at!);
    },
    urlOf: (tag: string) => RELEASES.find((r) => r.tag_name === tag)!.assets[0]!.browser_download_url,
  };
}

describe("GitHub release asset digest, through the install transaction", () => {
  test("an archive matching its published sha256 installs, and so does its update", async () => {
    const f = fixture();
    const installed = await f.install();
    expect(installed.operation.status).toBe("installed");
    expect(f.installedLua()).toBe("-- MockAddon 1.0\n");

    f.publish("v1.1");
    const updated = await f.service.updateAddon(installed.addon.id);
    expect(updated.operation.status).toBe("updated");
    expect(f.installedLua()).toBe("-- MockAddon 1.1\n");
  });

  test("a first install whose download doesn't match is refused and installs nothing", async () => {
    const f = fixture();
    f.site.tampered.add(f.urlOf("v1.0"));
    const { operation } = await f.install();
    expect(operation.status).toBe("failed");
    expect(operation.errorCode).toBe("digest_mismatch");
    expect(f.hasAddonFolder()).toBe(false);
    expect(f.downloadsLeft()).toEqual([]);
  });

  test("an update whose download doesn't match is refused and leaves the installed copy as it was", async () => {
    const f = fixture();
    const installed = await f.install();
    f.publish("v1.1");
    f.site.tampered.add(f.urlOf("v1.1"));

    const { addon, operation } = await f.service.updateAddon(installed.addon.id);
    expect(operation.status).toBe("failed");
    expect(operation.errorCode).toBe("digest_mismatch");
    expect(operation.error).toBe("The download didn't match the file GitHub published, so nothing was changed. Try again later");
    expect(f.installedLua()).toBe("-- MockAddon 1.0\n");
    expect(addon.version).toBe(installed.addon.version);
    expect(f.downloadsLeft()).toEqual([]);
  });

  test("an asset with no published digest installs unchecked, as before", async () => {
    const f = fixture();
    f.site.releases = f.site.releases.map((r) => ({ ...r, assets: r.assets.map((a) => ({ ...a, digest: null })) }));
    f.site.tampered.add(f.urlOf("v1.0"));
    const { operation } = await f.install();
    expect(operation.status).toBe("installed");
    expect(f.installedLua()).toBe("-- MockAddon 6.6\n");
  });
});
