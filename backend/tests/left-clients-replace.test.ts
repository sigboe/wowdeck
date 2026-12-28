/**
 * The records of clients a cleanup removed (LeftClients) when the card's
 * shortcut is replaced by a new one (Find WoW, #424): the same Battle.net,
 * so they are the new shortcut's.
 */

import { expect, test } from "bun:test";
import { type LeftClient, LeftClients } from "../src/wow/install/LeftClients";

const record = (appId: number, versionUid: string, extra: Partial<LeftClient> = {}): LeftClient => ({
  appId, versionUid, wowFolder: "/card/World of Warcraft", clientFolder: "_classic_era_", sharedExisted: [], agent: "left", ...extra,
});

function replaced(clients: LeftClient[], from: number[], to: number): LeftClient[] {
  let saved = clients;
  new LeftClients({ wait: async () => {}, store: { load: () => saved.map((client) => ({ ...client })), save: (next) => void (saved = next) } }).replace(from, to);
  return saved;
}

test("the removed shortcut's records are the new one's; another Battle.net's stay", () => {
  expect(replaced([record(1, "wow_classic_era"), record(9, "wow")], [1], 2)).toEqual([record(2, "wow_classic_era"), record(9, "wow")]);
});

test("of two removed shortcuts' records of one client, the one whose files are still there stays", () => {
  const files = record(1, "wow_classic_era", { filesLeft: true });
  const none = record(3, "wow_classic_era", { agent: "forgot" });

  expect(replaced([files, none], [1, 3], 2)).toEqual([{ ...files, appId: 2 }]);
  expect(replaced([none, files], [1, 3], 2)).toEqual([{ ...files, appId: 2 }]);
});
