#!/usr/bin/env python3
"""agentcall.py: one Agent call from kaptan's Linux side, fed to python3 over ssh's stdin.

  python3 - <Agent dir> <method> <path> ['<json body>'] [auth] [<Agent logs dir>]

The Agent listens on the host's loopback through Wine (wineserver holds the socket). It answers an
unauthenticated GET /agent from its own prefix's processes; from the Linux side that is a 401, so with
`auth` the token also comes from the newest Agent log's last answer. The token is never printed.
"""
import glob
import json
import re
import sys
import urllib.error
import urllib.request

agent_dir, method, path = sys.argv[1], sys.argv[2], sys.argv[3]
body = json.loads(sys.argv[4]) if len(sys.argv) > 4 and sys.argv[4] else None
need_auth = len(sys.argv) > 5 and sys.argv[5] == "auth"
logs = sys.argv[6] if len(sys.argv) > 6 else ""
port = open(agent_dir + "/Agent.dat").read().strip()


def call(m, p, data=None, token=None):
    req = urllib.request.Request("http://127.0.0.1:" + port + p, data=(json.dumps(data).encode() if data is not None else None), method=m)
    req.add_header("User-Agent", "phoenix-agent/1.0")
    if data is not None:
        req.add_header("Content-Type", "application/json")
    if token:
        req.add_header("Authorization", token)
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            return r.status, r.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8", "replace")


def redact(t):
    t = re.sub(r'("authorization"\s*:\s*")[^"]*', r"\1<redacted>", t)
    t = re.sub(r'("session"\s*:\s*")[^"]*', r"\1<redacted>", t)
    t = re.sub(r'("user_(?:id|name)"\s*:\s*")[^"]*', r"\1<redacted>", t)
    return re.sub(r'("token"\s*:\s*")[^"]*', r"\1<redacted>", t)


token = None
if need_auth:
    status, text = call("GET", "/agent")
    m = re.search(r'"authorization"\s*:\s*"([^"]+)"', text)
    if m:
        token = m.group(1)
    elif logs:
        try:
            newest = sorted(glob.glob(logs + "/Agent-*.log"))[-1]
            found = re.findall(r'"authorization"\s*:\s*"([^"]+)"', open(newest, encoding="utf-8", errors="replace").read())
            token = found[-1] if found else None
        except (OSError, IndexError):
            token = None
status, text = call(method, path, body if method != "GET" else None, token)
print(status, redact(text))
