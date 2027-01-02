/**
 * WowInterface provider tests (deterministic, network-free).
 * Fixture shapes follow the real mmoui.com API.
 */

import { describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { WowInterfaceProvider, parseWowInterfaceQuery } from "../src/wow/providers/wowinterface/WowInterfaceProvider";
import type { WowiFileDetailsV3, WowiFileDetailsV4 } from "../src/wow/providers/wowinterface/wowinterface-models";
import { NetworkClient, NetworkError } from "../src/wow/net/network";
import { WowClientType } from "../src/wow/types";
import { scannedAddonRecord } from "../src/wow/addons/recordOwnership";
import type { AddonFolder, WowInstallation } from "../src/wow/models";
import { toWireSearchResult } from "../src/wow/addons/wire";
import { loadCassette, ReplayNetwork } from "./providers/cassette";

const ROOT = "/tmp/opencode/wowdeck-tests/wowinterface";

const retail: WowInstallation = {
  id: "retail",
  clientType: WowClientType.Retail,
  location: "/x/_retail_",
  label: "_retail_",
  displayName: "Retail",
  selected: false,
  defaultAddonChannelType: 0,
  source: "detected",
};

function v4(over: Partial<WowiFileDetailsV4> & Pick<WowiFileDetailsV4, "id">): WowiFileDetailsV4 {
  return {
    categoryId: 18,
    version: "1.0",
    lastUpdate: 1700000000000,
    checksum: `checksum-${over.id}`,
    fileName: `addon-${over.id}.zip`,
    downloadUri: `https://cdn.wowinterface.com/downloads/getfile.php?id=${over.id}`,
    title: `Addon${over.id}`,
    author: "SomeAuthor",
    description: "A mock addon",
    changeLog: "- fixed stuff",
    downloads: 1000,
    downloadsMonthly: 10,
    favorites: 5,
    images: [],
    ...over,
  };
}

function fakeNet(byUrl: Record<string, unknown>, failUrls: Set<string> = new Set()): NetworkClient {
  return {
    getJson: async <T>(url: string): Promise<T> => {
      if (failUrls.has(url)) {
        throw new NetworkError(`GET ${url} failed: HTTP 404`, 404, url);
      }
      const key = Object.keys(byUrl).find((k) => url.includes(k));
      if (key) {
        return byUrl[key] as T;
      }
      throw new NetworkError(`GET ${url} failed: HTTP 404`, 404, url);
    },
  } as unknown as NetworkClient;
}

describe("parseWowInterfaceQuery", () => {
  test("accepts an addon page URL (/info<id>)", () => {
    expect(parseWowInterfaceQuery("https://www.wowinterface.com/downloads/info24449-JWRepBar.html")).toEqual({
      id: "24449",
    });
  });

  test("accepts a download URL (/download<id>), checked before /info per upstream order", () => {
    expect(parseWowInterfaceQuery("https://www.wowinterface.com/downloads/download24449-JWRepBar")).toEqual({
      id: "24449",
    });
  });

  test("accepts the bare host without www", () => {
    expect(parseWowInterfaceQuery("https://wowinterface.com/downloads/info24449.html")).toEqual({ id: "24449" });
  });

  test("rejects a host that merely resembles wowinterface.com, unlike upstream's loose endsWith check", () => {
    expect(parseWowInterfaceQuery("https://notwowinterface.com/downloads/info24449.html")).toBeNull();
    expect(parseWowInterfaceQuery("https://evil-wowinterface.com/downloads/info24449.html")).toBeNull();
  });

  test("rejects a wowinterface.com URL with no recognizable id path", () => {
    expect(parseWowInterfaceQuery("https://www.wowinterface.com/forums/")).toBeNull();
  });

  test("rejects plain text that isn't a URL", () => {
    expect(parseWowInterfaceQuery("questie")).toBeNull();
  });

  test("rejects a github URL (provider boundaries are deterministic, not overlapping)", () => {
    expect(parseWowInterfaceQuery("https://github.com/owner/repo")).toBeNull();
  });

  // Tolerate a missing https://.
  test("accepts www.wowinterface.com/downloads/info<id> with no scheme at all", () => {
    expect(parseWowInterfaceQuery("www.wowinterface.com/downloads/info24449.html")).toEqual({ id: "24449" });
  });

  test("still rejects a schemeless non-wowinterface host", () => {
    expect(parseWowInterfaceQuery("notwowinterface.com/downloads/info24449.html")).toBeNull();
  });
});

describe("WowInterfaceProvider.getById / API fallback", () => {
  test("v4 success maps to AddonSearchResult with checksum as the file's externalId", async () => {
    const net = fakeNet({ "v4/game/WOW/filedetails/24449.json": [v4({ id: 24449, checksum: "abc123" })] });
    const provider = new WowInterfaceProvider(net);
    const result = await provider.getById("24449", retail);
    expect(result!.name).toBe("Addon24449");
    expect(result!.externalId).toBe("24449");
    expect(result!.files![0]!.externalId).toBe("abc123");
    expect(result!.files![0]!.downloadUrl).toContain("getfile.php?id=24449");
  });

  test("falls back to v3 when v4 fails, mapping UI*-prefixed fields correctly", async () => {
    const v3Response: WowiFileDetailsV3[] = [
      {
        UID: "24449",
        UICATID: "18",
        UIVersion: "0.9",
        UIDate: 1503189573000,
        UIMD5: "b3e02f6c873d099926604f7e40087f2f",
        UIFileName: "JWRepBar.zip",
        UIDownload: "https://cdn.wowinterface.com/downloads/getfile.php?id=24449",
        UIName: "JWRepBar",
        UIAuthorName: "JDoubleU00",
        UIDescription: "desc",
        UIChangeLog: "None",
        UIHitCount: "578",
        UIHitCountMonthly: "7",
        UIFavoriteTotal: "1",
      },
    ];
    const net = fakeNet(
      { "v3/game/WOW/filedetails/24449.json": v3Response },
      new Set(["https://api.mmoui.com/v4/game/WOW/filedetails/24449.json"]),
    );
    const provider = new WowInterfaceProvider(net);
    const result = await provider.getById("24449", retail);
    expect(result!.name).toBe("JWRepBar");
    expect(result!.author).toBe("JDoubleU00");
    expect(result!.files![0]!.externalId).toBe("b3e02f6c873d099926604f7e40087f2f");
    expect(result!.downloadCount).toBe(578);
  });

  test("returns undefined for a nonexistent id (404 from both v4 and v3)", async () => {
    const net = fakeNet({}, new Set());
    const provider = new WowInterfaceProvider(net);
    expect(await provider.getById("999999999", retail)).toBeUndefined();
  });

  test("returns undefined for a non-numeric id without making any request", async () => {
    let called = false;
    const net = {
      getJson: async () => {
        called = true;
        throw new Error("should not be called");
      },
    } as unknown as NetworkClient;
    const provider = new WowInterfaceProvider(net);
    expect(await provider.getById("not-a-number", retail)).toBeUndefined();
    expect(called).toBe(false);
  });
});

describe("WowInterfaceProvider.getAll — batch + missing ids", () => {
  // A mixed valid/invalid batch request returns HTTP 200 with only the
  // valid entries present — never a partial-failure exception.
  test("missing ids in a batch response are reported as gone, valid ones still returned", async () => {
    const net = fakeNet({ "v4/game/WOW/filedetails/1,2.json": [v4({ id: 1 })] }); // id 2 silently absent, and 404 from v3
    const provider = new WowInterfaceProvider(net);
    const { searchResults, gone } = await provider.getAll(retail, ["1", "2"]);
    expect(searchResults.map((r) => r.externalId)).toEqual(["1"]);
    expect(gone).toEqual(["2"]);
  });

  test("invalid (non-numeric) ids are filtered out before the request is made", async () => {
    const net = fakeNet({ "filedetails/5.json": [v4({ id: 5 })] });
    const provider = new WowInterfaceProvider(net);
    const { searchResults } = await provider.getAll(retail, ["5", "not-a-number"]);
    expect(searchResults.map((r) => r.externalId)).toEqual(["5"]);
  });

  test("an empty id list makes no request and returns empty", async () => {
    let called = false;
    const net = { getJson: async () => { called = true; return []; } } as unknown as NetworkClient;
    const provider = new WowInterfaceProvider(net);
    const { searchResults, gone } = await provider.getAll(retail, []);
    expect(searchResults).toEqual([]);
    expect(gone).toEqual([]);
    expect(called).toBe(false);
  });
});

describe("WowInterfaceProvider.scan — X-WoWI-ID matching", () => {
  test("scan matches a folder by TOC wowInterfaceId and leaves the release on disk unknown", async () => {
    const net = fakeNet({ "filedetails/24449.json": [v4({ id: 24449, checksum: "abc123", version: "1.0" })] });
    const provider = new WowInterfaceProvider(net);

    const dir = join(ROOT, "JWRepBar");
    mkdirSync(join(dir, "JWRepBar"), { recursive: true });
    const folder: AddonFolder = {
      name: "JWRepBar",
      path: join(dir, "JWRepBar"),
      status: "",
      tocs: [
        {
          fileName: "JWRepBar.toc",
          filePath: join(dir, "JWRepBar", "JWRepBar.toc"),
          interface: ["110000"],
          title: "JWRepBar",
          version: "1.0",
          wowInterfaceId: "24449",
          loadOnDemand: undefined,
          dependencyList: [], optionalDependencyList: [],
        },
      ],
    };

    const match = (await provider.scan(retail, [folder])).get("JWRepBar");
    expect(match?.addon.providerName).toBe("WowInterface");
    expect(match?.addon.externalId).toBe("24449");
    // Only the newest file's checksum is served; nothing says it is the one on disk.
    expect(match?.installedFile).toBeUndefined();
    expect(match?.latestFile.externalId).toBe("abc123");
    const record = scannedAddonRecord(match!, retail, [folder], folder.tocs[0]);
    expect(record).toMatchObject({ isIgnored: false, isLoadOnDemand: false, channelType: 0 }); // RF-08: shared record defaults
    // Compatibility comes entirely from the local TOC's own Interface tag
    // — WowInterface's API carries no per-flavor data at all.
    expect(record.gameVersion).toBe("110000");
    expect(record.installedExternalReleaseId).toBeUndefined();
    // The TOC's version is WowInterface's: no update.
    const { needsUpdate } = await import("../src/wow/addons/addonStatus");
    expect(needsUpdate(record)).toBe(false);
  });

  test("load-on-demand folders are excluded from scan matching, matching upstream", async () => {
    const net = fakeNet({ "filedetails/1.json": [v4({ id: 1 })] });
    const provider = new WowInterfaceProvider(net);
    const folder: AddonFolder = {
      name: "LoadOnDemandAddon",
      path: "/x/LoadOnDemandAddon",
      status: "",
      tocs: [
        {
          fileName: "LoadOnDemandAddon.toc",
          filePath: "/x/LoadOnDemandAddon.toc",
          interface: ["110000"],
          wowInterfaceId: "1",
          loadOnDemand: "1",
          dependencyList: [], optionalDependencyList: [],
        },
      ],
    };
    expect((await provider.scan(retail, [folder])).size).toBe(0);
  });

  test("folders with no X-WoWI-ID TOC tag are left unmatched, no request made", async () => {
    let called = false;
    const net = { getJson: async () => { called = true; return []; } } as unknown as NetworkClient;
    const provider = new WowInterfaceProvider(net);
    const folder: AddonFolder = {
      name: "NoIdAddon",
      path: "/x/NoIdAddon",
      status: "",
      tocs: [
        {
          fileName: "NoIdAddon.toc",
          filePath: "/x/NoIdAddon.toc",
          interface: ["110000"],
          dependencyList: [], optionalDependencyList: [],
        },
      ],
    };
    expect((await provider.scan(retail, [folder])).size).toBe(0);
    expect(called).toBe(false);
  });
});

describe("WowInterfaceProvider capability flags", () => {
  test("has no catalog search, participates in scan, is toggleable", () => {
    const provider = new WowInterfaceProvider(fakeNet({}));
    expect(provider.catalogSearch).toBe(false);
    expect(provider.allowEdit).toBe(true);
  });

  test("resolveUrl answers nothing for plain text", async () => {
    const provider = new WowInterfaceProvider(fakeNet({}));
    expect(await provider.resolveUrl("some addon name", retail)).toBeUndefined();
  });

  test("isValidAddonId accepts only numeric strings", () => {
    const provider = new WowInterfaceProvider(fakeNet({}));
    expect(provider.isValidAddonId("24449")).toBe(true);
    expect(provider.isValidAddonId("owner/repo")).toBe(false);
    expect(provider.isValidAddonId("abc")).toBe(false);
  });
});

describe("WowInterfaceProvider.getDescription/getChangelog", () => {
  test("getDescription and getChangelog return the API's description/changeLog fields", async () => {
    const net = fakeNet({
      "filedetails/1.json": [v4({ id: 1, description: "full description", changeLog: "- did a thing" })],
    });
    const provider = new WowInterfaceProvider(net);
    expect(await provider.getDescription("1")).toBe("full description");
    expect(await provider.getChangelog("1", retail)).toBe("- did a thing");
  });
});

// The cassette holds WoWInterface's own answers for Molinari (13188) and
// Floating Combat Text Fix (26603), recorded 2027-01-02.
describe("WowInterfaceProvider — texts without BBCode", () => {
  async function recorded() {
    return new WowInterfaceProvider(new ReplayNetwork(await loadCassette("wowinterface-bbcode")));
  }
  /** What the source is read as when an author's text is `text`. */
  const read = async (text: string) =>
    (await new WowInterfaceProvider(
      fakeNet({ "filedetails/1.json": [v4({ id: 1, description: text, changeLog: text })] }),
    ).getDescription("1"))!;
  /** The line Get Addons and Change source show for it. */
  const summary = async (text: string) => {
    const net = fakeNet({ "filedetails/1.json": [v4({ id: 1, description: text })] });
    return toWireSearchResult((await new WowInterfaceProvider(net).getById("1", retail))!).summary;
  };

  test("a recorded description keeps its words, link texts and lists, without its tags and image", async () => {
    expect((await (await recorded()).getDescription("13188"))!.replace(/\r\n/g, "\n")).toBe(
      `Description

Molinari allows the player to easily "salvage" items directly from the inventory by holding down the Alt key and clicking on the item in their bags, instead of dealing with the tradeskill UI, spellbook, macros or actions.

The following "salvaging" is supported:
- Milling
- Prospecting
- Disenchanting
- Lockpicking
  - Skeleton Pinkie (Mechagnome racial)
  - Kevin's Keyring (Necrolord soulbind ability)
  - Blacksmithing picks
  - Jewelcrafting picks
  - Inscription picks
  - Engineering picks
- Scrapping
- Crushing
- Comprehension
- Feed Pet (Forever only)

In addition, Molinari also works for picking locks in the trade window.

Translations

If you want to help translate Molinari, please follow this link:
https://legacy.curseforge.com/wow/addons/molinari/localization

Feedback & issues

If you would like to report a bug or contribute to the project, please visit GitHub:
https://github.com/p3lim-wow/Molinari/issues/new/choose

Legal

Please see the LICENSE file.`,
    );
  });

  test("recorded release notes: quoted links, sizes and a list", async () => {
    expect((await (await recorded()).getChangelog("26603", retail))!.replace(/\r\n/g, "\n")).toBe(
      `Floating Combat Text Fix
4.0.3 (2026-12-21)
Full Changelog Previous Releases
- (Forever) Handled new FCT options
- Replaced CVar option loop with a reverse lookup table
- Updated Mainline interface version`,
    );
  });

  test("the recorded summaries read as sentences, and a PayPal button leaves nothing", async () => {
    const provider = await recorded();
    const line = async (id: string) => toWireSearchResult((await provider.getById(id, retail))!).summary;
    expect(await line("13188")).toStartWith("Description Molinari allows the player to easily");
    expect(await line("26603")).toStartWith("Fixes the bug that disables Floating Combat Text, so you’ll never need");
    expect(await line("26603")).toContain("turn it back on again! Features: - Automatically saves");
    expect(await provider.getDescription("26603")).toEndWith("but won't receive new features.");
  });

  test.each([
    ["[Retail] and [Classic]"],
    ["[1.2] fixed [WIP] foo, [100%] done"],
    ["[Left] click opens, [Right] click closes, [Code] and [Color] stay words"],
    ["Press [Shift-B] or /cast [mod:shift] Hearthstone"],
    ["See [docs](https://example.com) and [url](https://example.com/a)"],
    ["Marked [*] in the list"],
    ["ends in [Ret"],
  ])("brackets that hold no BBCode stay: %s", async (text) => {
    expect(await read(text)).toBe(text);
  });

  test.each([
    // links, in every way authors write them
    ["[URL=https://example.com]First word[/URL] stays", "First word stays"],
    ['[url="https://example.com/?a=1&b=2"]First word[/url] stays', "First word stays"],
    ["[url='example.com']Donate[/url]", "Donate"],
    ['[url="https://example.com/?a[]=1"]Quoted[/url]', "Quoted"],
    ["[url=https://example.com/ticket 850]ticket 850[/url]", "ticket 850"],
    // nested, and around brackets that are text
    ['[CENTER][Size="5"][b][I][color=#fff]Deep[/color][/I][/b][/Size][/CENTER]', "Deep"],
    ["[b][Retail][/b] [url=https://example.com][1.2][/url]", "[Retail] [1.2]"],
    // left open, closed twice, closed wrong
    ["[b]Never closed", "Never closed"],
    ["Closed[/b] twice[/b]", "Closed twice"],
    ["[B]Title[B] text", "Title text"],
    // no closing bracket
    ["Get it [URL=https://example.com here[/URL] now", "Get it  here now"],
    ['Get it [URL="https://example.com[/URL] now', "Get it  now"],
    // cut off in the middle of a tag
    ["Cut [URL=https://exam", "Cut"],
    ['Cut [URL="https://exam', "Cut"],
    ["Cut [font=Times New Ro", "Cut"],
    ["Cut [b]here[/", "Cut here"],
    ["Cut [b]here[/UR", "Cut here"],
    ["Cut [img]https://example.com/a.p", "Cut"],
    ["Cut [", "Cut"],
    // pictures
    ["A [IMG]https://example.com/a.png[/IMG]picture", "A picture"],
    ["[url=https://example.com][img]https://example.com/a.png[/img][/url]Linked", "Linked"],
    ["[img]https://example.com/a.png Open", "Open"],
    // blocks typed against a word don't join the words
    ["Type:[code]/foo[/code]Then reload", "Type:\n/foo\nThen reload"],
    ["([code]/foo[/code])", "(/foo)"],
    ["[quote=Someone]Nice[/quote]", "Nice"],
    // lists
    ["Steps:[LIST=1][*]One[*]Two[/LIST]After", "Steps:\n- One\n- Two\n\nAfter"],
    ["[list][*]Open[*]List", "- Open\n- List"],
    ["[list][*]Open\n\n[list][*]a[/list]", "- Open\n- a"],
    ["[list][*][*]Empty first[*][/list]", "- Empty first"],
    ["[*]One\n[*]Two", "- One\n- Two"],
  ])("%j reads %j", async (text, expected) => {
    expect(await read(text)).toBe(expected);
  });

  test("a summary keeps a link's first word, and what stands right behind an address", async () => {
    expect(await summary("[URL=https://example.com]Questie helper[/URL] for quests")).toBe("Questie helper for quests");
    expect(await summary("See [b][url]https://example.com[/url][/b]Then reload")).toBe("See Then reload");
  });

  test.each([
    [""],
    ['[URL=""][/URL]'],
    ['[URL="https://example.com"][/URL]'],
    ['[URL="https://example.com'],
    ["[url]https://example.com[/url]"],
    ["[img]https://example.com/a.png[/img]"],
    ["[quote][/quote][list][*][/list]"],
  ])("a description that is only %j gives no summary", async (text) => {
    expect(await summary(text)).toBeNull();
  });
});
