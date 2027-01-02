# Shared components and styling

Part of the [UI guide](README.md). README.md explains the rule markers (MUST, SHOULD, [GENERAL], [PROJECT]) and the evidence tags (OFFICIAL, LIVE, DEVICE, …).

The component inventory and rules S1–S7 on reusing and styling it. The Steam design language is in [design-language.md](design-language.md), and the recipes are in [recipes.md](recipes.md).

## 5. Shared components and styling [PROJECT]

## 5.1 Inventory

| Component / module | Purpose | Reuse rule |
|---|---|---|
| `TopNav` | Steam-style tab pills with Steam's glyphs; inactive tabs icon-only | Only for plugin-level tabs (S15); views inside one pane use `PillBar` |
| `PillBar` (in `TopNav.tsx`) | The tab bar's pills without shoulder glyphs, each showing its label. The selected pill is the only focus stop. Left and Right switch views, Right on the last pill stops, and Left on the first goes on to the pane | For the views of one Get Addons destination (the TradeSkillMaster destination's Auction data, Dashboard and Ledger). Float it right-aligned in the destination's title row (`.wowdeck-pane-bar`, `.wowdeck-pane-title`, S24) inside a `FocusSlot`, so the pane's Left handling sees it, and land entry focus below it (`focusTsmEntry` waits for a view that is still reading). Each view's rows are `focusTarget`s with stable keys. L1/R1 stay with the plugin tabs |
| `BrowseBar`, `SegmentRow`, `SegmentMenu` | The browse bar (ADR 0002): a row of segments, each a caption over a button whose choices open in a list inside the pane (G14). The button and the menu items drop Steam's 160 px minimum (S6), and each item is a flex row with its label on the left and the check at the right edge (DEVICE 2026-11-24: Steam's centred block put the check against the label) | MUST use for any filter in a pane, Get Addons' Source and Category and the Ledger's Account, Realm, Character and Period. Give each segment a `focusId`, and its left neighbour to the pane's Left handling (`PANE_LEFT_NEIGHBOUR`) when Steam's row navigation would leave the pane |
| `SteamGlyph` | Steam's own controller glyph (LB/RB, L1/R1 … for the controller in use) | MUST use for any button glyph we draw (S15) |
| `focusMemory.ts`, `FocusSlot` / `FocusRow` / `focusTarget` | Focus kept by row identity across panel rebuilds | MUST use for every QAM row (S21) |
| `firstFocus.ts` (`useFirstFocus`, in `useRestoreFocus`) | Focus on a view's first usable control while no row is remembered. A player who is already on something stays there (#554) | MUST name that control in a QAM view (S21); Set up and Get Addons have an opening focus of their own |
| `PanelLoadingRow` | The panel's "Loading…" line until the installations are read. It takes focus while the player is on nothing, and the view that follows starts on its own row (#554) | MUST use where a QAM view waits for the installations |
| `firstFocus.ts` (`useRemovedRowFocus`) | Focus on the row that takes a removed row's place, or on the toolbar when none is left. A player who is already on something stays there (#538) | MUST use in a QAM list whose rows can be removed (S21), before `useRestoreFocus` |
| `pageFocus.ts` (`usePageFocus`) | Focus on a modal page that changes while the modal is open: a failed read's Try again first, else the page's chosen row or button. A player who moved away keeps their place | MUST use for a modal page with a failed read and Try again (F2) |
| `qamState.ts` | QAM tab and focus-view names outside the panel component | Use instead of new module-scope tab variables |
| `InstalledView` / `AddonRow` | My Addons rows with context menu | Pattern for any list of owned items (S14) |
| `AddonResultRow` | One search/latest/popular/URL result, a Steam `Field` row | MUST reuse for any addon-result list |
| `GetAddonsTab` / `browseTabs.tsx` | The widened QAM tab (ADR-0001): destination list, browse pane beside | Pattern for browsing UI |
| `UpdateDot`, `updateDot.ts` | Decky's notification-badge dot on a positioned anchor, one semantic colour per kind of news | MUST use for any "news here" marker on a tab pill or button; add a colour to `DotColor`, never a second dot |
| `Warning` / `WarningLine` (`components/Warning.tsx`) | A warning inside a row's description: amber icon, heading in primary text, indented secondary lines | MUST use for every warning on a card or row (S38, R9) |
| `steamTheme.ts` | Steam colour and type tokens | MUST use instead of literals (S20) |
| `pluginToast` | Toast with the plugin icon | MUST use instead of `toaster.toast` (S17) |
| `addonRow.ts`, `loadMore.ts`, `addonActions.ts` | Pure row text and actions, paging, every addon action with its toast | Extend these; keep them tested |
| `scrollBuffer.ts`, `useScrollBuffer` / `ScrollBuffer`, `SCROLL_BUFFER_CSS` | Valve's 250/60 px scroll buffer below floating bars | MUST wrap every scrolling view: QAM root, modal bodies, page tabs (S21) |
| `valveScroll.ts`, `registerDirectScroll` | Valve's gamepad scrolling (docs/valve-bpm-scrolling.md): 30 % viewport per press as a 300–500 ms sine tween, linear retarget on interrupt, 400→50 ms repeat staircase, scroll-target composition | MUST use wherever we own the D-pad scrolling ourselves (not the QAM lists, whose scrolling stays Steam's, S21) |

## 5.2 Rules

**S1 [PROJECT] MUST** reuse `AddonResultRow` for addon lists. If a variant is
required, extend the component rather than copying it.

**S2** (superseded 2026-10-15). `.wowdeck-focus-section` and the focus-scroll
policy were removed: every list item is now one focus target that Steam
scrolls into view itself.

**S3 [PROJECT] MUST NOT** override Steam component classes
(`gamepadDialogClasses.Field`, `DialogButton`, Steam's `Field` padding).
Adjust a single element with an inline `style` (for example `minWidth: 0` on a
`DialogButton`) or choose a different Steam component. History: a global
`Field` override (padding 0, margin 10px 0) made the QAM rows tight, broke
`ToggleField` highlights (case study 1), made rows touch, and was the main
reason the panel looked unlike Steam. It was removed in commit dd81038.

**S4 [PROJECT] SHOULD** use longhand margin/padding properties. The Chromium
build in Steam drops `auto` from 3-value margin shorthand (LIVE, recorded in
project comments). UNVERIFIED whether this still holds; longhand is harmless.

**S5** (superseded by S20).

**S6 [PROJECT] SHOULD** set `minWidth: 0` (and usually `width: "auto"`) inline
on a `DialogButton` that sits beside other content: Steam's default is
`min-width: 160px`, the real root cause of the old "buttons still stack" reports.

**S7** (superseded 2026-10-15). Fixed action columns are gone with the
one-focus-stop rows (S14).
