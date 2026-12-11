#!/usr/bin/env python3
"""Timeline of the Agent's install answers for one start, from e24-agent-install-calls-<stamp>.jsonl.

usage: e24-timeline.py <calls.jsonl> [--every=30]
Prints the finalize call, then a table of the GET /install/<uid> answers: every
answer while the Agent prepares (stage 3), then one about every --every
seconds while it downloads (stage 500), and every answer where something
flips (stage, playable, installed, download_complete, state), and the last
three. Times are the Agent's own (UTC in its log; CET beside them).
"""
import json, sys
from datetime import datetime, timedelta

path = sys.argv[1]
every = int((sys.argv[2] if len(sys.argv) > 2 else '--every=30').split('=')[1])
calls = [json.loads(l) for l in open(path) if l.strip()]
CET = timedelta(hours=1)


def t(at):
    return datetime.strptime(at[:23], '%Y-%m-%d %H:%M:%S.%f')


finalizes = [c for c in calls if c['method'] == 'POST' and c['path'].startswith('/install/')]
gets = [c for c in calls if c['method'] == 'GET' and c['path'].startswith('/install/')]
others = [c for c in calls if not c['path'].startswith('/install')]
print(f'{len(calls)} HTTP requests in the log: {len(finalizes)} POST /install/<uid> (finalize), {len(gets)} GET /install/<uid> (progress), {len(others)} others')
print('others by method and path:', sorted({f"{c['method']} {c['path']} -> {c['response']['status'] if c.get('response') else c.get('status')}" for c in others}))
for c in finalizes:
    r = c['response']
    print(f"\nfinalize: {c['at']} ({t(c['at']) + CET:%H:%M:%S.%f CET}*) -> {r['status']} in {r['ms']} ms")
    print('  request:', json.dumps(c['request'], separators=(',', ':')))
    print('  response:', json.dumps(r['body'], separators=(',', ':')))
if not gets:
    sys.exit(0)
print(f'\nprogress answers: {len(gets)}; status codes {sorted({g["response"]["status"] for g in gets})}; '
      f'first {gets[0]["at"]} ({t(gets[0]["at"]) + CET:%H:%M:%S} CET), last {gets[-1]["at"]} ({t(gets[-1]["at"]) + CET:%H:%M:%S} CET)')
t0 = t(gets[0]['at'])
prev = None
rows = []
last_shown = None
for i, g in enumerate(gets):
    r = g['response']
    b = r['body'] or {}
    st = b.get('extended_status') or {}
    row = dict(i=i + 1, at=g['at'], cet=t(g['at']) + CET, state=b.get('state'), progress=b.get('progress'),
               stage=st.get('state'), current=st.get('current'), total=st.get('total'),
               rate=b.get('download_rate'), eta=b.get('estimated_time_in_sec'), playable=b.get('playable'),
               installed=b.get('installed'), complete=b.get('download_complete'), remaining=b.get('download_remaining'),
               dt=b.get('download_current'), dtot=b.get('download_total'),
               active=b.get('active_config_key'), version=b.get('local_version'), ms=r['ms'])
    flip = prev is None or any(row[k] != prev[k] for k in ('stage', 'playable', 'installed', 'complete', 'state'))
    secs = (t(g['at']) - t0).total_seconds()
    show = flip or row['stage'] != 500 or secs - (last_shown or -1e9) >= every or i >= len(gets) - 3
    if show:
        rows.append(row)
        last_shown = secs
    prev = row


def mark(pred):
    hit = next((g for g in gets if pred((g['response']['body'] or {}))), None)
    return f"{t(hit['at']) + CET:%H:%M:%S} CET, {(t(hit['at']) - t0).total_seconds():.1f} s after the first answer" if hit else 'never'


print('| # | Agent time (CET) | +s | state | progress | stage | current / total | rate B/s | ETA s | playable | installed | complete | download_current |')
print('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |')
for row in rows:
    secs = (row['at'] and (t(row['at']) - t0).total_seconds()) or 0
    print(f"| {row['i']} | {row['cet']:%H:%M:%S} | {secs:.0f} | {row['state']} | {row['progress']:.4f} | {row['stage']} | {row['current']} / {row['total']} | "
          f"{row['rate']} | {row['eta']} | {row['playable']} | {row['installed']} | {row['complete']} | {row['dt']} |")
print()
print('first stage 500 (downloading):', mark(lambda b: (b.get('extended_status') or {}).get('state') == 500))
print('first total > 0 in stage 500:', mark(lambda b: (b.get('extended_status') or {}).get('state') == 500 and (b.get('extended_status') or {}).get('total', 0) > 0))
print('first download_rate > 0:', mark(lambda b: (b.get('download_rate') or 0) > 0))
print('first playable true:', mark(lambda b: b.get('playable') is True))
print('first installed true:', mark(lambda b: b.get('installed') is True))
print('first download_complete true:', mark(lambda b: b.get('download_complete') is True))
print('first state 1004:', mark(lambda b: b.get('state') == 1004))
print('last state 1003:', end=' ')
hit = next((g for g in reversed(gets) if (g['response']['body'] or {}).get('state') == 1003), None)
print(f"{t(hit['at']) + CET:%H:%M:%S} CET, {(t(hit['at']) - t0).total_seconds():.1f} s after the first answer" if hit else 'never')
print('distinct stage states:', sorted({(g['response']['body'] or {}).get('extended_status', {}).get('state') for g in gets}))
print('distinct totals in stage 500:', sorted({(g['response']['body'] or {}).get('extended_status', {}).get('total') for g in gets if (g['response']['body'] or {}).get('extended_status', {}).get('state') == 500}))
print('distinct states:', sorted({(g['response']['body'] or {}).get('state') for g in gets}))
print('max download_rate:', max((g['response']['body'] or {}).get('download_rate', 0) for g in gets))
print('keys of the last answer:', sorted((gets[-1]['response']['body'] or {}).keys()))
print('keys of the first answer:', sorted((gets[0]['response']['body'] or {}).keys()))
