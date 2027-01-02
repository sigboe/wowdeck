# Focus, controller navigation, modals and forms

Part of the [UI guide](README.md). README.md explains the rule markers (MUST, SHOULD, [GENERAL], [PROJECT]) and the evidence tags (OFFICIAL, LIVE, DEVICE, …).

Rules F1–F11 and the project's focus rules, the details-modal workaround, pagination, the navigation contract and forms.

## Contents

- [6. Focus, controller navigation, modals and forms](#6-focus-controller-navigation-modals-and-forms)
- [6.1 Facts about `Focusable` (installed `@decky/ui` 5.0.4, OFFICIAL types)](#61-facts-about-focusable-installed-deckyui-504-official-types)
- [6.2 Rules — general [GENERAL]](#62-rules--general-general)
- [6.3 Rules — project [PROJECT]](#63-rules--project-project)
- [6.4 Details modal: carousel and scrolling (workaround, not a pattern)](#64-details-modal-carousel-and-scrolling-workaround-not-a-pattern)
- [6.5 Pagination focus](#65-pagination-focus)
- [6.6 Navigation contract (testable, per screen)](#66-navigation-contract-testable-per-screen)
- [6.7 Forms](#67-forms)

## 6. Focus, controller navigation, modals and forms

Options update navigation, owner decision from PR #210 review: Right from the
rightmost control of any Options row moves to the floating Update button.
Left returns to the originating control and restores the list's scroll offset.
A row's own horizontal controls take precedence. When Update is absent or
disabled, Right keeps its normal behavior. `updatePanelNavigation.ts` handles
this through the Options group's direction handler and the Update button's
return handler. Controller behavior remains unverified on hardware.

Every icon-only glyph in a Field's right column goes through `RowGlyph`
(`src/components/RowGlyph.tsx`): `RowChevron` for rows that open a modal,
`RowSpinner` for a running action, `RowGlyph` around any other icon, and
`busyIcon` switches between an icon and the spinner. A bare icon sits level
with the label's first line. On "Find WoW installations" it sat 18.7 px above
center (DEVICE, 2026-11-12), while every `RowChevron` row measured 0.0. Right
columns holding a button or text (an addon row's menu button, a search
result's download count) keep Steam's own placement, and so does the spinner
that swaps in for them.

Modal-opening rows use `RowChevron` inside a native `Field`. Its width stays
in the right control column. The glyph is positioned against the whole row,
so a wrapped description does not push it above center. Steam's normal right
inset stays in effect. `verticalAlignment="center"` and
`childrenContainerWidth="min"` are already Field defaults; the former aligns
the label, not the right column. Setting them explicitly does not fix this.

Local Chromium measurement on 2026-11-12, using the captured Steam Field DOM
and both `library.css` and `sp.css`, reproduced a 20 px center error with the
bare icon. Rendering `RowChevron` reduced it to 0 px, with the right inset
unchanged. This is a local stylesheet check, not a device result. The normal
component tests replace Steam controls and cannot verify this geometry.

Footer actions need `DialogTwoColLayout _DialogColLayout` around their
`Focusable flow-children="row"` group when there are two buttons. Direct
children of `DialogFooter` do not get the two-column layout. The same local
check measured a 28 px gap after adding the wrapper. Inside the dialog body,
actions are whole-row Fields and inputs use TextRow. Backup status and
progress also sit in native Fields, so they keep the same row insets.

## 6.1 Facts about `Focusable` (installed `@decky/ui` 5.0.4, OFFICIAL types)

- `flow-children?: string` — maps to SteamUI's layout enum
  (NONE/COLUMN/ROW/GRID/GEOMETRIC). Valid string values for this prop are
  UNVERIFIED beyond what COMMIT 4eb1029 recorded and the device check in
  [§8.4a](device-notes.md#84a-device-observations-2026-10-13): `"row"` → `layout 2`; `"horizontal"` → no layout set.
- `onActivate`, `onCancel`, `focusClassName`, `focusWithinClassName`,
  `noFocusRing` are declared on `Focusable`.
- `FooterLegendProps` (inherited) declares `onGamepadFocus`, `onGamepadBlur`,
  `onOKButton`, `onCancelButton`, `onSecondaryButton`, `onOptionsButton`,
  `onMenuButton`, `onGamepadDirection`, `preferredFocus`,
  `navEntryPreferPosition`, and action-description props.
- `NavEntryPositionPreferences` (FIRST/LAST/MAINTAIN_X/MAINTAIN_Y/PREFERRED_CHILD
  = 0..4) **is exported by 5.0.4** from the FooterLegend module.
- A `ref` on Decky's `Focusable` may be silently `null` (LIVE, Details-text
  investigation). Put refs on plain DOM elements nested inside.
- **Footer legend source (DEVICE, 2026-10-13).** Steam's footer bar (the
  Steam-owned strip with A SELECT / B BACK) takes its Y/X labels from the
  *currently focused* element and its ancestors. A `Focusable` carrying
  `onOptionsActionDescription` / `onSecondaryActionDescription` that nobody
  focuses shows nothing, and `preferredFocus` on it did not change that. What
  worked: wrap the content in `<Field focusable highlightOnFocus={false}
  padding="none" bottomSeparator="none" childrenLayout="below"
  childrenContainerWidth="max" {...legendProps}>`, so the focus target itself
  holds the legend props. The Decky "Web Browser" plugin's Default Tabs rows
  (X DELETE, Start REORDER) use the same `Field focusable` pattern. The label
  props only fill the legend; the matching button props
  (`onOptionsButton` = Y, `onSecondaryButton` = X) must also be passed.

## 6.2 Rules — general [GENERAL]

**F1 MUST** give every focus target visible focus styling by using platform
components. For custom `Focusable`s, check that a focus ring or highlight
actually appears (visual tier, [§8](verification.md#8-testing-and-verification)).

**F2 MUST** keep a modal's B-button/close working: pass `onCancel` and
`closeModal` to `ModalRoot`. `ModalRoot` closes the modal after its
`onCancel` runs, so `onCancel` can't keep it open. When B has to do
something else, such as going back a page in Install WoW, put
`onCancelButton` on the focused control or on a `Focusable` group around
the page. Steam's nav tree runs that handler first. Steam ignores
`preferredFocus` on a page that comes back while the modal stays open, so
focus the row with `requestFocus`. (DEVICE, kaptan, 2026-12-03, `InstallWowModal.tsx`.)
The same goes for a page whose content changes while the modal is open, such
as a read that fails: a focus stop that shows up later gets no focus by itself
(DEVICE, kaptan, 2026-12-31, #578). `usePageFocus` (`src/pageFocus.ts`) moves
it there, and leaves a player who moved to another button where they are.

**F3 SHOULD** keep modal focus management to `ModalRoot`'s own behavior.
Commit 7370532 records (LIVE) that focus returns to the opener on close; no
restoration code exists in `src/`. After a panel *remount* (G4) it did **not**
reproduce on the observed device: focus landed on a different element (DEVICE,
[§8.4a](device-notes.md#84a-device-observations-2026-10-13) part 2) — see backlog U-5.

**F4 MUST NOT** make a non-focusable scroll region the only way to read
content, unless you provide an alternate input route. The Details modal uses
`registerDirectScroll` (`src/valveScroll.ts`) for that reason (6.4).

**F5 SHOULD** render link content as real `ButtonItem`s. Anchors injected with
`dangerouslySetInnerHTML` are invisible to gamepad focus (LIVE, Details
modal). The project extracts links and shows up to 6 buttons. The planned
Details redesign deliberately drops this and accepts pointer-only links
(backlog U-18).

## 6.3 Rules — project [PROJECT]

**F6** (superseded 2026-10-15 by S14; kept as a record). Rows with several
action buttons used `flow-children="row"` plus
`navEntryPreferPosition={MAINTAIN_X}` to preserve the horizontal position when
the user pressed Up/Down (`InstalledView`, COMMIT 4eb1029). Still valid if a
grid of per-row buttons is ever needed again. Root cause (LIVE,
inspected via CDP, recorded in the commit): without `navEntryPreferPosition`,
SteamUI falls back to the node's own remembered last-active child index.

  - `navEntry.ts` finds the enum via `findModuleExport` and degrades to a
    no-op if not found. `@decky/ui` has exported `NavEntryPositionPreferences` since 4.12.1, so
    that lookup is *probably* replaceable by a direct import; the comment
    "The enum isn't exported by `@decky/ui`" in `navEntry.ts` is stale for the
    lockfile version. Do not change it opportunistically (backlog U-11) — it
    must be tested on a device, because the types say nothing about the DFL
    the loader on the device ships: UNVERIFIED.

**F7 [PROJECT] MUST** use `flow-children="row"` for horizontal groups. All
uses of `"horizontal"` were replaced in commit dd81038 (U-4 resolved). History:
about 20 `Focusable`s used `"horizontal"`. Per COMMIT 4eb1029 that is not
a valid value. **Device check ([§8.4a](device-notes.md#84a-device-observations-2026-10-13)):** on SteamOS 3.8.28 / Decky 3.2.10 the
nav nodes for `"horizontal"` groups carry no `layout` at all, whereas `"row"`
yields `layout === 2`. So `"horizontal"` is confirmed to configure nothing;
the rows work through SteamUI's default handling: Left/Right in the toolbar
`"horizontal"` group moved correctly with synthetic keys (DEVICE, [§8.4a](device-notes.md#84a-device-observations-2026-10-13) part 2).
The `layout === 2` reading for `"row"` was first seen on Decky's own `TextField`
wrappers; part 2 later found it on this project's `InstalledView` action row
too. Do not mass-edit (backlog U-4).

**F8 [PROJECT] SHOULD** treat `onGamepadFocus` as the only reliable per-element
focus hook (the focus-scroll watcher that used it was removed with S14). A `MutationObserver` on `gpfocus` was tried and never corrected
anything live (header of the removed `focusScrollWatcher.ts`, git history). `gamepadFocusProp` returns
an untyped spread because earlier typings did not declare the prop. Since 4.12.1
it **is** declared and a typed `onGamepadFocus={(e) => ...}` compiles (checked
for this guide, [§3.3](general.md#33-compilable-examples-general) scratch file). The helper's own duck-typing for the event
target is still necessary (G7).

**F9 [PROJECT] SHOULD** set `.focus()` on the element, not simulate input,
when moving focus programmatically: SteamUI's nav tree picks up a real
`.focus()` (LIVE). Always wait one `setTimeout` tick before correcting scroll
afterward (60 ms in `resetListFocusAndScroll`), because Decky's native
scroll-into-view runs after focus and will overwrite an earlier correction.

**F11 [PROJECT] MUST** open every dialog and menu with `showModal` and
`showContextMenu` from `src/popupFocus.ts`, never with Steam's own from
`@decky/ui` (the linter checks this). Over a dialog, call `focusNextPopup()`
from the same file right before `openFilePicker`, and pass it to a
`DropdownItem` as `onMenuWillOpen`. Steam often shows no focus in what opens
over a dialog that came from the panel (#568, [§8.4j](device-notes.md#84j-a-popup-over-a-dialog-from-the-panel-2027-01-02)).
For two seconds after an opening, a popup without focus gets it on the entry
Steam picked, else on its chosen entry, else on its first. What has focus
keeps it. Read whether anything has focus with `steamFront()`
(`src/playersFocus.ts`), not with `activeElement`, and use `giveFocus()` there
when Steam's window may be inactive. On kaptan the menu, the dropdown and the
name dialog of test O-6a had focus in 10 of 10 openings each (DEVICE,
2027-01-02).

## 6.4 Details modal: carousel and scrolling (workaround, not a pattern)

Update 2026-10-15 (owner at 1080p; DEVICE, read-only CDP of Steam's news view
and of our modal):
- **Size by proportion, never by the Deck's pixels.** Steam's news pages are
  80 % of the screen width (683 of 854 px on the Deck, 1200 of 1500 px at
  1080p), start under the 40 px top bar and run to the bottom of the screen,
  behind the footer (which blurs again on top). The card is at most 640 px,
  centred; pages keep `scroll-padding: 68px 0 56px`. Ours had 683 × 494 px
  fixed, so on a bigger screen it looked like a small window. Ours now run the
  full height, but a page is `min(80vw, 688px)` wide (card + padding), so the
  neighbouring cards still peek in at the sides at any resolution, as on the
  Deck (owner: an 80 %-wide page at 1080p pushed them off screen; Steam's own
  news view does that too at 1080p, we deliberately keep them visible).
- **No black behind it.** Every modal gets Steam's `.ModalOverlayBackground`
  dim layer (`rgba(0,0,0,.85)` + `blur(3px)`); the news view is not a modal and
  has none, only `blur(5px) brightness(0.65) saturate(0.7)` over the live
  screen. Details clears that one layer while open and restores it on close.

The Details modal is a horizontal carousel of 2–4 full-screen pages
(Description, Changelog, Gallery only when the result has screenshots), modeled
on Steam's news view ([§8.4b](device-notes.md#84b-steam-news-view-reference-design-2026-10-13-read-only)-2). Verified on the device with the owner
(DEVICE, 2026-10-13).
News (#510, 2026-12-26) sits first and exists only for TradeSkillMaster's
Details when it has news from the last 30 days. The opener reads the news
before the modal opens, so the pages never change while it is open. Each item is plain text with a
pointer-only Read the post button; the page's A action ("Read the post")
opens the post of the linked item nearest the screen's vertical centre. An empty Changelog whose source names a
notes page (TradeSkillMaster) shows a pointer-only Open <host> button, and
A on that page opens the same page. The Plans library's Details has no
Changelog page.
Relationships (WF-11, 2026-10-16) sits after Changelog and exists only when
the addon has dependencies, like Gallery only with screenshots: Required /
Optional / Embedded libraries as on CurseForge's website tab of that name,
each group with one line saying what it means here (installed along / not
installed automatically / ships inside), names and thumbnails looked up
once (`addons.lookup`), and an Installed or Missing tag. No dependants:
CurseForge's API has none (`/v1/mods/{id}/dependents` is 404) and WowUp has
none. DEVICE (2026-10-16): "DBM - Dungeons" showed Required → DBM-Core
INSTALLED; BigWigs showed its 11 embedded libraries (one without a file for
the installation's game version as "CurseForge project 1285016").

- **Breaking out of Steam's dialog box.** Steam wraps modal content in a
  660 px `DialogContent` (background `rgb(14,20,27)`, padding 24 px), inside an
  `overflow: auto`, `position: absolute` wrapper (854×452 at y=40), inside
  `ModalOverlayContent` / `FullModalOverlay` (854×534, no transform). The
  dialog carries an identity `transform` that is *animated*: setting inline
  `transform: none` leaves the computed value `matrix(1,0,0,1,0,0)`, so a
  `position: fixed` child resolved against the (0×0) dialog and the whole
  modal rendered at zero size, off-centre. What works: walk the ancestors up to
  the absolute `overflow: auto` wrapper (found by computed style, never by
  obfuscated class names) and set `animation: none`,
  `transform: none !important`, transparent background, no shadow/border,
  zero padding. Then `position: fixed; inset: 0` really is the viewport
  (`stripModalChrome`, `AddonDetailsModal.tsx`). The modal is destroyed on close,
  so nothing is restored.
- **Layout.** Pages are 683 px wide (635 px card + 24 px each side), 494 px
  tall, 40 px below the top; the active page is centered so about 85 px of each
  neighbour shows. The track moves with a CSS `translateX` transition (Steam
  itself scrolls a react-virtualized grid with no snapping or CSS transition);
  neighbours are not dimmed or scaled. A 6 px dot row replaces the old tab row.
- **Per-page scroll.** Each page is its own `overflow-y: auto` scroller, so a
  neighbour keeps its scroll position, as in Steam (one neighbour was at
  `scrollTop` 3096 while the active one was at 0).
- **Input.** The right stick emitted nothing through
  `RegisterForControllerInputMessages` (LIVE). LB/RB and D-pad Left/Right switch
  pages, except that Left/Right step the images while the Gallery's images
  have focus (below); D-pad Up/Down are captured raw. `registerDirectScroll`
  (`src/valveScroll.ts`) implements Valve's own gamepad-scroll regions
  (docs/valve-bpm-scrolling.md [§3.3](general.md#33-compilable-examples-general), sp.js module 50908): one press scrolls
  30 % of the page's viewport as a sine-eased tween of
  clamp(distance/1000·200, 300, 500) ms — per-press distances on panel-sized
  viewports always sit at the 300 ms floor, exactly the ~300 ms measured on
  Steam's All Games list — and holding auto-repeats after 400 ms, then every
  50 ms (Valve's ButtonRepeatHandler staircase), each repeat retargeting from
  the running tween's *target* at linear timing, so a held D-pad glides at a
  constant speed instead of restarting the ease; repeats stop when the
  scroller has no room left (Steam's 2 px tolerance, `scrollEdge.ts`) but stay
  armed, so content growing mid-hold resumes scrolling. Wheel and touch stay
  the browser's: unanimated, never moving focus (Valve, [§4](architecture.md#4-this-plugins-architecture-and-conventions-project) of the report).
  History: a fixed-step 120 ms repeat (`registerVerticalNav`) was visibly
  stepped and removed; the per-frame 260→900 px/s velocity ramp
  (`registerHoldScroll`, 2026-10-13) was replaced by this on 2026-10-25 once
  the report showed Valve's real model. A D-pad held across an LB/RB page
  switch scrolls the new page only after a fresh press (the registration is
  per page, as with the ramp); the S29 edge bell gates on the scroll tween's
  *target*, so a press at the edge rings at once even while the last tween is
  still settling.
- **One focus target.** The page-wide `Field focusable` (6.1) is the only
  focus target on every page, including the Gallery. Gallery images are never
  `Focusable`s (when they were, focus never reached them and the page would
  not scroll). The modal tracks the selected image and full screen itself
  (`src/gallery.ts`). The Gallery looks and moves like Valve's row, but its
  focus handling is ours.
- **Gallery (#512, 2026-12-27).** It copies the media row of Steam's store
  page in Game Mode and its full-screen view, not the Media page's grid.
  The row holds 16:9 tiles on black, each 85 % of the row wide with a 12 px
  gap, and fits every image whole. While the images have focus, the selected
  tile has Steam's focus ring. The row slides in about 180 ms, ease-out, to
  centre the selected tile, but the first tile stays flush left and the last
  flush right.
  - What has focus decides what Left/Right do, as on Steam's store page, where
    the media row sits in a vertical page. You arrive with focus on the card,
    and Left/Right turn the page as on every other page. Down moves focus into
    the images, where Left/Right step the selection and stop at both ends with
    the bell. Up goes back to the card. The ring is on the card or on the
    selected tile, never on both. `src/gallery.ts` holds this as `focus`.
    The page `Field` is still the only target Steam knows about.
  - Why (owner, 2026-12-27): the first build stepped the images as soon as the
    page showed, so the D-pad had to walk every screenshot to reach the next
    page. Microsoft's gamepad guide calls that a focus trap and makes such a
    list one stop you enter. Scroll position can't decide it instead, because
    the page barely scrolls and nothing would show the state.
  - Entering, stepping and leaving play Steam's move sound (`BasicNav` through
    `SteamUIStore.GamepadUIAudio`, `src/steamDom/navSound.ts`). A held Up or
    Down only scrolls. LB/RB always turn the page, and the Gallery keeps its
    selected image while other pages show. A opens full screen from the card
    or the images. A tap on the selected tile does the same, and a tap on
    another tile selects it. A swipe on the row steps the images, and a swipe
    elsewhere on the card turns the page.
  - Full screen is an overlay inside the modal that runs from below Steam's
    top bar to the bottom of the screen, one image per screen width.
    Left/Right and swipes step and stop at the ends. LB/RB, Up/Down and taps
    do nothing. B, named "Back", returns to the same image in the row. The
    page Field's `onCancelButton` takes that B before `ModalRoot` would close
    the modal.
  - Nothing wraps, and there is no counter, dots or arrows. A screenshot's
    title shows in Valve's store badge on the selected tile once the
    images have focus. It slides in and fades after 4.6 s. The selected tile
    and its neighbours load the full image over the thumbnail, and the others
    show only the thumbnail. A failed image stays in place as a "Couldn't load
    this image." tile, in the row and in full screen, and A ("Retry") reloads
    it.
  - The owner tested and approved it on 2026-12-27. Regression row D-2 covers
    it.
- **Focus ring.** The visible "border" on Steam's news card is its focus ring,
  not a border: `outline: 2px solid rgba(255,255,255,0.6)` with
  `outline-offset: 2px` (2 px gray, 2 px gap). The card itself has `border: 0`.
  Our active card draws the same outline.
- **Y/X actions.** Both close the modal after they run. From Get Addons, X is
  Install, Reinstall, or Update when the installed addon has one, with the
  row's status tags under the name (`resultInstallLabel`, `resultTags`,
  `src/addonSession.ts`); My Addons offers X only as "Update" when an update
  is available.
- **Bell only at the edges (S29, 2026-10-16).** The 2026-10-13 note that no
  bell played was wrong or went stale: the owner heard the bell on every
  Up/Down step, because the single stage Field gives Steam's navigation nowhere
  to go. The stage now answers `onGamepadDirection` like Steam's ScrollPanel:
  silent while the page can scroll (or a neighbouring page exists for
  Left/Right, or the Gallery's selection can step, or Up/Down enters or
  leaves its images), one bell per press at
  the edge. In the Gallery's full screen Left/Right ring at the first and
  last image and Up/Down always ring. Earlier failed attempts at the
  bell (546068b sentinels, f3c06b1 wrapper removal) are superseded; do not
  reintroduce an inner scroll pane that leaves Up/Down to Steam's navigation.

**F10 [PROJECT] MUST** offer a **Browse** button (`openFilePicker` from
`@decky/api`, `FileSelectionType.FOLDER` or `.FILE`) next to any text field that
asks for a filesystem path, instead of making the user type it on the on-screen
keyboard. Layout: the same row as the field, as an icon button
(`FaFolderOpen`, tooltip "Browse for folder") inside a `Focusable
flow-children="horizontal"` row, exactly like the Search and Install-from-URL
rows, so D-pad Right moves from the field to the button. On pick, write the
path into the field (the user can still edit it); on cancel (the promise
rejects) do nothing. The picker is a modal, so the panel is unmounted while it
is open (G4): keep a form draft in module scope (a subscribable store read
with `useSyncExternalStore`) so the picked path reaches the remounted form
whether it arrives before or after the remount. When the path is all the form
needs first, open the picker straight from the row and show the rest of the
form in a modal after it returns, as Add WoW folder does (`src/addWowFolder.ts`,
`AddInstallationModal`). Then nothing has to survive the unmount. The export
dialog's folder/file pickers in `AddonPortabilityModal` use `openFilePicker`
too. Source of the API: installed `@decky/api` types
(OFFICIAL). Not yet verified on a Deck (see action items).

## 6.5 Pagination focus

Superseded 2026-10-15: lists load more (S18) instead of paging, so focus stays
on the "Load more" row and the new rows appear below it. The old Prev/Next
focus reset (`resetListFocusAndScroll`) was removed. UNVERIFIED on a Deck where
focus lands after a load; if it jumps, move focus to the first new row.

## 6.6 Navigation contract (testable, per screen)

Use this as the template when changing a screen. Rows marked (LIVE) were
observed by prior maintainers; everything else is the *intended* contract and
needs a human on a controller to confirm.

| Screen | Contract |
|---|---|
| Plugin top level | L1/R1 cycle My Addons ↔ Get Addons ↔ Options, clamped, not wrapped. Each press advances at most one tab even when Steam gamepad focus and DOM focus differ. Left/Right on the tab row moves between tabs. (Switching LIVE per commits c77955a, 4881005; the pill look is new, 2026-10-15) |
| My Addons list (2026-10-15) | One focus stop per addon. A = Details (unmanaged: menu), X = Update when offered (unmanaged: Find online source, 2026-10-21), Menu = context menu (Update / Details / Ignore / Remove…), footer shows the labels; ⋯ opens the menu by touch. B closes the menu. |
| Get Addons in the QAM (rev 2, 2026-10-19; device verification pending) | Collapsed: Install into above a vertical destination list (Search, Latest, Popular, From URL), focus on the plugin-tab nav bar, standard width. Focusing a destination widens the QAM and shows that destination's browse UI in the pane beside a ~240 px list; Right/A enters the pane; the pane holds Search, the lists, Popular's Category and From URL. A on a row = Details modal, X = Install, Menu = release channel. B/Left out of the pane collapses to the plugin-tab nav bar; L1/R1 leave and every re-entry lands collapsed. |
| Details modal | LB/RB switch between Description, Changelog and Gallery, clamped (disabled Gallery skipped); Up/Down scroll text; Install and View-on-source reachable; B closes. |
| Details modal, Gallery (#512; approved by the owner, 2026-12-27, D-2) | Focus starts on the card, where Left/Right turn the page. Down enters the images, where Left/Right step and stop at the ends with the bell; Up goes back to the card. LB/RB turn the page from either, and the selected image is kept; A = Full screen, Retry on a failed image. Full screen: Left/Right step and stop at the ends with the bell, LB/RB and Up/Down do nothing, A only retries a failed image, B = Back to the same image; B again closes Details. Y and X keep their actions. |
| Details modal, news-style carousel (DEVICE-verified by the owner, 2026-10-13; see 6.4) | LB/RB and D-pad Left/Right switch page, clamped, Gallery present only with screenshots, News (first) only with TradeSkillMaster news; Up/Down scroll the active page the way Valve's gamepad-scroll regions do (30 % viewport per press, 300–500 ms sine tween, 400→50 ms repeats retargeting linearly; `valveScroll.ts`); Y = View on <Provider> (only when `websiteUrl`), X = Install (disabled while installing), A = Full screen on Gallery (see the Gallery row), Read the post on News, Open <host> on an empty Changelog with a notes page (#510), B closes. Links and video are pointer-only (U-18). The footer legend does render for a `showModal` modal when the page is a `Field focusable` (6.1) |
| Options | Steam settings rows, every control reachable by Up/Down. TextFields open the platform keyboard on activation. |
| WoWDeck update, Options (#20; DEVICE-verified 2026-10-28, PU-25 to PU-27) | The floating panel's **Update** button: A = Update, X = Check again, Y = Release notes when the offer has notes. While a check runs, the button reads "Checking…" and is disabled. The WoWDeck row's **⋯** under Options › Updates: A = the update channel modal, X = Check again at any time, Y = Release notes while the panel offers an update with notes. That modal offers Update, as it does from the panel. While a check runs, the row's description reads "Checking…". Check again ends in one toast: "WoWDeck is up to date", "WoWDeck <version> is available" or "Couldn't check for updates". |
| Manage backups (Settings backup; device verification pending) | Up/Down over the action rows (Back up now or Cancel, Import from file…, Copy settings from another version…) and then one focus stop per backup, newest first. A row that can't act is unfocusable; **Copy settings from another version…** is hidden, never disabled, when no other version has anything to copy (#12). With no backups listed, focus starts on the first action that can run (#12). Backup row: A = Restore (Details when it can't run), X = Delete; B closes. |
| Copy settings modal (Settings copy; device verification pending) | Focus starts on **Copy from**; A opens its dropdown (B closes the dropdown only). Under it, the section header reads "Copying from <version>" in Steam blue. Down reaches **<version> · Current settings** (installed versions only), then every backup of that version, newest first, labelled **<version> · <when> · <size>**; switching **Copy from** renames the header and every row. A on a row opens the Restore dialog worded for a copy; its A label reads Details while the copy can't run (WoW running, another job, damaged backup). B closes the modal; once a copy starts the modal closes itself and Manage backups shows progress and Cancel. |
| Install WoW (#368, #577, #578; the intended contract, E-81 not yet run on a device) | One page per step: WoW client, WoW folder, Battle.net (only when one is there to choose), name and artwork (only for a new Battle.net), and the start page. A choice page starts on its checked row, also when B brings it back, and the start page on **Start**. A on a row chooses it and goes to the next page; A on **Custom** opens the folder picker, and focus returns to the picked folder, or to Custom after a refusal or a cancel. A on a greyed row does nothing. Down from the rows reaches the footer, where Left/Right move between Back (Cancel on the first page) and Next. B goes one page back, and closes the wizard on the first. A page whose read failed starts on **Try again**. Focus stays there while the retry loads, and goes to the checked row or Start when it succeeds. A player who moved elsewhere on the page keeps that place. After Start, B closes the wizard and the run goes on. Focus is on **Close** while the run works, and on the footer's first choice when it ends: **Try again** after a failed setup or a start without a connection, else **Open Battle.net**. A download already under way shows one page with **OK**. Closing returns focus to the Install WoW row in the QAM. |
| Steam Play button client choice (#285, ADR 0016; device verification pending) | Steam's Play keeps initial focus and Right reaches Steam's chevron, which shows on every linked Battle.net page and while WoW runs. A opens Steam's "Play from…" menu. Up/Down move through Battle.net, the WoW clients and any stream rows, A selects an available row, and B closes it. Focus inside the menu and back to the chevron is Steam's own. |
| Steam's WoW addons box (#252; DEVICE 2026-11-26) | The box sits under Steam's Play bar. Play keeps initial focus. Down reaches the action button (Update all or Check for updates), Right reaches My Addons, Down again reaches Steam's tabs, and Up goes back the same way. During a check or an Update all run, the action button looks faded but keeps its focus stop, and A on it does nothing. Focus never has to move. It stays on the button while its label changes from Update all to Check for updates. The launch status box, when shown, sits under it with Retry. When Retry works the box goes, and focus on it moves to the addons box's action button (#560, device check pending). Progress adds no focus stop. |
| Ledger items (#316, #319, #323; a pill since the PR #318 review) | The Ledger pill lists the items under its controls and the item count, in the usual order, with the item sold or bought last within the filters first. Showing the Ledger takes no focus: the pill keeps it. Up and Down move one item at a time, under a column header that sticks right under the title row. The header's six column cells, Item, Sold, Earned, Bought, Spent and Net, are focus stops in one row. Up from the list's first stop reaches the header. That stop is Previous page when it shows, else the first item. Y on any item does the same, and the footer names it "Sort". Both land on the sorted column, or on Item in the usual order. Left and Right move along the header. Right on Net stops, where Steam rings its bell once (S29). Left on Item goes back to the destination list, as Left does from the rest of the pane. Up from the header goes to the filters above. Down goes to the list's first stop. The first A on a cell sorts highest first, or A to Z for Item. The second sorts lowest first, and the third turns the sort off, back to the usual order. The sorted cell shows an arrow, before a number column's label and after Item. Focus stays on the cell while the list reads page 1. A on an item opens it on Wowhead in Steam's browser, which closes the QAM, and the footer names it "Open on Wowhead". B in the browser opens the QAM again on Get Addons, widened, with focus on that item, on the same page and in the same order (device-notes §8.4g). Leaving the browser any other way ends the session; entering the destination again, with the same filters, then lands once on that item. The page and the sort stay for the session, across views; other filters start on page 1 and keep the sort. An item without an item ID or a Wowhead section has no A action. L2 and R2 on any row and on the header load the previous and next page, named in the footer while they apply. A on Previous page or Next page does the same. A new page focuses its first item. |
| Dashboard and Ledger controls and export (#317, #319) | The controls scroll with the view under the floating title row: Account (several accounts only), on the Ledger the Export ledger row, then Realm, Character and Period. Both views share one filter selection. Entering the pane lands on the first of them. Export is a focus stop once the Ledger has records; Left from it goes to the destination list. A opens Decky's folder picker. Choosing a folder or cancelling returns focus to Export. Without records Export is disabled and no focus stop. The Dashboard's recorded line and the Ledger's item count are plain text and no focus stop. |

Acceptance criteria for any change that touches focus:

1. No control becomes unreachable by D-pad.
2. B closes the topmost modal only.
3. After closing a modal, user is on the same tab with the same results (module-scope state).
4. No unintended sound/scroll jump on short lists (UNVERIFIED how to observe sound without hardware).

## 6.7 Forms

**FM1 [PROJECT] SHOULD** use `PanelSectionRow` per control, with explanatory
text in the control's own `description` (S19).

**FM2 [PROJECT] MUST** keep the Enter-key behavior of search/URL inputs as
implemented; commit 6cd6c8d removed `stopPropagation` and a guard to fix a
URL-import interaction problem whose exact cause was never confirmed. Changing
it again needs hardware testing.

**FM3 [GENERAL] SHOULD** mask secrets with `TextField`'s `bIsPassword` prop
and never log or toast secret values. The CurseForge key field does this
(`SettingsView.tsx`); the GitHub personal-access-token field does **not**
(backlog U-17).
  DEVICE (2026-10-13, CDP): `bIsPassword` alone left the rendered `<input>` as
  `type="text"` on SteamOS 3.8.28; the prop is forwarded to the DOM, not acted
  on. **MUST** also pass `type="password"` (undeclared in `TextFieldProps`, so
  spread it through a cast; `PASSWORD_INPUT_PROPS` in `SettingsView.tsx`).
  Both secret fields now do; accepted by the owner.
