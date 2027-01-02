# Changelog

What's new in each version of WoWDeck Addon Manager. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions loosely follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Fixed

- Reloading or updating WoWDeck no longer takes several seconds longer now and then.
- On WoW's page in Steam, WoWDeck's boxes no longer stop working when WoWDeck reloads or updates.
- On WoW's page in Steam, a successful Retry no longer leaves the controller with nothing selected.
- On Steam's home screen, WoW's tile no longer has a second, blurred badge behind it.
- In "Play from…", WoW's rows now line up with Steam's own on newer Steam versions.
- Cancelling or resuming a WoW download no longer damages WoW on another drive or finished on another computer.
- A WoW download no longer shows up in your installations before it finishes.
- A WoW download shows its progress again after WoWDeck reloads or updates.
- Cancelling a WoW download right after pausing or resuming it now works.
- WoWDeck now says so when a WoW download can't start without a connection.
- A WoW download that can't go on now pauses and keeps what it downloaded.
- When a page of Install WoW can't load, the controller now starts on Try again.
- Your other WoW installations keep working when an SD card stops answering.
- CurseForge addons are no longer marked as gone, or left out of search, by mistake.
- When an addon has no version for your WoW version, installing it now says so.
- The next version of a CurseForge addon no longer repeats the addon's name.
- WoWInterface's addon texts no longer show formatting codes.
- Addons such as Plater now show the right version text for your WoW version.
- After a rollback, "Undo rollback" no longer goes missing from some addons' menus.
- Update all now leaves an addon alone if you pause it during the run.
- Checking for updates and installing addons no longer hang for minutes on a dead connection.
- Turning an addon source off or on now updates your addon list right away.
- Menus and dialogs opened over another dialog now always start with something selected.
- Opening WoWDeck right after it starts no longer shows Set up WoW when you have WoW.
- The first time you open My Addons or Options, the controller now starts on a button or row.
- Removing an addon in My Addons now moves the controller to the next addon.
- In Previous versions, the controller now skips Clear when nothing is kept.
- Update all now says so when your installation needs recovery first.
- On NixOS, Folders now names your file manager correctly, such as Dolphin.

## [1.7.1] - 2026-12-31

### Fixed

- Checking for updates now marks addons their source has removed.
- GitHub addons get updates again after their repository is renamed.
- Checking for updates now finds WoWInterface updates it missed, such as for Deadly Boss Mods.
- GitHub addons keep working when your saved GitHub token has expired.
- The update count on Steam's pages now follows every addon you update.
- Install WoW now tries again in more cases when Battle.net refuses to start a download.
- WoWDeck no longer mixes up SD cards that Install WoW set up with the same name.

## [1.7.0] - 2026-12-27

### Added

- In Get Addons, Menu on an installed addon has the same options as in My Addons.
- Details for TradeSkillMaster and ForeverWowCraft shows their latest news and releases.
- The arrow beside Play glows until you first open it.

### Changed

- Addon screenshots are larger and sit in one row.
- The Ledger lists your latest trades first.

### Fixed

- WoWDeck now recognizes CurseForge addons that another tool installed or updated.
- Removing an addon no longer breaks another one that shares its folders.
- The Ledger's columns line up and fit on screen.

## [1.6.0] - 2026-12-16

### Added

- A new Helpers section in Options holds TradeSkillMaster and ForeverWowCraft, which installs its Forever scanner, keeps routes and prices current and shares your auction scans.
- An addon from GitHub now installs or updates only when its download matches the checksum GitHub published for it.
- When WoWDeck can't start, its panel now offers to install the newest Stable or Beta build over the broken one.

## [1.5.2] - 2026-12-15

### Fixed

- Battle.net now shows Play, not Install, for a World of Warcraft: Forever that Install WoW downloaded.

## [1.5.1] - 2026-12-15

### Fixed

- Install WoW now finishes World of Warcraft: Forever instead of deleting the finished download and telling you to re-attempt it in Battle.net.

## [1.5.0] - 2026-12-12

### Added

- With no WoW yet, Install WoW at the top of Set up WoW downloads the client you pick in Steam's language, without signing in to Battle.net.
- Install WoW uses your Battle.net or sets up one with the art you pick; WoW on an SD card plays on any Deck.
- Set up WoW and that Battle.net's Steam page show the client's download progress, with Pause, Resume and Cancel.
- That Battle.net's library tile shows the download's progress, and with Play starts WoW on, its Play reads Installing…

### Changed

- When a check for updates can't reach an addon source, the notification names the source and says why.
- With no WoW yet, a Set up tab replaces My Addons and Get Addons, with Find WoW installations and Add WoW folder as rows like in Options.

### Fixed

- On DroidDeck 0.8 and later, WoWDeck starts instead of saying it couldn't start.
- A WoW installation on an SD card that's out shows Not inserted, keeps its addons and Steam games, and comes back with the card.
- Removing a WoW installation takes WoWDeck off its games' Steam pages, tiles and Play without restarting Steam.
- Check for updates in My Addons now checks every WoW installation. My Addons, WoW's Steam page and its tile show any check running, and what a slow one is waiting on.
- Checking for updates right after the Deck wakes on another network no longer stalls on one addon source.

## [1.4.0] - 2026-11-29

### Added

- TradeSkillMaster has a Dashboard for gold, earnings and spending, and a Ledger with item icons, sorting, Wowhead and exports.

### Changed

- Play uses Battle.net's local Retail, Classic and Forever artwork when available, and keeps icons after WoWDeck restarts or updates.
- Your TradeSkillMaster sign-in now shows as a shortened email address.
- WoW's Steam game page shows your addon updates in a box under Play, with Update all's progress and the addon it is updating.

### Fixed

- Removed WoW installations stay removed after restarting Steam. Restoring them keeps their Auto updates, Hide and name.
- With the active WoW installation hidden, the installation picker lists every installation plus Unhide, so you can switch again.
- Removing the active installation makes a visible one active, not a hidden one, without a false "Couldn't load addons" error.
- Closing Get Addons' installation picker keeps focus on it instead of jumping to the tab bar.
- Get Addons' Source and Category menus line up their choices on the left with the check mark at the end.
- Low-contrast description and changelog text becomes readable while colours that already work stay unchanged.
- Manage followed realms no longer flickers while auction data arrives.
- After you unfollow a realm, focus moves to the next realm in the list instead of Done.
- TradeSkillMaster finds your Classic realms to follow even when the addon has saved a lot of data.
- Addons with many large files, such as media packs, install and update instead of failing partway with an error.
- Installing an addon now also installs the libraries its required libraries need.
- Searching Get Addons for an exact CurseForge name with punctuation, such as LibSharedMedia-3.0, finds the addon.
- Opening WoWDeck on Options right after it reloads or updates no longer shows an error screen.
- Updating or reloading WoWDeck no longer pauses partway, and the previous copy stops instead of running in the background.
- Slow WoWDeck downloads keep showing progress until they finish or you cancel them.
- Restoring large settings backups and preparing WoWDeck updates use less memory.

## [1.3.0] - 2026-11-22

### Added

- Pick the WoW client Play starts, including on NixOS. DroidDeck keeps Steam's own Play button.
- Options › Steam library lets you show WoWDeck in Steam and add, remove or find linked games.

### Fixed

- On SteamOS 3.9.6 with Decky 4, Get Addons widens again and the WoW Play button and controller glyphs show.
- Get Addons can widen right after a WoWDeck update without reopening the Quick Access Menu.
- Options reports failed saves. Changing a setting twice in a row keeps your last choice.
- Check for updates in Options › Steam library keeps working with the tile badge turned off.
- Sources no longer says a revoked TradeSkillMaster account stays signed in.

- The on-screen keyboard closes when TradeSkillMaster sign-in finishes or is cancelled, and when CurseForge key entry closes.

- TradeSkillMaster sign-in keeps checking after a delayed status read, and cancellation clears the waiting state.

- Switching WoW installations after an addon install keeps the correct addon list.
- TradeSkillMaster shows followed-realm refresh failures and lets you retry.
- Rescanning an installation that needs recovery shows the recovery steps instead of an error.

## [1.2.1] - 2026-11-15

### Changed

- Update all shows a bar that fills as addons finish, naming the addon it's on and how far the run has got.

### Fixed

- With a game running, the wide Get Addons view no longer slides under Steam's top and bottom bars.
- Pressing Enter on the on-screen keyboard to search, look up a link or filter My Addons now closes the keyboard.

## [1.2.0] - 2026-11-13

### Added

- Hide unused WoW installations from pickers and turn automatic checks and updates off per installation.

- TradeSkillMaster shows auction prices for locally saved characters' realms, with account-wide follow management.
- Install or uninstall both TradeSkillMaster addons beside auction refresh, with optional cleanup of eligible account follows.

- My Addons marks a library no addon needs and shows it even with libraries hidden, so you can remove it.
- The Steam picker shows each game's icon and app id, and whether it's linked by hand or automatically.
- Addon details show every supported game version as colored tags with friendly names, including Titan Reforged.
- Titan Reforged and China Beta installations are detected and can be added, so their addons install like any other client.
- Try pull request builds in Options, follow updates, return when they close, or join Beta after merging.
- WoWDeck's own downloads show a progress bar with how many MB have arrived. Press B to cancel one.
- On Beta, turn on Move to Stable after release in the update channel picker to select Stable after preparing a stable update.
- Install WowUp Companion from Options › Notifications to see addon updates inside WoW.

### Changed

- Options setup uses padded Steam rows and dialogs. Back up in WoW Settings Backup; diagnostics shows readable rows.
- Row icons, chevrons and spinners in Options and dialogs stay centered beside descriptions, with consistent right alignment.
- Press Right past any Options row to reach Update, then Left to return to your place.
- A test build now shows the way out: pick Beta or Stable under Options › Updates to switch to it.

- TradeSkillMaster has its own icon in Get Addons and account headings.

### Fixed

- Choosing Stable during an update check keeps your choice. Cancelling an update also stops preparation before the download.
- Adding the last new version in a WoW folder keeps your chosen name and leaves existing names unchanged.
- Previous versions reports loading errors and offers a retry; Options modals return focus after touch activation.
- CurseForge key status stays current after clearing a key or retrying built-in access.

- Addons lose the Updated tag when a newer update is found, until another update succeeds.

- TradeSkillMaster confirmations restore focus, uninstall progress stays visible, and cleanup reports successful removals when account reads fail.

- The WoWDeck update row in Options shows just the version change and no longer runs off the right edge.
- Focus now lands on Install after you pick a file in Manual Install, even after changing the file picker's sort order.
- Screen readers now name the Update channel button on WoWDeck's row in Options.

## [1.1.1] - 2026-11-07

### Added

- Manual Install warns before a file replaces an addon from CurseForge or another source, which then stops updating from there.
- If a file matches two installed addons, Manual Install lets you remove one, even when reusing a filename or link.

### Changed

- Removing an addon asks whether to remove the libraries only it needed too, and names each one.

### Fixed

- Libraries stay needed after you change an addon's source or replace it with a file, so removing another addon no longer deletes them.
- Installing or updating an addon no longer replaces a library you installed from a file, another source or by hand.
- Installing a newer zip of an addon from a file or link updates it instead of adding a second listing.
- If My Addons lists an addon twice after you installed a newer zip, WoWDeck keeps only the newest install and its Roll back.
- After you pick a file in Manual Install, focus lands on Install, so A installs it.
- An addon pack installed from a file or link keeps the name Manual Install showed, not one of its libraries' names.
- File pickers open in your home folder, also on devices whose Steam user isn't named "deck".
- If an addon change is cut short during its download, WoWDeck deletes its temporary files at the next addon change.
- Screen readers now name installation fields, Browse, Check for updates and screenshot arrows.
- After Use default folder in Options, focus moves to Backup folder instead of disappearing.

## [1.1.0] - 2026-11-04

### Added

- WoWDeck installs and runs on arm64 SteamOS devices, from the same zip as everyone else.
- WoWDeck finds WoW in Battle.net's Proton prefixes and in Steam shortcuts, including shared prefixes and the SD card.
- Steam game pages and home tiles for WoW and Battle.net show when addon updates are waiting.
- Find WoW from My Addons when setting up, with a reminder to link its Steam library entry.
- If an addon change was cut short, every tab says so and offers recovery, or checks your own fix, before more changes.
- If WoWDeck can't read its saved addon information, every tab explains how to restore it.

### Changed

- Installing a beta build switches you to Beta updates; installing a stable build by hand switches you back to Stable.
- On devices it can't run on, WoWDeck says so instead of asking you to try again.
- Update all names the addons it couldn't update.
- Removing an addon names the libraries removed with it or left behind.
- If an addon's temporary files can't be deleted, WoWDeck says so and deletes them at the next addon change.
- Manage backups and Copy settings keep your backups visible, offer Retry when a refresh fails, and lock while a backup runs.
- If a backup or folder change ends with an unknown result, it stays on screen so you can check before trying again.
- The installation picker is greyed out while Get Addons installs an addon.

### Fixed

- An addon install, update or removal that fails part-way puts the old files back, so My Addons matches what WoW loads.
- A Roll back that fails leaves the addon as it was and keeps the version you can go back to.
- Get Addons keeps showing an addon as installing, and no longer installs it twice.
- Without WoW set up, installing or browsing addons points you to Find WoW installations in Options.
- WoWDeck finds WoW's ARM64 version, in installation scans and in Steam shortcuts.
- Finding WoW is faster on large Steam libraries.
- Import backup and Manual Install can browse folders, so you can reach ZIP files outside your home folder.
- Addon lists load from files inside nested folders, and import failures and cleanup warnings stay visible after a refresh.
- Get Addons opens wide again on newer Steam versions and after closing a popup.
- L1/R1 move one tab at a time instead of sometimes skipping Get Addons.
- WoWDeck starts after Decky installs or updates it where Decky runs without root, such as DroidDeck.

## [1.0.1] - 2026-10-31

### Fixed

- The Update button in the panel can install the coming WoWDeck versions,
  which 1.0.0 can't.

## [1.0.0] - 2026-10-30

First public release.

### Added

- Manage your WoW addons from Game Mode: update one or all, remove, roll
  back, and turn on automatic updates.
- Find and install addons from CurseForge, WowUp Hub, TukUI, GitHub and
  WoWInterface, or from a link or a zip file.
- Finds your WoW installation on its own, whether it runs through Steam,
  Lutris or a custom folder. Forever and Forever Beta both get Forever addons.
- Back up and restore your WoW settings.
- Copy addon settings, keybinds and layout from another WoW version, such as
  Forever Beta into Forever.
- Import and export addon lists that WowUp understands.
- Update WoWDeck from the panel at the top of the plugin. An orange dot on the
  Options tab tells you when a new version is out.
- Press Y on the Update button, or on WoWDeck under Options → Updates, to
  read what's new. Press X there to check for a newer version right away.
- Pick the Beta channel (Options → Updates → ⋯) to get new features early,
  or switch back to Stable at any time.
- Options → About lists ways to support WoWDeck, the Supporters and the
  third-party notices.

## [0.2.0] - 2026-10-25

### Added

- WoWDeck tells you when a new version of itself is out.
- Update WoWDeck in one tap from Options → Updates.

## [0.1.1] - 2026-10-25

### Fixed

- WoWDeck installed from a URL in Decky can now update itself.

### Added

- Screenshot in the plugin's description.

## [0.1.0] - 2026-10-25

First release.

### Added

- Manage your WoW addons from Game Mode: update one or all, remove, roll
  back, and turn on automatic updates.
- Find and install addons from CurseForge, WowUp Hub, TukUI, GitHub and
  WoWInterface, or from a link or a zip file.
- Finds your WoW installation on its own, whether it runs through Steam,
  Lutris or a custom folder.
- Back up and restore your WoW settings.
- Import and export addon lists that WowUp understands.

[Unreleased]: https://github.com/sigboe/wowdeck/compare/v1.7.1...HEAD
[1.7.1]: https://github.com/sigboe/wowdeck/compare/v1.7.0...v1.7.1
[1.7.0]: https://github.com/sigboe/wowdeck/compare/v1.6.0...v1.7.0
[1.6.0]: https://github.com/sigboe/wowdeck/compare/v1.5.2...v1.6.0
[1.5.2]: https://github.com/sigboe/wowdeck/compare/v1.5.1...v1.5.2
[1.5.1]: https://github.com/sigboe/wowdeck/compare/v1.5.0...v1.5.1
[1.5.0]: https://github.com/sigboe/wowdeck/compare/v1.4.0...v1.5.0
[1.4.0]: https://github.com/sigboe/wowdeck/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/sigboe/wowdeck/compare/v1.2.1...v1.3.0
[1.2.1]: https://github.com/sigboe/wowdeck/compare/v1.2.0...v1.2.1
[1.2.0]: https://github.com/sigboe/wowdeck/compare/v1.1.1...v1.2.0
[1.1.1]: https://github.com/sigboe/wowdeck/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/sigboe/wowdeck/compare/v1.0.1...v1.1.0
[1.0.1]: https://github.com/sigboe/wowdeck/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/sigboe/wowdeck/compare/v0.2.0...v1.0.0
[0.2.0]: https://github.com/sigboe/wowdeck/compare/v0.1.1...v0.2.0
[0.1.1]: https://github.com/sigboe/wowdeck/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/sigboe/wowdeck/releases/tag/v0.1.0
