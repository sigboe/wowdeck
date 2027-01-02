/// <reference types="bun-types" />
import { describe, expect, test } from "bun:test";
import {
  checkFailureToast,
  dayAndTime,
  dayMonth,
  formatBytes,
  formatMoney,
  moneyParts,
  formatWhen,
  importResultLine,
  lastAutoUpdateLine,
  plural,
  updateAllRow,
  updateAllToast,
} from "./text";
import type { SourceCheckFailureReason } from "../backend/src/api/contracts";
import type { OperationResult, UpdateAllProgress } from "./types";

describe("copy helpers (C02, C10)", () => {
  test("plural", () => {
    expect(plural(1, "addon")).toBe("1 addon");
    expect(plural(3, "addon")).toBe("3 addons");
    expect(plural(2, "installation")).toBe("2 installations");
    expect(plural(0, "update")).toBe("0 updates");
  });
  test("dayMonth", () => {
    const now = new Date(2026, 9, 16);
    expect(dayMonth(new Date(2026, 9, 4), now)).toBe("4 Oct");
    expect(dayMonth(new Date(2024, 2, 31), now)).toBe("31 Mar 2024");
  });
  test("dayAndTime", () => {
    const now = new Date(2026, 9, 16, 15, 0).getTime();
    expect(dayAndTime(new Date(2026, 9, 16, 14, 32).getTime(), now)).toBe("today at 14:32");
    expect(dayAndTime(new Date(2026, 9, 15, 9, 5).getTime(), now)).toBe("yesterday at 09:05");
    expect(dayAndTime(new Date(2026, 9, 1, 8, 0).getTime(), now)).toBe("1 Oct at 08:00");
  });
  test("formatBytes", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(999)).toBe("999 B");
    expect(formatBytes(1500)).toBe("1.5 KB");
    expect(formatBytes(38_000_000)).toBe("38 MB");
    expect(formatBytes(1_460_000)).toBe("1.5 MB");
    expect(formatBytes(2_000_000_000)).toBe("2 GB");
    expect(formatBytes(-1)).toBe("—");
  });
  test("formatBytes rounding up, for a figure that must never read lower than it is", () => {
    expect(formatBytes(5_502_694_804, "up")).toBe("5.6 GB");
    expect(formatBytes(144_363_088_115, "up")).toBe("145 GB");
    expect(formatBytes(5_000_000_000, "up")).toBe("5 GB");
    expect(formatBytes(9_960_000_000, "up")).toBe("10 GB");
    expect(formatBytes(999, "up")).toBe("999 B");
  });
  test("formatWhen", () => {
    const now = Date.UTC(2026, 9, 14, 12, 0, 0);
    expect(formatWhen(now - 10_000, now)).toBe("just now");
    expect(formatWhen(now - 5 * 60_000, now)).toBe("5 minutes ago");
    expect(formatWhen(now - 3 * 3600_000, now)).toBe("3 hours ago");
    expect(formatWhen(now - 30 * 3600_000, now)).toBe("yesterday");
    expect(formatWhen(now - 4 * 86400_000, now)).toBe("4 days ago");
    expect(formatWhen(now - 20 * 86400_000, now)).toBe("24 Sep");
    expect(formatWhen(now + 3_600_000, now)).toBe("14 Oct"); // clock skew: never "-1 hours ago"
  });
});

describe("checkFailureToast (#398, C01, C05)", () => {
  const failure = (providerId: string, addons: number, reason: SourceCheckFailureReason) => ({
    installationId: "i1",
    providerId,
    addons,
    reason,
  });

  test("names each source once with its reason in words, never an HTTP code", () => {
    expect(
      checkFailureToast([
        failure("Curse", 4, "rate_limited"),
        failure("Curse", 2, "rate_limited"),
        failure("GitHub", 1, "server"),
        failure("WowInterface", 1, "error"),
      ]),
    ).toEqual([
      "Couldn't check 8 addons for updates",
      "CurseForge is busy · GitHub had a problem · Something went wrong with WoWInterface · Try again later",
    ]);
  });

  test("no connection at all says to check it", () => {
    expect(checkFailureToast([failure("Curse", 1, "offline")])).toEqual([
      "Couldn't check 1 addon for updates",
      "Couldn't reach CurseForge · Check your internet connection",
    ]);
  });

  test("keeps what the check found", () => {
    expect(checkFailureToast([failure("Curse", 6, "timeout")], "2 addon updates")[1]).toBe(
      "CurseForge timed out · 2 addon updates · Try again later",
    );
  });
});

describe("updateAllToast (C11)", () => {
  const ops = (...statuses: string[]) =>
    statuses.map((status) => ({ status, error: null }) as unknown as OperationResult);
  test("what happened to how many", () => {
    expect(updateAllToast(ops("updated", "updated", "updated"))).toEqual(["Updated 3 addons", ""]);
    expect(updateAllToast(ops("updated", "failed", "failed", "current"))).toEqual([
      "Updated 1 addon",
      "2 addons couldn't be updated.",
    ]);
    expect(updateAllToast(ops("failed"))).toEqual(["Couldn't update 1 addon", ""]);
    expect(updateAllToast(ops("current"))).toEqual(["All addons are up to date", ""]);
    expect(updateAllToast([{ ...ops("updated")[0]!, cleanupWarning: "left" }])).toEqual([
      "Updated 1 addon",
      "Some temporary files are left; they're removed at the next addon change.",
    ]);
  });
  test("names what wasn't updated when the engine names it (#110)", () => {
    const failed = (addonName: string) => ({ ...ops("failed")[0]!, addonName });
    expect(updateAllToast([...ops("updated"), failed("Bravo")])).toEqual([
      "Updated 1 addon",
      "Not updated: Bravo.",
    ]);
    expect(updateAllToast([failed("Bravo"), failed("Charlie")])).toEqual([
      "Couldn't update 2 addons",
      "Not updated: Bravo, Charlie.",
    ]);
  });
  test("an addon paused during the run is no failure, and never passes for up to date (#576)", () => {
    const skipped = { ...ops("skipped")[0]!, addonName: "Bravo" };
    expect(updateAllToast([...ops("updated"), skipped])).toEqual(["Updated 1 addon", ""]);
    expect(updateAllToast([skipped])).toEqual(["No addons updated", "Paused: Bravo"]);
  });
});

describe("importResultLine (#110)", () => {
  const base = { operationId: "op", addonId: "a", error: null } as const;
  test("each entry's own outcome, with what its dependencies did", () => {
    expect(importResultLine({ ...base, status: "installed" })).toBe("installed");
    expect(importResultLine({ ...base, status: "failed", error: "HTTP 404" })).toBe(
      "failed, HTTP 404",
    );
    expect(
      importResultLine({
        ...base,
        status: "installed",
        followUps: [
          { ...base, status: "installed", addonName: "LibOk" },
          { ...base, status: "failed", error: "x", addonName: "LibA" },
        ],
      }),
    ).toBe("installed, but LibA, which it needs, couldn't be installed");
    expect(
      importResultLine({
        ...base,
        status: "installed",
        cleanupWarning: "Its temporary files are left.",
      }),
    ).toBe("installed. Its temporary files are left.");
  });
});

describe("lastAutoUpdateLine (C10, C11)", () => {
  test("when and what, in plain words", () => {
    const now = new Date(2026, 9, 16, 15, 0).getTime();
    const at = new Date(2026, 9, 16, 14, 32).getTime();
    expect(lastAutoUpdateLine({ at, updated: ["DBM"], failed: [], skipped: null }, now)).toBe(
      "Last run today at 14:32: updated DBM",
    );
    expect(
      lastAutoUpdateLine({ at, updated: [], failed: [], skipped: "WoW was running" }, now),
    ).toBe("Last run today at 14:32: postponed (WoW was running)");
  });
});

describe("updateAllRow (#253)", () => {
  const step = (over: Partial<UpdateAllProgress>): UpdateAllProgress => ({
    done: 0,
    total: 11,
    failed: 0,
    addonName: "Deadly Boss Mods",
    ...over,
  });

  test("every installation, before the total is known: a spinner that says it's checking", () => {
    expect(updateAllRow(null, "all")).toEqual({
      status: "Checking for updates",
      addon: "",
      percent: null,
    });
  });

  test("this installation: its count is known from the start, so no checking step", () => {
    expect(updateAllRow(null, "installation")).toEqual({
      status: "Starting",
      addon: "",
      percent: null,
    });
  });

  test("one addon: a spinner and its name, never a bar stuck at 0 %", () => {
    expect(updateAllRow(step({ total: 1 }), "installation")).toEqual({
      status: "Updating",
      addon: "Deadly Boss Mods",
      percent: null,
    });
  });

  test("several addons: a bar of finished ones, the status one ahead", () => {
    expect(updateAllRow(step({ done: 0 }), "all")).toEqual({
      status: "Updating 1 of 11 · 0%",
      addon: "Deadly Boss Mods",
      percent: 0,
    });
    expect(updateAllRow(step({ done: 3 }), "installation")).toEqual({
      status: "Updating 4 of 11 · 27%",
      addon: "Deadly Boss Mods",
      percent: (3 / 11) * 100,
    });
    expect(updateAllRow(step({ done: 10, failed: 2 }), "installation")).toMatchObject({
      status: "Updating 11 of 11 · 90% · 2 failed",
      percent: (10 / 11) * 100,
    });
  });

  test("the end: a full bar while the list is read again", () => {
    const end = step({ done: 11, addonName: null });
    expect(updateAllRow(end, "all")).toEqual({
      status: "Done · 11 of 11",
      addon: "",
      percent: 100,
    });
    expect(updateAllRow({ ...end, failed: 1 }, "all").status).toBe("Done · 11 of 11 · 1 failed");
    expect(updateAllRow({ ...end, done: 1, total: 1 }, "all")).toEqual({
      status: "Done",
      addon: "",
      percent: null,
    });
  });

  test("a blank name leaves the line empty", () => {
    expect(updateAllRow(step({ done: 1, addonName: "  " }), "installation").addon).toBe("");
  });
});

test("formatMoney writes copper as gold, silver and copper, leaving out empty units", () => {
  expect(formatMoney(12_345_678)).toBe("1,234g 56s 78c");
  expect(formatMoney(2_000_050)).toBe("200g 50c");
  expect(formatMoney(1_000)).toBe("10s");
  // Averages are rounded to the copper.
  expect(formatMoney(301_114.1)).toBe("30g 11s 14c");
  expect(formatMoney(-1_050)).toBe("-10s 50c");
  expect(formatMoney(0)).toBe("0c");
  expect(formatMoney(0.4)).toBe("0c");
});

test("moneyParts splits an amount into its coins, sign apart", () => {
  expect(moneyParts(12_345_678)).toEqual({
    negative: false,
    parts: [
      { amount: "1,234", unit: "g" },
      { amount: "56", unit: "s" },
      { amount: "78", unit: "c" },
    ],
  });
  expect(moneyParts(-3_400)).toEqual({ negative: true, parts: [{ amount: "34", unit: "s" }] });
  expect(moneyParts(0)).toEqual({ negative: false, parts: [{ amount: "0", unit: "c" }] });
  // Less than half a copper of loss is no loss.
  expect(moneyParts(-0.4)).toEqual({ negative: false, parts: [{ amount: "0", unit: "c" }] });
});
