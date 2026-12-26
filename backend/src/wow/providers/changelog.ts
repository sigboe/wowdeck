import { AddonChannelType } from "../types";

/**
 * How many recent releases the Details modal Changelog shows. A hidden
 * option on purpose — not exposed in the UI, same idea as the frontend's
 * DISCOVER_PAGE_SIZE / DISCOVER_MAX_PAGES.
 */
export const CHANGELOG_ENTRY_COUNT = 3;

export interface ChangelogEntry {
  title: string;
  channelType: AddonChannelType;
  releaseDate?: string;
  body: string | null | undefined;
}

const NO_NOTES = "_No release notes provided._";

export interface ComposeOptions {
  /**
   * Count a body that is only GitHub's generated `**Full Changelog**:
   * <compare URL>` line as no notes, and when no release has notes, still
   * list each one (heading and channel/date line) with no filler under it
   * (the ForeverWowCraft scanner, whose project writes none). Real notes
   * show as they always do.
   */
  listWithoutNotes?: boolean;
}

/** A body that is GitHub's generated compare line and nothing more. */
const COMPARE_ONLY = /^\s*\*\*Full Changelog\*\*:\s*https:\/\/github\.com\/\S+\/compare\/\S+\s*$/;

function channelLabel(channelType: AddonChannelType): string {
  switch (channelType) {
    case AddonChannelType.Beta:
      return "Beta";
    case AddonChannelType.Alpha:
      return "Alpha";
    default:
      return "Release";
  }
}

export function dateLabel(releaseDate: string | undefined): string | undefined {
  if (!releaseDate) {
    return undefined;
  }
  const time = new Date(releaseDate).getTime();
  if (!Number.isFinite(time) || time <= 0) {
    return undefined;
  }
  return new Date(time).toISOString().slice(0, 10);
}

/**
 * Joins the most recent releases' notes into one Markdown document, newest
 * first, each under a `## <version>` heading with a channel/date line.
 * Returns "" when no entry has any notes, so the Details modal shows its
 * "No changelog available." state instead of a list of empty headings.
 * Entry titles come from third parties, so they are flattened to one line
 * and stripped of leading heading markers.
 */
export function composeChangelog(
  entries: ChangelogEntry[],
  limit: number = CHANGELOG_ENTRY_COUNT,
  { listWithoutNotes = false }: ComposeOptions = {},
): string {
  const recent = entries
    .slice(0, Math.max(0, limit))
    .map((entry) => (listWithoutNotes && COMPARE_ONLY.test(entry.body ?? "") ? { ...entry, body: null } : entry));
  const anyNotes = recent.some((entry) => entry.body?.trim());
  if (!recent.length || (!listWithoutNotes && !anyNotes)) {
    return "";
  }
  return recent
    .map((entry) => {
      const title = entry.title.replace(/\s+/g, " ").replace(/^#+\s*/, "").trim() || "Untitled release";
      const meta = [channelLabel(entry.channelType), dateLabel(entry.releaseDate)].filter(Boolean).join(" · ");
      const body = entry.body?.trim() || (anyNotes ? NO_NOTES : "");
      return [`## ${title}`, `_${meta}_`, body].filter(Boolean).join("\n\n");
    })
    .join("\n\n---\n\n");
}
