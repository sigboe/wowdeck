#!/usr/bin/env python3
"""Refresh the kaptan runner from the feature checkout's tools/deck-ui/deck.mjs.

The kaptan substitutions are the ones local-kaptan.md names (imports, target
directories, ELF loader) plus kaptan's CEF target title. Each must match the
stated number of times, so a deck.mjs change that moves one fails loudly here
instead of silently deploying to the wrong place.
"""
import re
import sys
from pathlib import Path

ROOT = Path("/home/sigurdb/project/wowdeck-370")
UI = ROOT / "tools/deck-ui"
OUT = Path("/tmp/opencode/wowdeck-370-kaptan/deck.mjs")

src = (UI / "deck.mjs").read_text()

def sub(pattern, repl, count, text, flags=0):
    new, n = re.subn(pattern, repl, text, flags=flags)
    if n != count:
        sys.exit(f"{pattern!r}: expected {count} matches, found {n}")
    return new

# 1. Relative imports become absolute into the feature checkout (6 modules).
src = sub(r'from "\./(\w+\.mjs)"', lambda m: f'from "{UI / m.group(1)}"', 6, src)
# 2. HERE is the checkout's tools/deck-ui, not this scratch folder.
src = sub(r'const HERE = path\.dirname\(fileURLToPath\(import\.meta\.url\)\);',
          f'const HERE = "{UI}";', 1, src)
# 3. kaptan's CEF target is QuickAccess_uid2.
src = sub(r'QuickAccess_uid(?!2)', "QuickAccess_uid2", 4, src)
# 4. Jovian's Decky lives under /var/lib/decky-loader.
src = sub(r'const PLUGIN = "/home/deck/homebrew/plugins/wowdeck";',
          'const PLUGIN = "/var/lib/decky-loader/plugins/wowdeck";', 1, src)
src = sub(r'const DATA = "/home/deck/homebrew/data/wowdeck";',
          'const DATA = "/var/lib/decky-loader/data/wowdeck";', 1, src)
src = sub(r'cp -r /home/deck/homebrew/logs/wowdeck \$\{backup\}/logs',
          'cp -r /var/lib/decky-loader/logs/wowdeck ${backup}/logs', 1, src)
# 5. The engine copy keeps Nix's loader: kaptan has no /lib64.
src = sub(r'"--set-interpreter", "/lib64/ld-linux-x86-64\.so\.2"',
          '"--set-interpreter", "/nix/store/pqyiidz5mi73wv5f91d48s9plcqyj5bz-glibc-2.44-57/lib/ld-linux-x86-64.so.2"',
          1, src)

assert "/home/deck/" not in src, "a Deck path survived"
OUT.write_text(src)
print(f"wrote {OUT} ({len(src)} bytes) from {UI / 'deck.mjs'}")
