/// <reference types="bun-types" />
import { describe, expect, test } from "bun:test";
import { galleryRowOffset } from "./gallery";

// Where the Gallery row sits: the Details modal tests (addonDetailsModal.test.tsx)
// cover the navigation; JSDOM has no layout, so the clamp is checked here.
describe("galleryRowOffset", () => {
  // A 600 px row of 510 px tiles (85 %) with 12 px gaps: 5 tiles are 2598 px.
  const row = { rowWidth: 600, tileWidth: 510, gap: 12, count: 5 };

  test("the first tile sits flush with the row's start", () => {
    expect(galleryRowOffset({ ...row, index: 0 })).toBe(0);
  });

  test("a middle tile is centred", () => {
    // Tile 2 starts at 1044 and is centred at 1299; the row's centre is 300.
    expect(galleryRowOffset({ ...row, index: 2 })).toBe(-999);
  });

  test("the last tile sits flush with the row's end", () => {
    expect(galleryRowOffset({ ...row, index: 4 })).toBe(600 - 2598);
  });

  test("a single image never moves", () => {
    expect(galleryRowOffset({ ...row, count: 1, index: 0 })).toBe(0);
  });
});
