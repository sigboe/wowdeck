import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { curseMurmur2, scanCurseFolder } from "../src/wow/addons/CurseFingerprintScanner";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

/**
 * Upstream's characterization fixture (addon-scan.service.spec.ts, WowUp
 * 89a0981a): a TOC that pulls in a Lua and an XML, an XML that pulls in a
 * further Lua, a Bindings.xml picked up on its own, a listed file that does
 * not exist and a file that matches nothing.
 */
function upstreamFixture(): string {
  const root = mkdtempSync(join(tmpdir(), "wowdeck-cf-fp-"));
  roots.push(root);
  const addonDir = join(root, "AddOns", "FixtureAddon");
  mkdirSync(join(addonDir, "Modules"), { recursive: true });
  writeFileSync(
    join(addonDir, "FixtureAddon.toc"),
    ["## Interface: 110000", "# a comment", "Core.lua", "Modules\\Panel.xml", "", "Missing.lua"].join("\r\n"),
  );
  writeFileSync(join(addonDir, "Core.lua"), "-- core\nlocal a = 1\n");
  writeFileSync(join(addonDir, "Modules", "Panel.xml"), '<Ui><!-- skip --><Script file="Panel.lua"/></Ui>');
  writeFileSync(join(addonDir, "Modules", "Panel.lua"), "-- panel\n");
  writeFileSync(join(addonDir, "Bindings.xml"), "<Bindings/>");
  writeFileSync(join(addonDir, "README.md"), "ignored");
  return addonDir;
}

describe("CurseForge fingerprint", () => {
  test("gives upstream's golden fingerprint for its fixture", async () => {
    const result = await scanCurseFolder(upstreamFixture());
    expect(result.fingerprintNum).toBe(3501589137);
    expect(result.fingerprint).toBe("3501589137");
    expect(result.fileCount).toBe(5);
    expect(result.folderName).toBe("FixtureAddon");
  });

  test("murmur2 skips whitespace, whatever the chunks", () => {
    const text = new TextEncoder().encode("local a = 1\r\n\tprint(a)\n");
    const squeezed = new TextEncoder().encode("locala=1print(a)");
    expect(curseMurmur2([text])).toBe(curseMurmur2([squeezed]));
    expect(curseMurmur2([text.subarray(0, 5), text.subarray(5)])).toBe(curseMurmur2([text]));
  });
});
