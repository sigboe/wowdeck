# ForeverWowCraft provenance

WoWDeck plays the part of the ForeverWowCraft helper on the Deck. It follows
the protocol and file formats of
[ForeverWowCraft-Helper](https://github.com/ForeverWowCraft/ForeverWowCraft-Helper)
at tag `v1.8.12`, which points to commit `52a8b85d3cc40981fce488e3d1955490892f7209`. WoWDeck
reimplements them with Bun APIs and never imports or runs the helper. `PORTED_FROM` in `backend/src/wow/fwc/plans.ts` names that release,
and the engine compares it with a document's `needs_helper`.

| WoWDeck module | Upstream | Commit | Changes |
| --- | --- | --- | --- |
| `backend/src/wow/fwc/oldScanner.ts` | `fwchelper/scan.py` (`install_addon`, `carry_over_saved_scans`) | `52a8b85d3cc40981fce488e3d1955490892f7209` | Carries a saved file also when the old one is newer than a new one already there. The carry covers every account or none: each file is written beside its target first, then swapped in, and undone when a later step fails. |
| `backend/src/wow/fwc/lua.ts` | `fwchelper/plans.py` (`lua`, `_digits`) | `52a8b85d3cc40981fce488e3d1955490892f7209` | Escaping as upstream, character for character. A whole number written with a decimal point (`2.0`) comes out as `2`, the same Lua value, because JavaScript has one number type. |
| `backend/src/wow/fwc/plans.ts` | `fwchelper/plans.py` (document checks, `spelt`, `wanted`, `ruled`, `by_rule`, `is_of`, `choose`, `hints`, `realm_ids`, `houses`, `fetch`, `for_addon`, `site_list`, `plans_text`, `_retouch`), `fwchelper/scan.py` (`portal`) | `52a8b85d3cc40981fce488e3d1955490892f7209` | Pure functions. The first comment line of Plans.lua names WoWDeck. Times come from the engine's clock. |
| `backend/src/wow/fwc/site.ts` | `fwchelper/plans.py` (`get`) | `52a8b85d3cc40981fce488e3d1955490892f7209` | Uses the engine's network client with no retry, as upstream makes none, and a 60 s limit. A gzipped document unpacks a slice at a time, so the size limit applies while it unpacks. User-Agent `WoWDeck/<version> (Steam Deck)`. |
| `backend/src/wow/fwc/savedFile.ts` | `fwchelper/scan.py` (`find_saved_variables`, `saved_db`, `_datasets`, `realm_ids`, `house_of`, `known_realms`), `fwchelper/plans.py` (`characters`) | `52a8b85d3cc40981fce488e3d1955490892f7209` | Reads the saved file through the engine's SavedVariables reader, which keeps every key as a string and reads a Lua list as a table keyed 1 to n. |
| `backend/src/wow/fwc/plansLibrary.ts` | `addon/ForeverWowCraftPlans/ForeverWowCraftPlans.toc`, `fwchelper/scan.py` (`install_addon`) | `52a8b85d3cc40981fce488e3d1955490892f7209` | The addon service installs the folder as a library of the scanner, so its rules apply: it never replaces a folder already there, and the folder stays after the scanner goes until the player removes it. A file that is neither kept nor stubbed by the scanner is written as a comment. |
| `backend/src/wow/fwc/scan.ts` | `fwchelper/scan.py` (`datasets`, `load_scan`, `attributed_realm`, `realm_id_of`, `kind_realm_id`), `fwchelper/pipe.py` (`scan_document`, `check_scan`, `pack`, `mark`) | `52a8b85d3cc40981fce488e3d1955490892f7209` | Pure functions. The document and its mark come out byte for byte as upstream's: compact JSON, keys sorted by code point, non-ASCII as is. The `helper` field reads `WoWDeck <version> (Steam Deck)`. |
| `backend/src/wow/fwc/pipe.ts` | `fwchelper/pipe.py` (`Pipe.register`, `request`, `ask`, `send_scan`, `send_vendors`, `lists`, `unpack`) | `52a8b85d3cc40981fce488e3d1955490892f7209` | One guarded function sends everything to the pipe. Another registers, and only an upload reaches it. Reading the lists takes the identity an upload got and never registers; a 401 there forgets the identity, so the next upload registers anew. The identity file is WoWDeck's, keyed by the pipe's address as upstream's is, and WoWDeck writes it with mode 0600. No retry, a 60 s limit, and User-Agent `WoWDeck/<version> (Steam Deck)`. A 429 on registering waits for its Retry-After, or an hour when it names none. |
| `backend/src/wow/fwc/sightings.ts` | `fwchelper/scan.py` (`vendors`, `trainers`, `recipes`, `colours`), `fwchelper/pipe.py` (`vendors_document`, `check_colours`, `drop_bad_colours`, `check_vendors`, `mark_vendors`) | `52a8b85d3cc40981fce488e3d1955490892f7209` | Pure functions. The document and its mark come out byte for byte as upstream's, Python's floats (`1.0`, `1.234e-05`) and its ASCII-only JSON for the mark included. Reads the saved file through the SavedVariables reader, so an id is a key of ASCII digits and a Lua `5.0` reads as the whole number 5. |
| `backend/src/wow/fwc/lists.ts` | `fwchelper/pipe.py` (`check_lists`), `fwchelper/scan.py` (`write_queue`) | `52a8b85d3cc40981fce488e3d1955490892f7209` | Pure functions. Every name goes through the ported Lua writer. The first comment line of Queue.lua names WoWDeck. An item id must be a whole number JavaScript holds exactly, where upstream takes any integer, a JSON `true` among them. |
| `backend/src/wow/fwc/fresh.ts` | `fwchelper/fresh.py` (`for_addon`, `fresh_text`, `not_needed`, `a_time`, `window`, `known`, `learn`) | `52a8b85d3cc40981fce488e3d1955490892f7209` | Pure functions. The first comment line of Fresh.lua names WoWDeck. |
| `backend/src/wow/fwc/Sender.ts` | `fwchelper/cli.py` (`watch`, `send_once`, `_send_each`, `retry_wait`, `send_vendors_once`, `lists`, `daily_lists`, `fetched_at`, `note_fetched`), `fwchelper/fresh.py` (`write`) | `52a8b85d3cc40981fce488e3d1955490892f7209` | Watches saved files instead of polling them, and serves every Forever installation. See below. |
| `backend/src/wow/fwc/Helper.ts` | `fwchelper/plans.py` (`refresh`, `held`, `write`, `touch`, `note_problem`, `routes_for`, `prices_for`), the watch's cadence in `fwchelper/app.py` | `52a8b85d3cc40981fce488e3d1955490892f7209` | Serves every Forever installation with the scanner, each with its own kept files under `foreverwowcraft/<installation>` in plugin data. Skips an installation it can't reach. Timers use the engine's clock. |

The MIT notice is in `THIRD_PARTY_NOTICES.md`.

## Where WoWDeck differs from the helper

- Upstream fetches every chosen house again when one house's `generated`
  moves. WoWDeck keeps each document it fetched and checked in plugin data
  (`site/` beside the kept Plans.lua) and fetches only the house that moved.
  It fetches that house's price list and its faction's fishing route again
  with it.
- Upstream crashes the look when a document holds a number Lua can't write
  (`1e999` reads as infinity). WoWDeck records the problem as `unusable` and
  keeps the last routes. NaN and Infinity are not JSON, so they count as
  `reach`, as upstream has it.
- Upstream keeps one state folder for one game. WoWDeck keeps one per Forever
  installation, and reads the region (`SET portal`) from that installation's
  `WTF/Config.wtf`.
- The Scanner view and diagnostics show when WoWDeck last looked, when it
  fetched each house's routes, and the last problem. WoWDeck keeps these in
  `routes.json` beside the kept Plans.lua.
- The site's address is engine configuration with upstream's default,
  `https://foreverwowcraft.com`. Tests and device runs set
  `WOWDECK_FWC_SITE_URL`; the UI never does.
- The pipe's address works the same way: upstream's default,
  `https://pipe.foreverwowcraft.com`, and `WOWDECK_FWC_PIPE_URL` for tests
  and device runs pointed at a mock pipe. No test or device run sends to
  the project's pipe. WoWDeck never sends a saved file that holds the
  `WOWDECK_FIXTURE` global there either.
- Every request to the pipe, the site and GitHub (the scanner's releases
  and download) has the User-Agent `WoWDeck/<version> (Steam Deck)`.
- Upstream looks at the saved file every 2 s and waits 1.5 s after it
  changed. WoWDeck uses the TradeSkillMaster Ledger's folder watch on every
  account's SavedVariables folder instead, and reads the file once the
  folder has been quiet for 1.5 s. The watch also checks whether the
  installation can be reached and whether the game runs, every 5 s.
- Each Forever installation keeps its own sent marks (`sent.json`, in
  upstream's format) and its own Fresh.lua. All installations send under
  one identity.
- Upstream sends a scan the pipe's validator would refuse and retries the
  refusal. WoWDeck checks the validator's limits first and doesn't send
  such a scan. The Scanner view shows it as not taken.
- On a 429, upstream goes on to the file's other auction houses. WoWDeck
  stops sending until the Retry-After has passed. A save made during the
  wait goes when it ends; otherwise the scan goes with the next save. When
  the pipe can't be reached, WoWDeck stops the round instead of trying
  each house in turn.
- The Scanner view and diagnostics show each house's last scan and a scan
  waiting to be retried. WoWDeck keeps these in `scans.json` beside the
  kept files.
- Upstream sends the sightings of one saved file. WoWDeck sends each Forever
  installation's own, under the one identity, and keeps each one's mark in
  that installation's `sent.json` under upstream's `__vendors` key.
- Upstream tries failed sightings again at its next look, ten minutes on.
  WoWDeck waits as for a failed scan: 30 s, doubling up to 15 minutes.
- Upstream fetches the lists when the helper starts, if a day has passed
  since the last fetch, and its first request for them registers. WoWDeck
  looks every ten minutes while the source is on, fetches them once a day
  at most, and reads them only with the identity an upload got. Until the
  first upload, it doesn't fetch them.
- Upstream fetches the lists again at the next start when the pipe serves
  something that isn't lists. WoWDeck counts that as the day's fetch, so it
  asks again a day later, and leaves Queue.lua as it was.
- WoWDeck writes the lists into every Forever installation it serves: the
  kept Queue.lua under `foreverwowcraft/<installation>` and the Plans
  library's. It notes when it last fetched them in
  `foreverwowcraft/looked.json`.

## On each new helper release

Compare these upstream files between `v1.8.12` and the new tag before moving
`PORTED_FROM`:

- `fwchelper/pipe.py`
- `fwchelper/plans.py`
- `fwchelper/scan.py`
- `fwchelper/fresh.py`
- `fwchelper/cli.py`
- `fwchelper/app.py`
- `addon/ForeverWowCraftPlans/ForeverWowCraftPlans.toc`

A change to a document format, a check, the Lua writer or the cadence goes
into the matching module above. The text above names the new tag, and the
table names the commit it points to.

## Fixtures

The scanner zips in `backend/tests/fixtures/providers/github/foreverwowcraft`
are synthetic, with stub Plans.lua, Fresh.lua and Queue.lua files. The site
documents in `backend/tests/foreverwowcraft-plans-rpc.test.ts` are
synthetic too, in the shape of `houses.json`, `ingame.json`, `prices.json`
and the fishing route. The fake site's host ends in `.invalid`, so no test
can reach the project's site.

The saved files in `backend/tests/fixtures/foreverwowcraft` are synthetic
and hold `WOWDECK_FIXTURE`. `upstream-scans.json` beside them holds the
scan documents and marks upstream's own code makes of
`ForeverWowCraftScanner.lua`, and `upstream-sightings.json` the sightings
document and mark it makes of `ForeverWowCraftScanner-sightings.lua`. The
`.py` file of each name regenerates it from a checkout of the helper at the
pinned tag. The mock pipe
(`backend/tests/helpers/mockPipe.ts`) answers behind the fake network at a
`.invalid` host and records every request.
