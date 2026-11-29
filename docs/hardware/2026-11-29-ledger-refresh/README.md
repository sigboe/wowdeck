# Ledger item refresh as sales age out (#352, PR #359)

## Build and fixture

Frontend-only change on `fix/352-ledger-refresh` at `ab115e5`. The installed
`dist/index.js` SHA-256
`8c3ab0ffd15ae45fbedcdaac41a039139c34de2ae31a2a2842b865f1ee39da68` matched
the local build. The engine stayed at 1.4.0.

The run used the isolated account `WOWDECK_352_TEST` in the Forever
installation (`_forever_`), realm TestRealm. The fixture holds four `csvSales`
rows: 1000g for item 1 and 2000g for item 3, both written to expire 75 s after
the write, and 100g for item 1 and 500g for item 2, both written as an hour
old. The Ledger was open on 1D, sorted by Earned, and no other module reads
those records.

## Method

DEVICE, 29 November 2026. UI: pad presses and DOM probes in the QAM page.
Reads: a `DeckyBackend.call` wrapper in SharedJSContext recorded every
`tradeskillmaster.ledger` and `tradeskillmaster.ledgerItems` call. Times are
the Deck's clock.

## Results

Time-based expiry. The write happened at 1795987369, so the two aged sales
expired at 1795987444. The save event read both resources at 1795987369946 and
the Ledger showed 3 items: Item 3 200g, Item 1 110g, Item 2 50g. The first
minute poll at 1795987408481, 39 s after the write, read both resources and the
list still showed 3 items, since neither sale had expired. The following poll
at 1795987468481, 99 s after the write, read both resources and the Ledger
showed 2 items: Item 2 50g, then Item 1 10g. No file write followed the
fixture write, so only the poll could remove the rows and change the order.

Immediate switching. Moving focus from Ledger to Dashboard and back, and
pressing A on each, added no `tradeskillmaster.ledger` or
`tradeskillmaster.ledgerItems` call; the observer held 6 reads before and
after. The Dashboard showed 2 sales and 60g sold.

Captured output: [device-expiry.txt](device-expiry.txt) and
[device-switching.txt](device-switching.txt).

## Limits

One account, one installation and the 1D period. No Retail or Classic
records. The QAM page width was not measured.
