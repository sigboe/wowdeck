#!/usr/bin/env python3
"""reqs.py <Agent log> <out prefix>: the request bodies WoWDeck's helper sent (POST ...), redacted, one JSON file each."""
import json, re, sys
lines = [l.rstrip("\n") for l in open(sys.argv[1], encoding="utf-8", errors="replace")]
def redact(t):
    t = re.sub(r'("authorization"\s*:\s*")[^"]*', r'\1<redacted>', t)
    return re.sub(r'("session"\s*:\s*")[^"]*', r'\1<redacted>', t)
i = 0; n = 0
while i < len(lines):
    m = re.match(r"^\[[A-Z] [^]]+\] Request (POST|GET) (\S+) ?(\{.*)?$", lines[i])
    if not m:
        i += 1; continue
    method, path, body = m.groups()
    j = i + 1; depth = body.count("{") - body.count("}") if body else 0
    while j < len(lines) and not lines[j].startswith("Response") and depth > 0:
        depth += lines[j].count("{") - lines[j].count("}"); j += 1
    if body:
        text = "\n".join([body] + lines[i + 1:j])
        try:
            data = json.loads(text)
        except ValueError:
            i = j; continue
        name = f"{sys.argv[2]}-{method}-{path.strip('/').replace('/', '_')}.json"
        open(name, "w").write(redact(json.dumps(data, indent=1)) + "\n")
        n += 1
        print(name, "keys:", sorted(data.keys()))
    i = j
print(n, "request bodies")
