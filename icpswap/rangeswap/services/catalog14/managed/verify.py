"""Check the populated local transition, imported test sources and peers."""
from copy import deepcopy
from hashlib import sha256
import json
from pathlib import Path
import sys


HERE = Path(__file__).resolve().parent
TARGET = HERE.parents[2] / "target"
HOST = "9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4"


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def read(path):
    return json.loads(path.read_bytes())


def check(report, lines):
    for line in (HERE / "inputs.sha256").read_text().splitlines():
        expected, file = line.split("  ", 1)
        assert digest(HERE / file) == expected, file
    assert report["status"] == "PASS" and "error" not in report
    assert report["pocketIc"]["sha256"] == HOST
    assert report["scenario"]["sha256"] == digest(HERE / "keep.mjs")
    stage, = report["stages"]
    assert stage["step"] == 1 and stage["verified"] is True
    pre = stage["preflight"]
    assert pre["status"] == "compiler-policy-match"
    assert pre["baseline"]["compiler"]["identity"] == pre["candidate"]["compiler"]["identity"]
    wasm = {}
    for kind, version, record in [("baseline", 1, report["baseline"]), ("candidate", 2, stage["candidate"])]:
        path = TARGET / "index" / f"catalog-growth-v{version}" / "build"
        manifest = path / "catalog.manifest.json"
        assert record["sha256"] == digest(manifest)
        wasm[kind] = digest(path / "catalog.wasm")
        assert pre[kind]["wasm_sha256"] == read(manifest)["wasmSha256"] == wasm[kind]
        methods = {m["name"]: m["mode"] for m in read(path / "catalog.wire.json")["methods"]}
        assert methods.get("owner_pools_page") == ("query" if version == 2 else None)
        assert "populate_for_measurement" not in methods
    assert wasm["baseline"] != wasm["candidate"]
    def observation(label):
        prefix = label + " "
        value, = [json.loads(line[len(prefix):]) for line in lines if line.startswith(prefix)]
        return value

    market = observation("CATALOG_MARKET")
    assert market == {
        "pool": digest(TARGET / "candidate14/rangeswap.wasm"),
        "registry": digest(TARGET / "reg14-strict/final/build/registry.wasm"),
        "ledger": digest(TARGET / "ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm"),
        "baseline": wasm["baseline"], "paid": 128, "ledgers": 128,
    }
    old, new = observation("CATALOG_V1"), observation("CATALOG_V2")
    # Keep absolute local cycle observations in the log, outside the
    # repeatable functional receipt. This is not a throughput estimate.
    assert int(new.pop("catalogCyclesAtStart")) == int(old.pop("cycles")) > 0
    assert int(new.pop("catalogCyclesAtEnd")) > 0
    assert old == {"cached": 64, "refused": [65, 128], "fills": 2, "saved": 1, "staged": 1, "followers": 64}
    assert new == {
        "wasm": wasm["candidate"], "retained": 64, "registered": 128, "oldClient": 128,
        "pageMax": 64, "emptyBeforeLast": 127, "fills": 3, "saved": 3, "registryExamined": 128,
        "direct": 4, "retired": "267", "net": [2997, 2996], "replayPaid": False,
        "visibleAlice": [1, 64], "visibleBob": [2, 3],
    }
    return {"market": market, "before": old, "after": new}


def verify(folder):
    report, lines = read(folder / "report.json"), (folder / "run.log").read_text().splitlines()
    result = check(report, lines)
    # A passing status alone is insufficient. Verify checks on individual
    # transitions and deliberately incorrect evidence, entirely in memory.
    cases = []
    for field in ("verified", "candidate"):
        changed = deepcopy(report)
        if field == "verified":
            changed["stages"][0][field] = False
        else:
            changed["stages"][0][field]["sha256"] = report["baseline"]["sha256"]
        cases.append((changed, lines))
    for label, field, value in [
        ("CATALOG_V1", "saved", 2),
        ("CATALOG_V2", "oldClient", 64),
        ("CATALOG_V2", "emptyBeforeLast", 0),
        ("CATALOG_V2", "replayPaid", True),
    ]:
        altered = lines.copy()
        index, = [i for i, line in enumerate(lines) if line.startswith(label + " ")]
        row = json.loads(lines[index].split(" ", 1)[1])
        row[field] = value
        altered[index] = label + " " + json.dumps(row)
        cases.append((report, altered))
    for altered, log in cases:
        try:
            check(altered, log)
        except AssertionError:
            continue
        raise ValueError("Accepted altered evidence")
    return {**result, "alteredCasesRejected": len(cases)}


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Enable Python assertions")
    folder = Path(sys.argv[1]) if len(sys.argv) > 1 else HERE / "accepted"
    print(json.dumps(verify(folder), indent=2))
