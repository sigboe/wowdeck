#!/usr/bin/env python3
"""mkfix.py <out>: build backend/tests/fixtures/install/agent/leftovers.json from the Agent logs in .scratch/435 snapshots.

Each entry is one answer as the Agent logged it (status and body, verbatim, secrets replaced), for the
fake Agent of the ticket after #435. Run from .scratch/kt.
"""
import glob
import json
import re
import sys

S = "../435/"
STICK = "WoWDeck/prefix/pfx/drive_c/ProgramData/Battle.net/Agent/Agent.9886/Logs"
INTERNAL = "home/sigurdb/.local/share/Steam/steamapps/compatdata/2559571446/pfx/drive_c/ProgramData/Battle.net/Agent/Agent.9886/Logs"
REQ = re.compile(r"^\[[A-Z] (\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{4})\] Request (\S+) (\S+) ?(\{.*)?$")
RESP = re.compile(r"^Response (\d+) \(([\d.]+) ms\): ?(\{.*)?$")


def redact(t):
    for key in ("authorization", "session", "user_id", "user_name", "token"):
        t = re.sub(r'("' + key + r'"\s*:\s*")[^"]*', r"\1<redacted>", t)
    return t


def requests(log):
    lines = [l.rstrip("\r\n") for l in open(log, encoding="utf-8", errors="replace")]
    i = 0
    while i < len(lines):
        m = REQ.match(lines[i])
        if not m:
            i += 1
            continue
        when, method, path, body = m.groups()
        j = i + 1
        depth = body.count("{") - body.count("}") if body else 0
        status, first = None, None
        while j < len(lines):
            r = RESP.match(lines[j])
            if r and depth <= 0:
                status, _, first = r.groups()
                break
            depth += lines[j].count("{") - lines[j].count("}")
            j += 1
        text = first
        if first is not None:
            k = j + 1
            while k < len(lines) and not lines[k].startswith("["):
                text += "\n" + lines[k]
                k += 1
        yield when, method, path.strip(), (body if body else ""), status, text
        i = j + 1 if status is not None else i + 1


def find(snapshot, session, method, path, contains=""):
    log = sorted(glob.glob(f"{S}{snapshot}/**/Logs/Agent-{session}*.log", recursive=True))
    if not log:
        return None
    for when, m, p, _body, status, text in requests(log[0]):
        if m == method and p == path and status is not None and contains in (text or ""):
            return {"status": int(status), "when": when, "body": redact(text)}
    return None


out = {}
items = {
    "tactInstanceFailed": ("v0-control-end", "20261206T092326", "GET", "/install/wow_classic", '"state": 1200'),
    "tactInstanceFailedWithoutBuildRow": ("v1-no-build-row-end", "20261206T092838", "GET", "/install/wow_classic", '"state": 1200'),
    "resumedOperationCanceling": ("v3-row-only-end", "20261206T093448", "GET", "/install/wow_classic", '"state": 1202'),
    "resumedUpdate": ("t3a-install-resumed", "20261206T094138", "GET", "/update/wow_classic", '"state": 1003'),
    "resumedUpdateEnded": ("t3a-install-after", "20261206T094138", "GET", "/update/wow_classic", '"state": 1010'),
    "acceptedBehindAgentUpdate": ("v2-no-root-db-record-end", "20261206T093119", "GET", "/install/wow_classic", '"state": 1008'),
    "queuedBehindAgentUpdate": ("v2-no-root-db-record-end", "20261206T093119", "GET", "/install/wow_classic", '"state": 1000'),
    "continuesOnDisk": ("v2-no-root-db-record-end", "20261206T093119", "GET", "/install/wow_classic", '"state": 1003'),
    "continuesAfterWaitingOutTheResumedOperation": ("t4a-wait25-end", "20261206T095944", "GET", "/install/wow_classic", '"state": 1003'),
    "freshInstallAfterUninstall": ("t5-after-uninstall-end", "20261206T095422", "GET", "/install/wow_classic", '"state": 1003'),
    "idleInstallNotFound": ("t3b-uninstall-resumed", "20261206T094705", "GET", "/install/wow_classic", "{"),
    "idleUpdateNotFound": ("t3b-uninstall-resumed", "20261206T094705", "GET", "/update/wow_classic", "{"),
    "uninstallAccepted": ("t3b-uninstall-after", "20261206T094705", "POST", "/uninstall", "{"),
    "uninstallNotStarted": ("t3b-uninstall-after", "20261206T094705", "GET", "/uninstall/wow_classic", "{"),
    "uninstallNotInstalled": ("t3c-uninstall-late-after", "20261206T095017", "POST", "/uninstall", "{"),
    "uninstallStateGone": ("t3c-uninstall-late-after", "20261206T095017", "GET", "/uninstall/wow_classic", "{"),
}
missing = []
for name, (snapshot, session, method, path, contains) in items.items():
    hit = find(snapshot, session, method, path, contains)
    if hit is None:
        missing.append(name)
        continue
    out[name] = {"status": hit["status"], "body": hit["body"]}
# The internal-storage run: the first answer after a cancel names the progress the Agent saved, with nothing on disk.
import os
logs = sorted((os.path.join(r, f) for r, _d, fs in os.walk(f"{S}q2-end") for f in fs if re.match(r"Agent-\d{8}T\d{6}\.log$", f)), key=lambda p: p[-19:])
if logs:
    for when, m, p, _b, status, text in requests(logs[-1]):
        if m == "GET" and p == "/install/wow_classic" and status is not None:
            out["progressFromTheAgentRecordAfterCancel"] = {"status": int(status), "body": redact(text)}
            break
    out["progressFromTheAgentRecordAfterCancel"]["session"] = logs[-1][-21:-4]
form = json.load(open("reqs/t2-POST-install.json"))
fin = json.load(open("reqs/t2-POST-install_wow_classic.json"))
doc = {
    "recordedAt": "2026-12-06",
    "note": "#435 on kaptan (docs/hardware/2026-12-06-435-agent-leftovers): Blizzard's Agent 2.42.1.9886 in the WoWCard stick's Battle.net, and once in a Battle.net on internal storage. Answers as the Agent logged them, secrets replaced. `tactInstanceFailed` came when WoWDeck started Classic again after a cancelled Classic download while another client stayed in the WoW folder (state 1200, error 5016); `tactInstanceFailedWithoutBuildRow` is the same with the client's row gone from .build.info. `resumedOperationCanceling` came when the start asked within ten seconds of an Agent that had resumed the cancelled operation (state 1202). `resumedUpdate` and `resumedUpdateEnded` are that resumed operation's answers to GET /update/<uid>. `acceptedBehindAgentUpdate`, `queuedBehindAgentUpdate` and `continuesOnDisk` are the first three answers once the WoW folder's .product.db no longer held the client. `uninstall*` are POST /uninstall {uid, run_compaction: true} asked of a freshly started Agent, its state read 30 s later, the same call after the uninstall completed, and its state then. `idle*NotFound` is an idle Agent's answer for a client it holds no operation for. The fake Agent puts the uid it is asked for in place of wow_classic.",
    "wowdeckForm": {"status": 201, "body": json.dumps(form, indent=2)},
    "wowdeckFinalize": {"status": 200, "body": json.dumps(fin, indent=2)},
    "uninstallRequest": {"uid": "wow_classic", "run_compaction": True},
}
doc.update(out)
open(sys.argv[1], "w").write(json.dumps(doc, indent=2) + "\n")
print(len(out), "answers written;", "missing:", missing)
for k, v in out.items():
    print(f"  {k}: {v['status']} {v['body'].replace(chr(10), ' ')[:150]}")
