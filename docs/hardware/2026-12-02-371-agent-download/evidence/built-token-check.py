#!/usr/bin/env python3
"""Engine-log token check, run on kaptan so no token is written anywhere.

Prints counts and lengths only. The token of each Agent start is read from
Blizzard's own log in the prefix (the `GET /agent` response bodies) and
searched for, exactly, in every WoWDeck engine log file.
"""
import glob, os, re, sys

ENGINE_LOGS = sorted(glob.glob('/var/lib/decky-loader/logs/wowdeck/*.log'))
AGENT_LOGS = '/home/sigurdb/.local/share/Steam/steamapps/compatdata/3988958903/pfx/drive_c/ProgramData/Battle.net/Agent/Agent.9886/Logs'
RUNS = ['20261202T161145', '20261202T161341', '20261202T161417', '20261202T161655']

# 1. The tokens of this run's four Agent starts, kept in memory only.
tokens = {}
for stamp in RUNS:
    path = os.path.join(AGENT_LOGS, f'Agent-{stamp}.log')
    text = open(path, encoding='utf-8', errors='replace').read()
    found = re.findall(r'"authorization"\s*:\s*"([^"]+)"', text)
    tokens[stamp] = found
    print(f'{os.path.basename(path)}: {len(found)} GET /agent response(s) with an authorization value, '
          f'lengths {sorted(set(len(v) for v in found))}, '
          f'{"all equal within this start" if len(set(found)) == 1 else "DIFFER within this start"}')
values = {v for found in tokens.values() for v in found}
print(f'distinct token values across the four starts: {len(values)} (the Agent issues {"one per start" if len(values) == len(RUNS) else "a shared"} token)')

# 2. Every engine log file: the words, the exact values, and secret-shaped runs.
word = re.compile(r'token|authorization', re.I)
shaped = re.compile(r'[A-Za-z0-9+/=_-]{32,}')
for path in ENGINE_LOGS:
    text = open(path, encoding='utf-8', errors='replace').read()
    words = word.findall(text)
    exact = sum(text.count(v) for v in values)
    shapes = shaped.findall(text)
    print(f'{os.path.basename(path)}: {len(text)} bytes; "token" or "authorization" (any case): {len(words)}; '
          f'this run\'s token values: {exact}; runs of 32+ base64/hex characters: {len(shapes)}'
          + (f' -> {sorted(set("<masked:%d>" % len(s) for s in shapes))}' if shapes else ''))

# 3. The helper's mailbox is gone; nothing of it remains on disk.
mailbox = '/home/sigurdb/.local/share/Steam/steamapps/compatdata/3988958903/wowdeck-agent'
print(f'mailbox {mailbox}: {"present" if os.path.exists(mailbox) else "gone"}')
