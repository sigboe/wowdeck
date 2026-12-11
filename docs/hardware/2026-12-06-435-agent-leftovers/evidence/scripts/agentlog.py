#!/usr/bin/env python3
"""agentlog.py: a compact timeline of the Agent's HTTP log (Agent-<session>.log).

  agentlog.py <log> [--all] [--full=<n>] [--fields=a,b,c] [--redact-out=<file>]

Each request is one line: time, method, path, status, and the response fields that
say what happened (state, installed, progress, error, response_uri, ...). Battle.net's
own polls of /install/battle.net and the helper's keepalive GET /agent are left out
unless --all. --full=<n> prints the whole answer of request n (redacted). Secrets in
the quoted output are replaced: the authorization token, the session, the user id.
"""
import json
import re
import sys

REQ = re.compile(r"^\[([A-Z]) (\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{4})\] Request (\S+) (\S+ ?)(\{.*)?$")
RESP = re.compile(r"^Response (\d+) \(([\d.]+) ms\): ?(\{.*)?$")
KEEP = ["state", "installed", "playable", "progress", "download_complete", "error", "response_uri",
        "conflict_uri", "current_version", "local_version", "needs_rebase", "extended_status"]
SKIP = ("/install/battle.net", "/update/agent", "/game/agent")


def redact(text):
    text = re.sub(r'("authorization"\s*:\s*")[^"]*', r'\1<redacted>', text)
    text = re.sub(r'("session"\s*:\s*")[^"]*', r'\1<redacted>', text)
    text = re.sub(r'("user_(?:id|name)"\s*:\s*")[^"]*', r'\1<redacted>', text)
    text = re.sub(r'("token"\s*:\s*")[^"]*', r'\1<redacted>', text)
    return text


def main():
    args = sys.argv[1:]
    log = args[0]
    want_all = "--all" in args
    collapse = "--collapse" in args
    full = next((int(a.split("=")[1]) for a in args if a.startswith("--full=")), None)
    out = next((a.split("--redact-out=")[1] for a in args if a.startswith("--redact-out=")), None)
    lines = [l.rstrip("\r\n") for l in open(log, encoding="utf-8", errors="replace")]
    if out:
        open(out, "w").write("\n".join(redact(l) for l in lines) + "\n")
    n = 0
    i = 0
    runs = []
    out_lines = []
    while i < len(lines):
        m = REQ.match(lines[i])
        if not m:
            i += 1
            continue
        level, when, method, path, body = m.groups()
        path = path.strip()
        j = i + 1
        depth = body.count("{") - body.count("}") if body else 0
        status, ms, first, text = None, None, None, None
        while j < len(lines):
            r = RESP.match(lines[j])
            if r and depth <= 0:
                status, ms, first = r.groups()
                break
            depth += lines[j].count("{") - lines[j].count("}")
            j += 1
        n += 1
        if first is not None:
            parts = [first]
            k = j + 1
            while k < len(lines) and not lines[k].startswith("["):
                parts.append(lines[k])
                k += 1
            text = "\n".join(parts)
        data = None
        try:
            data = json.loads(text) if text else None
        except ValueError:
            pass
        detail = ""
        if isinstance(data, dict):
            picked = {f: data[f] for f in KEEP if f in data}
            if "error_details" in data:
                picked["error_details"] = data["error_details"]
            detail = json.dumps(picked, separators=(", ", ": "))
        elif text and text.strip():
            detail = text.strip()[:200]
        line = f"#{n} {when} {method} {path} -> {status} ({ms} ms) {detail}"
        quiet = (not want_all and path.startswith(SKIP)) or (path == "/agent" and not want_all and isinstance(data, dict) and data.get("state") in (1003, 1004))
        if not quiet:
            if collapse and method == "GET" and isinstance(data, dict):
                if runs and runs[-1]["path"] == path and runs[-1]["last"] == n - 1:
                    run = runs[-1]
                else:
                    run = {"path": path, "first": n, "last": n, "firstline": line, "states": [], "last": n}
                    runs.append(run)
                    out_lines.append(run)
                run["last"] = n
                run["lastline"] = line
                st = data.get("state")
                if st not in run["states"]:
                    run["states"].append(st)
                run["progs"] = run.get("progs", []) + [data.get("progress")]
            else:
                out_lines.append(line)
        if full is not None and n == full:
            out_lines.append(f"----- full answer to request #{n}: {method} {path}")
            out_lines.append("request body: " + redact(body.strip()) if body else "(no body)")
            out_lines.append(redact(text or "(none)"))
            out_lines.append("-----")
        i = j + 1 if status is not None else i + 1
    for item in out_lines:
        if isinstance(item, str):
            print(item)
        else:
            if item["first"] == item["last"]:
                print(item["firstline"])
            else:
                span = f"#{item['first']}..#{item['last']} {item['firstline'].split(' ', 2)[1]} .. {item['lastline'].split(' ', 2)[1]}"
                prog = [p for p in item.get("progs", []) if p is not None]
                lohi = f" progress {min(prog):.4f}..{max(prog):.4f}" if prog else ""
                print(f"{span} GET {item['path']} (x{item['last'] - item['first'] + 1}) states {item['states']}{lohi}; last: {item['lastline'].split(') ', 1)[-1]}")
    return


if __name__ == "__main__":
    main()
