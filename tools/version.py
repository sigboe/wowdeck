#!/usr/bin/env python3
"""One version, three files.

The plugin's version lives in three JSON files that must always agree:

    package.json             Decky Loader reads it for the plugin list and
                             for update comparisons
    plugin.json              external tooling (Direct Updater, custom-store
                             catalogs, store conventions) reads it
    backend/package.json     the engine's own package, kept in step so the
                             tree never claims two versions

Usage:

    python3 tools/version.py show            # print the version
    python3 tools/version.py check           # fail unless all three agree
    python3 tools/version.py set 1.0.0       # write it to all three
    python3 tools/version.py stamp 0.3.1-beta.57
                                             # a beta or PR build's version, CI only
    python3 tools/version.py stamp next-beta # rehearse a beta: X.Y.(Z+1)-beta.1

`make version-set` and `make version-check` wrap `set` and `check`.
`check` also runs in the packaging tests and in the release
workflow, so a tree whose files disagree can never produce a release: the
tag, the GitHub Release, the zip inside it and the version Decky displays
all come from the same number.

`stamp` is `set` restricted to the X.Y.Z-beta.N form and a PR build's
X.Y.Z-pr.N (rebuilt: X.Y.Z-pr.N.K): the beta workflow
(.github/workflows/beta.yml), like the PR build workflow, stamps the build's
version into its checkout before building and never commits it, so `next`
keeps claiming the last
stable version and `set` plus a merge into `main` stay the only way a
release is made (.github/workflows/release.yml). `stamp next-beta` works the
version out from the tree. ci.yml uses it on every PR not into `main`, so a
change that only breaks a stamped build fails the PR, not the next beta.
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# Relative to ROOT, in the order they are written.
VERSIONED_FILES = ("package.json", "plugin.json", "backend/package.json")

# A WoWDeck version as a writer writes it: X.Y.Z, X.Y.Z-beta.N, X.Y.Z-test.N,
# X.Y.Z-pr.N or X.Y.Z-pr.N.K. No leading zeros; counters start at 1, a
# rebuild counter at 2. backend/src/api/version-table.json is the shared
# conformance table; backend/src/api/version.ts is the TypeScript side.
VERSION = re.compile(
    r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)"
    r"(?:-(beta|test)\.([1-9]\d*)|-(pr)\.([1-9]\d*)(?:\.([2-9]|[1-9]\d+))?)?$"
)

EXPECTED = "expected X.Y.Z, X.Y.Z-beta.N, X.Y.Z-test.N, X.Y.Z-pr.N or X.Y.Z-pr.N.K"


def parse_version(text: str) -> str | None:
    """The form of a WoWDeck version (stable, beta, test or pr), or None."""
    m = VERSION.match(text)
    if not m:
        return None
    return m.group(4) or m.group(6) or "stable"


class VersionError(SystemExit):
    """A user-facing failure: printed as-is, exit code 1."""

    def __init__(self, message: str) -> None:
        super().__init__(f"error: {message}")


def paths(root: Path | None = None) -> list[Path]:
    root = ROOT if root is None else root
    return [root / rel for rel in VERSIONED_FILES]


def read_version(path: Path) -> str:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as e:
        raise VersionError(f"{path} is not valid JSON: {e}") from None
    version = data.get("version")
    if not isinstance(version, str) or not version:
        raise VersionError(f'{path} has no "version" string')
    return version


def versions(root: Path | None = None) -> dict[str, str]:
    """Every versioned file's version, keyed by its repo-relative path."""
    root = ROOT if root is None else root
    return {rel: read_version(root / rel) for rel in VERSIONED_FILES}


def check(root: Path | None = None) -> str:
    """Return the agreed version, or fail naming every file that disagrees."""
    root = ROOT if root is None else root
    found = versions(root)
    distinct = set(found.values())
    if len(distinct) != 1:
        lines = [f'  {rel}: {version}' for rel, version in found.items()]
        raise VersionError(
            "the versioned files disagree; run `make version-set VERSION=X.Y.Z`:\n" + "\n".join(lines)
        )
    version = distinct.pop()
    if parse_version(version) is None:
        raise VersionError(f"{version} is not a WoWDeck version ({EXPECTED})")
    return version


# A top-level `"version"` key, two-space indented, as every versioned file
# writes it. Substituting the value keeps the rest of each file — including
# compact arrays such as plugin.json's "tags" — byte-identical.
TOP_LEVEL_VERSION = re.compile(r'(?m)^  "version": "[^"]*"')


def set_version(version: str, root: Path | None = None) -> None:
    """Write `version` into all three files, leaving everything else alone.

    Editing the text rather than re-serialising the JSON matters: a dump
    would reformat hand-formatted files (plugin.json's single-line "tags"
    array) on every bump, which is noise in the release commit.
    """
    root = ROOT if root is None else root
    if parse_version(version) is None:
        raise VersionError(f"{version!r} is not a WoWDeck version ({EXPECTED})")
    # Read everything first so a malformed file cannot leave the tree half-bumped.
    parsed = []
    for path in paths(root):
        text = path.read_text(encoding="utf-8")
        try:
            json.loads(text)
        except json.JSONDecodeError as e:
            raise VersionError(f"{path} is not valid JSON: {e}") from None
        parsed.append((path, text))

    replacements = []
    for path, text in parsed:
        updated, count = TOP_LEVEL_VERSION.subn(f'  "version": "{version}"', text, count=1)
        if count == 0:
            body = text.lstrip()
            if not body.startswith("{"):
                raise VersionError(f"{path} has no top-level object to add a version to")
            head = text[: len(text) - len(body)]
            updated = f'{head}{{\n  "version": "{version}",{body[1:]}'
        try:
            json.loads(updated)
        except json.JSONDecodeError as e:
            raise VersionError(f"{path} would not be valid JSON after the bump: {e}") from None
        replacements.append((path, updated))

    for path, updated in replacements:
        path.write_text(updated, encoding="utf-8")
        print(f"{path.relative_to(root)}: version {version}")


def stamp_build(version: str, root: Path | None = None) -> None:
    """Write a beta or PR build's version into the checkout being built; never committed.

    `next-beta` stands for the first beta after the tree's own stable version.
    """
    if version == "next-beta":
        current = check(root)
        if parse_version(current) != "stable":
            raise VersionError(f"next-beta needs a stable version in the tree, not {current}")
        major, minor, patch = current.split(".")
        version = f"{major}.{minor}.{int(patch) + 1}-beta.1"
    if parse_version(version) not in ("beta", "pr"):
        raise VersionError(
            f"{version!r} is not a beta or PR build version (expected X.Y.Z-beta.N, X.Y.Z-pr.N or X.Y.Z-pr.N.K)"
        )
    set_version(version, root)


def main(argv: list[str] | None = None) -> int:
    argv = sys.argv[1:] if argv is None else argv
    commands = ("show", "check", "set", "stamp")
    if not argv:
        print(__doc__.strip(), file=sys.stderr)
        return 1
    if argv[0] in ("-h", "--help"):
        print(__doc__.strip(), file=sys.stderr)
        return 0
    if argv[0] not in commands:
        print(__doc__.strip(), file=sys.stderr)
        raise VersionError(f"unknown command {argv[0]!r}")

    command, args = argv[0], argv[1:]
    if command == "show":
        if args:
            raise VersionError("show takes no arguments")
        print(check())
    elif command == "check":
        if args:
            raise VersionError("check takes no arguments")
        version = check()
        print(f"version {version} is consistent across {', '.join(VERSIONED_FILES)}")
    elif command == "set":
        if len(args) != 1:
            raise VersionError("set takes exactly one version, e.g. `version.py set 1.0.0`")
        set_version(args[0])
    else:
        if len(args) != 1:
            raise VersionError("stamp takes exactly one version, e.g. `version.py stamp 0.3.1-beta.57`")
        stamp_build(args[0])
    return 0


if __name__ == "__main__":
    sys.exit(main())
