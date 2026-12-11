#!/usr/bin/env python3
"""sump.py <snapshot-dir>... : what the Agent and the WoW folder hold for each client, per snapshot.

Reads a snapshot made by ../435/snap or kt/snapg: the Agent's product.db, the WoW folder's .build.info and
.product.db, and meta.txt's listings. One block per snapshot. Read-only, local.
"""
import glob
import os
import re
import struct
import sys


def varint(b, i):
    r = 0
    s = 0
    while True:
        c = b[i]
        i += 1
        r |= (c & 0x7F) << s
        if not c & 0x80:
            return r, i
        s += 7


def parse(b):
    """{field: [value, ...]}; varints as int, fixed as bytes, len-delimited as bytes."""
    out = {}
    i = 0
    try:
        while i < len(b):
            key, i = varint(b, i)
            f, w = key >> 3, key & 7
            if w == 0:
                v, i = varint(b, i)
            elif w == 1:
                v, i = b[i:i + 8], i + 8
            elif w == 2:
                n, i = varint(b, i)
                v, i = b[i:i + n], i + n
            elif w == 5:
                v, i = b[i:i + 4], i + 4
            else:
                raise ValueError
            if i > len(b):
                raise ValueError
            out.setdefault(f, []).append(v)
    except (IndexError, ValueError):
        raise ValueError("not a message")
    return out


def one(d, f, default=None):
    return d[f][0] if f in d else default


def txt(v):
    return v.decode("utf-8", "replace") if isinstance(v, bytes) else v


def locate(d, name, wow=False):
    """The snapshot's copy of `name`: a WoW-folder file (not the Agent's own) or the Agent's product.db."""
    hits = []
    for root, _dirs, files in os.walk(d):  # os.walk also enters dot folders (.local), which glob's ** skips
        if name in files:
            hits.append(os.path.join(root, name))
    if wow:
        hits = [h for h in hits if not h.replace(os.sep, "/").endswith("Battle.net/Agent/" + name)]
    else:
        hits = [h for h in hits if h.replace(os.sep, "/").endswith("Battle.net/Agent/product.db")]
    return sorted(hits, key=len)[0] if hits else None


def agent_db(path):
    try:
        top = parse(open(path, "rb").read())
    except (OSError, ValueError) as e:
        return [f"Agent product.db: unreadable ({e})"]
    lines = ["Agent product.db:"]
    for rec in top.get(1, []):
        p = parse(rec)
        st = parse(one(p, 4, b"")) if one(p, 4) else {}
        fl = parse(one(st, 1, b"")) if one(st, 1) else {}
        prog = one(st, 4)
        pr = parse(prog) if prog else {}
        progress = struct.unpack("<d", one(pr, 2))[0] if one(pr, 2) else None
        size = one(pr, 4)
        if one(p, 6) in (b"wow", b"bna"):
            setting = parse(one(p, 3, b"")) if one(p, 3) else {}
            lines.append(
                f"  {txt(one(p, 1))}: path {txt(one(setting, 1))}/{txt(one(setting, 13))} region {txt(one(setting, 2))}"
                f" | exists {bool(one(fl, 1, 0))} playable {bool(one(fl, 2, 0))} complete {bool(one(fl, 3, 0))}"
                f" | version {txt(one(fl, 7))} | progress {progress!r} bytes {size}")
    op = one(top, 3)
    if op:
        o = parse(op)
        lines.append(f"  stored operation: {', '.join(txt(v) for v in o.get(3, []))} by {txt(one(o, 1))} pid {one(o, 2)}")
    else:
        lines.append("  stored operation: none")
    return lines


def summarize(d):
    out = [f"== {d}"]
    meta = os.path.join(d, "meta.txt")
    if os.path.exists(meta):
        m = open(meta).read().splitlines()
        out.append("  " + m[0] if m else "")
        section = None
        for line in m[1:]:
            s = line.strip()
            if not s:
                continue
            if (s.endswith(":") or s.startswith("Data size:")) and not s.startswith("utc"):
                section = s
                if section in ("client folders:", "prefix processes:", "Data size:"):
                    out.append("  " + s)
                continue
            if section in ("client folders:", "prefix processes:"):
                out.append("    " + s)
    build = locate(d, ".build.info", wow=True)
    if build:
        rows = [l for l in open(build, encoding="utf-8", errors="replace").read().splitlines() if l and not l.startswith("Branch!")]
        out.append("  .build.info rows: " + ", ".join(l.split("|")[-1] + " (" + l.split("|")[0] + " " + next((x for x in l.split("|") if re.match(r"\d+\.\d+\.\d+", x)), "") + ")" for l in rows))
    else:
        out.append("  .build.info: absent")
    root = locate(d, ".product.db", wow=True)
    if root:
        try:
            ids = [txt(one(parse(r), 1)) for r in parse(open(root, "rb").read()).get(1, [])]
            out.append(f"  WoW .product.db ({os.path.getsize(root)} B) products: " + ", ".join(ids))
        except ValueError as e:
            out.append(f"  WoW .product.db: {e}")
    else:
        out.append("  WoW .product.db: absent")
    adb = locate(d, "product.db")
    out += ["  " + l for l in agent_db(adb)] if adb else ["  Agent product.db: absent"]
    return "\n".join(out)


for d in sys.argv[1:]:
    try:
        print(summarize(d))
    except Exception as e:  # a snapshot may lack a file
        print(f"== {d}: {type(e).__name__}: {e}")
