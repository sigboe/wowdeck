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

/** Steam's D-pad codes for `onGamepadDirection` (the values only need to differ). */
const GAMEPAD = { DIR_UP: 9, DIR_DOWN: 10, DIR_LEFT: 11, DIR_RIGHT: 12 };
/**
 * The page Field's answer to Steam's navigation: true keeps Steam silent,
 * false lets it ring its "can't move" bell (S29).
 */
let stageDirection: ((evt: { detail: { button: number; is_repeat?: boolean } }) => boolean) | null =
  null;
/** What Steam's footer shows for A on the page Field ("" for no A entry). */
let stageOkLabel = "";

mock.module("@decky/ui", () => ({
  ...fakeDeckyUi,
  GamepadButton: GAMEPAD,
  // B on the modal itself: closes it, after anything the page Field takes.
  ModalRoot: ({ children, onCancel }: { children?: React.ReactNode; onCancel?: () => void }) => (
    <div>
      {children}
      <button onClick={onCancel}>Modal B</button>
    </div>
  ),
  // The page's A action, named as Steam's footer names it.
  Field: (
    p: Parameters<typeof fakeDeckyUi.Field>[0] & {
      onOKActionDescription?: string;
      onOKButton?: () => void;
      onGamepadDirection?: typeof stageDirection;
    },
  ) => {
    stageDirection = p.onGamepadDirection ?? null;
    // Steam's footer names A "Select" unless the description says otherwise;
    // an empty one hides A (Valve's store tiles).
    stageOkLabel = p.onOKActionDescription ?? "Select";
    return (
      <div>
        {fakeDeckyUi.Field(p)}
        {p.onOKActionDescription && (
          <button onClick={p.onOKButton}>A: {p.onOKActionDescription}</button>
        )}
      </div>
    );
  },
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

describe("Gallery (#512)", () => {
  const LB = 30;
  const RB = 31;
  const LEFT = 22;
  const RIGHT = 23;
  const shots = [
    { url: "https://img/full0", thumbnailUrl: "https://img/th0", title: "Main window" },
    { url: "https://img/full1", thumbnailUrl: "https://img/th1", title: null },
    { url: "https://img/full2", thumbnailUrl: "https://img/th2", title: null },
    { url: "https://img/full3", thumbnailUrl: "https://img/th3", title: "Options" },
    { url: "https://img/full4", thumbnailUrl: null, title: null },
  ];
  const withShots = (screenshots: typeof shots) => ({ ...result, screenshots });
  const none = () => ({ installLabel: null, tags: [], pending: false, onInstall: async () => {} });
  const ace3 = { kind: "toc" as const, items: [{ name: "Ace3", installed: true }] };

  /**
   * The modal in a document, with Steam's controller input faked the way
   * Steam delivers it (RegisterForControllerInputMessages) and its gamepad
   * audio recording every nav sound.
   */
  async function render(props: Partial<Parameters<typeof AddonDetailsModal>[0]> = {}) {
    const dom = new JSDOM('<div id="root"></div>');
    const inputs = new Set<(c: number, button: number, pressed: boolean) => void>();
    const sounds: number[] = [];
    Object.assign(dom.window, {
      SteamClient: {
        Input: {
          RegisterForControllerInputMessages: (
            cb: (c: number, button: number, pressed: boolean) => void,
          ) => {
            inputs.add(cb);
            return { unregister: () => inputs.delete(cb) };
          },
        },
      },
      SteamUIStore: { GamepadUIAudio: { PlayNavSound: (s: number) => sounds.push(s) } },
    });
    Object.assign(globalThis, {
      window: dom.window,
      document: dom.window.document,
      getComputedStyle: dom.window.getComputedStyle,
      IS_REACT_ACT_ENVIRONMENT: true,
    });
    const container = dom.window.document.getElementById("root")!;
    const root = createRoot(container);
    let closed = 0;
    await act(async () =>
      root.render(
        <AddonDetailsModal
          result={withShots(shots) as never}
          live={none}
          closeModal={() => closed++}
          {...props}
        />,
      ),
    );
    await act(async () => {});
    const press = (button: number) =>
      act(async () => {
        for (const cb of [...inputs]) cb(0, button, true);
        for (const cb of [...inputs]) cb(0, button, false);
      });
    const click = (el: Element) =>
      act(async () => {
        (el as HTMLElement).click();
      });
    const button = (label: string) =>
      [...container.querySelectorAll("button")].find((b) => b.textContent === label) ?? null;
    return {
      container,
      press,
      click,
      button,
      sounds,
      closed: () => closed,
      /** The headline of the page on show. */
      page: () =>
        container.querySelector(".wowdeck-details-card.on .wowdeck-details-header > div:last-child")
          ?.textContent,
      /** The row's tiles, in order. */
      tiles: () => [...container.querySelectorAll("[data-gallery-tile]")],
      /** Index of the outlined tile in the row. */
      selected: () =>
        [...container.querySelectorAll("[data-gallery-tile]")].findIndex((t) =>
          t.classList.contains("selected"),
        ),
      /** What Steam's ring is on: the page's card, an image in the row, or nothing. */
      ring: () => {
        const card = container.querySelector(".wowdeck-details-card.ring");
        const tile = container.querySelector(".wowdeck-gallery-row.focused .selected");
        return card && tile ? "both" : card ? "card" : tile ? "image" : null;
      },
      /** D-pad Up/Down as Steam's navigation asks the page Field; its answer (false rings the bell). */
      vertical: async (button: number, is_repeat = false) => {
        let handled = false;
        await act(async () => {
          handled = stageDirection!({ detail: { button, is_repeat } });
        });
        return handled;
      },
      fullScreen: () => container.querySelector(".wowdeck-gallery-full"),
      unmount: () => act(async () => root.unmount()),
    };
  }

  /** Description → Changelog → Gallery with the D-pad: focus is on the card. */
  async function toGallery(r: Awaited<ReturnType<typeof render>>) {
    await r.press(RIGHT);
    await r.press(RIGHT);
    expect(r.page()).toBe("Gallery");
    expect(r.ring()).toBe("card");
  }
  /** To the Gallery and Down into its images. */
  async function toImages(r: Awaited<ReturnType<typeof render>>) {
    await toGallery(r);
    expect(await r.vertical(GAMEPAD.DIR_DOWN)).toBe(true);
    expect(r.ring()).toBe("image");
  }

  test("Left/Right walk past the Gallery without stepping its images", async () => {
    const r = await render({ relationships: ace3 });
    await toGallery(r);
    expect(r.tiles()).toHaveLength(5);
    expect(r.selected()).toBe(0);
    await r.press(RIGHT);
    expect(r.page()).toBe("Relationships");
    await r.press(LEFT);
    expect(r.page()).toBe("Gallery");
    expect(r.ring()).toBe("card");
    expect(r.selected()).toBe(0);
    await r.press(LEFT);
    expect(r.page()).toBe("Changelog");
    expect(r.sounds).toEqual([]);
    await r.unmount();
  });

  test("Down enters the images, where Left/Right step and stop at the ends with the bell", async () => {
    const r = await render({ relationships: ace3 });
    await toImages(r);
    expect(r.selected()).toBe(0);
    expect(stageDirection!({ detail: { button: GAMEPAD.DIR_LEFT } })).toBe(false);
    await r.press(LEFT);
    expect(r.page()).toBe("Gallery");
    for (let i = 0; i < 4; i++) {
      expect(stageDirection!({ detail: { button: GAMEPAD.DIR_RIGHT } })).toBe(true);
      await r.press(RIGHT);
    }
    expect(r.selected()).toBe(4);
    // Relationships comes after, but the row's end stops.
    expect(stageDirection!({ detail: { button: GAMEPAD.DIR_RIGHT } })).toBe(false);
    await r.press(RIGHT);
    expect(r.page()).toBe("Gallery");
    expect(r.selected()).toBe(4);
    await r.unmount();
  });

  test("Up leaves the images for the card, and Down comes back to the same image", async () => {
    const r = await render();
    await toImages(r);
    await r.press(RIGHT);
    await r.press(RIGHT);
    expect(await r.vertical(GAMEPAD.DIR_UP)).toBe(true);
    expect(r.ring()).toBe("card");
    // Nothing above the card, nothing below the images.
    expect(await r.vertical(GAMEPAD.DIR_UP)).toBe(false);
    await r.vertical(GAMEPAD.DIR_DOWN);
    expect(r.ring()).toBe("image");
    expect(r.selected()).toBe(2);
    expect(await r.vertical(GAMEPAD.DIR_DOWN)).toBe(false);
    await r.vertical(GAMEPAD.DIR_UP);
    await r.press(LEFT);
    expect(r.page()).toBe("Changelog");
    await r.unmount();
  });

  test("a held Up or Down never changes what has focus", async () => {
    const r = await render();
    await toGallery(r);
    expect(await r.vertical(GAMEPAD.DIR_DOWN, true)).toBe(true);
    expect(r.ring()).toBe("card");
    await r.vertical(GAMEPAD.DIR_DOWN);
    await r.vertical(GAMEPAD.DIR_UP, true);
    expect(r.ring()).toBe("image");
    await r.unmount();
  });

  test("Down on another page doesn't enter anything", async () => {
    const r = await render();
    expect(await r.vertical(GAMEPAD.DIR_DOWN)).toBe(false);
    expect(r.ring()).toBe("card");
    expect(r.sounds).toEqual([]);
    await r.unmount();
  });

  test("entering, each step and leaving play Steam's move sound; page turns and the ends don't", async () => {
    const r = await render();
    await toImages(r);
    expect(r.sounds).toEqual([24]);
    await r.press(LEFT);
    expect(r.sounds).toEqual([24]);
    await r.press(RIGHT);
    await r.vertical(GAMEPAD.DIR_UP);
    expect(r.sounds).toEqual([24, 24, 24]);
    await r.press(LEFT);
    expect(r.page()).toBe("Changelog");
    expect(r.sounds).toEqual([24, 24, 24]);
    await r.unmount();
  });

  test("LB/RB switch pages from any image, and the Gallery keeps its image", async () => {
    const r = await render({ relationships: ace3 });
    await toImages(r);
    await r.press(RIGHT);
    await r.press(RB);
    expect(r.page()).toBe("Relationships");
    expect(r.ring()).toBe("card");
    await r.press(LB);
    expect(r.page()).toBe("Gallery");
    expect(r.ring()).toBe("card");
    expect(r.selected()).toBe(1);
    await r.press(LB);
    expect(r.page()).toBe("Changelog");
    await r.unmount();
  });

  test("A on the card opens full screen too, and B lands on the image", async () => {
    const r = await render();
    await toGallery(r);
    await r.click(r.button("A: Full screen")!);
    expect(r.fullScreen()).not.toBeNull();
    await r.press(RIGHT);
    await r.click(r.button("B: Back")!);
    expect(r.ring()).toBe("image");
    expect(r.selected()).toBe(1);
    expect(r.closed()).toBe(0);
    await r.unmount();
  });

  test("A shows the selected image full screen, where Left/Right step and stop at the ends and LB/RB do nothing", async () => {
    const r = await render({ relationships: ace3 });
    await toImages(r);
    await r.press(RIGHT);
    expect(r.button("A: Full screen")).not.toBeNull();
    expect(r.fullScreen()).toBeNull();
    await r.click(r.button("A: Full screen")!);
    expect(r.fullScreen()).not.toBeNull();
    // A has nothing to do here, and the footer doesn't name it; B is Back.
    expect(r.button("A: Full screen")).toBeNull();
    expect(stageOkLabel).toBe("");
    expect(r.button("B: Back")).not.toBeNull();
    await r.press(RB);
    await r.press(LB);
    expect(r.page()).toBe("Gallery");
    expect(r.fullScreen()).not.toBeNull();
    await r.press(LEFT);
    expect(r.selected()).toBe(0);
    expect(stageDirection!({ detail: { button: GAMEPAD.DIR_LEFT } })).toBe(false);
    await r.press(LEFT);
    expect(r.page()).toBe("Gallery");
    expect(r.fullScreen()).not.toBeNull();
    for (let i = 0; i < 5; i++) await r.press(RIGHT);
    expect(r.selected()).toBe(4);
    expect(stageDirection!({ detail: { button: GAMEPAD.DIR_RIGHT } })).toBe(false);
    expect(r.page()).toBe("Gallery");
    // Up/Down never move here: only the bell.
    expect(stageDirection!({ detail: { button: GAMEPAD.DIR_UP } })).toBe(false);
    expect(stageDirection!({ detail: { button: GAMEPAD.DIR_DOWN } })).toBe(false);
    await r.unmount();
  });

  test("B in full screen returns to the same image without closing Details; a second B closes it", async () => {
    const r = await render();
    await toImages(r);
    await r.press(RIGHT);
    await r.press(RIGHT);
    await r.click(r.button("A: Full screen")!);
    await r.press(RIGHT);
    await r.click(r.button("B: Back")!);
    expect(r.fullScreen()).toBeNull();
    expect(r.closed()).toBe(0);
    expect(r.selected()).toBe(3);
    expect(r.button("B: Back")).toBeNull();
    await r.click(r.button("Modal B")!);
    expect(r.closed()).toBe(1);
    await r.unmount();
  });

  test("the selected image and its neighbours load the full image, the others only the thumbnail", async () => {
    const r = await render();
    await toImages(r);
    const srcs = () =>
      r.tiles().map((t) => [...t.querySelectorAll("img")].map((i) => i.getAttribute("src")));
    expect(srcs()).toEqual([
      ["https://img/th0", "https://img/full0"],
      ["https://img/th1", "https://img/full1"],
      ["https://img/th2"],
      ["https://img/th3"],
      // No thumbnail: the full image always.
      ["https://img/full4"],
    ]);
    await r.press(RIGHT);
    await r.press(RIGHT);
    expect(srcs()[1]).toEqual(["https://img/th1", "https://img/full1"]);
    expect(srcs()[3]).toEqual(["https://img/th3", "https://img/full3"]);
    expect(srcs()[0]).toEqual(["https://img/th0"]);
    await r.unmount();
  });

  test("a far image whose thumbnail fails loads the full image instead of a blank tile", async () => {
    const r = await render();
    await toGallery(r);
    const imgs = () => [...r.tiles()[3]!.querySelectorAll("img")].map((i) => i.getAttribute("src"));
    expect(imgs()).toEqual(["https://img/th3"]);
    await act(async () => {
      r.tiles()[3]!.querySelector("img")!.dispatchEvent(new window.Event("error"));
    });
    expect(imgs()).toEqual(["https://img/full3"]);
    await r.unmount();
  });

  test("a title shows as a badge on the focused image only", async () => {
    const r = await render();
    await toGallery(r);
    const badges = () =>
      [...r.container.querySelectorAll(".wowdeck-gallery-badge")].map((b) => b.textContent);
    expect(badges()).toEqual([]);
    await r.vertical(GAMEPAD.DIR_DOWN);
    expect(badges()).toEqual(["Main window"]);
    await r.press(RIGHT);
    expect(badges()).toEqual([]);
    await r.press(RIGHT);
    await r.press(RIGHT);
    expect(badges()).toEqual(["Options"]);
    // No counter on the page.
    const gallery = r.container
      .querySelector(".wowdeck-gallery-row")!
      .closest(".wowdeck-details-page")!;
    expect(gallery.textContent).not.toMatch(/\d+ \/ \d+/);
    await r.unmount();
  });

  test("an image that fails stays in place as an error tile; A retries it, in the row and in full screen", async () => {
    const r = await render();
    await toImages(r);
    const full1 = () =>
      r.tiles()[1]!.querySelector<HTMLImageElement>('img[src="https://img/full1"]');
    await act(async () => {
      full1()!.dispatchEvent(new window.Event("error"));
    });
    expect(r.tiles()).toHaveLength(5);
    expect(r.tiles()[1]!.textContent).toBe("Couldn't load this image.");
    // On another image A still opens full screen.
    expect(r.button("A: Full screen")).not.toBeNull();
    await r.press(RIGHT);
    expect(r.button("A: Retry")).not.toBeNull();
    await r.click(r.button("A: Retry")!);
    expect(r.tiles()[1]!.textContent).not.toContain("Couldn't");
    expect(full1()).not.toBeNull();
    // It fails again, seen from full screen.
    await act(async () => {
      full1()!.dispatchEvent(new window.Event("error"));
    });
    await r.press(LEFT);
    await r.click(r.button("A: Full screen")!);
    await r.press(RIGHT);
    const slide = r.fullScreen()!.querySelector('[data-gallery-slide="1"]')!;
    expect(slide.textContent).toBe("Couldn't load this image.");
    expect(r.button("A: Retry")).not.toBeNull();
    await r.unmount();
  });

  test("touch: a tap selects a neighbour and opens the selected one; a swipe on the row steps, elsewhere it turns the page", async () => {
    const r = await render();
    await toGallery(r);
    await r.click(r.tiles()[1]!);
    expect(r.selected()).toBe(1);
    expect(r.ring()).toBe("image");
    expect(r.fullScreen()).toBeNull();
    await r.click(r.tiles()[1]!);
    expect(r.fullScreen()).not.toBeNull();
    await r.click(r.button("B: Back")!);

    const swipe = (on: Element, dx: number) =>
      act(async () => {
        const touch = (x: number) => ({ clientX: x, clientY: 100 });
        const start = new window.Event("touchstart", { bubbles: true });
        Object.assign(start, { touches: [touch(400)], changedTouches: [touch(400)] });
        on.dispatchEvent(start);
        const end = new window.Event("touchend", { bubbles: true });
        Object.assign(end, { touches: [], changedTouches: [touch(400 + dx)] });
        on.dispatchEvent(end);
      });
    const header = () => r.container.querySelector(".wowdeck-details-card.on > div")!;
    await swipe(r.tiles()[1]!, -120);
    expect(r.selected()).toBe(2);
    await swipe(r.tiles()[2]!, 120);
    await swipe(r.tiles()[1]!, 120);
    expect(r.selected()).toBe(0);
    // The row's end stops; off the row a swipe turns the page.
    const before = r.sounds.length;
    await swipe(r.tiles()[0]!, 120);
    expect(r.page()).toBe("Gallery");
    expect(r.sounds).toHaveLength(before);
    await swipe(header(), 120);
    expect(r.page()).toBe("Changelog");
    // The next page's row peeks in at the side: a swipe on it is this page's.
    await swipe(r.tiles()[0]!, -120);
    expect(r.page()).toBe("Gallery");
    expect(r.ring()).toBe("card");
    // From the card, a swipe on the row takes focus into the images.
    await swipe(r.tiles()[0]!, -120);
    expect(r.ring()).toBe("image");
    expect(r.selected()).toBe(1);
    await swipe(r.tiles()[1]!, 120);

    // Full screen: swipes step and stop at the ends, taps do nothing.
    await r.click(r.tiles()[0]!);
    expect(r.fullScreen()).not.toBeNull();
    await swipe(r.fullScreen()!, -120);
    expect(r.selected()).toBe(1);
    await swipe(r.fullScreen()!, 120);
    await swipe(r.fullScreen()!, 120);
    expect(r.selected()).toBe(0);
    expect(r.page()).toBe("Gallery");
    await r.click(r.fullScreen()!.querySelector('[data-gallery-slide="0"]')!);
    expect(r.fullScreen()).not.toBeNull();
    expect(r.selected()).toBe(0);
    await r.unmount();
  });

  test("touch: a tap on the Gallery peeking in beside another page opens the Gallery page", async () => {
    const r = await render();
    await r.press(RIGHT);
    expect(r.page()).toBe("Changelog");
    await r.click(r.tiles()[0]!);
    expect(r.page()).toBe("Gallery");
    expect(r.fullScreen()).toBeNull();
    await r.press(LB);
    expect(r.page()).toBe("Changelog");
    await r.unmount();
  });

  test("a single screenshot: Left/Right turn the page from the card and ring on the image", async () => {
    const r = await render({ result: withShots(shots.slice(0, 1)) as never });
    await toImages(r);
    expect(r.tiles()).toHaveLength(1);
    expect(stageDirection!({ detail: { button: GAMEPAD.DIR_LEFT } })).toBe(false);
    expect(stageDirection!({ detail: { button: GAMEPAD.DIR_RIGHT } })).toBe(false);
    await r.press(LEFT);
    expect(r.page()).toBe("Gallery");
    await r.vertical(GAMEPAD.DIR_UP);
    await r.press(LEFT);
    expect(r.page()).toBe("Changelog");
    await r.unmount();
  });

  test("no Gallery without screenshots", async () => {
    const r = await render({ result: withShots([]) as never });
    await r.press(RIGHT);
    await r.press(RIGHT);
    expect(r.page()).toBe("Changelog");
    expect(r.tiles()).toHaveLength(0);
    await r.unmount();
  });
});
