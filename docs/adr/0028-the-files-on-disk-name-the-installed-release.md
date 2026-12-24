# The files on disk name the installed release

Accepted 2026-12-24, for addons another tool installed or updated (#497).

An addon record holds the release it was installed from
(`installedExternalReleaseId`). The update check compares that id with
the source's newest release and falls back to the version strings only when
one of the ids is missing.

Before this change, only WoWDeck's own installs set the installed release.
After that, a scan refreshed a record's version from the TOC but kept its
release id. When another tool updated the folders, for example the
CurseForge app on a PC whose AddOns folder was copied to the Deck, the
record still named the old release. WoWDeck then offered an update to the
release already on disk. For a folder it found unmanaged, CurseForge's scan
guessed the release: the file whose version label equalled the TOC's
version. CurseForge's labels are free text ("DungeonJournal3.0.15.zip",
"Improved Forever: Chat 0.7.0", "v1.27.0-forever"), so the guess missed
often. Every miss was a permanent false update, and a folder with no
project id in its TOC was listed as installed manually.

WowUp and the CurseForge app both learn which release is on disk from the
files. Each fingerprints every addon folder and asks CurseForge which
release has those fingerprints. Each then takes that file's id as the
installed release on every scan, whoever put the files there. Neither one
parses a version out of a release's name.

WoWDeck now does the same:

- `ScanMatch.installedFile` means the release identified from the
  folder's files. A scan writes its id over the record's, so the record
  follows what is on disk. A provider that can only tell which addon a
  folder is, from a TOC project id, leaves it out. The record then keeps
  the release WoWDeck installed, or none.
- Only a match from the record's own source, or from a source taking the
  record over, writes that id. A release id means something only to the
  source that issued it. TradeSkillMaster's folder is also a CurseForge
  release, and on kaptan CurseForge's file id in the TradeSkillMaster
  record offered an update to the version already installed.
- CurseForge's scan fingerprints every folder it is given (murmur2, ported
  from WowUp) and asks `POST /v1/fingerprints/1`. It takes an exact match
  from a file for the installation's client first, then a partial one. A
  folder whose files match no release is still matched by its TOC's
  project id, with the release unknown.
- A provider declares the fingerprint it matches by
  (`AddonProvider.scanFingerprint`). The scan computes each kind once per
  folder, and only while a usable provider asks for it.
- CurseForge's version label (`curseForgeFileVersion`) is display text.
  Update checks never compare it when the file ids are known.

WowInterface served only its newest file's checksum, and its scan
reported that file as installed. Under the new rule that would overwrite
the release WoWDeck installed and hide every update, so its scan now
reports no installed release. A folder WoWDeck finds unmanaged then
compares its TOC version with WowInterface's, as upstream does.

We rejected these:

- The first draft (PR #498) dropped the stored release id when the TOC
  version changed, and fingerprinted only folders without a project id.
  It still guessed the release from the label, so a record whose version
  strings already agreed kept a stale id. It also added
  CurseForge-specific branches to the scan.
- Reading more version formats out of release names (the addon's name, a
  leading "v", a "-forever" suffix). Each format is another guess, and the
  next author's format is a new false update.
- Storing a fingerprint at install time and treating a change as "the
  release is unknown". It detects the change but still can't say which
  release is on disk; CurseForge's fingerprint answer does both.
