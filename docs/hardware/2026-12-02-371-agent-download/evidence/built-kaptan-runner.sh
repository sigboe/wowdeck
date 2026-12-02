#!/usr/bin/env bash
# kaptan runner for the feature checkout wowdeck-370: deck-test's deck.mjs
# with local-kaptan.md's substitutions (see refresh.py for the exact list).
set -euo pipefail
cd /home/sigurdb/project/wowdeck-370
export DECK=sigurdb@kaptan.local DECK_HOSTS= DECK_WOL_MAC=e4:e7:49:4f:e9:09 DECK_WOL_BROADCAST=10.10.1.255 DECK_UI_PORT=18081 DECK_MCP_PORT=9223 DECK_TEST_TARGET=kaptan
exec nix develop -c node /tmp/opencode/wowdeck-370-kaptan/deck.mjs "$@"
