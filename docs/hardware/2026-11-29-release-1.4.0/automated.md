# Release 1.4.0 automated validation

LOCAL, 2026-11-29. Tested `next` at `3fdf0c1` with the 1.4.0 version and
release notes committed as `0a60120`. No application code changed during
release preparation.

## Gates

`make lint typecheck test build package version-check` exited 0 in the
Nix development shell.

| Check | Result |
| --- | --- |
| ESLint, Prettier and both TypeScript projects | Passed |
| Frontend and tooling | 1,482 passed, none failed |
| Backend | 1,991 passed, four optional RAR cases skipped, none failed |
| Python packaging | 33 passed |
| Python versions | 17 passed |
| Python host bridge | 31 passed |
| Python recovery updater | Six passed |
| Frontend and both compiled engines | Built |
| Manifest versions | All three agree on 1.4.0 |
| Stable release gate | Passed with current tags and empty Unreleased |

The development shell's 7-Zip lacks the RAR codec. A second run with
`unrar` supplied through `nix shell` passed all 91 tests in
`archive-extractor.test.ts`, `file-provider.test.ts` and
`zip-provider.test.ts`, including all four previously skipped cases.
No network provider calls were needed for these tests. The pinned WowUp
checkout was present for the import compatibility tests.

A repeat in the T3 worktree failed when the host's 12 GB temporary
filesystem filled. The first failure was `ENOSPC` while writing a large
fingerprint fixture, followed by other tests failing to write their data.
That run does not establish a product regression. With `TMPDIR` under
the checkout on `/home`, the complete lint, typecheck, test and build run
passed again with the same test counts. Unrelated temporary files were
left untouched.

## Package

`build/WoWDeck.zip` has 17 entries and is 73,944,076 bytes. Its SHA256 is
`406298d5abf081783d4b69b61f02d95eaf8f6c6025704ed52af9a67e1fd962df`.

An independent ZIP inspection passed the CRC, path and manifest checks.
It found no source maps, environment files or source key files. The
project's authorized bundled CurseForge key is present as its runtime
resource. Its value was neither printed nor added to source control.

Both engine entries have executable permissions and the expected ELF
machine type and interpreter. The packaged engine hashes are:

| Engine | Interpreter | SHA256 |
| --- | --- | --- |
| x86_64 | `/lib64/ld-linux-x86-64.so.2` | `6696c6d466f8edb460b45423392f4a92d64287a1ddea7832ac71278e6ec55478` |
| aarch64 | `/lib/ld-linux-aarch64.so.1` | `e2a07c9df913783bffaa81f66587e2cfb2114161e13f8484004892234968f62d` |

These checks establish package structure, not execution on either device.
The release workflow rebuilds its own ZIP, so these hashes identify the
local test artifact only.

## Review and remaining work

An independent review of the changes since 1.3.0 found no confirmed P0 or
P1 blocker. It found a P2 display bug, tracked in
[#352](https://github.com/sigboe/wowdeck/issues/352). Ledger item pages do
not refresh as records age out of a rolling period, although the summary
refreshes every minute. Saved records and addon files are unaffected.
The issue stays open until item pages refresh with the period and a
manual-clock regression test covers the boundary.

[#356](https://github.com/sigboe/wowdeck/issues/356) records an existing
limitation also present in stable 1.3.0. Dependencies installed automatically
do not pull in their own required libraries. Direct library installation
works around it. The issue requires bounded traversal with cycle and
duplicate protection.

The first device pass also filed [#354](https://github.com/sigboe/wowdeck/issues/354)
for archive-install RSS above the R-15 budget and
[#355](https://github.com/sigboe/wowdeck/issues/355) for Ledger focus insets.
The archive operations completed without a crash or data loss. Both issues
remain open for triage and correction. The follow-up completed ZIP deployment and more smoke paths, but its
interruption left full regression incomplete. The device report records the
remaining assertions and the verified cleanup.

The DroidDeck phone at its configured wireless-adb address was unreachable
with `No route to host`. The owner chose to continue with arm64 device testing pending. The candidate
has not been executed on arm64.
The Deck results and remaining cases belong in [the device report](README.md).
