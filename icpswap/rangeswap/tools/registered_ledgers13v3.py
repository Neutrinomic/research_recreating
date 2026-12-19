"""Recheck both fresh admission paths and their repeats on C13 and the prior strict V3."""
import argparse
from hashlib import sha256
import json
from pathlib import Path


APP = Path(__file__).resolve().parents[1]
BASE = APP / "target/registered13"
EVIDENCE = APP / "evidence/registered13v3.json"
CAPTURE = "686f494470ef35b35e98b3b4ce13b41ed6f1794fb432135072e030e4ef68a1e4"
PRIOR = "d2bc87127d9c3d5b126d0264f14551b714f0b4eda8e91188d1d2e25e96125092"
POOL = "b0138e9289f0ba4ea06ed9fb5535a6a2ab43e989a9c665e6336006fa34150711"
POOL_PIN = "703069f83c1fe54da78e487a900b8d3fb3de026f1f59b18a3c9a51c4d9cb54e1"
REGISTRY = "617404e844daf55cb0680e7aecd259a916514f9556aa3805268fdef8e23065fb"
REG_PIN = "d289598c75a2256960970f8fcfee65602f24e4dcca771abd41ab85ec1b4d3669"
POCKET = "9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4"
REPEATS = {
    "queue_pool": "repeat-su8qrfog",
    "provision": "repeat-dudfhqkl",
    "history": "repeat-history-yq7YuOKm",
}


def require(ok, label):
    if not ok:
        raise ValueError(f"unverified {label}")


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def ref(path):
    return dict(path=str(path), bytes=path.stat().st_size, sha256=digest(path))


def image(stem, expected_manifest, expected_wasm):
    path = APP / "target" / (stem + ".manifest.json")
    require(digest(path) == expected_manifest, path)
    m = json.loads(path.read_bytes())
    require(m["wasmSha256"] == expected_wasm and m["features"] == [] and m["sourceUnchangedDuringBuild"] is True, stem)
    for ext in ("wasm", "wire.json", "wire.ts", "wire.codec.mjs", "wire.runtime.mjs"):
        item = ref(APP / "target" / (stem + "." + ext))
        rows = [o for o in m["outputs"] if o["path"] == item["path"]]
        require(len(rows) == 1 and all(rows[0][k] == v for k, v in item.items()), item)
        if ext == "wasm":
            require(item["sha256"] == expected_wasm, stem)
    return path


def event(log, label):
    matches = [line[len(label) + 1:] for line in log.splitlines() if line.startswith(label + " ")]
    require(len(matches) == 1, label)
    return json.loads(matches[0])


def check(name, row, log, data, folder):
    managed = data["admission"] == "provision"
    root = "registry" if managed or name == "route" else "pool"
    require(row["status"] == "PASS" and row["assertionsPassed"] is True, name)
    require(row["scenario"] == ref(folder / (name + ".mjs")), "scenario")
    require(row["artifact"] == data["manifests"][root], "artifact")
    require(row["installedWasmSha256"] == data[root], "installed Wasm")
    require(row["pocketIc"]["sha256"] == POCKET, "PocketIC")
    pool = data["pool"]
    if managed:
        size = data["poolBytes"]
        require(event(log, "PROVISIONED") == dict(pool=pool, registry=data["registry"], phase=5,
            version="1", chunks=(size + 524287) // 524288, bytes=size), "registry installation")
    else:
        require("PROVISIONED " not in log, "unexpected provision event")
    joined = dict(pool=pool, registry=data["registry"], creation="9")
    releases = [dict(tag=r["tag"], ledger=r["ledger"],
                     sums=data["inputs"]["target/official/" + r["tag"] + "-SHA256SUMS"])
                for r in data["ledgerHashes"]]
    if name == "route":
        require(event(log, "STANDARD") == dict(**joined, ledger=releases[0]["ledger"], stagingCredit=98,
                pullCredit=100, newAllowance=102, wallet=9794, vault=198, reservedOther=70,
                admissionCalls=3, retries=0), "funding route")
        return
    require(event(log, "REGISTERED_ICRC") == dict(**joined, priceLedger=data["fixture"]), "strict registration")
    opened = event(log, "Activated empty pool")
    require(opened["pool"] == pool and opened["initialInventory"] == opened["initialVaults"] == [0, 0]
            and opened["lpAmount"] == 2996 and opened["liquidity"] == 1000215, "activation")
    require(event(log, "Official ICRC ledgers") == dict(pool=pool, releases=releases, ledgerBlocks=[14, 4],
            heldAfterForeignReceipt=198), "official ledger history")
    if name in ("receipts", "history"):
        require(event(log, "Certified recovery") == dict(pool=pool, index=5, credit=100, replay=False,
                controls=22, archivedA=10), "certified recovery")
        require(log.splitlines().count("Verified February archive " + data["ledgerHashes"][1]["archiveHash"]) == 1,
                "February archive")
    if name == "history":
        result = event(log, "ICRC_EXPORT")
        require(result == dict(pool=pool, sequence=8, transaction=9, certifiedLegs=9,
                               acknowledged=8, held=198), "private transaction history")
        return result


def inspect(folder, output, name, data):
    report = output / (name + ".json")
    log = output / (name + ".log")
    row = json.loads(report.read_bytes())
    summary = check(name, row, log.read_text(), data, folder)
    result = dict(report=digest(report), log=digest(log), scenario=row["scenario"]["sha256"],
                  submittedTicks=row["ticks"]["submitted"])
    if summary:
        result["result"] = summary
    return result


def controls(folder, data):
    report = json.loads((folder / "target/receipts.json").read_bytes())
    log = (folder / "target/receipts.log").read_text()
    changed = [
        ("scenario", dict(report, scenario={}), log),
        ("artifact", dict(report, artifact={}), log),
        ("installed Wasm", dict(report, installedWasmSha256="0" * 64), log),
        ("strict registration", report, log.replace('"creation":"9"', '"creation":"10"')),
        ("certified recovery", report, log.replace('"replay":false', '"replay":true')),
        ("February archive", report, log.replace("Verified February archive", "Missing archive")),
    ]
    if data["admission"] == "provision":
        changed.append(("registry installation", report, log.replace('"phase":5', '"phase":4')))
    for cause, row, altered in changed:
        try:
            check("receipts", row, altered, data, folder)
        except ValueError as exc:
            require(cause in str(exc), f"wrong control failure for {cause}")
        else:
            raise ValueError(f"false acceptance for {cause}")
    failures = [case[0] for case in changed]
    if data["admission"] == "provision":
        history = json.loads((folder / "target/history.json").read_bytes())
        text = (folder / "target/history.log").read_text()
        for key in ("transaction", "certifiedLegs", "acknowledged", "held"):
            altered = text.replace(f'"{key}":', f'"{key}":-')
            try:
                check("history", history, altered, data, folder)
            except ValueError as exc:
                require("private transaction history" in str(exc), key)
            else:
                raise ValueError(f"false acceptance for {key}")
            failures.append(key)
    return failures


def pinned(path, expected):
    raw = path.read_bytes()
    require(sha256(raw).hexdigest() == expected, path)
    return json.loads(raw)


def inputs():
    # The original capture fixes both admission manifests and independently
    # pins every report, scenario, and log. No script in target is executed.
    capture = BASE / "final-evidence.json"
    frozen = pinned(capture, CAPTURE)
    prior = pinned(APP / "evidence/registered12v3.json", PRIOR)
    pool = image("candidate13/rangeswap", POOL_PIN, POOL)
    registry = image("reg12-strict/final/build/registry", REG_PIN, REGISTRY)
    manifests = dict(pool=ref(pool), registry=ref(registry))
    require((frozen["pool"], frozen["registry"], frozen["manifests"]) == (POOL, REGISTRY, manifests),
            "candidate13/V3 pair")
    require(frozen["ledgerHashes"] == prior["ledgerHashes"], "release set")
    pins = dict(prior["inputs"])
    pins["evidence/registered12v3.json"] = PRIOR
    for name, result in prior["tests"].items():
        pins[f"services/receipts/registered12v3/{name}.mjs"] = result["scenario"]
    pins[str(capture.relative_to(APP))] = CAPTURE
    pins["target/registered13/evidence.py"] = frozen["checker"]
    for key, path in frozen["paths"].items():
        folder = BASE / path["directory"]
        bindings = folder / "target/bindings.json"
        source = pinned(bindings, path["bindings"])
        require(source["admission"] == key and source["manifests"] == manifests, bindings)
        require(source["tests"] == {k: v for k, v in path["tests"].items() if k != "history"}, bindings)
        pins[str(bindings.relative_to(APP))] = path["bindings"]
        for name, expected in source["inputs"].items():
            require(pins.setdefault(name, expected) == expected, name)
        for name, result in path["tests"].items():
            scenario = str((folder / f"{name}.mjs").relative_to(APP))
            require(pins.setdefault(scenario, result["scenario"]) == result["scenario"], scenario)
    for name, expected in pins.items():
        require(digest(APP / name) == expected, name)
    pins[str(Path(__file__).resolve().relative_to(APP))] = digest(Path(__file__))
    return frozen, dict(pool=POOL, registry=REGISTRY, manifests=manifests, inputs=pins,
                        fixture=prior["fixture"], ledgerHashes=prior["ledgerHashes"],
                        poolBytes=(pool.parent / "rangeswap.wasm").stat().st_size)


def verify():
    frozen, data = inputs()
    paths = {}
    for key, path in frozen["paths"].items():
        folder = BASE / path["directory"]
        specs = dict(data, admission=key)
        repeated = {}
        for name, expected in path["tests"].items():
            output = folder / "target"
            require(inspect(folder, output, name, specs) == expected, name)
            other = output / REPEATS["history" if name == "history" else key]
            checked = inspect(folder, other, name, specs)
            # Logs contain variable PocketIC times. The RSX report must
            # reproduce byte for byte and all log events must still match.
            require(checked == dict(expected, log=checked["log"]), other)
            repeated[name] = dict(directory=other.name, report=checked["report"], log=checked["log"])
        paths[key] = dict(directory=str(folder.relative_to(APP)), tests=path["tests"],
                          repeat=repeated, rejectedControls=controls(folder, specs))
    require(sum(len(path["repeat"]) for path in paths.values()) == 7, "seven repeats")
    require(sum(len(path["rejectedControls"]) for path in paths.values()) == 17, "evidence controls")
    return dict(**data, paths=paths, scope="fresh installs on local PocketIC with a fixture creation fee")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--json", action="store_true", help="print the verified summary")
    args = parser.parse_args()
    checked = verify()
    encoded = json.dumps(checked, indent=2) + "\n"
    if args.json:
        print(encoded, end="")
    else:
        require(encoded.encode() == EVIDENCE.read_bytes(), EVIDENCE)
        print("PASS C13 and V3, seven fresh installs, seven identical repeat reports, 17 evidence controls")
