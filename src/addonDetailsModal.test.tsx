import { describe, expect, mock, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { JSDOM } from "jsdom";
import { fakeDeckyUi } from "./testing/fakeDeckyUi";
import type { Addon, Installation, SearchResult } from "./types";
import { createAddonSession } from "./addonSession";
import { connectEngine } from "./engineLink";
import { createFakeEngine } from "./testSupport/fakeEngine";
import { resultActions } from "./resultActions";

/**
 * Install answers only when the test says, and a switch never does; the list
 * holds the addon after the install. The lazy description and changelog
 * reads answer empty.
 */
let answerInstall!: () => void;
const fake = createFakeEngine({
  "addons.install": () =>
    new Promise((resolve) => {
      answerInstall = () =>
        resolve({
          addon: installedRow,
          operation: { operationId: "op", addonId: "a1", status: "installed", error: null },
        });
    }),
  "installations.list": {
    installations: [{ id: "i1", displayName: "Retail", selected: true } as Installation],
  },
  "installations.recoveryStatus": { installations: [], stateFile: { status: "readable" } },
  "addons.list": () => ({ addons: installedNow ? [installedRow] : [] }),
  "addons.getDescription": { description: "" },
  "addons.getChangelog": (params) => {
    changelogReads.push(params);
    return changelogAnswer;
  },
});
/** What the Changelog read answers, and each read's params. */
let changelogAnswer: { changelog: string | null; notesUrl?: string } = { changelog: "" };
const changelogReads: unknown[] = [];
/** Every page Steam's browser was asked to open. */
const opened: string[] = [];
connectEngine(fake);
const rpc = fake.rpc;
let installedNow = false;
const installedRow = {
  id: "a1",
  providerId: "Curse",
  externalId: "61284",
  canReinstall: true,
  updateAvailable: false,
  ignored: false,
  newlyUpdated: false,
} as Addon;

const session = createAddonSession({
  rpc,
  toast: () => {},
  toastError: () => {},
  autoUpdateOn: () => false,
});

mock.module("@decky/ui", () => ({
  ...fakeDeckyUi,
  // The page's A action, named as Steam's footer names it.
  Field: (
    p: Parameters<typeof fakeDeckyUi.Field>[0] & {
      onOKActionDescription?: string;
      onOKButton?: () => void;
    },
  ) => (
    <div>
      {fakeDeckyUi.Field(p)}
      {p.onOKActionDescription && (
        <button onClick={p.onOKButton}>A: {p.onOKActionDescription}</button>
      )}
    </div>
  ),
  Navigation: { NavigateToExternalWeb: (url: string) => opened.push(url) },
}));
mock.module("./session", () => ({
  addonSession: session,
  activeInstallationId: () => session.get().selectedId ?? "",
}));

const { AddonDetailsModal } = await import("./components/AddonDetailsModal");

const result = {
  providerId: "Curse",
  externalId: "61284",
  name: "Details",
  screenshots: [],
  relationships: [],
  channelReleases: [
    { channel: "stable", version: "1.0", fileChannel: "stable" },
    { channel: "beta", version: "1.1", fileChannel: "beta" },
  ],
} as unknown as SearchResult;

/** The Details modal as Get Addons opens it: following the session through `live`. */
function details() {
  const deps = {
    actions: session.actions,
    showChannelMenu: () => {},
    showAddonMenu: () => {},
    autoUpdate: () => false,
  };
  const live = (state: ReturnType<typeof session.get>) => resultActions(state, result, deps);
  return renderToStaticMarkup(<AddonDetailsModal result={result as never} live={live} />);
}

describe("Details modal follows the shared session", () => {
  test("an install pending elsewhere shows here, and once landed Details offers the installed addon's action", async () => {
    await session.reloadInstallations();
    await session.reloadAddons();
    const idle = details();
    expect(idle).toContain("X: Install");
    expect(idle).not.toContain("Install…");
    expect(idle).toContain("Menu: Release channel");
    expect(idle).not.toContain("Installed");

    // Started from a Results row (here, directly on the session).
    const running = session.actions.install(result);
    const pending = details();
    expect(pending).toContain("X: Install…");
    expect(pending).not.toContain("Menu: Release channel");

    installedNow = true;
    answerInstall();
    await running;
    const landed = details();
    expect(landed).toContain("X: Reinstall");
    expect(landed).toContain("Installed");
    expect(landed).not.toContain("…");
  });

  test("Updated follows the engine state when a newer update is discovered and withdrawn", async () => {
    installedNow = true;
    installedRow.newlyUpdated = true;
    await session.reloadAddons();
    expect(details()).toContain("Updated");
    installedRow.newlyUpdated = false;
    installedRow.updateAvailable = true;
    await session.reloadAddons();
    expect(details()).not.toContain("Updated");
    expect(details()).toContain("Update available");
    installedRow.updateAvailable = false;
    await session.reloadAddons();
    expect(details()).not.toContain("Updated");
  });

  test("a new install is not offered while an installation switch is underway", async () => {
    installedNow = false;
    await session.reloadAddons();
    void session.selectInstallation("i2");
    const html = details();
    expect(html).not.toContain("X:");
    expect(html).not.toContain("Menu: Release channel");
  });
});

describe("Details pages for TradeSkillMaster and the Plans library (#510)", () => {
  const tsm = {
    ...result,
    providerId: "TradeSkillMaster",
    externalId: "TradeSkillMaster",
    name: "TradeSkillMaster",
  };
  const none = () => ({ installLabel: null, tags: [], pending: false, onInstall: async () => {} });
  const news = [
    {
      title: "TSM 4.16 is out",
      text: "Read <b>this</b> &amp; that\nSecond line",
      publishedAt: Date.UTC(2026, 11, 20) / 1000,
      link: "https://tradeskillmaster.com/news/tsm-4-16-1200",
    },
    {
      title: "Maintenance",
      text: "Back soon",
      publishedAt: Date.UTC(2026, 11, 18) / 1000,
      link: null,
    },
  ];

  /** The modal rendered into a document, once its lazy reads have answered. */
  async function render(props: Partial<Parameters<typeof AddonDetailsModal>[0]>) {
    const dom = new JSDOM('<div id="root"></div>');
    Object.assign(globalThis, {
      window: dom.window,
      document: dom.window.document,
      getComputedStyle: dom.window.getComputedStyle,
      IS_REACT_ACT_ENVIRONMENT: true,
    });
    const container = dom.window.document.getElementById("root")!;
    const root = createRoot(container);
    await act(async () =>
      root.render(<AddonDetailsModal result={tsm as never} live={none} {...props} />),
    );
    await act(async () => {});
    /** The pages' headlines, in order. */
    const pages = [...container.querySelectorAll(".wowdeck-details-header > div:last-child")].map(
      (h) => h.textContent,
    );
    const buttons = (label: string) =>
      [...container.querySelectorAll("button")].filter((b) => b.textContent === label);
    return { container, pages, buttons, unmount: () => act(async () => root.unmount()) };
  }

  test("News is the first page, its items as plain text with a button only for a link", async () => {
    changelogAnswer = { changelog: null };
    const r = await render({ news });
    expect(r.pages).toEqual(["News", "Description", "Changelog"]);
    const page = r.container.querySelector(".wowdeck-details-page")!;
    // Markup in the text is shown as it is, never as HTML.
    expect(page.textContent).toContain("Read <b>this</b> &amp; that\nSecond line");
    expect(page.querySelector("b")).toBeNull();
    expect(page.textContent).toContain("20 Dec");
    expect(page.textContent).toContain("Maintenance");
    // One post has a link: one button, and A reads the post.
    expect(r.buttons("Read the post")).toHaveLength(1);
    expect(r.buttons("A: Read the post")).toHaveLength(1);
    opened.length = 0;
    r.buttons("Read the post")[0]!.click();
    expect(opened).toEqual(["https://tradeskillmaster.com/news/tsm-4-16-1200"]);
    await r.unmount();
  });

  test("with no news there is no News page, and Description comes first", async () => {
    for (const given of [{}, { news: [] }]) {
      const r = await render(given);
      expect(r.pages).toEqual(["Description", "Changelog"]);
      await r.unmount();
    }
  });

  test("an empty Changelog offers the source's notes page, and only when the engine names one", async () => {
    changelogAnswer = { changelog: null, notesUrl: "https://tradeskillmaster.com/news" };
    let r = await render({ installationId: "i7" });
    expect(changelogReads[changelogReads.length - 1]).toMatchObject({
      installationId: "i7",
      providerId: "TradeSkillMaster",
    });
    expect(r.container.textContent).toContain("No changelog available.");
    expect(r.buttons("Open tradeskillmaster.com")).toHaveLength(1);
    opened.length = 0;
    r.buttons("Open tradeskillmaster.com")[0]!.click();
    expect(opened).toEqual(["https://tradeskillmaster.com/news"]);
    await r.unmount();

    changelogAnswer = { changelog: null };
    r = await render({});
    expect(r.container.textContent).toContain("No changelog available.");
    expect(r.container.textContent).not.toContain("Open ");
    await r.unmount();
  });

  test("the Plans library's Details has no Changelog page and never reads one", async () => {
    const reads = changelogReads.length;
    const r = await render({ withoutChangelog: true });
    expect(r.pages).toEqual(["Description"]);
    expect(changelogReads).toHaveLength(reads);
    await r.unmount();
  });
});
