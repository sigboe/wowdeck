#!/usr/bin/env python3
"""pb.py <file|-> : a generic protobuf dump, by wire field number.

A length-delimited field is shown as a nested message when it parses as one and looks like one
(two or more fields, or one holding a nested message or a printable string); otherwise as a
text string when it is printable UTF-8, else as hex. 64-bit fields are shown as integer and
double, 32-bit fields as integer and float. For the Agent's product.db and the WoW folder's
.product.db, whose schemas are not published.
"""
import sys


def varint(b, i):
    r = 0
    s = 0
    while True:
        if i >= len(b):
            raise ValueError
        c = b[i]
        i += 1
        r |= (c & 0x7F) << s
        if not c & 0x80:
            return r, i
        s += 7
        if s > 70:
            raise ValueError


def parse(b):
    out = []
    i = 0
    while i < len(b):
        key, i = varint(b, i)
        f, w = key >> 3, key & 7
        if f == 0:
            raise ValueError
        if w == 0:
            v, i = varint(b, i)
            out.append((f, "v", v))
        elif w == 1:
            if i + 8 > len(b):
                raise ValueError
            out.append((f, "64", b[i:i + 8]))
            i += 8
        elif w == 2:
            n, i = varint(b, i)
            if i + n > len(b):
                raise ValueError
            out.append((f, "b", b[i:i + n]))
            i += n
        elif w == 5:
            if i + 4 > len(b):
                raise ValueError
            out.append((f, "32", b[i:i + 4]))
            i += 4
        else:
            raise ValueError
    return out


def printable(b):
    try:
        s = b.decode("utf-8")
    except UnicodeDecodeError:
        return None
    return s if all(ch >= " " or ch in "\t" for ch in s) else None


def is_message(b):
    if not b:
        return False
    try:
        fields = parse(b)
    except ValueError:
        return False
    if any(f > 2000 for f, _, _ in fields):
        return False
    if len(fields) >= 2:
        return True
    f, w, v = fields[0]
    return w == "b" and (is_message(v) or printable(v) is not None)


def fmt64(b):
    n = int.from_bytes(b, "little")
    import struct
    d = struct.unpack("<d", b)[0]
    return f"{n} (double {d!r})" if 0 < abs(d) < 1e300 and n > 1e6 else str(n)


def show(b, ind=0):
    pad = " " * ind
    for f, w, v in parse(b):
        if w == "v":
            print(f"{pad}{f}: {v}" + (f"  (bool {bool(v)})" if v in (0, 1) else ""))
        elif w == "64":
            print(f"{pad}{f}: 64 {fmt64(v)}")
        elif w == "32":
            print(f"{pad}{f}: 32 {int.from_bytes(v, 'little')}")
        elif is_message(v):
            print(f"{pad}{f}: message")
            show(v, ind + 2)
        else:
            s = printable(v)
            print(f"{pad}{f}: " + (repr(s) if s is not None else "bytes " + v.hex()[:80]))


data = sys.stdin.buffer.read() if sys.argv[1] == "-" else open(sys.argv[1], "rb").read()
try:
    show(data)
except ValueError as e:
    print("not a message:", e)
