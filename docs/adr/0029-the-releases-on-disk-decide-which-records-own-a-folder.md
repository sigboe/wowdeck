# The releases on disk decide which records own a folder

Accepted 2026-12-25, for folders another addon's release replaced, and
for folders two addons ship (#500). It builds on ADR 0028.

ADR 0028 made a scan write the release it identified from a folder's files
into the folder's record. The scan found that record by key, then by folder
overlap. Two cases went wrong:

- **Another addon's release replaced the folder.** A record belongs to
  CurseForge project A. Another tool copies in a release of project B with
  the same folder name. No record has B's key, so B's match landed on A's
  record by overlap and wrote B's file id under A's project. A's newest
  release then differed from that id, so the update to A was offered on
  every check. Pressing Update put A's files back over B's.
- **Two addons ship the same folder.** `LoreForever_Lang_ukUA` is in Lore
  Forever - Ukrainian (1734020) and in Lore Forever - Ukrainian Narration
  (1736067). The provider kept one project per folder, so one of the two
  records took the other's release or lost its folder.

## What the two other tools do

Each one gets one of the two cases right:

| | A folder two addons ship | Another addon's release replaced the folder |
|---|---|---|
| WowUp, pinned 89a0981a (`curse-addon-provider.ts` `scan`, `addon.service.ts` `rescanInstallation`). One project per folder, the first match, and each rescan rebuilds the records from the matches | loses a record | right |
| CurseForge app, decompiled (`FingerprintService.ProcessMatchesAsync`, `ProcessMissingInstalls`). A record per project; every match updates its own project's record, and a record stays while a folder with one of its folder names exists | right | false update |

CurseForge's fingerprint answer is not complete either. Recorded on
2026-12-25, with both Lore Forever folders on disk it lists only Narration.
With the language folder alone it lists only Ukrainian. Neither answer lists
both projects, although both releases have that folder's files.

## The rule

A release is a list of folders, each with a fingerprint: CurseForge's
`modules`, the Hub's `addonFolders`. Whether a release is on disk can be
checked locally, without trusting the answer to be complete.

1. **Candidates.** For each folder, the provider reports every addon that
   might own it, with the releases it knows of. These are every project in
   the fingerprint answer, exact and partial, and the project the folder's
   TOC names. They also include the project of every record that lists the
   folder. The provider fetches the releases of a candidate the answer
   leaves out. On CurseForge that is `POST /v1/mods` for its latest files
   and `POST /v1/mods/files` for the records' stored release ids, one
   request each. The Hub's batch gives a record's addon only its latest
   releases. When one of these requests fails, the source's scan fails,
   and its records stay as they were. Providers report releases and never
   decide who owns a folder (`ScanMatch.candidates`).
2. **Presence.** `recordOwnership.ts` grades each release against the
   folders' fingerprints. A release is **present** when every folder it
   lists is there with its fingerprint, **partly present** when some are,
   and **absent** when none are. A matching folder name alone never counts.
   A folder counts for a source only when the scan matched it to that
   source, or matched it to no source and nothing keeps it out of the scan.
3. **Records.** Every addon with a present or partly present release has a
   record, and that release is the record's installed release. A folder
   belongs to every record whose release has it with a matching
   fingerprint, so within one source a folder can belong to several
   records. A folder that another addon's release on disk has leaves a
   record. A folder that no release on disk has stays with it, for example
   an edited one. A partly present release whose every folder on disk is
   in another present release gets no new record. Without that rule,
   BugSack's copy of a standalone `!BugGrabber` would list BugSack as
   installed.
4. **A record whose addon has nothing on disk:**
   - When another addon's release is present on its folders, the record
     moves to that addon. It keeps its id, channel and pause. It takes the
     other addon's id, latest release, download URL, dependencies and
     installed release, as a takeover between sources does. Its kept
     previous version holds the old addon's files, so the scan drops the
     copy and clears the Roll back label. If that addon already has a
     record, the folders go to that record instead. The scan deletes a
     record left with no folders.
   - When no release is present, because the user edited the files or the
     release is too old to look up, the record stays and its release
     becomes unknown. The update check then compares version strings (ADR
     0028). In this rare case that can offer a false update, and we accept
     that.
   - When a folder's TOC names the record's addon, the scan never moves or
     deletes the record. The author's TOC outranks the fingerprint answer.

A multi-folder record with one folder replaced needs no special case. Its
release is partly present, so it keeps its other folders. The replaced
folder's fingerprint matches the other addon's release, so that folder goes
to the other addon's record.

A match whose releases list no fingerprints keeps the earlier rules: it
lands on the record keyed to it, then by folder overlap. That covers a
project found only by its TOC id, TradeSkillMaster, ForeverWowCraft, TukUI
and WowInterface.

CurseForge lists no folders for a release it is still processing, for some
minutes after the release. Such a release can't be graded, even when the
addon's others can. When a record names it as the installed release and no
other release of the addon is present, the record keeps its release and its
folders. A partly present release doesn't replace it, because two releases
of one addon often share unchanged folders (#557).

## Shared folders

Removing a record deletes only the folders no other record of the
installation lists. This also covers catalogue records that share an
embedded library. Update and Roll back still write a shared folder, and the
next scan grades the other record again.

## The version shown

A graded addon's record reads its version from the TOC of one of its own
release's folders. It prefers a folder whose TOC names its addon, then a
folder no other record owns, then its first folder. Narration then shows
its own `1.42.0.2`, not Ukrainian's `1.42.0.1`.

## The choice between sources stays apart

The scan still gives each folder to the first source in `SCAN_ORDER` that
matches it, and a source that owns folders still keeps the others off them
(`folderOwnership.ts`). The scan grades presence only within that source.
A folder another source matched never leaves a record because of this
source's releases, and a match of another source still lands on the
record by folder overlap. TradeSkillMaster reports no folder fingerprints,
so the scan can't grade its releases. A release id also means something
only to the source that issued it (ADR
0028): a CurseForge release on a TradeSkillMaster folder says nothing
about TradeSkillMaster's record.

## Rejected

- **Moving a record only when none of its folders still matches its own
  project** (the first triage of #500). It would delete Ukrainian's record,
  because its only folder goes to Narration, which already has a record.
- **Comparing the record's project id before writing the release id.** It
  hides the update while B's files stay listed under A's name.
- **Trusting the fingerprint answer's projects.** The recorded answers show
  it leaves out a project whose release is on disk.
