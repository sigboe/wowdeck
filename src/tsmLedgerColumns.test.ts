import { expect, test } from "bun:test";
import { fitColumns, fitLedgerColumns } from "./tsmLedgerColumns";

const columns = [
  { min: 40, max: 40 }, // Sold: a count, as wide as its label
  { min: 30, max: 90 }, // Earned: "5g 51s 27c"
  { min: 50, max: 50 }, // Bought
  { min: 30, max: 80 }, // Spent
  { min: 40, max: 100 }, // Net
];

test("every column gets its one-line width when the room allows", () => {
  expect(fitColumns(columns, 400)).toEqual([40, 90, 50, 80, 100]);
});

test("a narrow pane shares out the room, the columns that need least first", () => {
  // 350 against 190 at their narrowest: 160 to share. Spent needs 50 and
  // gets it whole; Earned and Net need 60 each and split the 110 left.
  expect(fitColumns(columns, 350)).toEqual([40, 85, 50, 80, 95]);
  // Too little for Spent's whole need: the three wrapping columns get even shares.
  const widths = fitColumns(columns, 300);
  expect(widths).toEqual([40, 67, 50, 66, 77]);
  expect(widths.reduce((sum, w) => sum + w, 0)).toBe(300);
});

test("no column goes under its widest word", () => {
  expect(fitColumns(columns, 100)).toEqual([40, 30, 50, 30, 40]);
});

test("the gaps stay at 16 px while the narrowest columns fit beside them", () => {
  // 190 at their narrowest plus five 16 px gaps is 270.
  // 300 less 80 of gaps leaves 30 over the narrowest, shared evenly.
  expect(fitLedgerColumns(columns, 300, 5)).toEqual({ widths: [40, 40, 50, 40, 50], gap: 16 });
  expect(fitLedgerColumns(columns, 270, 5)).toEqual({ widths: [40, 30, 50, 30, 40], gap: 16 });
});

test("the gaps narrow, never under 8 px, when the narrowest columns don't fit (kaptan, PR #493)", () => {
  // Six-figure gold on a 413 px row: 352 at their narrowest.
  const wide = [47, 77, 67, 77, 84].map((min) => ({ min, max: min + 60 }));
  expect(fitLedgerColumns(wide, 412, 5)).toEqual({ widths: [47, 77, 67, 77, 84], gap: 12 });
  expect(fitLedgerColumns(wide, 380, 5).gap).toBe(8);
});
