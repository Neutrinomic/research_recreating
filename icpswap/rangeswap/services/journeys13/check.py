"""Verify the offline journey index for reviewed C13 inputs.

Read receipts as data only. This index joins local results. Run the linked
suite-specific checks for the underlying transcripts and their sources.
"""
import argparse
from hashlib import sha256
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
APP = HERE.parents[1]
POOL = "b0138e9289f0ba4ea06ed9fb5535a6a2ab43e989a9c665e6336006fa34150711"
REG = "c4037ffaa03d4f8f2c2b98463b8111dac4ea6b116e7665dbed2163a6cc3e07d4"
INSTALLER = "c0ae66293b410e7fef5e42d80973e7408d7177dc152d1c11b076e71da4d0954d"
HOST = "9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4"
CHANNELS = {
    "trader": "services/journeys13/trader.json",
    "pricing": "services/creator/pricing/target/release/activation.json",
    "routes": "services/fees-v3/evidence.json",
    "paired": "services/journeys13/fees/successor.json",
    "pages": "services/journeys13/catalog/target/size-v4/run-1797663863.json",
    **{name: f"services/journeys13/{name}/evidence.json" for name in ("catalog", "wallet", "returns", "fees")},
    "pool": "evidence/transactions13.json",
    "registry": "evidence/registry13.json",
    "icrc": "evidence/registered13v4.json",
    "receiver": "services/transaction-receiver/evidence.json",
    "history": "services/transaction-history/evidence.json",
    "audit": "services/transaction-audit/target/run-_cvuafz8/replay.json",
    "authority": "services/authority-checks/target/checked/report.json",
    "installer": "services/release-images-v2/evidence.json",
    "batch": "services/installer-roster/evidence.json",
    "setup": "services/installation-cost/evidence.json",
}
# Each item identifies exercised results. A journey with evidence can still
# have intentional differences and unsupported branches in PARITY.md.
CASES = (
    "catalog trader pages", "catalog wallet authority", "trader icrc", "trader pool",
    "returns", "trader pool", "trader pool", "icrc wallet",
    "wallet pool", "wallet pool", "wallet pool", "wallet catalog pages",
    "wallet pool", "wallet pool", "wallet registry pricing", "wallet registry pricing",
    "trader icrc", "icrc audit", "fees routes paired", "receiver history audit catalog",
    "registry authority installer batch setup pages", "returns registry",
)
IMAGES = {
    "pool": ("target/candidate13/rangeswap", POOL),
    "fees": ("services/fees-v3/target/exact/build/fees",
             "41c243152ac67b4da1dbc063aac441070b16f8a8b2a59f2c652969d9bc6e2cf7"),
    "registry": ("target/reg13-strict/final/build/registry", REG),
    "installer": ("target/installer13-roster/exact/checked/build/releases", INSTALLER),
}
PLANS = {
    "services/transaction-history/target/checked": 15, "services/transaction-receiver/target/checked": 14,
    "services/transaction-audit/target/checked": 10, "services/authority-checks/target/checked": 13,
    "services/installation-cost/target/checked": 34, "services/installer-roster/target/checked": 15,
    "target/installer13-roster/exact/checked": 42,
    "services/creator/pricing/target/release": 17,
    "services/fees-v3/target/checked": 31,
    "services/journeys13/fees/target/run.QfY6FRxI/checked": 25,
}


def require(ok, label):
    if not ok:
        raise ValueError(f"Mismatch in local evidence for {label}")


def local(file):
    path = (APP / file).resolve(strict=True)
    require(path.is_relative_to(APP) and path.is_file(), file)
    return path


def digest(file):
    return sha256(local(file).read_bytes()).hexdigest()


def read(file):
    return json.loads(local(file).read_bytes())


def fresh(report, scenario, wasm=REG):
    data = read(report)
    root = IMAGES["registry" if wasm == REG else "pool"][0]
    require(data["status"] == "PASS" and data["assertionsPassed"] is True and
            data["scenario"]["sha256"] == digest(data["scenario"]["path"]) == scenario and
            data["installedWasmSha256"] == wasm and data["pocketIc"]["sha256"] == HOST and
            data["artifact"]["sha256"] == digest(root + ".manifest.json"), report)


def verify_pages(catalog):
    root = local(CHANNELS["pages"]).parent
    sums = {}
    for line in (root / "SHA256SUMS").read_text().splitlines():
        pin, name = line.split("  ", 1)
        require(digest(root / name) == pin, name)
        sums[name] = pin
    for report, source in [("run-1797663863.json", "size.mjs"), ("admin-1797663895.json", "admin.mjs")]:
        d = read(root / report)
        require(d["status"] == "PASS" and d["assertionsPassed"] is True and
                d["pocketIc"]["sha256"] == HOST and d["scenario"]["sha256"] == sums[source] and
                d["artifact"]["sha256"] == catalog["artifacts"]["catalog"]["manifest"] and
                d["installedWasmSha256"] == catalog["artifacts"]["catalog"]["wasm"], report)
    lines = local(root / "run-1797663863.log").read_text().splitlines()
    result, = [json.loads(line.split(" ", 1)[1]) for line in lines if line.startswith("CATALOG_SIZE ")]
    require(result["pool"] == POOL and result["catalog"] == result["hints"] == 64 and
            result["scans"] == [[1,65,63],[2,65,31],[3,65,20],[4,65,15]] and
            result["positionCount"] == 33 and result["extraPool"] == "missing", "65-pool walk")


def verify_clients(wallet, returns):
    home = "services/journeys13/"
    for name, pin in read(home + "wallet/inputs.json").items():
        require(digest(name) == pin, name)
    for folder in ("checked2", "repeated"):
        base = home + "wallet/target/" + folder + "/"
        require(read(base + "evidence.json") == wallet, "wallet capture")
        for key, scenario in wallet["installed"].items():
            fresh(base + key + ".json", scenario)
    for folder in ("run.I6WB5k0E", "run.nCZvhBet"):
        for key, scenario in returns["scenarioSha256"].items():
            fresh(home + "returns/target/" + folder + "/" + key + ".json", scenario,
                  REG if key == "replacement" else POOL)
    prefix = "services/creator/pricing/"
    pricing = read(prefix + "target/release/report.json")
    for name, pin in pricing["inputs"].items():
        require(digest(prefix + name) == pin, name)
    for filename, directory in ((home + "returns/inputs.sha256", ""),
                                (prefix + "proof/dependencies.sha256", prefix)):
        for line in local(filename).read_text().splitlines():
            pin, path = line.split("  ", 1)
            require(digest(directory + path) == pin, path)
    checks = pricing["checks"]
    require([c["status"] for c in checks] == 2 * (["bounded"] + 5 * ["fault-detected"]) +
            5 * ["app-command-passed"] and checks[0]["distinctStates"] == 120 and
            len(checks[0]["witnesses"]) == 6 and checks[6]["distinctStates"] == 37 and
            len(checks[6]["witnesses"]) == 5, "creator scale and prompt models")
    prompt = prefix + "target/release/overlap.json"
    fresh(prompt, pricing["inputs"]["overlap.mjs"])
    require(digest(prompt) == digest(prefix + "target/overlap.json") ==
            "a2b084eb72f157560671181c5b028e9713164a3ef75fdb7054be35ded154a08e", "late replies")
    fresh(CHANNELS["pricing"], pricing["inputs"]["scenario.mjs"])
    require(digest(CHANNELS["pricing"]) == digest(prefix + "target/release/replay.json") ==
            "e73631c33ee2835851a1d6627095bd02bcef0431813b59e7bf98b0bbf3f2a7e7", "creator replay")


def binding(items):
    pool, reg, icrc = (items[k] for k in ("pool", "registry", "icrc"))
    require(pool["pocketIc"] == reg["pocket_ic"] == HOST, "host")
    require(pool["images"]["candidate13"]["wasm"] == reg["pool_images"]["candidate13"] == POOL, "pool")
    require(reg["registry"] == icrc["registry"] == REG and icrc["pool"] == POOL, "registered ledgers")
    require(len(pool["trials"]) == 134 and reg["successful_keeps"] == 5 and reg["successful_fresh"] == 7,
            "pool or registry scenarios")
    for stem, pin in pool["trials"].items():
        file = "target/" + stem + ".json"
        require(pin == digest(file) and read(file)["status"] == "PASS", stem)
    require(set(icrc["paths"]) == {"queue_pool", "provision"}, "ledger routes")
    for key, route in icrc["paths"].items():
        require(len(route["tests"]) == (4 if key == "provision" else 3), key)
        for test, detail in route["tests"].items():
            require(route["repeat"][test]["report"] == detail["report"], test)
    for service in ("receiver", "history"):
        data = items[service]
        for run, image in (("fresh", "candidate13"), ("upgrade", "upgrade1213")):
            require(data[run]["wasmSha256"] == pool["images"][image]["wasm"]
                    and data[run]["pocketIcSha256"] == HOST, service)
    require(items["history"]["receiverEvidenceSha256"] == digest(CHANNELS["receiver"]), "view")
    require(items["installer"]["candidate"] == items["batch"]["artifacts"]["releases.wasm"] == INSTALLER,
            "installer image")
    require(items["installer"]["manifest"] == items["batch"]["artifacts"]["releases.manifest.json"],
            "installer manifest")
    require(items["setup"]["pool"] == POOL and items["setup"]["registry"] == REG and
            items["setup"]["savedBytes"] == 8388608, "temporary storage")
    require(items["audit"]["status"] == "PASS" and
            digest(CHANNELS["audit"]) == "3fc056ee4e48a65f55917f9ecc754192b785a54980fd82a161720d5f9264091f",
            "replayed cut")
    catalog = items["catalog"]
    require(catalog["status"] == "PASS" and catalog["tools"]["pocketIc"] == HOST and
            catalog["artifacts"]["pool"]["wasm"] == POOL and
            catalog["artifacts"]["registry"]["wasm"] == REG, "catalog")
    for item in catalog["artifacts"].values():
        require(item["manifest"] == digest(item["path"] + ".manifest.json") and
                item["wasm"] == digest(item["path"] + ".wasm"), "catalog integration images")
    require(catalog["result"] == dict(transactions=9, positions=2, fills=4, partialResidual=9031,
                                      catalogSaved=4, reactorConfirmed=4), "fill delivery")
    returns, fees, wallet = (items[k] for k in ("returns", "fees", "wallet"))
    for name, result in (("returns", returns), ("wallet", wallet)):
        require(result["status"] == "PASS" and result["pool"] == POOL and
                result["registry"] == REG, name)
    require(returns["pocketIc"] == fees["host"]["pocketIc"] == wallet["pocketIC"] == HOST,
            "supplemental host")
    require(returns["inputs"] == digest("services/journeys13/returns/inputs.sha256") and
            len(returns["scenarioSha256"]) == 5 and len(returns["transfers"]) == 3 and
            all(old != new for _, _, old, new, _ in returns["transfers"]), "returns")
    require(wallet["inputs"] == digest("services/journeys13/wallet/inputs.json") and
            wallet["driver"] == digest("services/journeys13/wallet/run.mjs") and
            wallet["installed"]["handoff"] == digest("services/journeys13/wallet/handoff.mjs") and
            sum(wallet["unit"].values()) == 37 and
            set(wallet["installed"]) == {"handoff", "funding", "positions", "replacement", "creator",
                                         "authorization", "indexed", "recovery", "consent"}, "wallet")
    verify_pages(catalog)
    verify_clients(wallet, returns)
    require(fees["images"]["pool"] == POOL and fees["images"]["registry"] == REG and
            fees["images"]["catalog"] == catalog["artifacts"]["catalog"]["wasm"] and
            len(fees["receiptAndLogSha256"]) == 11 and fees["receiverMethods"] == 27 and
            fees["settlementAtoms"]["governanceNet"] == "1177" and
            fees["settlementAtoms"]["backedWallets"] == "21", "revenue")
    routes, paired = items["routes"], items["paired"]
    require(routes["images"]["candidate"]["wasm"] == paired["receiver"] == IMAGES["fees"][1] and
            routes["images"]["baseline"]["wasm"] == fees["images"]["fees"] and
            routes["images"]["wireSha256"] == paired["wire"] and routes["images"]["methods"] == 27 and
            paired["prior"] == digest(CHANNELS["fees"]) and paired["host"] == HOST and
            routes["peers"] == dict(pool=POOL, registry=REG, ledger=fees["images"]["ledger"],
                                    localFixtures=False), "fee receiver images")
    require(routes["afterKeep"] == dict(recovered=19, full=32, bytes=3234, overflow=7, restored=32)
            and routes["beforeKeep"] == dict(retained=18, offered=19, bytes=1921, code=4, paused=True)
            and routes["nativePages"] == 3960 and routes["installed"] == 13, "fee page upgrade")
    fees_home = "services/journeys13/fees/"
    require(paired["driver"] == digest(fees_home + "compare.sh") and
            paired["checker"] == digest(fees_home + "compare.py") and
            paired["outcome"] == fees["settlementAtoms"] and
            paired["pool"] == POOL and paired["registry"] == REG and
            set(paired["trials"]) == set(fees["receiptAndLogSha256"]), "fee receiver comparison")
    for key, trial in paired["trials"].items():
        name = fees_home + paired["run"] + "/" + key
        require(digest(name + ".json") == trial["report"] and digest(name + ".log") == trial["log"]
                and read(name + ".json")["status"] == "PASS", name)
    t = items["trader"]
    require(returns["fixture"] == catalog["ledger"] == fees["images"]["ledger"] ==
            wallet["ledger"] == t["ledger"] == digest(
                "target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm"), "fixture")
    require(t["outcome"]["pool"] == POOL and t["outcome"]["registry"] == REG and t["pocketIc"] == HOST,
            "trader")
    for file, pin in t["inputs"].items():
        require(digest(file) == pin, file)
    require(t["runs"]["current"]["report"] == t["runs"]["repeat"]["report"] ==
            "a4b9011599a60cfbe576f4309ece181c33f3ab7701cdb34bf63c77a5eecf2369", "repeated wallet trial")
    for run in ("current", "repeat"):
        name = "target/trader13-" + run
        require(digest(name + ".log") == t["runs"][run]["log"] and
                digest(name + ".json") == t["runs"][run]["report"], name)


def summarize():
    require(len(CASES) == 22 and set(" ".join(CASES).split()) == set(CHANNELS), "coverage index")
    items = {name: read(path) for name, path in CHANNELS.items()}
    binding(items)
    images = {}
    for key, (base, wasm) in IMAGES.items():
        path = base + ".manifest.json"
        require(read(path)["wasmSha256"] == digest(base + ".wasm") == wasm, key)
        images[key] = dict(wasm=wasm, manifest=digest(path))
    require(images["pool"]["manifest"] == items["pool"]["images"]["candidate13"]["manifest"], "pool pin")
    for key in ("registry", "installer"):
        require(images[key]["manifest"] == items[key]["manifest"], key)
    plans = {}
    for service, checks in PLANS.items():
        path = service + "/report.json"
        d = read(path)
        require(d["status"] == "checks-passed" and not d["skipped"] and
                len(d["checks"]) == checks and d["implementation"] == "unresolved", path)
        plans[path] = dict(checks=checks, sha256=digest(path))
    require(images["fees"]["manifest"] == items["routes"]["images"]["candidate"]["manifest"] ==
            items["paired"]["manifest"] and items["routes"]["reports"]["checked"] ==
            plans["services/fees-v3/target/checked/report.json"]["sha256"], "fee proof")
    for name in ("history", "receiver"):
        path = f"services/transaction-{name}/target/checked/report.json"
        require(items[name]["proof"]["reportSha256"] == plans[path]["sha256"], name)
    records = {name: dict(path=path, sha256=digest(path)) for name, path in CHANNELS.items()}
    records["pricing"]["overlap"] = digest("services/creator/pricing/target/release/overlap.json")
    records["pages"]["bundle"] = digest(local(CHANNELS["pages"]).parent / "SHA256SUMS")
    return dict(scope="Local PocketIC exercises of selected paths. No equivalence or production claim.",
                images=images, journeys={f"J{i}": value.split() for i, value in enumerate(CASES, 1)},
                records=records, plans=plans)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--json", action="store_true", help="print the summary for independent comparison")
    args = parser.parse_args()
    result = summarize()
    if args.json:
        print(json.dumps(result, indent=2))
    else:
        require(result == read(HERE / "evidence.json"), "saved index")
        print(f"PASS {len(CASES)} journey references, {len(CHANNELS)} evidence sources, "
              f"{len(IMAGES)} prepared images and {len(PLANS)} local plans")
