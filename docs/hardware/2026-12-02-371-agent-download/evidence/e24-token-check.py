#!/usr/bin/env python3
"""Engine-log token check, run on kaptan so no token is written anywhere.

usage: e24-token-check.py <Agent.9886/Logs> <stamp> [<stamp>…] [<evidence dir>]
Prints counts and lengths only. Each stamp's token is read from Blizzard's own
log in the prefix (the `GET /agent` response bodies) and searched for, exactly,
in every WoWDeck engine log file, in Decky's journal and, when an evidence dir
is given (a copy of this run's evidence files), in every file under it.
"""
import glob, os, re, subprocess, sys

AGENT_LOGS = sys.argv[1]
RUNS = [a for a in sys.argv[2:] if re.fullmatch(r'\d{8}T\d{6}', a)]
EVIDENCE = [a for a in sys.argv[2:] if not re.fullmatch(r'\d{8}T\d{6}', a)]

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
print(f'distinct token values across the {len(RUNS)} start(s): {len(values)} '
      f'(the Agent issues {"one per start" if len(values) == len(RUNS) else "a shared"} token)')

word = re.compile(r'token|authorization', re.I)
shaped = re.compile(r'[A-Za-z0-9+/=_-]{32,}')


def report(path, text):
    words = word.findall(text)
    exact = sum(text.count(v) for v in values)
    shapes = shaped.findall(text)
    return (f'{os.path.basename(path)}: {len(text)} bytes; "token" or "authorization" (any case): {len(words)}; '
            f'this run\'s token values: {exact}; runs of 32+ base64/hex characters: {len(shapes)}'
            + (f' -> {sorted(set("<masked:%d>" % len(s) for s in shapes))}' if shapes else ''))


print('--- engine logs (Decky keeps one per plugin load) ---')
for path in sorted(glob.glob('/var/lib/decky-loader/logs/wowdeck/*.log')):
    print(report(path, open(path, encoding='utf-8', errors='replace').read()))

print('--- Decky journal (plugin_loader), same words, counts only ---')
journal = ''
for scope in ([], ['--user']):
    journal += subprocess.run(['journalctl', *scope, '-u', 'plugin_loader', '--since', '2026-12-02 17:30:00', '--no-pager', '-o', 'cat'],
                              capture_output=True, text=True).stdout
print(f'journal lines since 17:30: {len(journal.splitlines())}; token or authorization matches: {len(word.findall(journal))}; '
      f"this run's token values: {sum(journal.count(v) for v in values)}")

for directory in EVIDENCE:
    print(f'--- evidence copy at {directory} ---')
    count = found_any = 0
    for path in sorted(glob.glob(os.path.join(directory, '**'), recursive=True)):
        if not os.path.isfile(path):
            continue
        count += 1
        data = open(path, 'rb').read()
        hits = sum(data.count(v.encode()) for v in values)
        found_any += hits
        if hits:
            print(f'  {os.path.relpath(path, directory)}: {hits} TOKEN VALUE(S)')
    print(f'files checked: {count}; token values found in any: {found_any}')

mailbox = '/home/sigurdb/.local/share/Steam/steamapps/compatdata/3988958903/wowdeck-agent'
print(f'mailbox {mailbox}: {"present" if os.path.exists(mailbox) else "gone"}')
