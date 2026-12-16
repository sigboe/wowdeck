"""What the official helper sends for a saved file: upstream-scans.json, the expected documents
and "already sent" marks of the ForeverWowCraft scans test (backend/tests/foreverwowcraft-scans-rpc.test.ts).

    python3 -I upstream-scans.py <ForeverWowCraft-Helper checkout at v1.8.12> ForeverWowCraftScanner.lua "WoWDeck 9.9.9 (Steam Deck)" > upstream-scans.json

Runs upstream's own code (fwchelper/scan.py, pipe.py) as cli.send_once does for a file of several
auction houses: each dataset, one saved with no realm under the realm the file attributes it to.
The document's `helper` is WoWDeck's, as the engine sends it. Nothing is sent anywhere."""
import json
import sys
from pathlib import Path

checkout, saved, helper = sys.argv[1], Path(sys.argv[2]), sys.argv[3]
sys.path.insert(0, checkout)
from fwchelper import pipe, scan  # noqa: E402

pipe.__version__ = helper
whose = scan.attributed_realm(scan.saved_db(saved))
out = []
for realm, faction, _, _ in scan.datasets(saved):
    if not realm and not whose:
        continue
    sd = scan.load_scan(saved, realm, faction or "unknown", as_realm=None if realm else whose)
    doc = pipe.scan_document(sd)
    out.append({
        "sent": sd.dataset + (" [saved with no realm]" if realm == "" else ""),
        "text": json.dumps(doc, separators=(",", ":"), sort_keys=True, ensure_ascii=False),
        "mark": pipe.mark(doc),
    })
print(json.dumps(out, indent=1, ensure_ascii=False))
