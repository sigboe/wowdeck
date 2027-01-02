/// <reference types="bun-types" />
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { JSDOM } from "jsdom";
import { act, type ReactElement, type ReactNode, type Ref } from "react";
import { createRoot, type Root } from "react-dom/client";
import { deckyUiStub } from "./deckyUiStub";
import { connectEngine } from "./engineLink";
import { createFakeEngine } from "./testSupport/fakeEngine";

/**
 * Options › Updates › Previous versions (#207): one row whose description
 * sums up retention and space used, opening a modal with the toggle, the
 * space and Clear. The panel is torn down while the modal is open (G4), so
 * the tests unmount it the same way and check what it shows on return.
 */

mock.module("@decky/api", () => ({
  toaster: { toast: () => {} },
  openFilePicker: () => {},
  FileSelectionType: { FILE: 0, FOLDER: 1 },
}));

let modals: ReactElement[] = [];
/** An element of the window the controller is in; null for the one under test. */
let controllerIn: HTMLElement | null = null;
mock.module("@decky/ui", () => ({
  ...deckyUiStub,
  getFocusNavController: () => ({
    GetActiveNavTree: () => controllerIn && { m_Root: { m_element: controllerIn } },
  }),
  // Steam's gamepad focus reaches focus memory as a DOM focus here.
  Focusable: ({
    children,
    ref,
    onGamepadFocus,
  }: {
    children: ReactNode;
    ref: Ref<HTMLDivElement>;
    onGamepadFocus?: () => void;
  }) => (
    <div ref={ref} onFocus={onGamepadFocus}>
      {children}
    </div>
  ),
  // A focusable Field is a Steam navigation node that takes focus.
  Field: ({
    label,
    disabled,
    description,
    focusable,
    onClick,
    onOKActionDescription,
    onGamepadFocus,
    onGamepadBlur,
    children,
  }: {
    label?: ReactNode;
    disabled?: boolean;
    description?: ReactNode;
    focusable?: boolean;
    onClick?: () => void;
    onOKActionDescription?: string;
    onGamepadFocus?: () => void;
    onGamepadBlur?: () => void;
    children?: ReactNode;
  }) => (
    <div
      className={focusable ? "Focusable" : undefined}
      tabIndex={focusable ? -1 : undefined}
      role={focusable ? "button" : undefined}
      aria-label={String(label)}
      onClick={disabled ? undefined : onClick}
      onFocus={onGamepadFocus}
      onBlur={onGamepadBlur}
      data-disabled={disabled ? "true" : undefined}
      data-a-label={onOKActionDescription}
    >
      <i>{description}</i>
      {children}
    </div>
  ),
  ToggleField: ({
    label,
    checked,
    disabled,
    onChange,
  }: {
    label?: string;
    checked: boolean;
    disabled?: boolean;
    onChange: (on: boolean) => void;
  }) => (
    <input
      type="checkbox"
      className="Focusable"
      tabIndex={-1}
      aria-label={label}
      checked={checked}
      disabled={disabled}
      onChange={(e) => onChange(e.currentTarget.checked)}
    />
  ),
  showModal: (element: ReactElement) => {
    modals.push(element);
    return { Close: () => {} };
  },
}));

let stored = { loaded: true, settings: { autoUpdate: true, keepPreviousVersions: true } };
const settingsListeners = new Set<() => void>();
const saved: object[] = [];
mock.module("./settings", () => ({
  settingsStore: {
    get: () => stored,
    subscribe: (l: () => void) => {
      settingsListeners.add(l);
      return () => settingsListeners.delete(l);
    },
    save: async (patch: object) => {
      saved.push(patch);
      stored = { loaded: true, settings: { ...stored.settings, ...patch } };
      for (const l of settingsListeners) l();
      return true;
    },
  },
}));

const selfUpdate = { info: null, prState: null, checking: false };
mock.module("./selfUpdate", () => ({
  selfUpdateStore: {
    get: () => selfUpdate,
    subscribe: () => () => {},
    refresh: async () => {},
  },
}));

let usage = { bytes: 12_000_000, count: 4 };
let statusFails = false;
/** What `rollback.clear` waits for, when a test looks at it while it runs. */
let clearGate: Promise<void> | null = null;

const fake = createFakeEngine({
  "rollback.status": async () => {
    if (statusFails) throw new Error("Unavailable");
    return usage;
  },
  "rollback.clear": async () => {
    await clearGate;
    usage = { bytes: 0, count: 0 };
    return usage;
  },
});
connectEngine(fake);
const calls = fake.calls;

const toasts: string[] = [];
mock.module("./toast", () => ({
  pluginToast: (title: string) => toasts.push(title),
  toastError: (title: string) => toasts.push(title),
}));

const { resetPreviousVersions } = await import("./previousVersionsUsage");
const { UpdatesSection } = await import("./components/settings/UpdatesSection");
const { resetFocusMemory } = await import("./focusMemory");
const { useRestoreFocus } = await import("./components/FocusSlot");
const { VIEW } = await import("./components/settings/common");

/** The section as Options mounts it: Options restores the remembered row (S21). */
function Options() {
  useRestoreFocus(VIEW);
  return <UpdatesSection />;
}

const dom = new JSDOM('<div id="panel"></div><div id="modal"></div>');
const doc = dom.window.document;
const env = globalThis as unknown as {
  window?: unknown;
  document?: unknown;
  IS_REACT_ACT_ENVIRONMENT?: boolean;
};
const old = { window: env.window, document: env.document };
let panel: Root | null = null;
let modal: Root | null = null;

beforeAll(() => {
  env.window = dom.window;
  env.document = doc;
  env.IS_REACT_ACT_ENVIRONMENT = true;
});
afterAll(() => {
  env.window = old.window;
  env.document = old.document;
  delete env.IS_REACT_ACT_ENVIRONMENT;
  dom.window.close();
});

const openPanel = async () => {
  panel = createRoot(doc.getElementById("panel")!);
  await act(async () => panel!.render(<Options />));
};
const closePanel = async () => {
  await act(async () => panel?.unmount());
  panel = null;
};
const closeModal = async () => {
  await act(async () => modal?.unmount());
  modal = null;
};

beforeEach(async () => {
  resetFocusMemory(() => 0);
  resetPreviousVersions();
  statusFails = false;
  clearGate = null;
  controllerIn = null;
  modals = [];
  saved.length = 0;
  calls.length = 0;
  toasts.length = 0;
  usage = { bytes: 12_000_000, count: 4 };
  stored = { loaded: true, settings: { autoUpdate: true, keepPreviousVersions: true } };
  await openPanel();
});
afterEach(async () => {
  await closeModal();
  await closePanel();
});

const row = () => doc.querySelector<HTMLElement>('#panel [aria-label="Previous versions"]');
const summary = () => row()?.querySelector("i")?.textContent;

/** Press A on the row: Decky tears the panel down and shows the modal. */
const openModal = async () => {
  await act(async () => row()!.click());
  expect(modals).toHaveLength(1);
  await closePanel();
  modal = createRoot(doc.getElementById("modal")!);
  await act(async () => modal!.render(modals[0]));
};
const inModal = (label: string) => doc.querySelector<HTMLElement>(`#modal [aria-label="${label}"]`);
const clearButton = () => inModal("Clear previous versions");

describe("Previous versions row (#207)", () => {
  test("one row sums up retention and space; the two old rows are gone", () => {
    expect(summary()).toBe("On · 12 MB for 4 addons");
    expect(doc.querySelector('#panel [aria-label="Keep previous versions"]')).toBeNull();
    expect(doc.querySelector('#panel [aria-label="Previous versions kept"]')).toBeNull();
  });

  test("says Off when retention is off and nothing is kept", async () => {
    await closePanel();
    stored = { loaded: true, settings: { autoUpdate: true, keepPreviousVersions: false } };
    usage = { bytes: 0, count: 0 };
    await openPanel();
    expect(summary()).toBe("Off");
  });

  test("the modal holds the toggle, the space used and Clear", async () => {
    await openModal();
    const toggle = inModal("Keep previous versions") as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    expect(inModal("Space used")?.textContent).toContain("12 MB for 4 addons");
    expect(clearButton()?.getAttribute("data-disabled")).toBeNull();
  });

  test("turning retention off saves the setting and the row says so on return", async () => {
    usage = { bytes: 0, count: 0 };
    await closePanel();
    await openPanel();
    await openModal();
    await act(async () => (inModal("Keep previous versions") as HTMLInputElement).click());
    expect(saved).toEqual([{ keepPreviousVersions: false }]);
    await closeModal();
    await openPanel();
    expect(summary()).toBe("Off");
  });

  test("Clear empties the kept versions, then stays disabled; the row refreshes", async () => {
    await openModal();
    await act(async () => clearButton()!.click());
    expect(calls.map((c) => c.method)).toContain("rollback.clear");
    expect(toasts).toEqual(["Previous versions cleared"]);
    expect(inModal("Space used")?.textContent).toContain("None kept");
    expect(clearButton()?.getAttribute("data-disabled")).toBe("true");
    await closeModal();
    await openPanel();
    expect(summary()).toBe("On · None kept");
  });

  test("Clear is disabled when nothing is kept", async () => {
    usage = { bytes: 0, count: 0 };
    await closePanel();
    await openPanel();
    await openModal();
    expect(clearButton()?.getAttribute("data-disabled")).toBe("true");
  });

  test("a failed usage load shows an error and can be retried", async () => {
    statusFails = true;
    await openModal();
    expect(doc.getElementById("modal")!.textContent).toContain("Couldn't load previous versions");
    expect(clearButton()?.getAttribute("data-disabled")).toBe("true");
    statusFails = false;
    const retry = inModal("Try again")!;
    await act(async () => retry.click());
    expect(inModal("Space used")?.textContent).toContain("12 MB for 4 addons");
  });

  test("closing the modal puts focus back on Previous versions", async () => {
    await openModal();
    await closeModal();
    await openPanel();
    expect(doc.activeElement).toBe(row());
  });
});

describe("the controller on Clear (#553)", () => {
  const openModalWith = async (kept: { bytes: number; count: number }) => {
    usage = kept;
    await closePanel();
    await openPanel();
    await openModal();
  };
  const clearRow = () =>
    inModal("Clear previous versions") ?? inModal("Clearing previous versions…");
  /** What A does on Clear, as the footer names it; null when the D-pad skips the row. */
  const stop = () => {
    const row = clearRow()!;
    return row.matches(".Focusable[tabindex]") ? (row.getAttribute("data-a-label") ?? "") : null;
  };
  /** Press A on Clear; the returned function lets the engine finish. */
  const pressClear = async () => {
    let finish!: () => void;
    let fail!: (e: Error) => void;
    clearGate = new Promise((resolve, reject) => {
      finish = resolve;
      fail = reject;
    });
    await act(async () => clearRow()!.focus());
    await act(async () => clearRow()!.click());
    return {
      finish: () => act(async () => finish()),
      fail: () => act(async () => fail(new Error("Unavailable"))),
    };
  };

  test("nothing kept: the D-pad skips it", async () => {
    await openModalWith({ bytes: 0, count: 0 });
    expect(stop()).toBeNull();
  });

  test("something kept: it takes focus and A is named Clear", async () => {
    await openModalWith({ bytes: 12_000_000, count: 4 });
    expect(stop()).toBe("Clear");
  });

  test("while clearing it keeps focus, and A has no name and does nothing", async () => {
    await openModal();
    const clear = await pressClear();
    expect(inModal("Clearing previous versions…")).not.toBeNull();
    expect(doc.activeElement).toBe(clearRow());
    expect(stop()).toBe("");
    await act(async () => clearRow()!.click());
    expect(calls.filter((c) => c.method === "rollback.clear")).toHaveLength(1);
    await clear.finish();
  });

  test("after clearing focus moves to the row above, and the D-pad skips Clear", async () => {
    await openModal();
    await (await pressClear()).finish();
    expect(doc.activeElement).toBe(inModal("Keep previous versions"));
    expect(stop()).toBeNull();
  });

  test("a player who left Clear while it ran stays where they are", async () => {
    await openModal();
    const clear = await pressClear();
    const close = [...doc.querySelectorAll<HTMLElement>("#modal button")].find(
      (b) => b.textContent === "Close",
    )!;
    await act(async () => close.focus());
    await clear.finish();
    expect(doc.activeElement).toBe(close);
    expect(stop()).toBeNull();
  });

  test("a Clear that fails keeps focus and can be pressed again", async () => {
    await openModal();
    await (await pressClear()).fail();
    expect(toasts).toEqual(["Couldn't clear"]);
    expect(doc.activeElement).toBe(clearRow());
    expect(stop()).toBe("Clear");
  });

  test("the controller in another window by then, such as the Quick Access menu, stays there", async () => {
    await openModal();
    const clear = await pressClear();
    controllerIn = new JSDOM("").window.document.body;
    await clear.finish();
    expect(doc.activeElement).toBe(clearRow());
  });
});
