import { MY_ADDONS_FIRST_ROW } from "./qamState";

/**
 * My Addons' first button that can be used, by focus key: where it starts
 * with no row remembered. Null while that isn't known.
 */
export function myAddonsFirstStop(state: {
  /** Update all can be used, or its run shows in its place. */
  updateAll: boolean;
  /** The addon list was read, or couldn't be: whether Update all can be used is settled. */
  listKnown: boolean;
  /** The list is being read or a check runs, so Check for updates can't be used. */
  reading: boolean;
}): string | null {
  if (state.updateAll) return "updateAll";
  if (!state.listKnown) return null;
  return state.reading ? "filter" : MY_ADDONS_FIRST_ROW.refresh;
}
