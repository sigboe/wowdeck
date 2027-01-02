/**
 * LeftClients' ask to the Agent to forget a client, which removes the client
 * folder: never for a drive nobody could look at before the Agent started.
 */

import { expect, test } from "bun:test";
import { type LeftClient, LeftClients } from "../src/wow/install/LeftClients";

test("a drive that wasn't there before the Agent start, and is by the ask, isn't asked about: its client may be finished elsewhere", async () => {
  let saved: LeftClient[] = [
    { appId: 1, versionUid: "wow_classic_era", wowFolder: "/drive/World of Warcraft", clientFolder: "_classic_era_", sharedExisted: [], agent: "left", filesystem: "1A2B-3C4D" },
  ];
  let there = false;
  const asked: string[] = [];
  const left = new LeftClients({
    wait: async () => {},
    store: { load: () => structuredClone(saved), save: (next) => void (saved = next) },
    onItsDrive: async () => there,
  });

  await left.check(1);
  there = true;
  const held = await left.forget(1, async (_method, path) => (asked.push(path), { status: 404, body: "" }), null, async () => true);

  expect(asked).toEqual([]);
  expect(held).toEqual([]);
  expect(saved).toMatchObject([{ agent: "left" }]);

  // Looked at before the next start, it is asked about.
  await left.check(1);
  await left.forget(1, async (_method, path) => (asked.push(path), { status: 200, body: '{"error":2421}' }), null, async () => true);
  expect(asked).toEqual(["/uninstall"]);
});
