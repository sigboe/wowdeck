#!/usr/bin/env python3
"""Blizzard's Agent logs for one start, read on the device so no secret leaves it.

usage: e24-agent-progress.py <Agent.9886/Logs> <stamp, e.g. 20261202T163300> [mode]

mode "calls" (default): one JSON line per HTTP request the helper made and the
Agent's answer to it, as the Agent logged them: the request body and the whole
response body, parsed. A key that names a secret (authorization, session, …)
is replaced by "<redacted>" and never printed. These are the Agent's raw
progress answers to GET /install/<uid>, for later fixtures.

mode "lines": a redacted line dump of every file of the start's set. A line
naming a secret is dropped and counted; long values and query strings are
masked. A cap of 600 lines per file keeps this bounded.
"""
import json, os, re, sys

root, stamp = sys.argv[1], sys.argv[2]
mode = sys.argv[3] if len(sys.argv) > 3 else 'calls'
secret = re.compile(r'token|authoriz|session|password|secret|cookie|credential|bearer', re.I)
shaped = re.compile(r'[A-Za-z0-9+/=_-]{24,}')


def scrub(v):
    if isinstance(v, dict):
        return {k: ('<redacted>' if secret.search(k) else scrub(x)) for k, x in v.items()}
    if isinstance(v, list):
        return [scrub(x) for x in v]
    return v


def files():
    for name in sorted(os.listdir(root)):
        if name.endswith('.log') and stamp in name:
            yield os.path.join(root, name)


REQ = re.compile(r'^\[I (\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{4})\] Request (\w+) (\S+?)\s*(\{)?\s*$')
RES = re.compile(r'^Response (\d+) \(([\d.]+) ms\): (\{)?\s*$')


def calls(path):
    lines = open(path, encoding='utf-8', errors='replace').read().splitlines()
    out, dropped, i = [], 0, 0

    def block(i):  # the lines after one that ends in "{", through the "}" alone on its line
        buf = []
        while i < len(lines) and lines[i] != '}':
            buf.append(lines[i])
            i += 1
        if i < len(lines):
            buf.append('}')
            i += 1
        return '\n'.join(buf), i

    while i < len(lines):
        m = REQ.match(lines[i])
        if m:
            at, method, p, brace = m.groups()
            i += 1
            body = None
            if brace:
                text, i = block(i)
                try:
                    body = json.loads('{' + text)
                except Exception as e:
                    body = {'<unparsed>': True, '<error>': repr(e)[:120], 'lines': text.count(chr(10)) + 1}
            resp = None
            if i < len(lines):
                r = RES.match(lines[i])
                if r:
                    status, ms, brace2 = r.groups()
                    i += 1
                    rbody = None
                    if brace2:
                        text, i = block(i)
                        try:
                            rbody = json.loads('{' + text)
                        except Exception as e:
                            rbody = {'<unparsed>': True, '<error>': repr(e)[:120], 'lines': text.count(chr(10)) + 1}
                    resp = {'status': int(status), 'ms': float(ms), 'body': scrub(rbody)}
            if not p.startswith('/install'):
                b = (resp or {}).get('body') if resp else None
                out.append({'at': at + ' UTC', 'method': method, 'path': p,
                            'status': (resp or {}).get('status'), 'ms': (resp or {}).get('ms'),
                            'state': b.get('state') if isinstance(b, dict) else None,
                            'version': b.get('version') if isinstance(b, dict) else None,
                            'region': b.get('region') if isinstance(b, dict) else None,
                            'authorization': '<redacted>', 'body': '<not exported>'})
                continue
            out.append({'at': at + ' UTC', 'method': method, 'path': p, 'request': scrub(body), 'response': resp})
            continue
        i += 1
    return out, dropped


def dump(path, cap=600):
    lines = open(path, encoding='utf-8', errors='replace').read().splitlines()
    shown = dropped = masked = 0
    print(f'--- {os.path.basename(path)}: {os.path.getsize(path)} bytes, {len(lines)} lines ---')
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
        print(f'{n:5d}: {new[:400]}')
    print(f'    ({shown} shown, {masked} masked, {dropped} dropped for a secret-looking word)')


if mode == 'calls':
    for path in files():
        if not os.path.basename(path).startswith('Agent-'):
            continue
        out, _ = calls(path)
        for call in out:
            print(json.dumps(call))
elif mode == 'lines':
    for path in files():
        dump(path)
else:
    sys.exit('mode calls|lines')
