/**
 * What an availability flip starts (GLOSSARY: Unavailable installation,
 * #377): the list announced once per change in what it says, and the work
 * a returning folder makes up for. The follow-up on its own, with a list
 * the test flips.
 */

import { expect, test } from "bun:test";
import type { Installation, InstallationAvailability } from "../src/api/contracts";
import { AvailabilityFollowUp } from "../src/wow/installation/AvailabilityFollowUp";
import type { WowInstallation } from "../src/wow/models";

const CARD = { id: "card", displayName: "Retail" } as WowInstallation;

function fixture() {
  let availability: InstallationAvailability = "available";
  const announced: InstallationAvailability[] = [];
  const caughtUp: string[] = [];
  const followUp = new AvailabilityFollowUp({
    listed: async () => [{ id: CARD.id, availability } as Installation],
    announce: (installations) => announced.push(installations[0]!.availability),
    catchUp: async (installation) => {
      caughtUp.push(installation.id);
    },
  });
  return {
    followUp,
    announced,
    caughtUp,
    flip(to: InstallationAvailability) {
      availability = to;
      followUp.flipped(CARD, to);
    },
  };
}

test("flips together announce the list once", async () => {
  const f = fixture();
  f.flip("notInserted");
  f.flip("notInserted");
  await f.followUp.settled();
  expect(f.announced).toEqual(["notInserted"]);
});

test("a flip that lands while an announcement is finishing is announced", async () => {
  // However many microtasks the first announcement has run, the second flip
  // reaches the frontend: none falls between the last read and the end.
  for (let ticks = 0; ticks < 12; ticks++) {
    const f = fixture();
    f.flip("notInserted");
    for (let i = 0; i < ticks; i++) await Promise.resolve();
    f.flip("available");
    await f.followUp.settled();
    expect({ ticks, last: f.announced.at(-1) }).toEqual({ ticks, last: "available" });
  }
});

test("a folder back starts its catch-up; one going out doesn't", async () => {
  const f = fixture();
  f.flip("notInserted");
  await f.followUp.settled();
  expect(f.caughtUp).toEqual([]);
  f.flip("available");
  await f.followUp.settled();
  expect(f.caughtUp).toEqual([CARD.id]);
});
