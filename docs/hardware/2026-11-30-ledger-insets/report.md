# Ledger focus insets, 30 November 2026

Issue #355. Tested `fix/355-ledger-insets` from `6a0665f`, with the CSS change
in this commit. No engine change. `deck up` confirmed the deployed bundle
matches local SHA-256 `e36ddf4a1f8e31779877a7d4fb01157206b49fbd353c7516b4528d7d7b619a87`.

DEVICE observations used Steam CEF measurements, the guideline audit and
synthetic pad input on the owner's Deck. These are agent observations, not
a human controller test. Target was `deck`.

The existing Forever installation supplied records and cached item icons.
The existing WOWDECK_352_TEST account supplied three rows without icons.
No game files or records changed. The test selected SIGURDJNB afterwards,
left the fixed build installed and restored the update guard with `deck down`.

| Claim | Result and evidence |
| --- | --- |
| Original failure | Before the fix, `node tools/deck-ui/audit-view.mjs QuickAccess` reported 46 INSET findings. Six headers had 3 px above and below text; 40 rows had 5 px above text. |
| Headers and icon rows | Passed. After deployment, the same audit reported zero findings for six headers and 40 icon rows. Headers measured at least 6.67 px vertically, rows at least 7.33 px. |
| Rows without icons | Passed. Three fixture rows had no icons, no audit findings, and at least 7.33 px vertical text inset. |
| Wrapping name | Passed. A temporary DOM-only long name wrapped to multiple lines. Its row grew to 84 px with 7.33 px above and 8 px below content. The unscrolled audit had zero findings. The text was restored afterwards. |
| Sorting and sticky header | Passed by synthetic UI input and screenshot. A on Sold sorted descending; Down reached successive items. The header stayed below the title and the number columns stayed aligned. See [scrolled screenshot](scrolled.png). |

The scrolled audit reports seven TOUCH findings where a row passes behind the
sticky title and column header. It reports no INSET findings. Those geometry
intersections are expected for the existing sticky overlay; the unscrolled
audit is the zero-finding comparison. Other views were not audited in this run.

Regression coverage is `LEDGER-INSET-1` in `docs/regression-test-plan.md`.
No JavaScript unit test can measure Steam's font and highlight geometry;
the on-device audit exercises the actual rendering instead.

UI verification: T1 lint, format and types; T2 automated suites; T3 build are
recorded in the PR. T4 layout was observed through CEF and the screenshot.
Synthetic pad navigation was exercised; T5/T6 human verification was not done.
No navigation contract changed.
