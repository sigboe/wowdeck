import { afterEach, beforeEach, expect, jest, mock, test } from "bun:test";
import { JSDOM } from "jsdom";
import { deckyUiStub } from "./deckyUiStub";
import { createSteamFocus, type SteamFocus } from "./testSupport/steamFocus";

/*
 * A dialog or menu opened over another one shows what has focus (#568).
 * Steam's side is testSupport/steamFocus.ts.
 */

let steam: SteamFocus;
/** What Steam opens on `showModal` or `showContextMenu`. */
let opens: () => void = () => {};
mock.module("@decky/ui", () => ({
  ...deckyUiStub,
  getFocusNavController: () => steam.controller,
  showModal: (...args: unknown[]) => {
    opens();
    return { args, Close: () => {} };
  },
  showContextMenu: (...args: unknown[]) => {
    opens();
    return { args };
  },
}));
const { focusNextPopup, showContextMenu, showModal } = await import("./popupFocus");

const MENU = `<div class="Focusable" tabindex="-1"><div id="stable" class="Focusable" tabindex="-1"></div>
  <div id="beta" class="Focusable" tabindex="-1" aria-selected="true"></div></div>`;
const DIALOG = `<input id="name" class="Focusable" tabindex="0"><button id="add" class="Focusable"></button>`;
const DETAILS = `<div id="details" class="Focusable" tabindex="0"></div>`;

let dom: JSDOM;
beforeEach(() => {
  jest.useFakeTimers();
  dom = new JSDOM("");
  steam = createSteamFocus(dom.window.document);
  steam.open("ModalDialogOverlay_Modal_5", DETAILS, "#details");
});
afterEach(() => {
  jest.advanceTimersByTime(10_000);
  jest.useRealTimers();
  opens = () => {};
  dom.window.close();
});
const ring = () => steam.ring()?.id ?? null;
const wait = (ms = 500) => void jest.advanceTimersByTime(ms);

test("a menu that opens with no focus gets it on the entry Steam picked", () => {
  dom.window.document.getElementById("details")!.focus();
  opens = () => {
    steam.open("ModalDialogOverlay_Modal_6", MENU, "#beta");
    steam.setActive(false);
  };
  showContextMenu(null);
  expect(ring()).toBeNull();
  wait();
  expect(ring()).toBe("beta");
});

test("the entry marked as chosen gets focus when Steam has picked none", () => {
  opens = () => {
    steam.open("ModalDialogOverlay_Modal_6", MENU);
    steam.setActive(false);
  };
  showContextMenu(null);
  wait();
  expect(ring()).toBe("beta");
});

test("a dialog with nothing chosen starts on its first control", () => {
  opens = () => void steam.open("ModalDialogOverlay_Modal_6", DIALOG);
  showModal(null);
  wait();
  expect(ring()).toBe("name");
});

test("an entry that already has focus keeps it", () => {
  opens = () => void steam.open("ModalDialogOverlay_Modal_6", MENU, "#stable");
  showContextMenu(null);
  // Steam can leave the page itself without a focused element.
  expect(dom.window.document.activeElement).toBe(dom.window.document.body);
  const focus = jest.spyOn(dom.window.HTMLElement.prototype, "focus");
  wait(5000);
  expect(ring()).toBe("stable");
  expect(focus).not.toHaveBeenCalled();
});

test("focus that Steam's window loses just after the opening comes back", () => {
  opens = () => void steam.open("ModalDialogOverlay_Modal_6", MENU, "#stable");
  showContextMenu(null);
  wait(200);
  steam.setActive(false);
  wait();
  expect(ring()).toBe("stable");
});

test("a control that appears late gets focus once it is there", () => {
  let dialog!: HTMLElement;
  opens = () => {
    dialog = steam.open("ModalDialogOverlay_Modal_6", "<p>Loading…</p>");
    steam.setActive(false);
  };
  showModal(null);
  wait(1000);
  expect(ring()).toBeNull();
  dialog.innerHTML = DIALOG;
  wait();
  expect(ring()).toBe("name");
});

test("a popup that closes first leaves focus where it is", () => {
  opens = () => {
    steam.open("ModalDialogOverlay_Modal_6", MENU, "#beta");
    steam.setActive(false);
  };
  showContextMenu(null);
  steam.close();
  const focus = jest.spyOn(dom.window.HTMLElement.prototype, "focus");
  wait(5000);
  expect(focus).not.toHaveBeenCalled();
});

test("it gives up after two seconds", () => {
  let dialog!: HTMLElement;
  opens = () => {
    dialog = steam.open("ModalDialogOverlay_Modal_6", "");
    steam.setActive(false);
  };
  showModal(null);
  wait(2500);
  dialog.innerHTML = DIALOG;
  wait(5000);
  expect(ring()).toBeNull();
});

test("the panel Steam passes through on the way to the popup gets no focus", () => {
  const panel = () => dom.window.document.getElementById("row");
  opens = () => {
    steam.open("QuickAccess-NA", `<div id="row" class="Focusable" tabindex="0"></div>`, "#row");
    steam.setActive(false);
  };
  showContextMenu(null);
  const focus = jest.spyOn(panel()!, "focus");
  wait(300);
  expect(focus).not.toHaveBeenCalled();
  steam.open("ModalDialogOverlay_Modal_6", MENU, "#beta");
  wait();
  expect(ring()).toBe("beta");
});

test("an entry the page already counts as focused gets Steam's focus too", () => {
  opens = () => {
    steam.open("ModalDialogOverlay_Modal_6", MENU, "#beta");
    dom.window.document.getElementById("beta")!.focus();
    steam.setActive(false);
  };
  showContextMenu(null);
  wait();
  expect(ring()).toBe("beta");
});

test("a dialog opened from a menu gets focus after the dialog in between had it", () => {
  steam.open("ModalDialogOverlay_Modal_6", MENU, "#beta");
  opens = () => {
    steam.close();
    steam.setActive(false);
  };
  showModal(null);
  wait(300);
  steam.setActive(false);
  steam.open("ModalDialogOverlay_Modal_7", DIALOG, "#name");
  wait();
  expect(ring()).toBe("name");
});

test("without Steam's focus navigation the popup opens as before", () => {
  const { controller } = steam;
  steam.controller = undefined;
  let opened = 0;
  opens = () => void opened++;
  expect(showModal(<never>"dialog", undefined, { strTitle: "Name" })).toMatchObject({
    args: ["dialog", undefined, { strTitle: "Name" }],
  });
  focusNextPopup();
  wait(5000);
  expect(opened).toBe(1);
  steam.controller = controller;
});

test("after a Steam update that hides its focus state, what has focus keeps it", () => {
  // No active tree to ask for: whether anything has focus can't be told.
  const { controller } = steam;
  steam.controller = { ...(controller as object), GetActiveNavTree: undefined };
  opens = () => void steam.open("ModalDialogOverlay_Modal_6", MENU, "#stable");
  showContextMenu(null);
  const focus = jest.spyOn(dom.window.HTMLElement.prototype, "focus");
  wait(5000);
  expect(focus).not.toHaveBeenCalled();
});

test("focus is told by the page while Steam's window is active and its marks are gone", () => {
  let menu!: HTMLElement;
  opens = () => {
    menu = steam.open("ModalDialogOverlay_Modal_6", MENU);
    menu.querySelector<HTMLElement>("#stable")!.focus();
    steam.loseMarks();
  };
  showContextMenu(null);
  wait(5000);
  expect(dom.window.document.activeElement?.id).toBe("stable");
});
