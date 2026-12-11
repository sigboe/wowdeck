#!/usr/bin/env python3
"""dropb.py <in> <out> <product>... : copy a protobuf file without the field-1 records whose first field (a string) is one of <product>.

For the WoW folder's .product.db (one record per client). Every other byte, including each kept record's encoding, stays as it was.
"""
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


def chunks(b):
    i = 0
    while i < len(b):
        start = i
        key, i = varint(b, i)
        f, w = key >> 3, key & 7
        payload = None
        if w == 0:
            _, i = varint(b, i)
        elif w == 1:
            i += 8
        elif w == 2:
            n, j = varint(b, i)
            payload = b[j:j + n]
            i = j + n
        elif w == 5:
            i += 4
        else:
            raise SystemExit(f"wire type {w} at {start}")
        yield f, w, b[start:i], payload


def first_string(rec):
    try:
        for f, w, _, payload in chunks(rec):
            if f == 1 and w == 2:
                return payload.decode("utf-8", "replace")
            return None
    except (IndexError, ValueError):
        return None


src, dst = sys.argv[1], sys.argv[2]
drop = set(sys.argv[3:])
data = open(src, "rb").read()
kept, dropped = [], []
for f, w, raw, payload in chunks(data):
    name = first_string(payload) if f == 1 and w == 2 else None
    if name in drop:
        dropped.append(name)
    else:
        kept.append(raw)
open(dst, "wb").write(b"".join(kept))
print(f"{src}: {len(data)} B with {len(dropped)} record(s) dropped {sorted(drop & set(dropped))} -> {dst}: {sum(len(k) for k in kept)} B")
