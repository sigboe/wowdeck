#!/usr/bin/env python3
"""Blizzard's Agent logs for one start, read on the device with secrets kept there.

usage: agent-logs.py <Agent.9886/Logs> <stamp-prefix, e.g. 20261202T161341> [<line cap>]
Lines naming a secret are dropped and counted; long values, query strings and
anything after an authorization-like key are masked before printing.
"""
import os, re, sys

root, stamp = sys.argv[1], sys.argv[2]
cap = int(sys.argv[3]) if len(sys.argv) > 3 else 400
secret = re.compile(r'token|authoriz|session|password|secret|cookie|credential|bearer', re.I)
shaped = re.compile(r'[A-Za-z0-9+/=_-]{24,}')
for name in sorted(os.listdir(root)):
    if not name.endswith('.log') or stamp not in name:
        continue
    path = os.path.join(root, name)
    lines = open(path, encoding='utf-8', errors='replace').read().splitlines()
    shown = dropped = masked = 0
    print(f'--- {name}: {os.path.getsize(path)} bytes, {len(lines)} lines ---')
    for n, line in enumerate(lines, 1):
        if secret.search(line):
            dropped += 1
            continue
        if shown >= cap:
            break
        new = re.sub(r'\?[^\s"]*', '?<masked>', line)
        new = shaped.sub(lambda m: f'<masked:{len(m.group(0))}>', new)
        masked += new != line
        shown += 1
        print(f'{n:4d}: {new[:320]}')
    print(f'    ({shown} shown, {masked} masked, {dropped} dropped for a secret-looking word)')
