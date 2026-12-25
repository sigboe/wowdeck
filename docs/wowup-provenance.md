# WowUp extraction provenance audit

Every module derived from WowUp carries a provenance header. This file is
the authoritative register. Upstream reference: the `wowup/` checkout pinned
at `89a0981ad00290d40368bf2a9f60209a40198502` (`make wowup`; WowUp 2.24.1,
GPL-3.0; the `wowup-lib` package declares ISC in its package.json — we treat
all extracted code as GPL-3.0 and license the project GPL-3.0 accordingly).
Rows still at `4fdae600` (WowUp 2.23.1, the earlier pin) were not re-adapted
since; the move to 2.24.1 re-adapted only the rows that carry the Forever
client (upstream `41352f97`).

| Project module | Upstream path | Upstream commit | Modified | Reason |
| --- | --- | --- | --- | --- |
| `backend/src/wow/types.ts` | `wowup-lib/src/types.ts` | 89a0981a | yes | Trimmed provider set; moved helpers out; `Forever` client type as upstream |
| `backend/src/wow/toc/toc.ts` | `wowup-lib/src/toc.ts`; `wowup-electron/src/common/constants.ts`; `wowup-electron/app/services/warcraft/warcraft-platform.service.ts` (`getClientTypeForFolderName`) | 89a0981a | yes | Merged TOC tags and the flavor folder lookups into one module; the folder names and their client types now come from the client table (`backend/src/wow/clients.ts`) |
| `backend/src/wow/models.ts` | `wowup-lib/src/addons.ts`; `wowup-lib/src/models/warcraft.ts`; `wowup-lib/src/ipc.ts` | 4fdae600 | yes | Trimmed unused fields; renamed Addon→WowAddon; leaner FsStats |
| `backend/src/wow/utils/toc.ts` | `wowup-lib/src/utils/toc.utils.ts` | 89a0981a | no | Verbatim extraction of `getTocForGameType`/`getTocForGameType2` (minor import changes); the load-condition helpers are not ported |
| `backend/src/wow/providers/curseforge/CurseForgeProvider.ts` | `wowup-electron/src/app/addon-providers/curse-addon-provider.ts` + curseforge-v2 wire shapes | 89a0981a; gameVersions list per 3ee2c948 (2.25.4) | yes | User-supplied API key (upstream embeds at build); scan fingerprints every folder at `/v1/fingerprints/1` (upstream: `/v1/fingerprints`) with upstream's exact-then-partial match rule, and a folder whose files match no release is still matched by its TOC's project id (upstream leaves it unmanaged); files ordered stable-first for engine files[0]; GAME_TYPE_LISTS + file compatibility verbatim; the file's full gameVersions list is surfaced as upstream 2.25.4 does (taken from the CurseForge wire API, not the pinned checkout); a search with punctuation is also asked with its punctuation as spaces, those answers first, since CurseForge finds nothing for some exact names such as LibSharedMedia-3.0 |
| `backend/src/wow/utils/gametype.ts` | `wowup-lib/src/utils/wow-client.utils.ts` | 89a0981a | yes | Dropped client groups; added display labels and the wire `GameType` mapping; the lookups read the client table (`backend/src/wow/clients.ts`), which now holds `WowGameType` |
| `backend/src/wow/clients.ts` | `wowup-electron/src/common/constants.ts` (folder names); `wowup-electron/app/services/warcraft/warcraft-platform.service.ts` (`getClientTypeForFolderName`); `wowup-lib/src/utils/wow-client.utils.ts` (`WowGameType`, `getWowGameType`) | 89a0981a | yes | The client table: one record per client in place of upstream's folder constants and its folder and game type switches, with the plugin's names, wire `GameType` and Battle.net product code added; `_forever_` maps to Forever, and Forever and Forever Beta share upstream's `Forever` game type |
| `backend/src/wow/providers/addon-provider.ts` | `wowup-lib/src/addon-provider.ts` | 4fdae600 | yes | Trimmed capability surface (no batch/protocol/ads); changelog and categories kept as optional overrides; capabilities are optional methods with their flags derived from them, URL import its own `resolveUrl`; scan() returns matches (ScanMatch) instead of setting `folder.matchingAddon`, `backend/src/wow/addons/recordOwnership.ts` builds the records (`scannedAddonRecord`), scan order is AddonService's SCAN_ORDER |
| `backend/src/wow/toc/TocParser.ts` | `wowup-electron/src/app/services/toc/toc.service.ts` | 4fdae600 | yes | Pure functions on Bun.file; empty values normalized to undefined; dependency list trimmed; `OptionalDeps` read too |
| `backend/src/wow/addons/AddonScanner.ts` | `wowup-electron/src/app/services/warcraft/warcraft.service.ts` (`listAddons`/`getAddonFolder`) | 4fdae600 | yes | safe-fs paths; read-only; git marking inlined; location semantics = flavor dir |
| `backend/src/wow/installation/InstallationDetector.ts` | informed by `wowup-electron/app/services/warcraft/warcraft-platform.linux.ts`; `WOW_EXECUTABLE_NAMES` from `warcraft-platform.win.ts:15-45` | 4fdae600 | yes | Directory probing instead of product.db decode; Steam/SD-card/Deck layouts added; tiered validity (docs/installation-detection.md) |
| `backend/src/wow/installation/WowExecutables.ts` | executable whitelist from `wowup-electron/app/services/warcraft/warcraft-platform.win.ts:15-45` | 4fdae600 | yes | Shared client names, plus the ARM64 spelling and launcher names observed on the reference devices |
| `backend/src/wow/net/network.ts` | replaces `wowup-lib/src/utils/network-interface.ts` + electron `net.request` download path | 4fdae600 | reimplemented | Fetch-based client with timeout, JSON POST, streaming download, URL redaction |
| `backend/src/wow/utils/string.ts` | replaces `string-similarity` dep used by `tukui-addon-provider.ts` | 4fdae600 | reimplemented | Dice bigram coefficient (same semantics) |
| `backend/src/wow/providers/tukui/tukui-model.ts` | `wowup-lib/src/models/tukui.ts` | 4fdae600 | no | Wire model only |
| `backend/src/wow/providers/tukui/TukUiAddonProvider.ts` | `wowup-lib/src/addon-providers/tukui-addon-provider.ts` | 89a0981a | yes | Native replacements; TTL catalog cache; flavor-aware search; scan returns matches, sub-folder claims tracked locally |
| `backend/src/wow/providers/wowup-hub/wowup-hub-models.ts` | `wowup-lib/src/models/wowup.ts` | 4fdae600 | yes | Trimmed surfaces; string dates |
| `backend/src/wow/providers/wowup-hub/WowUpHubProvider.ts` | `wowup-lib/src/addon-providers/wowup-addon-provider.ts` | 4fdae600 | yes | Batch/protocol/category dropped; featured split into Get Addons Popular (its popular list) and Latest (its recent list); scan consumes scanResults.wowup and returns matches |
| `backend/src/wow/addons/FingerprintScanner.ts` | `wowup-electron/app/wowup-folder-scanner.ts` + `file.utils.ts` (md5) | 4fdae600 | yes | lodash/rxjs/log removed; Bun.CryptoHasher over chunked reads; only TOC and XML files read for includes; same file-selection algorithm |
| `backend/src/wow/addons/CurseFingerprintScanner.ts` | `wowup-electron/app/curse-folder-scanner.ts` + `native/curse.cc` (`computeHash`) | 89a0981a | yes | lodash/rxjs/log removed; the native murmur2 is TypeScript, run over each file in chunks in two passes (the length without whitespace comes first); same file selection; gives upstream's golden fingerprint for its scan fixture |
| `backend/src/wow/utils/gameversion.ts` | `wowup-lib/src/utils/addon.utils.ts` | 4fdae600 | no | getGameVerdsion/getGameVersionList verbatim |
| `backend/src/wow/addons/addonStatus.ts` (`needsUpdate`) | `wowup-electron/app/controllers/addon.controller.ts` L102-112 | 4fdae600 | no | Update-detection predicate extracted verbatim; service orchestration is project-owned |
| `backend/src/wow/utils/gameversion.ts` (`toInterfaceVersion`) | `wowup-electron/src/app/utils/addon.utils.ts` (`toInterfaceVersion`/`padInterfacePart`) | 4fdae600 | yes | Only the first 3 dot-separated parts are used (handles 4-part Battle.net build strings); returns `undefined` instead of throwing |
| `backend/src/wow/catalogue/Catalogue.ts` (`search`, `discover`) | `wowup-electron/src/app/services/addons/addon.service.ts` (`search`, `getFeaturedAddons`) | 4fdae600 | yes | No rxjs; a failed provider is reported beside the others' results (`providerErrors`) instead of dropped; Latest/Popular is one source per page instead of every source joined |
| `backend/src/wow/addons/addonStatus.ts` (`updateStatus`) | `wowup-electron/src/app/services/wowup/wowup-addon.service.ts` (`canUpdateAddon`) | 4fdae600 | yes | Reuses this project's own `needsUpdate` instead of upstream's own version-string check; adds a source-off check and the auto-update pause, and says why an addon can't update; `AddonUpdates.eligibleFor` filters on it |
| `backend/src/wow/notifications/companion-data.ts` | `wowup-electron/assets/WowUpAddon/data.lua.hbs`, `wowup_data_addon.toc.hbs` (schema only, not the Handlebars source) | 4fdae600 | yes | Built with plain template literals + a Lua string escaper instead of adding a Handlebars dependency for two files; omits the minimap icon field (companion's own icon toggle is hidden in its UI) and the slash-command field (no in-game command to open) |

| `backend/src/wow/providers/zip/ZipProvider.ts` | `wowup-electron/src/app/addon-providers/zip-provider.ts` | 4fdae600 | yes | https only; .rar/.7z links too, the format checked on the downloaded bytes (ArchiveExtractor) instead of a HEAD content-type request; no website (upstream: the link's origin); installed addons stay visible and are skipped by update checks (no `getAll`) instead of forced to ignored |
| `backend/src/wow/addons/AddonPortability.ts` | `wowup-electron/src/app/services/addons/addon-broker.service.ts` | 4fdae600 | yes | Wire JSON schema + base64 encoding kept byte-compatible for interop; unsupported export entries reported instead of dropped; a per-entry unavailable provider is "unresolved" instead of failing the whole import; an optional per-entry `dependency: true` marks libraries, which WowUp ignores (docs/addon-list-format.md) |
| `backend/src/wow/wtf/*` (WtfBackupService, WtfPaths, BackupMeta, ZipWriter, ZipReader, WtfWalker) | `wowup-electron/src/app/services/wtf/wtf.service.ts`; `wowup-electron/app/file.utils.ts` (`zipFile`, `getDirTree`); `app/ipc-events.ts` (`handleZipFile`) | 4fdae600 | reimplemented | `wtf_<epochMs>.zip` naming and the `wowup-meta.json` schema are kept compatible (verified against adm-zip 0.5.12 / yauzl 3.4.0); streaming fflate writer/reader instead of in-memory AdmZip; metadata is built in memory instead of being written into the live WTF folder; `.lua.bak` excluded; backups keyed by game flavor instead of installation id |

WowUp.Addon (the companion addon consumed by the row above) is a
**separate** GPL-3.0 repository (`WowUp/WowUp.Addon`), not vendored in the
reference checkout — read live at commit `6c9304b` for contract verification
only (`AddonManagers.md`, `main.lua`, `config.lua`, `util.lua`,
`WowUp.toc`); no code or assets from it are reused.

## Update procedure

When the `wowup/` reference checkout is moved to a new commit (change
`WOWUP_COMMIT` in `Makefile` and re-run `make wowup`): re-run `bun test` in
`backend/`, diff the upstream paths above against the extracted modules,
refresh this table (new rows for new extractions), and re-verify provenance
headers.
