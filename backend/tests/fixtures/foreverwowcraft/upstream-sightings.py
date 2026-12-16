"""What the official helper sends for a saved file's sightings: upstream-sightings.json, the expected
fwc-vendors/1 documents and "already sent" marks of the ForeverWowCraft sightings test
(backend/tests/foreverwowcraft-sightings-rpc.test.ts).

    python3 -I upstream-sightings.py <ForeverWowCraft-Helper checkout at v1.8.12> ForeverWowCraftScanner-sightings.lua "WoWDeck 9.9.9 (Steam Deck)" > upstream-sightings.json

Runs upstream's own code (fwchelper/scan.py, pipe.py) as cli.send_vendors_once does, for the file
as it is ("sightings") and with one recipe colour's time made negative ("badColours"): upstream
drops the colours and sends the rest. The document's `helper` is WoWDeck's, as the engine sends
it. Nothing is sent anywhere."""
import json
import sys
import tempfile
from pathlib import Path

checkout, saved, helper = sys.argv[1], Path(sys.argv[2]), sys.argv[3]
sys.path.insert(0, checkout)
from fwchelper import pipe, scan  # noqa: E402

pipe.__version__ = helper
# The test makes the same change.
BAD_COLOUR = ('["t"] = 1796000500', '["t"] = -1')


def sightings(path: Path) -> dict:
    db = scan.saved_db(path)
    doc = pipe.vendors_document(scan.vendors(db=db), scan.trainers(db=db), scan.recipes(db=db), scan.colours(db=db))
    dropped = pipe.drop_bad_colours(doc)
    assert pipe.check_vendors(doc) is None
    return {
        "text": json.dumps(doc, separators=(",", ":"), sort_keys=True, ensure_ascii=False),
        "mark": pipe.mark_vendors(doc),
        "dropped": dropped,
    }


text = saved.read_text(encoding="utf-8")
assert BAD_COLOUR[0] in text
with tempfile.TemporaryDirectory() as tmp:
    bad = Path(tmp) / "ForeverWowCraftScanner.lua"
    bad.write_text(text.replace(*BAD_COLOUR), encoding="utf-8")
    out = {"sightings": sightings(saved), "badColours": sightings(bad)}
print(json.dumps(out, indent=1, ensure_ascii=False))
