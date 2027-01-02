import { expect, test } from "bun:test";
import { myAddonsFirstStop } from "./myAddonsFirstStop";

test.each([
  [
    "Update all when it can be used",
    { updateAll: true, listKnown: true, reading: false },
    "updateAll",
  ],
  [
    "Update all also before the list is read",
    { updateAll: true, listKnown: false, reading: true },
    "updateAll",
  ],
  [
    "nothing yet while the list decides about Update all",
    { updateAll: false, listKnown: false, reading: true },
    null,
  ],
  ["the filter while a check runs", { updateAll: false, listKnown: true, reading: true }, "filter"],
  ["Check for updates otherwise", { updateAll: false, listKnown: true, reading: false }, "refresh"],
] as const)("My Addons starts on %s", (_, state, stop) => {
  expect(myAddonsFirstStop(state)).toBe(stop);
});
