# wowdeck

## Contents

- [Language](#language)
- [Get Addons rework](#get-addons-rework)
- [WoW clients](#wow-clients)
- [Installing WoW](#installing-wow)
- [Addon archives](#addon-archives)
- [Addon recovery](#addon-recovery)

A Decky plugin that manages World of Warcraft addons on the Steam Deck. This
glossary fixes the language used across UI, engine and docs.

## Language

**QAM**:
Steam's Quick Access Menu: the overlay panel on the right edge of the screen,
hosting Valve's sections and this plugin.
_Avoid_: quick menu, side panel

**QAM section**:
One of Valve's tabs in the QAM's icon rail (Friends, Notifications, …). The
plugin occupies one section.
_Avoid_: QAM tab

**Plugin tab**:
One of the plugin's top-level tabs: My Addons, Get Addons, Options, and Set
up, which takes the place of My Addons and Get Addons while WoWDeck lists no
installation. Set up holds Set up WoW.
_Avoid_: section, page

**Nav bar**:
The plugin tab bar rendered by Decky at the top of the QAM section: Set up
and Options while WoWDeck lists no installation, My Addons, Get Addons and
Options once it lists one, and until the engine has said. Navigation is
clamped: L1/R1 never wrap past the first or last plugin tab shown.
_Avoid_: tab row, pill row, browse nav bar

**Pill bar**:
The plugin tab bar's pills, without shoulder glyphs, switching the views
inside one destination's pane: the TradeSkillMaster destination's Auction
data, Dashboard and Ledger. D-pad Left and Right switch views; L1/R1 still
switch plugin tabs.
_Avoid_: sub-tabs, view tabs

**Destination**:
One of the Get Addons lists: Search, Latest, Popular, Manual Install, and
each helper's destination while its source is on: the TradeSkillMaster
destination, then the ForeverWowCraft destination.
_Avoid_: browse tab, sub-tab, category

**Catalogue**:
What the addon sources offer, as opposed to what is installed: search, the
Latest and Popular lists, an addon's details and categories, resolving a
pasted link, and finding a source for a folder. Read-only: asking the
catalogue never changes an installed addon. When several sources are asked
at once, one failing never stops the others; its failure is reported beside
their results.
_Avoid_: browse service, store

**Manual Install**:
The fourth destination: installing by hand instead of searching a catalogue.
Its pane holds two labeled paths — From a link (a pasted URL) and From a
file (a local .zip/.rar/.7z picked with Steam's file picker). Distinct from
a *manual installation*, which is a WoW install added by hand in Options.
_Avoid_: From URL (the pre-2026-10-24 name), Install from URL, install from file

**TradeSkillMaster**:
An addon source like the others, for the TradeSkillMaster addon and its
TradeSkillMaster_AppHelper library (the source lists the library as required
by the addon). Shown in Options' Helpers section, off until the user turns it
on, and usable only while the user is also signed in to a TradeSkillMaster
account. Turning it on starts sign-in; successful sign-in turns the source
on. While usable it owns the
TradeSkillMaster and TradeSkillMaster_AppHelper folders: no other source
can claim or take them. A source left on while its session ended elsewhere
(revoked, password changed) is **signed out**: a blue dot on Options and on
its source row asks the user to sign in again, and its destination offers an
Options jump to that row.
_Avoid_: TSM app, TSM provider (in UI text), logged out

**Developer addon**:
A folder a source owns (TradeSkillMaster's two, ForeverWowCraft's
scanner and Plans folders) that is a git checkout or carries a development
version instead of a release. WoWDeck never matches or replaces it, whether
its source is on or not. Other addons' git checkouts are left alone as
ignored addons.
_Avoid_: dev build, dev copy

**TradeSkillMaster destination**:
The destination listed after Manual Install, present only while the
TradeSkillMaster source is on, whether usable or signed out. It has three
views: Auction data, which installs the addon for the active installation
and shows the state of its auction data (while signed out it offers the way
back to signing in instead), the Dashboard and the Ledger.
_Avoid_: TSM page, TSM tab

**TradeSkillMaster news**:
The news items TradeSkillMaster sends with its auction data, each a title,
a date, a short text and a link. WoWDeck writes them into the game, which
shows them on TradeSkillMaster's TSM News tab, and shows the same items, those
of the installation from the last 30 days, as plain text on the News page of
TradeSkillMaster's Details. It comes with no dot or other alert, stays
through restarts and while signed out, and is absent before the first sync.
TradeSkillMaster's app message, sent beside it, is the game's to show.
_Avoid_: TSM blog, TSM changelog, announcements

**ForeverWowCraft**:
A helper source for World of Warcraft: Forever. It installs the
ForeverWowCraftScanner addon of the ForeverWowCraft community project. The
addon shows in game the cheapest route to level each profession, priced from
the auction house scans players share. The source sits in Options' Helpers
section and is off until the player turns it on. The first time, a consent
dialog says what WoWDeck sends to the project and what comes back, and only
Accept turns the source on. WoWDeck keeps that consent, with no version, so
off and on again asks nothing. The source installs the scanner from the
project's GitHub releases, for Forever installations only, and never shows
in Search, Latest or Popular. While usable it owns the
ForeverWowCraftScanner and ForeverWowCraftPlans folders, and no other source
can claim them. A scanner already on disk (installed by hand, copied from
another computer, or installed from another source) becomes the source's
with no download, when its folder name and `.toc` title are the scanner's.
While the source is on, WoWDeck does the project's helper's work. It looks
at the project's site on the site's own schedule (every 10 minutes unless
the site says otherwise) and writes the routes and prices of the player's
auction houses into the Plans library. After the player saves in game, it
sends the auction scans the scanner saved to the project's pipe, and every
10 minutes it sends the sightings (merchants, trainers, recipe scrolls and
recipe colours) when they changed. It records each house's freshness from
the pipe's answers, and once a day it fetches the lists of items to scan.
Both go into the Plans library. Turning the source off stops the looks, the
scans, the sightings and the lists at once, and leaves the Plans library as
it is.
_Avoid_: FWC (in UI text), the helper (the project's own desktop app)

**Plans library**:
The ForeverWowCraftPlans folder, a library the ForeverWowCraft scanner
requires. Nobody publishes it. WoWDeck makes it when it installs the scanner,
from its own kept copies of Plans.lua, Fresh.lua and Queue.lua, or the
scanner's empty stubs when it has none. The scanner reads its routes, prices,
freshness and scan lists from it. WoWDeck writes each file whole and keeps a
copy in its own data, one set per Forever installation. A scanner update
never replaces it, and a Plans folder already there (written by the
project's own helper on another computer, say) is adopted as it is. Once the
scanner is gone it is an unneeded library, removed only when the player
chooses.
_Avoid_: Plans addon, routes folder

**ForeverWowCraft destination**:
The destination listed after the TradeSkillMaster destination, present only
while the ForeverWowCraft source is on. It has one view, Scanner, and so no
pill bar.
_Avoid_: FWC page, FWC tab

**Scanner**:
The ForeverWowCraft destination's view of the ForeverWowCraftScanner addon
in the active installation: whether it is installed, its version and a
waiting update, with install or update. When the scanner's old name,
ForeverCraftScanner, is in the installation, it offers Replace instead of
Install: WoWDeck backs up WTF, installs the scanner, carries each
account's saved scans to the new name and removes the old folder. Below the
scanner it lists each auction house whose routes WoWDeck fetched and when,
when it last looked, and the last problem: the site couldn't be reached, its
routes need a newer WoWDeck, or it sent something WoWDeck couldn't use. Then
it lists each auction house whose scan WoWDeck last sent, when, and what came
of it (taken, not needed because the house was scanned recently, or not
taken), and a scan waiting to be retried, with why it waits. The last routes
stay in the game through any problem, and nothing else (no toast, no dot)
tells the player about a problem or a waiting scan. For an
installation that isn't Forever it says the scanner is for World of
Warcraft: Forever; with no Forever installation at all it says there is
none.
_Avoid_: Scanner tab, addon page

**TradeSkillMaster records**:
What the TradeSkillMaster addon recorded in the game's saved settings for
one WoW account of the active installation: sales, purchases and gold logs.
The Dashboard and the Ledger read them through the same filters (Account,
Realm, Character, Period), so they need no TradeSkillMaster sign-in and work
signed out. They are only as fresh as the last logout or reload. The
engine's `tradeskillmaster.ledger*` methods read them under the name the
first version of the feature used.
_Avoid_: Accounting

**Dashboard**:
The TradeSkillMaster destination's view of the gold the player's characters
made and spent: the gold graph, the totals, averages and top items, figured
the way the addon's own Dashboard tab figures them (ADR 0018). It is named
after that tab.
_Avoid_: accounting dashboard, overview, summary

**Ledger**:
The TradeSkillMaster destination's list of every item the player's
characters bought or sold for the filters, with Sold, Earned, Bought, Spent
and Net per item, most recently traded first, and Export, which writes the
records behind it. It is named after the addon's Ledger tab.
_Avoid_: All items, item list, accounting

**Auction data**:
The price data TradeSkillMaster publishes per auction house and per region,
written where the AppHelper library hands it to the addon. It belongs to the
followed realms of the signed-in account.
_Avoid_: TSM data, AppData, price strings

**Followed realm**:
An auction house on the signed-in TradeSkillMaster account's list: a realm,
or one faction's house on a realm with separate faction houses. The list is
the account's, shared with TradeSkillMaster's own app on other computers,
and its length is capped by the account's tier.
_Avoid_: tracked realm, subscribed realm, server

**Library**:
An addon installed only because another addon needs it. An addon needs a
library when its source lists the library as required, or when its TOC
names the library's folder as a dependency, optional ones included. A library
nothing needs is **unneeded**; it is removed only when the user chooses to.
Installing an addon never replaces a library already on disk, whatever its
source (ADR 0009).
_Avoid_: dependency (that is the relation, not the addon), orphan (in UI text)

**Source change**:
Switching an installed addon to another source while it stays the same
addon: Change source, or Manual Install replacing a catalogue addon with an
archive (the takeover). The libraries it needs stay needed.
_Avoid_: provider switch, reinstall

**Destination list**:
The vertical list of destinations in the collapsed Get Addons tab, drawn in
the visual language of the Friends favorites list (icon + label, focused row
highlighted).
_Avoid_: nav bar, menu, sidebar

**Widened mode**:
The Get Addons state in which the QAM widens beyond its standard column so the
selected destination's pane can sit beside the destination list. Otherwise the
tab is collapsed at the standard width.
_Avoid_: expanded, slid-out

**Pane**:
The right-hand area of widened mode holding the focused destination's browse
UI (search field, result lists, URL form) — the "chat" of the Friends analogy.
Addon details are not a pane; they open in the existing details modal.
_Avoid_: detail pane, chat pane, sidebar

**Browse bar**:
The single picker row of the pane: one self-contained component rendered
above the result lists. It decides which of its segments exist for the
active destination (Popular → Source, Category; Latest → Source; Search,
Manual Install and Auction data have no bar), draws them in the fixed order
Source then Category, and hides whatever the current sources cannot act on —
disappearing entirely when nothing can be chosen. There is at most one bar
row, ever, except in the Dashboard and the Ledger. There Account has a row
of its own, shown only with several WoW accounts, and Realm, Character and
Period share another. The rows scroll with the view. Entering a destination
lands focus on the first content row, never the bar.
_Avoid_: picker row, filter row, toolbar, Source menu

**Segment**:
One of the browse bar's items: the Source segment (switches catalogue) or
the Category segment (narrows the active source's list); in the Dashboard
and the Ledger, the Account, Realm, Character and Period segments. Segments close up
to the left when one of them is hidden. A segment's choices open in an
in-pane menu (a list inside the pane, never a Steam popup — ADR 0002
revision 2026-10-24). A category is the active source's content grouping
with provider-specific ids — it is never a destination.
_Avoid_: menu, picker, dropdown row, tab

**Helpers**:
The Options section directly under Addon sources. It holds the source rows
of helpers, the services that work with an account or a third-party site
rather than an addon catalog. TradeSkillMaster's and ForeverWowCraft's rows
are there. One list in the frontend names the helpers, and Addon sources
leaves them out.
_Avoid_: integrations, services, accounts

**Options jump**:
Navigation from Get Addons to Options' Addon sources or Helpers section
carrying a set of marked provider ids. Their rows blink briefly, then focus
lands on the first marked row on screen that can take focus; the jump never
enables or disables anything.
_Avoid_: deep link, shortcut, quick toggle

**Full-screen route**:
A plugin page rendered by Steam at viewport size (e.g.
`/wowdeck/get-addons`) instead of inside the QAM. _Avoid_: full-screen
modal
_Retired_ (2026-10-18): the plugin no longer renders one — Get Addons became
the widened QAM tab (ADR-0001, `docs/adr/0001-get-addons-widened-qam.md`);
the word stays for Steam-surface talk.

**Update dot**:
A 10 px dot pinned to the top-right corner of a tab pill or button, saying
"news here" in a semantic colour (`UpdateDot`, `updateDot.ts`). Orange, Decky's
own notification-badge colour, marks a WoWDeck update: on the Options tab and
the panel's Update button. Blue marks something the user must do: a signed-out
source, on the Options tab and the source's row. No counts.
_Avoid_: badge (that is the Steam library tile's).

**Update channel**:
Which WoWDeck builds the owner is offered: **Stable** (releases from `main`,
"Recommended for most users.") or **Beta** (builds of every change merged into
`next`, "Built from every merged change. Newer features, may have bugs."), the
two the owner picks, or the **PR channel** of a running PR build.
Beta also offers a stable release when it is newer than the latest beta build;
leaving Beta offers the latest stable even when it is older ("Switch to
stable"). Set under Options › Updates › WoWDeck. Installing a beta selects Beta;
installing a stable zip by hand selects Stable. An in-app stable update keeps
Beta selected unless **Move to Stable after release** is on (off by default;
in the channel picker while Beta is selected), which selects Stable as soon as the stable package is verified and staged. A channel chosen in Options stays selected across
restarts.
A test build (`X.Y.Z-test.N`, made for device testing, never published) is on
no channel: no channel is checked, Check again is hidden, and the channel
picker always offers the chosen channel's newest build ("Switch to beta X",
"Switch to stable X") — the way out of a test build.
_Avoid_: release channel (that is an addon's Stable/Beta/Alpha).

**PR channel**:
The update channel a PR build is on: its own pull request ("PR #210"). The
owner never picks it from the list; installing the PR's build joins it, and
picking Stable or Beta leaves it. It is checked like the other channels, so a
newer build of the same PR is offered with the usual dot and toast; with
nothing newer it reads "Up to date with PR #N". Once a beta contains the
merged PR, the owner is moved to Beta and that beta is offered as the update,
though its version sorts below the PR build's. A PR closed unmerged or no
longer listed says so and offers the chosen Stable or Beta channel's newest
build; the owner stays on the PR channel until pressing it, so a PR listed again
offers its newer build. Nothing installs without the owner's press.
_Avoid_: PR mode, PR track

**Test build**:
A WoWDeck build made by hand on a developer's machine, versioned
`X.Y.Z-test.N`. It sits on no update channel; neither channel offers one.
_Avoid_: PR build (that one comes from CI).

**PR build**:
A WoWDeck build CI made from an open pull request a maintainer labeled
`pr-build`, versioned `X.Y.Z-pr.N` (`X.Y.Z` is the release it is based on, `N`
the PR number; a rebuild adds a counter, `-pr.117.2`). It sits on its PR
channel. Options › Updates › WoWDeck › channel picker › "PR builds…" lists the
open, labeled PRs; installing one asks the owner to confirm first. A new commit
rebuilds it when a maintainer pushed it; a push by anyone else removes the
label and the PR leaves the list until a maintainer labels it again.
Once the PR is merged and no beta contains it yet, the update panel says one
is still building.
_Avoid_: test build (that one is built by hand), preview.

**Release notes**:
What the offered WoWDeck build brings, written for players from our
`CHANGELOG.md`. Y on the Update button, or on the WoWDeck row under
Options › Updates, opens them in a modal that also offers Update. Neither
shows them inline.
_Avoid_: changelog (that is an addon's, in its Details modal).

**Check again**:
A WoWDeck update check the owner starts by hand (X on the Update button or
on the WoWDeck row under Options › Updates). Unlike the automatic checks, it
asks GitHub right away, even when the daily check already ran or a failed
check is waiting to retry.
_Avoid_: refresh, force check (in the UI).

**Status tag**:
A small uppercase chip on an addon row stating its state at a glance
(`wowdeck-status-tag`). My Addons rows show Ignored, Unmanaged, Library,
Updated, Paused and the release channel; Get Addons results and their details
modal show Installed or Update available, and Updated, on their own line under
the name. A result counts as installed when My Addons has an addon with the
same provider and id in the active installation.
_Avoid_: badge, pill, label

**Funding link**:
One platform where players can fund WoWDeck (Ko-fi, Patreon, PayPal, …): its
URL and the QR code a phone scans to open it. A Bitcoin address is a Funding
link too, with a QR code for wallet apps. Shown under Options › About.
_Avoid_: donation link, sponsor link

**Supporter**:
Someone who funded WoWDeck and asked to be credited by name. Credit is
opt-in only: a name with no link, amount or tier.
_Avoid_: donor, backer, patron, sponsor

**WowUp Companion**:
WowUp's own in-game addon (WowUp Hub addon 27), which shows WoWDeck's update
data inside WoW. It reads the companion data addon (`wowup_data_addon`) that
WoWDeck writes, which is a different addon. Options › Notifications offers to
install it into the active installation from WowUp Hub.
_Avoid_: companion data addon (that is `wowup_data_addon`), WowUp addon

**Addon row**:
One addon as My Addons lists it, with its TOC dependencies, who needs it
and the game version its installation runs. `addons.list` returns the rows,
and every addon method returns the row of the addon it changed. The engine's
Addon view (`AddonView.ts`) builds both.
_Avoid_: "record", which is the stored addon the row is built from.

**Engine link**:
The frontend's one way to the engine and to `main.py` (`src/engineLink.ts`):
the typed `rpc` and `bridge`, and one event router. The plugin connects
Decky's adapter to it once, at plugin load; tests connect the typed fake
engine. Stores take its `rpc` when they are built and hear its events from
plugin load on, so a change reaches them while the panel is closed. The router
also carries `engine_exited`, `main.py`'s word that the engine ended by
itself. A call
made while no link is connected fails like any engine failure. Its promise
rejects with the code `not_connected`.
_Avoid_: backend module, `api`, subscribing to `backend_event` in a component.

## Get Addons rework

**Title bar**:
The plugin heading Decky renders at the top of the QAM section, with Decky's
own back button on its left. The title text is left-aligned and vertically
aligned with the button; there is no second, in-content title bar.
_Avoid_: header, title float, Browse title bar

**Details modal**:
The existing addon details dialog (identity header, description, changelog,
screenshots, install controls). It is the only details surface in Get Addons;
A on a result row opens it, X installs.
_Avoid_: detail pane, details pane

**Gallery**:
The Details modal page that shows an addon's screenshots as one row of
images, one selected at a time, modeled on the media row of Steam's store
page in Game Mode. Its **full screen** shows the same images one at a time,
filling the Details modal; it is not a separate dialog.
_Avoid_: media section, carousel (that is the Details modal's pages),
viewer, enlarged image

**Focus memory**:
The plugin restores where you were on each plugin tab. One exception: entering
Get Addons always lands collapsed on the nav bar and never restores the
slid-out state; widened mode is entered only by focusing a destination.
_Avoid_: state restore

## WoW clients

**WoW client**:
One game of the World of Warcraft family that Battle.net installs and starts
on its own: Retail, Classic, Classic Era, Anniversary, Forever and their test
versions.
_Avoid_: flavor, game version (in UI text)

**WoW folder**:
The World of Warcraft folder that holds one folder per installed WoW client.
_Avoid_: WoW install, game folder, WoW root (in UI text)

**Installation**:
One WoW client's folder inside a WoW folder, which WoWDeck manages addons for.
_Avoid_: WoW install, flavor folder

**Unavailable installation**:
An installation whose folder can't be reached right now, such as one on an SD
card that's out, also when another card is mounted at its path. WoWDeck keeps it and pauses its addon work until the folder
returns. It is never removed for being unavailable, and it keeps its linked
games, so a card's Play reads "Insert card" after a restart with the card out.
_Avoid_: missing, broken, offline installation

**Client table**:
The one record per WoW client in `backend/src/wow/clients.ts` (`WOW_CLIENTS`).
Each record holds the client's flavor folder, game type, short name, full
name, former names and Battle.net product code. It also says whether Install
WoW can download the client, and gives each client it can download a patch
product and a version UID. Every client lookup reads it, so adding or renaming
a client is an edit to that table alone.
_Avoid_: client map, launch table, name table

**Product code**:
The Battle.net code in `--exec="launch <code>"`: `WoW` starts Retail, `WoWF`
Forever and `WoWC` Classic. `WoWC` covers Mists of Pandaria Classic, Classic
Era and Anniversary, and has only been seen starting Mists.
_Avoid_: launch token, game code

**Version UID**:
The Battle.net ID that selects a game version without starting it, for example
`wow_classic_era`. The player still presses Play in Battle.net.
_Avoid_: product code, launch UID

**Removed installation**:
A WoW installation the player removed in Installation details. WoWDeck
removes it from the list and forgets its addon records. The scan when Steam
starts leaves it out even while its folder still holds WoW. Find WoW installations brings back
every removed installation it finds, and adding its folder by hand brings it
back too. One whose folder isn't there, such as on an SD card that's out,
stays removed. Restoring keeps its Auto updates, Hide and display name. A name
supplied when adding its folder replaces the saved name. No files are deleted.
_Avoid_: blacklist, ignored installation, deleted installation

**Linked game**:
A Steam library game WoWDeck adds addon updates and Play to: the section on
its game page, the badge on its tile and the WoW version choice on Play.
WoWDeck either found it automatically or the player added it. The player
can remove any linked game, and a found game they removed stays removed
through later scans until they add it again or run Find games. The engine
keeps the one list, and the UI and the launch code both read it. With Show
in Steam off, no game counts as linked, but WoWDeck keeps the list.
_Avoid_: manual link, Steam link, detected link, Steam entry

**Launch target**:
What Play starts on a linked game that is a Battle.net shortcut: Battle.net
itself, Retail, Classic or Forever. Each WoW row shows only when Battle.net
lists its client as installed in the shortcut's prefix. Classic is one row
for Mists of Pandaria Classic, Classic Era and Anniversary. It is saved per
Steam shortcut, and Battle.net is the default. Choosing one never changes
the active installation. On DroidDeck there is none: DroidDeck starts each
WoW version from its own Steam game, and Steam's own Play button starts the
version DroidDeck set up for that game. Saved launch targets stay for other
machines.
_Avoid_: launch client (for Battle.net), play target

**Play owner**:
Who starts a linked game when the player presses Play: WoWDeck, or
DroidDeck when DroidDeck's store launcher is installed. It holds for the
whole machine, never one game. The engine decides it once at startup and
reports it in the linked games answer.
_Avoid_: launch owner, launch mode

**Forever**:
The live World of Warcraft: Forever client, installed in `_forever_`. It runs
the Retail game binary; only its folder tells it apart from Retail.
_Avoid_: Forever Live, WoW Forever (in the UI)

**Forever Beta**:
The World of Warcraft: Forever beta client, installed in `_classic_beta_`.
Called plain "Forever" before Forever launched (until 2026-10).
_Avoid_: Forever (beta), Classic Beta

**Settings copy**:
Restoring one WoW version's WTF (its current settings or one of its backups)
into another version's installation. The source is only read; nothing moves.
_Avoid_: migrate, transfer, cross-flavor restore

## Installing WoW

**Battle.net**:
Blizzard's launcher as WoWDeck sees it: the launcher itself, the Steam
shortcut that starts it and the Proton prefix it runs in, taken together. One
Battle.net can install and start several WoW clients. Install WoW gives a
card its own Battle.net, with the prefix on the card.
_Avoid_: Battle.net install, launcher prefix

**Install WoW**:
WoWDeck's guided setup for a player with no WoW yet: it gets Battle.net
ready and downloads the WoW client the player picks. A player who already
has a Battle.net can use it instead of a new one; its shortcut stays as the
player made it. A Battle.net holds one copy of each client, so one that
already has the chosen client can't take it. The player signs in to
Battle.net in Battle.net's own window; WoWDeck never handles the account.
_Avoid_: WoW installer, setup wizard

**Install run**:
What Install WoW's Start does, after one request from the wizard. For a new
Battle.net, the wizard first creates its Steam shortcut, and the engine sets
Battle.net up in it. Then the engine registers the Battle.net, starts the
Agent helper, reads the install form, picks the client's language and
starts the client download. It keeps the run's state: the step it is on,
and how it ended. The run ends when the download starts, when another
download already runs, when Battle.net is still removing an earlier
download after two Agent starts, when a new Battle.net's setup fails, when
the player cancels while WoWDeck checks the connection of a failed start, or in
the handoff. After such a cancel the wizard shows its start page again. A run that ended because Battle.net was still removing a
download starts again when the player presses Start. Onto a card, the
engine picks the Battle.net: the card's own, or a
new one on the card. When this machine has no shortcut for the card's own,
the wizard creates one and the run adopts the card into it instead of
setting Battle.net up. Before anything starts, the run refuses a client that
the Battle.net already has, and the location page greys out such a card.
After a failed setup the wizard removes the shortcut it created. A
wizard that is closed and opened again, or reopened after a plugin reload,
reads that state and shows the run's step. The engine saves the run until
it ends, so a plugin reload doesn't stop it; a reload mid-setup starts the
setup again.
_Avoid_: install job, start sequence

**Prefix runner**:
The one part of the engine that starts a program for Install WoW. It runs
the program through Steam Linux Runtime and Proton, in the Proton prefix of
a Battle.net's Steam shortcut. On SteamOS it calls the runtime directly. On
NixOS it goes through `steam-run`.
_Avoid_: Wine runner, process launcher

**Agent helper**:
A small script WoWDeck runs inside a Battle.net's prefix. It starts
Blizzard's Agent, the background program that downloads and updates games
for Battle.net, and stays connected to it, because the Agent quits 10 s after
nothing talks to it. Install WoW reaches the Agent only through the helper.
_Avoid_: Agent driver, Agent proxy

**Install form**:
What a WoW client needs before its download starts, as Blizzard's Agent
answers it: the space it needs, its languages and its minimum specs. Right
after the Agent starts, the space is Blizzard's high default (11.5 GB for
Classic Era) and the form says the Agent is still estimating; read again a
few seconds later, it holds the estimate (4.8 GB for Classic Era, which took
4.6 GB). The install run reads it once, for the client's languages, before
it starts the download; the room WoWDeck says a client needs comes from
Blizzard's patch data instead.
_Avoid_: install dialog, download size

**Client download**:
WoWDeck downloading one WoW client into a WoW folder through Blizzard's
Agent, from its start to its end. No account is needed. WoWDeck runs one at a
time, and the engine keeps its state: where it is, how far it has got, why
it stopped, and which of Pause, Resume and Cancel it takes now, with the
reason when it refuses one. Every view reads that state, so none keeps a copy
of its own or its own rules.
The download also survives an engine restart or a reboot: the engine saves it
in the plugin's data at every step and picks it up at its next start. A
running download gets an Agent recovery, and a paused one stays paused.
The client joins the installation list only at the registration. Until then
every scan leaves it out, and WoWDeck refuses to add its folder by hand. An
installation that was in the list before the download stays there.
_Avoid_: install job, download task

**Playable check**:
The last step of a client download, after Blizzard's Agent says it is done.
WoWDeck asks the Agent whether the client is playable. If it isn't, WoWDeck
asks Blizzard's update to repair it once and asks again for up to five
minutes. Only a playable client is ready. One that stays unplayable ends in
the handoff, which keeps its files so Battle.net's Scan and Repair can fix it. The Agent's own progress can say playable long before the end,
so WoWDeck never takes that as ready.
_Avoid_: verify, validation

**Registration**:
The step after the playable check. WoWDeck runs Find WoW's own detection on
the WoW folder, so the new installation joins the installation list. It is
linked to the Battle.net shortcut the download ran in. WoWDeck remembers the
folder for that shortcut, so later scans keep the link. The client download
is ready only after this step. A registration that finds nothing still
leaves the client ready, and Find WoW installations can pick it up later.
_Avoid_: import, adding the installation

**Pause**:
The player stopping a client download for a while, to pick it up later from
where it stopped. Blizzard's Agent has no pause that WoWDeck knows of, so
WoWDeck stops the Agent and keeps the files. Resuming starts the Agent again
and asks Blizzard's update to carry the client on. A client download can
pause only while the Agent downloads, never during the playable check, the
registration or a handoff. A paused download still holds its place, so no
other starts. A player's pause never resumes by itself. While the WoW folder
is missing, WoWDeck refuses Resume and names the card to insert. It looks at
the folder at each gameplay report and at each Resume.
WoWDeck also pauses a client download itself when it can't go on but has
something on disk, for example after a Resume without a connection. It says why,
keeps the files, and waits for Resume or Cancel.
_Avoid_: suspend, hold

**Gameplay pause**:
A pause of a client download that WoWDeck makes itself, following Steam's
"Allow downloads during gameplay". While a game runs and that setting is off,
or WoWDeck can't read it, the download pauses. It resumes once no game runs.
A game is anything Steam lists as running, so the Battle.net shortcut and WoW
started from it count. During a gameplay pause the player can resume or
pause. A pause makes it the player's pause, and it then waits for the player.
A resume during a game lets the download go on until that game stops.
_Avoid_: auto-pause, throttle

**Folder wait**:
A pause of a client download that WoWDeck makes when the WoW folder is
missing, usually because the SD card is out or isn't mounted yet after a
reboot. Another card at the same path doesn't end the wait. If the Agent
fails while the folder is missing, WoWDeck stops the Agent and waits instead
of handing off, and removes nothing. A download that
finds its folder missing when the engine starts waits the same way, with no
Agent started. Whenever a drive is mounted, WoWDeck checks the folder and
resumes the download once it is back. If a game holds downloads by then, it
becomes a gameplay pause. The player
can pause or cancel it. Resume is refused until the folder is back. If the
Agent won't carry the download on once the folder is back, it ends in the
handoff with its files kept.
_Avoid_: SD card error, missing folder handoff

**Cancel**:
The player giving up a client download. WoWDeck stops Blizzard's Agent, then
removes the partial client from the WoW folder, as the handoff does, and keeps
Battle.net and its shortcut, so a new download can start right away. A
client download can be cancelled while the Agent downloads, while it is
paused, while it resumes and while WoWDeck checks the connection of a failed
start. During a resume, WoWDeck stops the Agent's start
at once instead of waiting for it. It removes the partial client only once
nothing runs in the Battle.net's prefix, and keeps the files otherwise. With
the WoW folder's SD card out, WoWDeck removes the partial client once the card
is back: when it is mounted, when the engine starts, or before the next Agent
start in that Battle.net. The player may have finished the client on another
machine meanwhile, so WoWDeck removes only files it knows to be its own
unfinished download. That Battle.net must still list the client as not
installed, which ends at 1 to 2 % of a download. The client must hold no
settings or addons. The files must also be as Blizzard's Agent left them.
WoWDeck reads their paths, sizes and newest time when a pause stops the Agent,
and compares them before it deletes. A card's own Battle.net goes everywhere
the card does, so there its list is enough when WoWDeck has no such reading.
The files stay for good when one of these fails or when WoWDeck can't tell, and
also when something runs in the Battle.net's prefix at that moment. The same
comparison comes before a cancel of a paused download and before a resume.
Files that changed during the pause then stay, whatever becomes of the
download.
On a drive without WoWDeck's marker, a cancel deletes only on the filesystem the
download went to, which WoWDeck knows by its UUID. Another drive at the same
path counts as the right one being out. When WoWDeck can't read the UUID, it
deletes nothing. Blizzard's Agent would carry the cancelled download on over
that other drive, so WoWDeck doesn't start the Agent of that Battle.net until
the player puts the first drive back or takes the other one out.
A cancelled client whose files still wait for that removal stays out of the
installation list. If WoWDeck added it to the list during the download, as 1.7.1 and older
did, the cancel takes it off.
The Agent still knows the client after that, so the next time WoWDeck starts the
Agent in that Battle.net, it has the Agent forget the client before the
install form. When the Agent holds on to the client, it blocks every new
download in that Battle.net, so WoWDeck starts the Agent once more and asks
again. A new download of the same client then starts from zero, also
with another client in the WoW folder. The
player can't cancel it while the install call is under way, during the
playable check or the registration, or while it is already stopping.
_Avoid_: abort, uninstall

**Agent recovery**:
What WoWDeck does when Blizzard's Agent, or WoWDeck's helper for it, stops
while the Agent downloads a client. A kill, a Steam restart or a suspend can
stop it. WoWDeck starts the Agent again and asks Blizzard's update to carry
the client on from the files on disk, as a resume after a pause does. It
never sends the install call a second time, because the Agent refuses it. If
the Agent stops again three times in a row before it reports any progress,
WoWDeck pauses the download with its files, or hands it off when nothing was
downloaded. When the Agent survives a Steam restart or
a suspend, WoWDeck has nothing to recover and the download goes on.
_Avoid_: retry, restart, recovery (that word names the plugin's own repair)

**Handoff**:
How a client download ends when Blizzard's Agent answers something WoWDeck
doesn't expect and nothing was downloaded yet. With something downloaded, WoWDeck
pauses it instead (see Pause). An install run whose earlier step fails, such as the Agent
helper's start or the install form, ends in the same handoff, with nothing
to remove. WoWDeck stops the Agent, removes the partial client from the
WoW folder and keeps Battle.net and its shortcut. It then tells the player to
open Battle.net and install World of Warcraft there, with a button that
starts the shortcut. When a start fails because the Agent gave no answer or an
unexpected one, WoWDeck first asks Blizzard's patch service once. It also asks
when the Agent keeps holding a client from an earlier download. If Blizzard
can't be reached either, WoWDeck tells the player to check the connection
instead, and Try again starts the same install run through the same Battle.net. A client that is fully downloaded but stays unplayable
keeps its files, and the player repairs it in Battle.net with Scan and Repair. So
does a download whose SD card was pulled while the Agent wrote, when the Agent
won't carry it on after the card is back, so Battle.net can reuse what was
downloaded. WoWDeck never retries the download, and it doesn't drive
Battle.net's window instead. An Agent that stops while it downloads gets an
Agent recovery first, and only a recovery that keeps failing with nothing
downloaded ends in the handoff. A saved download whose Battle.net is gone when the engine starts
also ends in the handoff. A missing WoW folder never does (see Folder wait).
When the handoff removed the partial client, the Agent forgets the client
at its next start, as after a cancel, so a later download of it starts. When
the handoff kept the files, the Agent keeps the client too.
_Avoid_: fallback, failed download

**Patch product**:
The name Blizzard's patch servers give a WoW client's files, for example
`wowf` for Forever or `wow_classic_era` for Classic Era. Install WoW downloads
a client by its patch product. It is not the product code that starts a
client. It is also the client's version UID: Battle.net does not know a client
that the Agent installed under another uid. Before Install WoW offers a
client, it asks Blizzard's patch service for the patch product's versions. It
leaves the client out as retired when the answer is a 404 or lists no build.
_Avoid_: product code, TACT code

**Region**:
The part of Blizzard's service a client downloads from and Battle.net signs in
to first: us (the Americas and Oceania), eu, kr or tw. Install WoW never asks
for it. It takes the region of the country Steam places the player in, and
sets up in the language that matches Steam's own. China has no region of its
own in Install WoW: a player in China gets tw.
_Avoid_: realm region, server, locale

**Branding**:
The name and artwork Install WoW gives the Steam shortcut it creates. There are
six: World of Warcraft, Mists of Pandaria Classic, World of Warcraft Classic,
Burning Crusade Anniversary, World of Warcraft: Forever and Battle.net. Each
client preselects its own, and only a pick gives Battle.net. Each branding has
one curated artwork set, except World of Warcraft Classic and World of
Warcraft: Forever, which have two: Alliance and Horde. Alliance is preselected.
The player picks once, on the wizard's branding page before Start, and the
shortcut is created under that pick.
A shortcut the player made keeps its name.
_Avoid_: theme, skin, art pack

**Card**:
An SD card or USB drive that holds a WoW folder. A card that Install WoW set up,
at the WoW folder it offers or at one picked through Custom, also holds its own
Battle.net and WoWDeck's marker, which names the card with
an id of its own. WoWDeck shows a card by its label, or as "SD card" or "USB
drive" when it has none. The machine keeps that name with the card's shortcut.
When the card turns up at a new mount path, after a relabel or in another mount
order, its shortcut, installations, addon records and a client download into
its WoW folder follow it; an installation keeps its id, and nothing is added at
the new path.
WoWDeck knows a card by its card id, not by its label or mount path: another
card at the same path isn't that card, and counts as out. Two such cards with
the same client are two installations with the same path. A card with no marker
has no id: WoWDeck tells it from every card with one, but not from another card
with none. Only the cleanup after a cancel or a handoff does, before it deletes
anything.
While the card is out, the shortcut stays in the library and WoWDeck's Play on
its page reads "Insert card" with the card's name; pressing it starts nothing.
_Avoid_: removable drive, external drive, SD (in UI text)

**WoWDeck's marker**:
The file `wowdeck.json` in the WoW folder of a card Install WoW set up. It
holds the shortcut's branding and artwork set, where the card's Battle.net is
(relative to the WoW folder) and the card id, a random id written at install.
It holds nothing about the player, the machine or the account. Each machine
records the card id against the shortcut it made for that card, and a second
Install WoW onto the card uses the card's Battle.net instead of setting up
another, on any machine: one with no shortcut for the card adopts it first.
_Avoid_: card file, manifest, tag

**Adopt**:
WoWDeck creating the Steam shortcut for the Battle.net on a card that was set
up on another machine, with the branding chosen there. It happens by itself
when the card is inserted, and WoWDeck gets the card's Battle.net ready in the
background. Set up WoW and Play read "Getting <card> ready…" until Proton has
re-synced the card's prefix to this machine. A machine adopts a card once: the shortcut stays while the card
is out, follows the card to a new path, and isn't adopted again after the
player removes it, until they run Find WoW installations. That creates the
shortcut again with the same branding and art, and Find WoW's own toast names it.
Install WoW onto a card this machine has no shortcut for adopts the card too,
as the first step of its run, and waits while the card's Battle.net gets ready.
_Avoid_: import, restore, re-add

## Addon archives

**Addon folder**:
A folder containing at least one `.toc` file directly inside it. Its TOC's
presence alone does not establish compatibility with a particular WoW client.

**Present release**:
A source's release whose every folder is in AddOns with the fingerprint the
release lists for it. The release of an addon's record is the one present on
disk. When only some of its folders match, the release is **partly present**.
A folder with the right name but other files doesn't count (ADR 0029).
_Avoid_: "installed version", which is the TOC's version string.

**Release archive**:
One addon release's archive file, downloaded or copied in from a picked
file, held from then until it is disposed of. The preview and the install
read where it installs from it.
_Avoid_: "download", which is only one way to get it.

## Addon recovery

**Previous version**:
A saved addon version available through Roll back.
_Avoid_: "recovery copy", which belongs to an unfinished addon operation.

**Recovery copies**:
Addon folders preserved to recover from an incomplete addon operation. They
are distinct from the previous version offered through Roll back.
_Avoid_: "kept files", which also describes the previous version.

**Recovery required**:
The state of a WoW installation whose unfinished addon operation leaves its
addon state uncertain. Further addon changes pause until recovery resolves it.
_Avoid_: "broken installation", which suggests WoW itself cannot run.

**Engine**:
The Bun backend process started by `main.py`. It owns addon work, settings,
update checks and normal update staging. The frontend calls its typed RPC.

**Recovery screen**:
The plugin screen shown when the engine cannot start, or cannot say which
installations there are. It has Retry, and below
it the newest Stable and Beta builds. Either build installs over the broken
one through Decky's prompt. The screen never calls the engine. `main.py`
reads the releases and the recovery updater stages the chosen build. The
installed build then picks its update channel on its first start.

**Recovery updater**:
The Python module shipped beside `main.py` that downloads a supplied release,
checks its digest and package, and returns a private staged zip. It works
without the engine and never writes engine settings.
