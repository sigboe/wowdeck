<h1 align="center"><img src="docs/wowdeck-logo.png" alt="WoWDeck Addon Manager" width="600"></h1>

[![CI](https://github.com/sigboe/wowdeck/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/sigboe/wowdeck/actions/workflows/ci.yml) [![Beta](https://github.com/sigboe/wowdeck/actions/workflows/beta.yml/badge.svg?branch=next)](https://github.com/sigboe/wowdeck/actions/workflows/beta.yml) [![Latest release](https://img.shields.io/github/v/release/sigboe/wowdeck)](https://github.com/sigboe/wowdeck/releases/latest) [![License: GPL-3.0](https://img.shields.io/github/license/sigboe/wowdeck)](LICENSE)

A [Decky Loader](https://github.com/SteamDeckHomebrew/decky-loader) plugin
for World of Warcraft on a Steam Deck or another Linux device running
Steam. It finds, installs and updates your
addons, and keeps TradeSkillMaster's auction prices up to date without
TradeSkillMaster's desktop app. With no WoW installed yet, it sets up
Battle.net and downloads the game for you. You do it all from Game Mode,
in the Quick Access Menu, without a desktop addon manager or copying
folders around.

![WoWDeck's addon updates on the World of Warcraft game page in the Steam library](docs/screenshot.png)

**Built with AI.** LLM agents wrote most of this plugin's code.

## Install

You need Steam on Linux with [Decky Loader](https://github.com/SteamDeckHomebrew/decky-loader)
installed. A Steam Deck works, and so does any other x86-64 or arm64
Linux device where Decky runs. WoWDeck finds World of Warcraft under Steam/Proton, Lutris or
`~/Applications`, on an SD card, or at a custom path. Without WoW,
WoWDeck can [install it for you](#install-world-of-warcraft).

1. Open the Quick Access Menu (the <img src="docs/glyphs/button-qam.svg" alt="…" height="16"> button) → Decky →
   <img src="docs/glyphs/decky-settings.svg" alt="⚙" height="16"> Settings → **General** and turn on **Developer mode**.
   Then switch to the **Developer** tab and, under **Third-Party
   Plugins**, pick one of these:

   - **Install Plugin from ZIP File** → **Browse**. First download
     [WoWDeck.zip](https://github.com/sigboe/wowdeck/releases/latest/download/WoWDeck.zip)
     from the [latest release](https://github.com/sigboe/wowdeck/releases/latest),
     either in Desktop Mode's browser or on any computer, and copy it
     over. Desktop Mode saves it to `~/Downloads`. **Browse** opens
     Decky's file picker in your home folder, showing only folders and
     zip files. Open `Downloads` and pick `WoWDeck.zip`.
   - **Install Plugin from URL**. Type the short link:

     ```
     is.gd/wowdeck
     ```

     It is an is.gd redirect to the long link below, and much easier to
     type on the Deck's keyboard:

     ```
     https://github.com/sigboe/wowdeck/releases/latest/download/WoWDeck.zip
     ```

     Decky adds `https://` itself if you leave it off.

2. Decky now shows its warning for third-party plugins, titled
   *Third-Party Plugin Installation* and printed in red on the Deck. It
   says:

   ```diff
   - The Decky Loader team has not reviewed this plugin. It may contain
   - malware, such as software to steal your Steam account or harm your
   - device. By installing this plugin, you agree you have assumed all
   - risks to your device.
   ```

   Every plugin installed outside the Decky store gets this warning, and
   **Continue** stays greyed out for five seconds while you read it. The
   zip comes from this repository's GitHub Releases.

3. First run: open Decky → <img src="docs/glyphs/wowdeck-box.svg" alt="📦" height="16"> **WoWDeck**.
   It finds your WoW installation and flavor (retail, classic, era and so
   on) or asks you to point at it. With no WoW on the Deck, it opens on
   **Set up**, where **Install WoW** downloads it. Search and installs
   work without any setup, and you can set your own CurseForge key in
   Options if you prefer.

## Install World of Warcraft

<img src="docs/screenshot-install-wow.png" alt="WoWDeck's Set up tab with the WoWDeck logo, Install WoW, Find WoW installations and Add WoW folder" width="352" align="right">

With no WoW on the Deck, WoWDeck opens on **Set up**. **Install WoW**
sets up Battle.net under Proton and downloads the WoW client you pick,
in Steam's language. You don't sign in to Battle.net for the download.
The wizard asks for:

- **WoW client.** Pick Retail, Classic, Classic Era, Anniversary or
  Forever.
- **WoW folder.** Pick the Deck's storage, an SD card or a folder of your
  own. Each row shows the space the client needs and what is free.
- **Battle.net.** Use the one you already have, or set up a new one. A
  Battle.net holds one copy of each client.
- **Library name and artwork.** A new Battle.net gets the name and
  artwork you pick here in your Steam library.

<br clear="right">

![The Install WoW wizard's library name and artwork page, with a hero banner and a cover preview of the chosen set](docs/screenshot-branding.png)

Set up and Battle.net's game page show the download's progress, with
Pause, Resume and Cancel. The Battle.net tile in your library shows it
too, and its Play button reads Installing… until the client is ready.
The new installation then appears in **My Addons**. To play, sign in to
Battle.net in its own window; WoWDeck never sees your account.

WoW installed on an SD card plays on any Deck that runs WoWDeck. Insert
the card and WoWDeck adds its Battle.net to Steam with the artwork
chosen on the first Deck.

If Battle.net answers something WoWDeck doesn't expect, WoWDeck removes
the partial download and offers to open Battle.net, so you can install
WoW there.

## Discover and install addons

Open **Get Addons** and pick the WoW installation you want to add to.
Browse **Latest** for recently updated addons or **Popular** for the
source's popular picks, or use **Search** to find an addon by name. The **Source**
picker lets you choose which addon catalog to browse.

![WoWDeck's Get Addons Latest view with controller glyphs, a source picker and addon results](docs/screenshot-discovery.png)

Open an addon to read its description, then press
<img src="docs/glyphs/button-x.svg" alt="(X)" height="16"> to install it.
Installed addons appear in **My Addons**, where you can check for updates
and manage them.

If you already have an addon link, choose **Manual Install** and paste
its CurseForge, GitHub or WowInterface URL, or a direct archive link.

## TradeSkillMaster

WoWDeck does the job of TradeSkillMaster's desktop app on the Deck. It
keeps the addon's auction prices fresh and shows what your characters
earned and spent. Turn on the TradeSkillMaster source under Options →
Addon sources and sign in with your TradeSkillMaster account. Then open
**TradeSkillMaster** in Get Addons, below Manual Install. It has three
views:

- **Auction data** installs TradeSkillMaster and its AppHelper library
  and keeps the auction prices of your followed realms up to date. WoWDeck
  follows the realms of the characters saved on the Deck and checks for
  new prices every 15 minutes while you're signed in. Your
  TradeSkillMaster account sets how many realms you can follow.
- **Dashboard** shows your gold over time, what you earned and spent, and
  your top sale and purchase, figured the same way as the addon's own
  Dashboard.
- **Ledger** lists every item your characters bought or sold, with its
  icon from the game's files. Sort it by any column, press **A** to open
  an item on Wowhead, or press **Export** to save your records as the CSV
  files TradeSkillMaster's desktop app writes.

The Dashboard and the Ledger read what the addon saved at your last
logout or reload. They need no sign-in, work offline and filter by
account, realm, character and period.

## Updating

The plugin is not in the official Decky store, so updates come from
GitHub Releases. WoWDeck checks about once a day, when the plugin loads
or the Deck wakes. When a newer release is out, you get one toast for
that version, an orange dot on the <img src="docs/glyphs/options.svg" alt="⚙" height="16"> Options tab, and a panel at
the top of Options with the **Update** button.

- **Update** downloads the release and verifies it, then hands it to
  Decky's own installer. Decky asks you to confirm and reloads the
  plugin.
- Press <img src="docs/glyphs/button-y.svg" alt="(Y)" height="16"> on the Update button, or on the WoWDeck row under
  Options → Updates, to read what's new before you update.
- Press <img src="docs/glyphs/button-x.svg" alt="(X)" height="16"> on either of them to check again right away.
- The <img src="docs/glyphs/ellipsis.svg" alt="⋯" height="16"> button on the WoWDeck row picks the update channel.
  **Stable** is for most players. **Beta** is built from every merged
  change, so it gets new features first and may have bugs.
- **By hand.** Repeat the Install steps above. The same zip or link
  installs over the running version.

## What it does

<picture>
  <source media="(max-width: 767px)" srcset="docs/blank.png">
  <source srcset="docs/screenshot-panel.png 1.59x">
  <img src="docs/screenshot-panel.png" alt="WoWDeck's My Addons list in the Quick Access Menu" align="right">
</picture>

- Installs WoW: sets up Battle.net and downloads the client you pick. See
  [Install World of Warcraft](#install-world-of-warcraft).
- Finds WoW in Lutris, `~/Applications`, `~/Games`, Steam Proton
  prefixes, SD cards and custom paths, and lets you pick the flavor
  (retail, classic, era and so on).
- Lists installed addons, including folders you copied in by hand, and
  matches them to their source by TOC ids and WowUp fingerprints.
- Finds an online source for a hand-copied folder and manages it from
  then on. WoWDeck keeps the hand-copied files so you can roll back.
- Searches and installs from CurseForge, WowUp Hub, TukUI, GitHub
  Releases and WowInterface.
- Installs straight from a CurseForge, GitHub or WowInterface URL, or
  from an https link to a .zip, .rar or .7z file. Addons installed from
  such a link have no update source. RAR and 7z files need 7-Zip or unrar
  on the system. SteamOS comes with them. On another system, everything
  else works without them. Install one to add RAR or 7z addons.
- Browses the Popular and Latest lists of CurseForge and WowUp Hub, and
  CurseForge's categories.
- Detects updates by release id first, then by version. Updates one
  addon or all of them, in every installation at once if you like. One
  failed update does not stop the rest.
- Removes addons, or ignores their updates.
- Filters My Addons by name, folder, author or source. It tags libraries
  (addons installed only because another addon needs them) and can hide
  them.
- Rolls back an update. WoWDeck keeps the previous version, and Options
  shows the space those copies use and can clear it.
- Updates addons automatically if you turn it on. It is off by default
  and never runs while WoW is running.
- Shows waiting addon updates on WoW's game page in the Steam library,
  under Play. Update all there shows its progress, and My Addons opens the
  plugin. Link the game in Options first.
- Follows a release channel (Stable, Beta or Alpha) per addon on
  CurseForge and WowUp Hub.
- Imports and exports addon lists in WowUp's export format.
- Backs up and restores the WTF folder (keybinds, macros, UI layout), or
  copies those settings from one WoW version to another, such as Forever
  Beta into Forever. `docs/wtf-backup.md` has the details.
- Leaves the previous version in place when an install fails.
- Copies its diagnostics to the clipboard in one tap.
- Keeps TradeSkillMaster's auction prices fresh and shows its gold
  Dashboard and item Ledger. See [TradeSkillMaster](#tradeskillmaster).

<picture>
  <source media="(max-width: 767px)" srcset="docs/screenshot-panel.png">
  <img src="docs/blank.png" alt="">
</picture>

## Troubleshooting

- **Logs** live at `~/homebrew/logs/wowdeck/` on the Deck (`engine.log`
  and `plugin.log`). Options → About → Diagnostics shows versions and
  recent errors, and **Copy** puts them on the clipboard.
- **No WoW installation found.** Press **Add WoW folder** on My Addons
  or under Options → WoW installations, then pick the folder that holds
  `_retail_`, `_classic_` or another flavor folder.
- **CurseForge errors (403 or 429).** Set your own key under Options →
  CurseForge.
- **Options → Updates names a new version but shows no Update panel.**
  That release has no zip attached yet. Press <img src="docs/glyphs/button-x.svg" alt="(X)" height="16"> on the WoWDeck row
  to check again later, or update by hand as described above.
- **Anything else.** Open an [issue](https://github.com/sigboe/wowdeck/issues)
  and include the logs, your device, its operating system and your
  Decky version.

## Privacy

- No telemetry, crash reporting or analytics.
- WoWDeck goes online only for what you use: addon searches, installs
  and updates, TradeSkillMaster's auction prices, Install WoW's
  downloads, and its own update check once a day.
- WoWDeck never sees your Battle.net account. You sign in to Battle.net
  in its own window.
- The only account WoWDeck signs in to is TradeSkillMaster's, and only
  when you turn on the TradeSkillMaster source.

## Credits & legal

- **WoWDeck Addon Manager** is licensed under [GPL-3.0](LICENSE).
  Third-party notices are in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
- Derived from [WowUp](https://github.com/WowUp/WowUp) (GPL-3.0) and
  adapted for the Steam Deck independently.
  [`docs/wowup-provenance.md`](docs/wowup-provenance.md) records where
  each file came from.
- Not affiliated with or endorsed by Blizzard Entertainment, the WowUp
  project, or SteamDeckHomebrew/Deckbrew. "World of Warcraft" and
  Blizzard Entertainment are trademarks of Blizzard Entertainment, Inc.

## Contributing

- Report bugs and ideas in [Issues](https://github.com/sigboe/wowdeck/issues),
  with the logs from `~/homebrew/logs/wowdeck/`. Troubleshooting says
  how to copy them.
- PRs target [`next`](https://github.com/sigboe/wowdeck/tree/next).
  `main` equals the newest published release and only receives `next` at
  release time, so a PR against `main` cannot merge.
- Branch off `next`, keep commits small and functional with imperative
  subjects, and expect a merge commit rather than a squash.
- A change players can see gets its line in `CHANGELOG.md` in the same
  commit. `docs/changelog.md` describes the format.
- CI runs lint, typecheck, tests and the build on every PR. Development
  below lists the commands.

## Development

WoWDeck has three parts: a TypeScript frontend in the Quick Access Menu,
a Python backend that Decky runs, and the addon engine, a standalone
binary that the Python backend starts and supervises.

`flake.nix` lists the dependencies. With Nix, `make` uses its dev shell
(`nix develop`). Without Nix, install the same packages from your distro
and add `USE_NIX=0`:

```bash
make setup
make lint typecheck test build
```

Merging `next` into `main` publishes a release, tag included.
`docs/development.md` describes the whole release flow, and `AGENTS.md`
holds the project policy.

## Testing on a Steam Deck

```bash
make build package   # -> "build/WoWDeck.zip"
```

The zip keeps the name `WoWDeck.zip` on purpose. The release workflow
attaches it under that name and WoWDeck's own updater looks for it, so
keep the name when repackaging.

Install it in any of these ways:

- Decky (<img src="docs/glyphs/button-qam.svg" alt="…" height="16"> button) → <img src="docs/glyphs/decky-settings.svg" alt="⚙" height="16"> Settings → **Developer** →
  **Install Plugin from ZIP File**.
- `sudo unzip "build/WoWDeck.zip" -d /home/deck/homebrew/plugins`, then
  restart Decky.
- `python3 tools/package.py --keep-stage` also keeps the unzipped plugin
  folder, `build/wowdeck/`. Copy it onto a test device file by file, or
  into `~/homebrew/dev/plugins/wowdeck` to iterate in dev mode.

The engine binary is self-contained. Plugin data lives in
`~/homebrew/data/wowdeck/state.json`. WoWDeck changes addon folders only
inside the selected installation's `Interface/AddOns`.

## License

GPL-3.0. See `LICENSE` and `THIRD_PARTY_NOTICES.md`.
