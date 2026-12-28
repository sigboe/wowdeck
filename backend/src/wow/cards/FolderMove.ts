/**
 * A card at a new mount path (Cards.follow, #423, #430): which WoW folder
 * moved where, and the one rule every record holder follows a path by.
 */

/** A card's WoW folder that moved, and where to. */
export interface FolderMove {
  cardId: string;
  /** The shortcuts this machine recorded for the card. */
  appIds: readonly number[];
  from: string;
  to: string;
}

/**
 * Where `path` is after `moves`: the move's own folder, or a path inside it;
 * null when no move takes it along. Two cards can have had the same path, so
 * `owns` says whether a move is of the card the path is on.
 */
export function movedPath(path: string, moves: readonly FolderMove[], owns: (move: FolderMove) => boolean): string | null {
  for (const move of moves) {
    if (!owns(move)) continue;
    if (path === move.from) return move.to;
    if (path.startsWith(`${move.from}/`)) return move.to + path.slice(move.from.length);
  }
  return null;
}
