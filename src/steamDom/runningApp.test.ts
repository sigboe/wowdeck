import { afterEach, expect, test } from "bun:test";
import { switchToRunningApp } from "./runningApp";

const saved = Object.getOwnPropertyDescriptor(globalThis, "window");

afterEach(() => {
  if (saved) Object.defineProperty(globalThis, "window", saved);
  else Reflect.deleteProperty(globalThis, "window");
});

function withStore(store: unknown) {
  Object.defineProperty(globalThis, "window", {
    value: { SteamUIStore: store },
    configurable: true,
  });
}

test("switches to the running app the way Steam's game switcher does", () => {
  const calls: unknown[][] = [];
  withStore({
    RunningApps: [{ appid: 7 }],
    SetRunningApp: (appid: number) => calls.push(["SetRunningApp", appid]),
    NavigateToRunningApp: (replace: boolean) => calls.push(["NavigateToRunningApp", replace]),
  });

  expect(switchToRunningApp(7)).toBe(true);
  expect(calls).toEqual([
    ["SetRunningApp", 7],
    ["NavigateToRunningApp", false],
  ]);
});

test("does nothing when the app isn't running", () => {
  const calls: unknown[] = [];
  withStore({
    RunningApps: [{ appid: 8 }],
    SetRunningApp: () => calls.push("set"),
    NavigateToRunningApp: () => calls.push("navigate"),
  });

  expect(switchToRunningApp(7)).toBe(false);
  expect(calls).toEqual([]);
});

test("returns false when Steam's store lacks the calls", () => {
  withStore({ RunningApps: [{ appid: 7 }] });
  expect(switchToRunningApp(7)).toBe(false);

  withStore(undefined);
  expect(switchToRunningApp(7)).toBe(false);
});
