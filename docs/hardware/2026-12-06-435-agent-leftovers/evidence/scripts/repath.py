#!/usr/bin/env python3
"""repath.py <record file> <new path> <out>: a .product.db record with its install path (field 3.1) replaced, lengths rebuilt."""
import sys
def varint(n):
    out = b""
    while True:
        b = n & 0x7F; n >>= 7
        if n: out += bytes([b | 0x80])
        else: return out + bytes([b])
def rv(b, i):
    r = 0; s = 0
    while True:
        c = b[i]; i += 1; r |= (c & 0x7F) << s
        if not c & 0x80: return r, i
        s += 7
def ld(f, payload): return varint((f << 3) | 2) + varint(len(payload)) + payload
def fields(b):
    i = 0; out = []
    while i < len(b):
        key, i = rv(b, i); f, w = key >> 3, key & 7
        if w == 2:
            n, j = rv(b, i); out.append((f, w, b[i:j], b[j:j + n])); i = j + n
        elif w == 0:
            _, j = rv(b, i); out.append((f, w, b[i:j], None)); i = j
        elif w == 1: out.append((f, w, b[i:i + 8], None)); i += 8
        elif w == 5: out.append((f, w, b[i:i + 4], None)); i += 4
    return out
new = sys.argv[2].encode()


def patch_record(record):
    top = []
    for f, w, rest, payload in fields(record):
        if f == 3 and w == 2:
            inner = b""
            for f2, w2, rest2, p2 in fields(payload):
                inner += ld(f2, new) if (f2 == 1 and w2 == 2) else (ld(f2, p2) if w2 == 2 else varint((f2 << 3) | w2) + rest2)
            top.append(ld(f, inner))
        else:
            top.append(ld(f, payload) if w == 2 else varint((f << 3) | w) + rest)
    return b"".join(top)

data = open(sys.argv[1], "rb").read()
out = b"".join(ld(1, patch_record(payload)) if (f == 1 and w == 2) else (ld(f, payload) if w == 2 else varint((f << 3) | w) + rest) for f, w, rest, payload in fields(data))
open(sys.argv[3], "wb").write(out)
print(len(data), "->", len(out), "B")
