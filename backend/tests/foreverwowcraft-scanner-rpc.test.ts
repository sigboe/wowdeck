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
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanUpFixtures, fwcFixture, RELEASES, USER_AGENT } from "./helpers/fwc";
import { FWC_PLANS_FOLDER } from "../src/wow/fwc/plansLibrary";

const enc = (s: string) => new TextEncoder().encode(s);
const fixture = fwcFixture;
afterEach(cleanUpFixtures);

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

  test("every request to GitHub for the scanner names WoWDeck, and other GitHub addons' requests don't", async () => {
    const f = fixture();
    await f.call("foreverwowcraft.acceptConsent");
    await f.installScanner(f.forever);
    const scanner = f.site.sent.splice(0);
    // The release pages and the scanner's download.
    expect(scanner.map((r) => r.url)).toContain(f.urlOf("v1.8.11"));
    expect(scanner.some((r) => r.url.startsWith("https://api.github.com"))).toBe(true);
    for (const request of scanner) expect(request.headers["User-Agent"]).toBe(USER_AGENT);

    // The same repository as a plain GitHub addon (Install from URL): the network's own User-Agent.
    await f.call("addons.resolveUrlImport", { installationId: f.forever.id, url: "ForeverWowCraft/ForeverWowCraft-Helper" });
    expect(f.site.sent.length).toBeGreaterThan(0);
    for (const request of f.site.sent) expect(request.headers["User-Agent"]).toBeUndefined();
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

describe("Details", () => {
  /** The project's releases as GitHub lists them: only its generated compare link for a body. */
  const compareOnly = RELEASES.map((r, i) => ({
    ...r,
    body: `**Full Changelog**: https://github.com/ForeverWowCraft/ForeverWowCraft-Helper/compare/v1.8.${10 + (RELEASES.length - 1 - i)}...${r.tag_name}`,
  }));
  const changelog = (f: ReturnType<typeof fixture>) =>
    f.call("addons.getChangelog", { installationId: f.forever.id, providerId: "ForeverWowCraft", externalId: "ForeverWowCraft/ForeverWowCraft-Helper" });

  test("the scanner's Changelog lists each recent release's version and date, with no compare links", async () => {
    const f = fixture();
    f.site.releases = compareOnly;
    const { changelog: text } = await changelog(f);
    expect(text).toBe("## v1.8.12\n\n_Release · 2026-12-08_\n\n---\n\n## v1.8.11\n\n_Release · 2026-12-01_");
  });

  test("a release with real notes shows them as before, beside the others", async () => {
    const f = fixture();
    const notes = "- Scans the new auction house\n\n**Full Changelog**: https://github.com/x/y/compare/a...b";
    f.site.releases = [{ ...compareOnly[0]!, body: notes }, compareOnly[1]!];
    const { changelog: text } = await changelog(f);
    expect(text).toBe(
      `## v1.8.12\n\n_Release · 2026-12-08_\n\n${notes}\n\n---\n\n## v1.8.11\n\n_Release · 2026-12-01_\n\n_No release notes provided._`,
    );
  });

  test("the Plans library has a Description WoWDeck wrote", async () => {
    const f = fixture();
    const { description } = await f.call("addons.getDescription", { providerId: "ForeverWowCraft", externalId: FWC_PLANS_FOLDER });
    expect(description).toContain("WoWDeck");
    expect(description).toContain("ForeverWowCraftScanner");
  });
});
