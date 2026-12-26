/**
 * TradeSkillMaster news (GLOSSARY) through tradeskillmaster.news: read from
 * the APP_INFO entry of the installation's AppData.lua, the file the auction
 * data writer maintains, at the injected clock's now. The files are shaped
 * like the ones WoWDeck and TSM's desktop clients write; nothing is fetched.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JsonlServer } from "../src/bridge/jsonl";
import { providersHandlers } from "../src/api/handlers/providers";
import { InstallationService } from "../src/wow/installation/InstallationService";
import { ProviderRegistry } from "../src/wow/providers/provider-registry";
import { createStateStore } from "../src/wow/storage/StateStore";
import { TradeSkillMasterAuth, TradeSkillMasterProvider } from "../src/wow/tsm/TradeSkillMasterAuth";
import { TradeSkillMasterData } from "../src/wow/tsm/TradeSkillMasterData";
import { subset } from "./helpers/subset";

const NOW = Date.UTC(2026, 11, 26, 12);
const day = 86_400;
const at = (daysAgo: number) => Math.floor(NOW / 1000) - daysAgo * day;

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A Lua string as the writers quote it: `"`, `]`, `\` and control characters as `\ddd`. */
const lua = (text: string) =>
  '"' + text.replace(/[\\"\]\x00-\x1f\x7f]/g, (ch) => "\\" + ch.charCodeAt(0).toString().padStart(3, "0")) + '"';
const item = (n: { title: string; content: string; timestamp: number; link: string }) =>
  `{title=${lua(n.title)},content=${lua(n.content)},timestamp=${n.timestamp},link=${lua(n.link)}}`;
const appInfoLine = (data: string) =>
  `select(2, ...).LoadData("APP_INFO","Global",[[return ${data}]]) --<APP_INFO,Global,1000>\n`;
const appInfo = (news: string[]) =>
  appInfoLine(`{version="1.0.9",lastSync=1000,message={id=7,msg="Hello from TSM"},news={${news.join(",")}}}`);

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "tsm-news-"));
  roots.push(dir);
  const store = createStateStore(join(dir, "data"));
  const installations = ["retail", "other"].map((id) => ({
    id,
    clientType: 0,
    location: join(dir, id),
    label: id,
    displayName: id,
    selected: id === "retail",
    defaultAddonChannelType: 0,
    source: "detected" as const,
  }));
  store.setInstallations(installations);
  const registry = new ProviderRegistry();
  // Signed out: no session, no endpoints. News is read from disk all the same.
  const auth = new TradeSkillMasterAuth(join(dir, "data"), registry, { authorize: "", token: "", revoke: "" }, {
    now: () => NOW,
    setTimeout: () => 0,
    clearTimeout: () => {},
  });
  const provider = new TradeSkillMasterProvider(auth);
  registry.register(provider);
  const installationService = new InstallationService(store, async () => {});
  const tsmData = new TradeSkillMasterData(auth, provider, installationService, join(dir, "data"), () => {});
  let response: any;
  const server = new JsonlServer((line) => {
    response = JSON.parse(line);
  });
  server.handle(providersHandlers(subset({ tsmData, installationService })));
  const news = async (installationId: string) => {
    await server.handleLine(JSON.stringify({ id: 1, method: "tradeskillmaster.news", params: { installationId } }));
    if (response.error) throw new Error(response.error.message);
    return response.result;
  };
  /** Write an addon folder's AppData.lua in an installation. */
  const write = (installationId: string, folder: string, text: string) => {
    const path = join(dir, installationId, "Interface/AddOns", folder, "AppData.lua");
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, text);
  };
  return { news, write };
}

test("recent news comes newest first as plain text, older than 30 days left out, a non-https link as null", async () => {
  const f = fixture();
  f.write(
    "retail",
    "TradeSkillMaster_AppHelper",
    "-- another addon's line\n" +
      appInfo([
        item({
          title: "TSM 4.16 brings &#8216;Gold Activity&#8217;",
          content:
            "We&#8217;re pleased to announce 4.16.<br /><strong>What&#8217;s new</strong><br />Faster scans &amp; a new <a href='https://tradeskillmaster.com/news/x'>Ledger</a> &#8211; more&hellip; &#x1F4B0;",
          timestamp: at(6),
          link: "https://tradeskillmaster.com/news/tsm-4-16-1200",
        }),
        item({ title: "Too old", content: "Gone", timestamp: at(31), link: "https://tradeskillmaster.com/news/old" }),
        item({
          title: "Server\nmaintenance",
          content: "Back <em>soon</em> &lt;3",
          timestamp: at(2),
          link: "http://tradeskillmaster.com/news/maintenance",
        }),
        item({ title: "Thirty days", content: "Still shown", timestamp: at(30), link: "" }),
      ]),
  );

  expect(await f.news("retail")).toEqual({
    news: [
      { title: "Server maintenance", text: "Back soon <3", publishedAt: at(2), link: null },
      {
        title: "TSM 4.16 brings ‘Gold Activity’",
        text: "We’re pleased to announce 4.16.\n\nWhat’s new\nFaster scans & a new Ledger – more… 💰",
        publishedAt: at(6),
        link: "https://tradeskillmaster.com/news/tsm-4-16-1200",
      },
      { title: "Thirty days", text: "Still shown", publishedAt: at(30), link: null },
    ],
  });
  // Each installation reads its own file.
  expect(await f.news("other")).toEqual({ news: [] });
});

test("with no AppHelper folder, the TradeSkillMaster folder's file is read", async () => {
  const f = fixture();
  f.write("retail", "TradeSkillMaster", appInfo([item({ title: "Hi", content: "There", timestamp: at(1), link: "" })]));
  expect((await f.news("retail")).news.map((n: { title: string }) => n.title)).toEqual(["Hi"]);
});

test("a missing file, no APP_INFO entry and a malformed one each give no news", async () => {
  const f = fixture();
  expect(await f.news("retail")).toEqual({ news: [] });

  f.write("retail", "TradeSkillMaster_AppHelper", "-- nothing synced yet\n");
  expect(await f.news("retail")).toEqual({ news: [] });

  f.write("retail", "TradeSkillMaster_AppHelper", appInfoLine(`{version="1.0.9",news={{title="Broken",content=}}}`));
  expect(await f.news("retail")).toEqual({ news: [] });

  f.write("retail", "TradeSkillMaster_AppHelper", appInfoLine(`{version="1.0.9",news="not a list"}`));
  expect(await f.news("retail")).toEqual({ news: [] });

  // An item missing its fields is skipped; the others still show.
  f.write(
    "retail",
    "TradeSkillMaster_AppHelper",
    appInfo([`{title="No time"}`, item({ title: "Fine", content: "Ok", timestamp: at(1), link: "" })]),
  );
  expect((await f.news("retail")).news.map((n: { title: string }) => n.title)).toEqual(["Fine"]);
});
