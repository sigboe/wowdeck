/**
 * A card taken out or put back while a dialog, a picker menu or My Addons
 * is open: what's on screen follows the session (installations.changed)
 * without reopening it (#377).
 */

import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, useRef } from "react";
import { createRoot } from "react-dom/client";
import { JSDOM } from "jsdom";
import { deckyUiStub } from "./deckyUiStub";
import type { Installation, InstallationAvailability } from "./types";

/** A session holding only what these views read; `set` announces a change. */
function fakeSession() {
  let state = {
    installations: [] as Installation[],
    selectedId: "i1" as string | null,
    addons: [] as { providerId?: string | null }[],
    recoveryRequired: {},
  };
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    subscribe: (fn: () => void) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    set(patch: Partial<typeof state>) {
      state = { ...state, ...patch };
      for (const fn of [...listeners]) fn();
    },
  };
}
const session = fakeSession();

mock.module("@decky/api", () => ({ toaster: { toast: () => {} } }));
mock.module("@decky/ui", () => deckyUiStub);
mock.module("./session", () => ({ activeInstallationId: () => "", addonSession: session }));

const { LiveOptionLabel } = await import("./components/InstallationSelect");
const { InstallationDetailsModal } = await import("./components/InstallationDetailsModal");
const { useUnavailableSwapFocus } = await import("./components/UnavailableNotice");
const { rememberFocus, rememberedFocus, resetFocusMemory } = await import("./focusMemory");

const dom = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true });
const env = globalThis as {
  window?: unknown;
  document?: unknown;
  IS_REACT_ACT_ENVIRONMENT?: boolean;
};
const old = { window: env.window, document: env.document };
beforeAll(() => {
  env.window = dom.window;
  env.document = dom.window.document;
  env.IS_REACT_ACT_ENVIRONMENT = true;
});
afterAll(() => {
  env.window = old.window;
  env.document = old.document;
  delete env.IS_REACT_ACT_ENVIRONMENT;
  dom.window.close();
});

const retail = (availability: InstallationAvailability) =>
  ({
    id: "i1",
    displayName: "Retail",
    selected: true,
    hidden: false,
    autoUpdateEnabled: true,
    path: "/run/media/deck/card/World of Warcraft/_retail_",
    version: "11.0.0.1",
    clientName: "Retail",
    source: "auto",
    availability,
  }) as unknown as Installation;

async function render(node: React.ReactNode) {
  const container = dom.window.document.createElement("div");
  dom.window.document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(node));
  return {
    container,
    unmount: () =>
      act(async () => {
        root.unmount();
        container.remove();
      }),
  };
}

beforeEach(() => {
  session.set({ installations: [], selectedId: "i1", addons: [] });
});

describe("a card out or back while it's open", () => {
  test("an open picker menu's label gains and loses its tag", async () => {
    session.set({ installations: [retail("available")] });
    const { container, unmount } = await render(
      <LiveOptionLabel installation={retail("available")} session={session as never} />,
    );
    expect(container.textContent).toBe("Retail");
    await act(async () => session.set({ installations: [retail("notInserted")] }));
    expect(container.textContent).toBe("RetailNot inserted");
    await act(async () => session.set({ installations: [retail("available")] }));
    expect(container.textContent).toBe("Retail");
    await unmount();
  });

  test("installation details opened with the card out shows its addons once it's back", async () => {
    session.set({ installations: [retail("notInserted")] });
    const { container, unmount } = await render(
      <InstallationDetailsModal
        installation={retail("notInserted")}
        counts={{ installed: 0, managed: 0 }}
        actions={{
          onUpdate: async () => retail("available"),
          onRescan: () => {},
          onRemove: () => {},
          recoveryRequired: false,
        }}
      />,
    );
    expect(container.textContent).toContain("Not available until the card is back");
    await act(async () =>
      session.set({
        installations: [retail("available")],
        addons: [{ providerId: "curseforge" }, { providerId: null }],
      }),
    );
    expect(container.textContent).not.toContain("Not available until the card is back");
    expect(container.textContent).toContain("2 installed, 1 managed");
    await unmount();
  });
});

describe("My Addons swapping its list for the notice", () => {
  let listRestores: boolean[] = [];
  function Panel({ out }: { out: boolean }) {
    const ref = useRef<HTMLDivElement>(null);
    listRestores.push(useUnavailableSwapFocus("qam.installed", ref, out));
    return <div ref={ref} />;
  }

  test("a panel opened after the card came back lands on the row left, not the notice", async () => {
    resetFocusMemory(() => 0);
    rememberFocus("qam.installed", "addon:42");
    const first = createRoot(
      dom.window.document.body.appendChild(dom.window.document.createElement("div")),
    );
    await act(async () => first.render(<Panel out={false} />));
    await act(async () => first.render(<Panel out={true} />));
    rememberFocus("qam.installed", "unavailableNotice");
    // The QAM closes on the notice; the card comes back; the QAM opens.
    await act(async () => first.unmount());
    const second = createRoot(
      dom.window.document.body.appendChild(dom.window.document.createElement("div")),
    );
    await act(async () => second.render(<Panel out={false} />));
    expect(rememberedFocus("qam.installed")).toBe("addon:42");
    await act(async () => second.unmount());
  });

  test("the list restores its row when the panel opens, not when a card swap brings it back", async () => {
    resetFocusMemory(() => 0);
    listRestores = [];
    const root = createRoot(
      dom.window.document.body.appendChild(dom.window.document.createElement("div")),
    );
    await act(async () => root.render(<Panel out={false} />));
    expect(listRestores[listRestores.length - 1]).toBe(true);
    await act(async () => root.render(<Panel out={true} />));
    await act(async () => root.render(<Panel out={false} />));
    expect(listRestores[listRestores.length - 1]).toBe(false);
    await act(async () => root.unmount());
  });

  test("the row the player left is remembered again when the list comes back", async () => {
    resetFocusMemory(() => 0);
    rememberFocus("qam.installed", "addon:42");
    const root = createRoot(
      dom.window.document.body.appendChild(dom.window.document.createElement("div")),
    );
    await act(async () => root.render(<Panel out={false} />));
    await act(async () => root.render(<Panel out={true} />));
    // Out: the player moves onto the notice.
    rememberFocus("qam.installed", "unavailableNotice");
    // Back: the notice is gone, so the remembered row is the one left before.
    await act(async () => root.render(<Panel out={false} />));
    expect(rememberedFocus("qam.installed")).toBe("addon:42");
    await act(async () => root.unmount());
  });
});
