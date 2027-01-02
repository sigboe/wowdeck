import { describe, expect, test } from "bun:test";
import { parseTocFile, parseTocText, stripColorCode, stripTextureCode } from "../src/wow/toc/TocParser";
import { WowClientType } from "../src/wow/types";

const FIXTURES = import.meta.dir + "/fixtures/toc";

describe("TocParser", () => {
  test("parses a normal toc", async () => {
    const toc = await parseTocFile(`${FIXTURES}/normal.toc`, WowClientType.Retail);
    expect(toc.title).toBe("TestAddon");
    // codes stripped; leftover spaces match upstream behavior
    expect(toc.notes).toBe("A test addon with color codes and  textures");
    expect(toc.author).toBe("TestAuthor");
    expect(toc.version).toBe("1.2.3");
    expect(toc.interface).toEqual(["110002", "110005"]);
    expect(toc.website).toBe("https://example.com/testaddon");
    expect(toc.fileName).toBe("normal.toc");
  });

  test("strips color and texture codes", () => {
    expect(stripColorCode("|cFFFF0000Red|r Plain")).toBe("Red Plain");
    expect(stripTextureCode("Text |TInterface\\Icons\\X:16|t more")).toBe("Text  more");
  });

  test("handles localized values and provider ids", async () => {
    const toc = await parseTocFile(`${FIXTURES}/localized.toc`, WowClientType.Retail);
    expect(toc.title).toBe("TestAddon : Localized");
    expect(toc.author).toBe("Àuthor Ünïcode");
    expect(toc.curseProjectId).toBe("123456");
    expect(toc.wowInterfaceId).toBe("7890");
    expect(toc.wagoAddonId).toBe("abc123de");
  });

  test("missing version yields undefined", async () => {
    const toc = await parseTocFile(`${FIXTURES}/missing-version.toc`, WowClientType.Retail);
    expect(toc.title).toBe("MissingVersionAddon");
    expect(toc.version).toBeUndefined();
  });

  test("malformed toc yields empty values, never throws", async () => {
    const toc = await parseTocFile(`${FIXTURES}/malformed.toc`, WowClientType.Retail);
    expect(toc.title).toBeUndefined();
    expect(toc.interface).toEqual([]);
  });

  test("dependencies from Dependencies and RequiredDeps", async () => {
    const toc = await parseTocFile(`${FIXTURES}/dependencies.toc`, WowClientType.Retail);
    expect(toc.dependencies).toBe("Ace3, LibSharedMedia-3.0");
    expect(toc.dependencyList).toEqual(["Ace3", "LibSharedMedia-3.0", "SomeRequired"]);
  });

  test("optional dependencies from OptionalDeps, apart from the required ones", () => {
    const toc = parseTocText("x.toc", "## Dependencies: Ace3\n## OptionalDeps: Syndicator, LibDBIcon-1.0\n", WowClientType.Retail);
    expect(toc.dependencyList).toEqual(["Ace3"]);
    expect(toc.optionalDependencyList).toEqual(["Syndicator", "LibDBIcon-1.0"]);
  });

  test("load on demand flag", async () => {
    const toc = await parseTocFile(`${FIXTURES}/load-on-demand.toc`, WowClientType.Retail);
    expect(toc.loadOnDemand).toBe("1");
    expect(toc.partOf).toBe("BigSuite");
  });

  test("trailing whitespace and CRLF are tolerated", () => {
    const toc = parseTocText("x.toc", "## Title:   Spaced   \r\n## Version: 1\r\n", WowClientType.Retail);
    expect(toc.title).toBe("Spaced");
    expect(toc.version).toBe("1");
  });
});

// WoW's inline directives: https://warcraft.wiki.gg/wiki/TOC_format#Inline_directives
describe("TOC lines with a load condition", () => {
  const read = (clientType: WowClientType, ...lines: string[]) =>
    parseTocText("x.toc", lines.map((l) => `## ${l}`).join("\r\n"), clientType);

  // Plater's released TOC.
  const PLATER = [
    "Title: Plater",
    "Version: Plater-v664-Retail [AllowLoadGameType standard]",
    "Version: Plater-v664-Cata [AllowLoadGameType cata]",
    "Version: Plater-v664-Mists [AllowLoadGameType mists]",
    "Version: Plater-v664-TBC [AllowLoadGameType tbc]",
    "Version: Plater-v664-Vanilla [AllowLoadGameType vanilla]",
    "Version: Plater-v664-Forever [AllowLoadGameType camelot][ExcludeLoadGameType standard, classic]",
  ];

  test.each([
    [WowClientType.Retail, "Plater-v664-Retail"],
    [WowClientType.RetailPtr, "Plater-v664-Retail"],
    [WowClientType.RetailXPtr, "Plater-v664-Retail"],
    [WowClientType.Beta, "Plater-v664-Retail"],
    [WowClientType.Classic, "Plater-v664-Mists"],
    [WowClientType.ClassicPtr, "Plater-v664-Mists"],
    [WowClientType.ClassicEra, "Plater-v664-Vanilla"],
    [WowClientType.ClassicEraPtr, "Plater-v664-Vanilla"],
    [WowClientType.Anniversary, "Plater-v664-TBC"],
    [WowClientType.Forever, "Plater-v664-Forever"],
    [WowClientType.ClassicBeta, "Plater-v664-Forever"],
    [WowClientType.ClassicCnBeta, "Plater-v664-Forever"],
    // Plater names no wrath: no line applies, so the first one stays.
    [WowClientType.ClassicTitan, "Plater-v664-Retail"],
  ])("Plater's version for client %p is %p", (clientType, version) => {
    expect(read(clientType, ...PLATER).version).toBe(version);
  });

  test("a family, a list and any letter case name the client too", () => {
    const lines = ["Version: 1-modern [allowloadgametype Mainline]", "Version: 1-old [AllowLoadGameType  Vanilla ,TBC, mists]"];
    expect(read(WowClientType.Retail, ...lines).version).toBe("1-modern");
    expect(read(WowClientType.Forever, ...lines).version).toBe("1-modern");
    expect(read(WowClientType.Anniversary, ...lines).version).toBe("1-old");
    expect(read(WowClientType.ClassicEra, "Version: 1", "Version: 1-classic [AllowLoadGameType classic]").version).toBe("1-classic");
  });

  test("the last line that applies counts, as in the game", () => {
    const lines = ["Version: 1-main [AllowLoadGameType mainline]", "Version: 1-retail [AllowLoadGameType standard]"];
    expect(read(WowClientType.Retail, ...lines).version).toBe("1-retail");
    expect(read(WowClientType.Forever, ...lines).version).toBe("1-main");
  });

  test("with no line for the client, the one without a condition is read, wherever it stands", () => {
    const lines = ["Version: 1-cata [AllowLoadGameType cata]", "Version: 1", "Version: 1-mists [AllowLoadGameType mists]"];
    expect(read(WowClientType.Retail, ...lines).version).toBe("1");
    expect(read(WowClientType.Classic, ...lines).version).toBe("1-mists");
  });

  test("an excluded client doesn't get the line", () => {
    const lines = ["Version: 1", "Version: 2 [ExcludeLoadGameType classic]"];
    expect(read(WowClientType.Retail, ...lines).version).toBe("2");
    expect(read(WowClientType.Classic, ...lines).version).toBe("1");
  });

  test("a list of only game types nobody knows yet applies, as in the game", () => {
    expect(read(WowClientType.Retail, "Version: 1", "Version: 2 [AllowLoadGameType somethingnew]").version).toBe("2");
    expect(read(WowClientType.Retail, "Version: 1", "Version: 2 [AllowLoadGameType somethingnew, vanilla]").version).toBe("1");
  });

  test("a line for another language isn't read; English is", () => {
    expect(read(WowClientType.Retail, "Title: Mein Addon [AllowLoadTextLocale deDE]", "Title: My Addon").title).toBe("My Addon");
    const both = ["Title: Mein Addon [AllowLoadTextLocale deDE]", "Title: My Addon [AllowLoadTextLocale enUS, enGB] [AllowLoadGameType standard]"];
    expect(read(WowClientType.Retail, ...both).title).toBe("My Addon");
    expect(read(WowClientType.Classic, ...both).title).toBe("Mein Addon");
  });

  test("every field follows the client and drops the condition", () => {
    const lines = [
      "Interface: 120107, 120200 [AllowLoadGameType standard]", "Interface: 11509 [AllowLoadGameType vanilla]",
      "Title: |cff00ff00JadeUI|r [AllowLoadGameType standard]", "Title: JadeUI Classic [AllowLoadGameType classic]",
      "Notes: Both [AllowLoad game]",
      "X-Curse-Project-ID: 111 [AllowLoadGameType mainline]", "X-Curse-Project-ID: 222 [AllowLoadGameType classic]",
    ];
    expect(read(WowClientType.Retail, ...lines)).toMatchObject({ interface: ["120107", "120200"], title: "JadeUI", notes: "Both", curseProjectId: "111" });
    expect(read(WowClientType.ClassicEra, ...lines)).toMatchObject({ interface: ["11509"], title: "JadeUI Classic", notes: "Both", curseProjectId: "222" });
  });

  test("conditional dependencies add to the others, and don't count for another client", () => {
    const lines = ["Dependencies: Ace3", "Dependencies: ClassicLib [AllowLoadGameType classic]", "OptionalDeps: Masque [AllowLoadGameType mainline]"];
    expect(read(WowClientType.Classic, ...lines)).toMatchObject({ dependencies: "Ace3, ClassicLib", dependencyList: ["Ace3", "ClassicLib"], optionalDependencyList: [] });
    expect(read(WowClientType.Retail, ...lines)).toMatchObject({ dependencies: "Ace3", dependencyList: ["Ace3"], optionalDependencyList: ["Masque"] });
  });

  test("load on demand for another client isn't load on demand here", () => {
    expect(read(WowClientType.Retail, "LoadOnDemand: 1 [AllowLoadGameType classic]").loadOnDemand).toBeUndefined();
    expect(read(WowClientType.Classic, "LoadOnDemand: 1 [AllowLoadGameType classic]").loadOnDemand).toBe("1");
  });

  test("brackets that are no condition stay", () => {
    expect(read(WowClientType.Retail, "Version: 2.4 [Beta]").version).toBe("2.4 [Beta]");
    expect(read(WowClientType.Retail, "Version: 2.4 [standard]", "Version: 3").version).toBe("2.4 [standard]");
    expect(read(WowClientType.Retail, "Version: 2.4 [Beta] [AllowLoadGameType standard]").version).toBe("2.4 [Beta]");
  });
});
