"""Bind recorded local journey outcomes to their builds and the Motoko inventory."""
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
import re

HERE = Path(__file__).resolve().parent
APP = HERE.parents[1]
ROOT = APP.parent
IMAGES = {
    "pool": ("target/candidate14/rangeswap", "98658e48c42eea56ec5c16d0f29e88320a20ec5e4d7cca8b115f80f918ed311a"),
    "registry": ("target/reg14-strict/final/build/registry", "4ee6ae6f3489ed7d532a1c770793e7f019ad2774dfc541b6c992f72a0f6e3df1"),
    "catalog": ("target/index/catalog-growth-v2/build/catalog", "86a3a5f4b16750d444f487b5a2d6487b511a6d6d9348423a82bf0d6b478d535a"),
    "fees": ("services/fees-v4/target/exact/build/fees", "be80e08f8949964a9cbe7920d3f9539193630a84dedbd4e22e1644e3e5cb770d"),
}
EVIDENCE = {
    **{k: f"journeys14/{k}/evidence.json" for k in ("trader", "returns", "creator", "fees", "wallet", "market")},
    "threshold": "journeys14/trader/threshold.json",
    "archive": "owner-activity/archive.json",
    "regression": "owner-activity/regression/evidence.json",
    "registry": "registry14/regression.json",
    **{k: f"registry14/{k}/evidence.json" for k in ("ledgers", "owner", "authority", "reconnect", "installed")},
    "upgrades": "registry14/pool/rehearsal/evidence.json",
    "catalog": "catalog14/evidence.json",
    "managed": "catalog14/managed/result.json",
    "rebuild": "journeys14/exact/evidence.json",
    "relocated": "journeys14/rebuild/evidence.json",
}
# Each item points at specific local exercises. Cumulative method labels remain independent.
JOURNEYS = {
    "J1": ["trader", "catalog", "managed"],
    "J2": ["authority", "wallet", "trader"],
    "J3": ["trader", "ledgers", "regression"],
    "J4": ["trader", "regression", "ledgers"],
    "J5": ["returns"],
    "J6": ["trader", "wallet"],
    "J7": ["trader"],
    "J8": ["ledgers", "wallet", "threshold"],
    "J9": ["wallet", "trader"],
    "J10": ["wallet", "regression"],
    "J11": ["wallet", "managed"],
    "J12": ["managed", "catalog", "wallet"],
    "J13": ["wallet", "regression", "upgrades"],
    "J14": ["wallet", "regression"],
    "J15": ["creator", "wallet", "installed"],
    "J16": ["creator", "registry"],
    "J17": ["trader", "threshold", "owner", "archive", "regression"],
    "J18": ["owner", "ledgers", "returns"],
    "J19": ["fees", "market"],
    "J20": ["market", "catalog", "managed", "owner", "upgrades"],
    "J21": ["authority", "installed", "registry", "upgrades", "reconnect", "rebuild", "relocated"],
    "J22": ["returns", "managed", "wallet"],
}
EXPECTED = dict(Local=112, Partial=128, Source=0, Changed=19, Open=4)
OPEN = ["batchSetPoolIcrc28TrustedOrigins", "batchAddPoolControllers",
        "batchRemovePoolControllers", "batchAddInstallerControllers"]


def require(ok, label):
    if not ok:
        raise ValueError(f"unverified {label}")


def digest(path):
    require(path.is_file() and path.resolve() == path, path)
    return sha256(path.read_bytes()).hexdigest()


def image(stem, expected):
    manifest = APP / (stem + ".manifest.json")
    require(digest(manifest) == expected, manifest)
    info = json.loads(manifest.read_bytes())
    build = info["canonicalBuild"]
    require(build["features"] == build["feature_options"] == [], stem)
    outputs = {row["path"]: row for row in info["outputs"]}
    require(len(outputs) == len(info["outputs"]) == 19, stem)
    for name, row in outputs.items():
        path = Path(name)
        require(path.parent == manifest.parent and path.stat().st_size == row["bytes"]
                and digest(path) == row["sha256"], name)
    require(outputs[str(APP / (stem + ".wasm"))]["sha256"] == info["wasmSha256"], stem)
    return dict(manifest=expected, wasm=info["wasmSha256"])


def inventory(spec, parity, mapping):
    names = re.findall(r"^\*\*(J\d+)\. (.*?)\.\*\*", spec, re.M)
    require([key for key, name in names] == list(mapping) == [f"J{i}" for i in range(1, 23)],
            "22 ordered journey identifiers")
    counts = {key: Counter() for key in mapping}
    pending = []
    for line in parity.splitlines():
        if not line.startswith("| [`"):
            continue
        row = [s.strip() for s in line.split("|")]
        if len(row) < 6 or row[2] not in ("update", "query") or row[3] not in counts:
            continue
        key, status = row[3], row[5]
        require(status in EXPECTED, row[1])
        counts[key][status] += 1
        if status == "Open":
            require(key == "J21", row[1])
            pending.append(row[1].split("`")[1])
    require(sum(counts.values(), Counter()) == Counter(EXPECTED) and pending == OPEN, "method counts")
    require(set(EVIDENCE) == {s for group in mapping.values() for s in group}, "evidence groups")
    result = {}
    for key, name in names:
        refs = mapping[key]
        require(refs and len(refs) == len(set(refs)), key)
        labels = {state: counts[key][state] for state in EXPECTED}
        marker = f"| [{key} · {name}](SPEC.md#"
        line, = [line for line in parity.splitlines() if line.startswith(marker)]
        require(list(map(int, line.split("|")[2:7])) == list(labels.values()), key)
        result[key] = dict(name=name, exercises=refs, cumulativeMethods=labels)
    return result


def validate(images, records):
    modules = {key: pair["wasm"] for key, pair in images.items()}
    for key in ("wallet", "creator", "fees", "returns", "regression", "installed", "upgrades", "reconnect", "market"):
        require(records[key]["status"] == "PASS", key)
    market = records["market"]
    require(market["images"] == modules and market["runs"] == 2 and market["protocolGross"] == 11
            and market["receiverNet"] == 9, "integrated market")
    for role in ("pool", "registry"):
        expected = images[role]
        for group, row in (("wallet", records["wallet"]), ("ledgers", records["ledgers"]),
                           ("trader", records["trader"]["outcome"]), ("creator", records["creator"]["images"]),
                           ("discovery", records["managed"]["market"])):
            require(row[role] == expected["wasm"], f"{group} {role}")
        require(records["returns"][role] == expected, "return images")
        require(records["wallet"]["manifests"][role] == records["ledgers"]["manifests"][role]["sha256"]
                == expected["manifest"], f"{role} manifests")
    for role, key in (("pool", "pool"), ("registry", "registry"), ("fees", "feesV4")):
        row = records["fees"]["artifacts"][key]
        require(all(row[k] == v for k, v in images[role].items()), f"receiver {role}")
    for role, key in (("pool", "regression"), ("registry", "registry")):
        require(all(records[key][k] == v for k, v in images[role].items()), f"{key} image")
    require(records["archive"]["addedQuery"] == "owner_activity"
            and records["archive"]["candidate"]["wasm"] == modules["pool"]
            and records["archive"]["retainedMethods"] == 105, "activity compatibility")
    require(records["rebuild"]["wasm"] == modules["pool"]
            and records["rebuild"]["manifest"] == images["pool"]["manifest"], "isolated build")
    negative = records["relocated"]
    require(negative["receipts"]["preflight"] == "compiler-policy-mismatch"
            and negative["relocated"]["sha256"]["wasm"] != modules["pool"]
            and negative["C14"]["sha256"]["wasm"] == modules["pool"], "relocation negative control")
    require(len(records["regression"]["cases"]) == 28 and len(records["registry"]["reports"]) == 30,
            "pool and registry campaigns")
    require(records["installed"]["registry"] == records["reconnect"]["observed"]["registry"]
            == modules["registry"], "registered rotation")
    require(records["authority"]["unsupportedMethods"] == 4
            and records["authority"]["controllerOrOriginChanges"] == 0, "fixed authority")
    upgrade = records["upgrades"]
    require(len(upgrade["pairs"]) == 5 and upgrade["successfulStages"] == 20
            and upgrade["protectedRollbacks"] == 5
            and upgrade["images"]["upgrade1314"]["wasm"] == modules["pool"], "registered upgrades")
    tests = records["ledgers"]["paths"]
    require({k: sorted(v["tests"]) for k, v in tests.items()} == {
        "queue_pool": ["official", "receipts", "route"],
        "provision": ["history", "official", "receipts", "route"]}, "DFINITY ledgers")
    owner = records["owner"]["events"]
    require(all(event["pool"] == modules["pool"] for event in owner.values())
            and owner["Certified recovery"]["replay"] is False
            and owner["ICRC_EXPORT"]["certifiedLegs"] == 9
            and owner["ICRC_EXPORT"]["held"] == owner["ICRC_OWNER"]["reserved"] == 198,
            "distinct completion and confirmation")
    outcomes = records["threshold"]["outcomes"]
    require(list(outcomes) == ["below", "equal", "above"], "three fee boundaries")
    for residual, row in enumerate(outcomes.values(), 2):
        amount = residual if residual <= 3 else 0
        require(row["pool"] == modules["pool"] and row["registry"] == modules["registry"]
                and row["fee"] == 3 and row["residual"] == residual and row["available"] == amount
                and row["reserved"] == residual - amount and row["refund"] == max(0, residual - 3)
                and row["inputNet"] == amount + 7 + row["refund"]
                and row["outputReserved"] == 2995 and row["outputNet"] == 2993, "automatic payments")
    user = records["trader"]
    trade = user["outcome"]
    require(trade["used"] + trade["residual"] == 4000 and trade["fee"] == 10
            and trade["net"] + 2 == trade["output"] == user["owner"]["uncertain"] == 2995
            and user["owner"]["after"] == 0 and user["owner"]["stalePageRejected"] is True, "withdrawal")
    creator = records["creator"]["observed"]["identity"]
    require(creator["staleOwnerRejected"] is True and creator["repriced"] == 5
            and creator["recovered"] == creator["credit"] == 3 and creator["net"] == 6, "creator recovery")
    pos = records["wallet"]["positions"]
    require(int(pos["floor"]) <= int(pos["actual"]) < int(pos["quote"])
            and records["wallet"]["replacement"]["automaticId"] == "4", "positions")
    returns = records["returns"]
    require(returns["retired"] != returns["replacement"] and len(returns["cases"]) == 5
            and [r[4] for r in returns["transfers"]] == [97, 98, 96]
            and all(r[2] != r[3] for r in returns["transfers"]), "generation-specific payments")
    catalog, managed = records["catalog"], records["managed"]
    require(modules["catalog"] == catalog["catalog"]["upgrade"] == managed["after"]["wasm"]
            and modules["catalog"] != records["fees"]["artifacts"]["catalog"]["wasm"], "catalog releases")
    require(managed["market"]["paid"] == managed["after"]["registered"] == 128
            and managed["after"]["net"] == [2997, 2996] and managed["after"]["replayPaid"] is False
            and managed["after"]["direct"] == 4, "retired LP exit")
    feed = catalog["reactor"]
    require(feed["fills"] == feed["catalogSaved"] == feed["reactorConfirmed"] == 4, "fill delivery")
    fees = records["fees"]
    require(fees["settlementTwice"]["governanceNet"] == "1177" and fees["checks"]["total"] == 18
            and fees["capacityFreshAndKeep"]["exit"] ==
            dict(commands=385, listed=126, paid=96, route=127, used=128, wallet=192), "fee payout")


def check():
    parity = ROOT / "PARITY.md"
    require(digest(parity) == "046e6036b6a8f2ace31d09d291ed53d0e0263fd5c6cf09fb8d4fb1e2fee20822", parity)
    table = inventory((ROOT / "SPEC.md").read_text(), parity.read_text(), JOURNEYS)
    images = {key: image(*value) for key, value in IMAGES.items()}
    paths = {key: APP / "services" / name for key, name in EVIDENCE.items()}
    validate(images, {key: json.loads(path.read_bytes()) for key, path in paths.items()})
    return dict(scope="Local exercises only. Cumulative method labels include earlier builds.",
                upstream="5975bb2b3467c08d3e6efff057cc0582ca0342f8", images=images,
                cumulativeMethods=EXPECTED, openMethods=OPEN, journeys=table,
                groups={key: dict(path=str(path.relative_to(APP)), sha256=digest(path))
                        for key, path in paths.items()})


if __name__ == "__main__":
    print(json.dumps(check(), indent=2))
