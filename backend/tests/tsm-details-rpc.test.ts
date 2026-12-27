/**
 * TradeSkillMaster's Details text through addons.getDescription and
 * addons.getChangelog: Descriptions WoWDeck writes, the installed addon's
 * own ChangeLog.md, and tradeskillmaster.com/news for the Changelog's empty
 * state. Nothing reaches the network.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JsonlServer } from "../src/bridge/jsonl";
import { addonsHandlers } from "../src/api/handlers/addons";
import { Catalogue } from "../src/wow/catalogue/Catalogue";
import { ProviderRegistry } from "../src/wow/providers/provider-registry";
import { TradeSkillMasterAuth, TradeSkillMasterProvider } from "../src/wow/tsm/TradeSkillMasterAuth";
import { subset } from "./helpers/subset";

const NEWS = "https://tradeskillmaster.com/news";
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "tsm-details-"));
  roots.push(dir);
  const installation = {
    id: "retail",
    clientType: 0,
    location: join(dir, "_retail_"),
    label: "Retail",
    displayName: "Retail",
    selected: true,
    defaultAddonChannelType: 0,
    source: "detected" as const,
  };
  const registry = new ProviderRegistry();
  const auth = new TradeSkillMasterAuth(join(dir, "data"), registry, { authorize: "", token: "", revoke: "" }, { setTimeout: () => 0, clearTimeout: () => {} });
  registry.register(new TradeSkillMasterProvider(auth));
  let response: any;
  const server = new JsonlServer((line) => {
    response = JSON.parse(line);
  });
  server.handle(
    addonsHandlers(subset({ catalogue: new Catalogue(registry), installationService: { require: () => installation } as never })),
  );
  const call = async (method: string, params: object) => {
    await server.handleLine(JSON.stringify({ id: 1, method, params }));
    if (response.error) throw new Error(response.error.message);
    return response.result;
  };
  const changelog = (externalId: string) =>
    call("addons.getChangelog", { installationId: "retail", providerId: "TradeSkillMaster", externalId });
  const description = (externalId: string) =>
    call("addons.getDescription", { providerId: "TradeSkillMaster", externalId });
  const writeChangeLog = (text: string) => {
    const folder = join(installation.location, "Interface/AddOns/TradeSkillMaster");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "ChangeLog.md"), text);
  };
  return { changelog, description, writeChangeLog };
}

test("TradeSkillMaster and AppHelper each have a Description WoWDeck wrote, signed out too", async () => {
  const f = fixture();
  const tsm = (await f.description("TradeSkillMaster")).description;
  const helper = (await f.description("TradeSkillMaster_AppHelper")).description;
  expect(tsm).toContain("TradeSkillMaster");
  expect(helper).toContain("TradeSkillMaster needs");
  expect(tsm).not.toBe(helper);
});

test("TradeSkillMaster's Changelog is the installed copy's ChangeLog.md, said to be the installed version's", async () => {
  const f = fixture();
  const notes = "## v4.15.10 Changes\n\n- [Retail] Fixed the Ledger\n- [All] Faster scans\n";
  f.writeChangeLog(notes);
  expect(await f.changelog("TradeSkillMaster")).toEqual({
    changelog: "_Release notes of the installed version._\n\n" + notes,
  });
});

test("without a ChangeLog.md, and always for AppHelper, there is no changelog but tradeskillmaster.com/news", async () => {
  const f = fixture();
  expect(await f.changelog("TradeSkillMaster")).toEqual({ changelog: null, notesUrl: NEWS });
  f.writeChangeLog("## v4.15.10 Changes\n");
  expect(await f.changelog("TradeSkillMaster_AppHelper")).toEqual({ changelog: null, notesUrl: NEWS });
  // An empty file is no changelog either.
  f.writeChangeLog("  \n");
  expect(await f.changelog("TradeSkillMaster")).toEqual({ changelog: null, notesUrl: NEWS });
});
