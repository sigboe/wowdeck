/**
 * A card at a new mount path (Cards.follow, #423, #430): which WoW folder
 * moved where, and the one rule every record holder follows a path by.
 */

/** A folder that moved, and where to. */
export interface FolderMove {
  from: string;
  to: string;
}

/** Where `path` is after `moves`: the move's own folder, or a path inside it; null when no move takes it along. */
export function movedPath(path: string, moves: readonly FolderMove[]): string | null {
  for (const { from, to } of moves) {
    if (path === from) return to;
    if (path.startsWith(`${from}/`)) return to + path.slice(from.length);
  }
  return null;
}
