/**
 * The figure columns' widths in the room they have. Each column wants its
 * widest cell on one line (`max`) and can't go under its widest word
 * (`min`: a coin, a count, a label). When every `max` fits, each gets it;
 * otherwise each starts at `min` and the room left is shared out, the
 * columns that need least first, so as few amounts as possible wrap.
 */
export function fitColumns(
  columns: readonly { min: number; max: number }[],
  room: number,
): number[] {
  const widths = columns.map(({ min, max }) => Math.max(min, max));
  if (widths.reduce((sum, w) => sum + w, 0) <= room) return widths;
  const fitted = columns.map(({ min }) => min);
  let left = room - fitted.reduce((sum, w) => sum + w, 0);
  const order = columns
    .map((_, index) => index)
    .sort((a, b) => widths[a]! - fitted[a]! - (widths[b]! - fitted[b]!));
  order.forEach((index, n) => {
    const share = Math.max(0, Math.floor(left / (order.length - n)));
    const grant = Math.min(widths[index]! - fitted[index]!, share);
    fitted[index]! += grant;
    left -= grant;
  });
  return fitted;
}

/** Space between the Ledger's columns: 16 px reads best, 8 px is the least that still keeps amounts apart. */
export const LEDGER_GAP = { preferred: 16, least: 8 } as const;

/**
 * The figure columns and the gaps between them in `available` px, with
 * `gaps` gaps. The gaps stay at their preferred width unless even the
 * narrowest columns don't fit then; only then do they narrow, never under
 * the least.
 */
export function fitLedgerColumns(
  columns: readonly { min: number; max: number }[],
  available: number,
  gaps: number,
): { widths: number[]; gap: number } {
  const least = columns.reduce((sum, { min }) => sum + min, 0);
  const gap =
    least + gaps * LEDGER_GAP.preferred <= available || gaps === 0
      ? LEDGER_GAP.preferred
      : Math.max(LEDGER_GAP.least, Math.floor((available - least) / gaps));
  return { widths: fitColumns(columns, available - gaps * gap), gap };
}
