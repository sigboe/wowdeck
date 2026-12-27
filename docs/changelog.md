# Writing the changelog

`CHANGELOG.md` is the release notes: the release workflows publish its
sections verbatim (`tools/release-notes.ts`), and the plugin's update panel
shows them to players. Write it like a game's patch notes:

- Only what a player can see or do. Docs, CI, tests, refactors, agent
  config and branching never get a line.
- One short sentence per feature or fix, about 15 words at most. Name the
  feature and what changed, then stop. Options, reasons, edge cases and
  where else it opens stay out.
- Say what changed, not how: no file names, code names, timings, ticket
  numbers or internal terms (engine, RPC, toast, backoff).
- One feature is one line, however many tickets, commits or PRs build it.
  A ticket that adds a detail to a feature (an option, another case)
  leaves that feature's line alone while it still holds, and rewrites it
  when it doesn't. A PR that ships one feature adds one line.
- Measure every line against the newest stable release, not against
  `[Unreleased]`. A player on that release has seen nothing newer, so a
  line describes a change from what they have. Anything added since that
  release counts as unreleased, including a section already renamed to
  `[X.Y.Z]` whose tag does not exist yet.
- A fix, polish or tweak to a feature that the newest stable release lacks
  gets no line. If the feature gained something, edit its own line.
  Otherwise leave the changelog alone. A bug the newest stable release
  also has stays a `Fixed` line.
- Nothing about logging or other internals. A line that starts with "Log"
  or "Internal" is not for players.
- Headings: `Added`, `Changed`, `Fixed`, `Removed`; skip empty ones.
- A stable release needs a non-empty `## [X.Y.Z]` section, or its workflow
  fails; a beta publishes `[Unreleased]` as it stands.

## Examples

From 1.7.0, as first written and as published:

- First: "TradeSkillMaster's Details now shows TradeSkillMaster's recent
  news, a description and the installed version's release notes. It opens
  from Auction data too." A second line covered ForeverWowCraft's Details.
  Published, for both: "Details for TradeSkillMaster and ForeverWowCraft
  shows their latest news and releases."
- First: "CurseForge addons copied in or updated by another tool are now
  recognized by their files, and no longer offer the release they already
  have." Published: "WoWDeck now recognizes CurseForge addons that another
  tool installed or updated."
- First: "The Ledger's figures line up under their column names and stay on
  screen, wrapping long amounts when space runs short." Published: "The
  Ledger's columns line up and fit on screen."

## Checking the changelog

The release gate checks that the version's section exists and `[Unreleased]`
is empty. It cannot judge which lines players need, so check by hand at
three points. The first check does not cover the later ones, because a later
PR can adjust an earlier PR's work.

1. **Every PR, into `next` or into a release branch.** List the lines the
   PR adds with `git diff origin/next -- CHANGELOG.md`. For each line,
   run `git log v<newest stable>.. -- <paths the change touches>`. If the
   feature first appears in that log, the newest stable release never had
   the problem, so drop the line or fold it into the feature's line. Then
   re-read the neighbouring lines. If the PR changes behavior an older
   line describes, fix that line in the same PR.
2. **Release prep, before the changelog is committed.** Shorten the whole
   section, since each PR added its line without seeing the full list. Merge
   lines about the same screen or problem, and drop fixes few players would
   notice. Show the owner the result and commit it once they approve the
   wording.
3. **The release PR (`next` into `main`).** Audit the whole section, not
   only the last PR. Run `git diff v<newest stable>..HEAD -- CHANGELOG.md`
   and apply the first check to every line. Then read the section once
   from top to bottom for lines that contradict each other. Fold work that
   landed after release prep into the version's section by the same rules.
