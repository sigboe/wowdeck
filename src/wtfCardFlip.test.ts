/**
 * A card out or back (installations.changed): the settings-backup lists
 * read while it flipped are read again at once, so Options doesn't show
 * "No WTF folder yet" until the next poll.
 */

import { expect, mock, test } from "bun:test";
import type { Installation, InstallationAvailability } from "./types";
import { connectEngine } from "./engineLink";
import { createFakeEngine } from "./testSupport/fakeEngine";

mock.module("@decky/api", () => ({ toaster: { toast: () => {} } }));

const retail = (availability: InstallationAvailability) =>
  ({
    id: "i1",
    displayName: "Retail",
    selected: true,
    hidden: false,
    availability,
  }) as Installation;

const fake = createFakeEngine({
  "wtf.list": {
    wtfExists: true,
    backupDir: "/backups",
    dirAvailable: true,
    backups: [],
    totalBackupBytes: 0,
    gameRunning: "not_running",
    job: null,
  },
  "wtf.copySources": { dirAvailable: true, sources: [], gameRunning: "not_running" },
});
connectEngine(fake);
const { addonSession } = await import("./session");
const { wtfLifecycle } = await import("./wtfSession");

const reads = (method: string) => fake.calls.filter((c) => c.method === method).length;
const drain = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

test("a card that flips has its backup list and the copy sources read again", async () => {
  addonSession.installationsChanged([retail("available")]);
  const stop = wtfLifecycle.backupList.subscribe("i1", () => {});
  const stopSources = wtfLifecycle.copySources.subscribe("i1", () => {});
  await drain();
  const lists = reads("wtf.list");
  const sources = reads("wtf.copySources");

  addonSession.installationsChanged([retail("notInserted")]);
  await drain();
  expect(reads("wtf.list")).toBe(lists + 1);
  expect(reads("wtf.copySources")).toBe(sources + 1);

  // A new list that flips nothing reads nothing.
  addonSession.installationsChanged([{ ...retail("notInserted"), displayName: "Retail" }]);
  await drain();
  expect(reads("wtf.list")).toBe(lists + 1);
  stop();
  stopSources();
});
