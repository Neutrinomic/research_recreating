"""Recheck the reviewed local registry plan and the integrations that followed it.

Read reports and recorded hashes only. No Wasm, JavaScript, downloaded code or
archive content runs. The resulting evidence list is pinned in NEON-REVIEW.md.
"""
import base64
import gzip
import hashlib
import json
from pathlib import Path
import runpy

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "target"
REG = OUT / "registry/guarded9-main"
HOST = "9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4"
PROOF = "1666af6da32e2f9421a6c040dc240537f1f83784f0615a6165a24c51b5fe5ade"
OLD = "367b1b6557ff2bcec5f625540317693f1bb1559b5412d6b298781f7810d410bc"
NEW = "37c2d3a57c664f5db6dd144c2b972f6c868a8ada105dee55fb2c22012d6d1c5e"
POOL = "b4104e864987658adf6e81c0fc3d064ceb98a5aad47c6dfc1b52448d0241dd9b"
FROM = "0fc2f50b10f9c48eb95a6cff455ff9c3757e4869046077b1df93739899bdab4b"
TO = "e0a9d6906b1bbfb2eee933cb521e9a79104e649c06ed81ff571329e0b70b0b2f"
CATALOG = "99cd7eae2050a6bf7595855c2f28339f8494b5935b375c78b01a56f083b4133a"
FEES = "19b93cba998d545ad3f333e05961a5b584bcaf479b99e0ae55faa84b46a1b2a0"
LEDGER = "cfbd117cbf8df4f5df9920288ba699c1c5e4a548bb8318a3c59e03270f0eb49b"


def require(ok, label):
    if not ok:
        raise ValueError(f"mismatch in {label}")


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def component(item, expected=None):
    path = Path(item["path"])
    require(path.resolve().is_relative_to(ROOT) and (expected is None or path == expected), path)
    require(path.stat().st_size == item["bytes"] and digest(path) == item["sha256"], path)
    return path


def verify_receiver(market):
    # The receiver release was rebuilt when the registry test loader gained
    # a directory parameter. Verify the complete source delta and repeat.
    run = OUT / "fees/guarded9"
    original = OUT / "fees/joined9/build/fees.manifest.json"
    manifest = run / "build/fees.manifest.json"
    require(digest(run / "report.json") == "4c20b5c6855605ff37dbfef24c8cedd7f6130342d7397afd0c6f925b32562afe",
            "receiver proof")
    report = json.loads((run / "report.json").read_bytes())
    require(report["status"] == "checks-passed" and not report["skipped"] and len(report["checks"]) == 20,
            "receiver plan")
    for item in report["checks"]:
        if "report" in item:
            path = Path(item["report"])
            require(path.resolve().is_relative_to(run) and digest(path) == item["sha256"], path)
        if item["kind"] == "installed":
            require(item["manifestSha256"] == digest(manifest) and item["status"] == "PASS", item["name"])
    updated = json.loads(manifest.read_bytes())
    prior = json.loads(original.read_bytes())
    for item in updated["outputs"]:
        component(item, manifest.parent / Path(item["path"]).name)
    require(updated["wasmSha256"] == digest(manifest.parent / "fees.wasm") == FEES, "rebuilt receiver")
    sources = {i["path"]: i["sha256"] for i in updated["sources"]}
    old = {i["path"]: i["sha256"] for i in prior["sources"]}
    require(len(sources) == len(updated["sources"]) == len(old) == 371 and set(old) == set(sources), "receiver inputs")
    require([p for p in sources if sources[p] != old[p]] == [str(ROOT / "services/registry/test/rehearse.mjs")],
            "receiver input changes")
    with gzip.open(manifest.parent / "fees.source-archive.json.gz") as stream:
        saved = json.load(stream)
    prefix = Path(saved["recorded_build_root"].rstrip("/") or "/")
    archived = {}
    for item in saved["files"]:
        data = base64.b64decode(item["contents_base64"], validate=True)
        archived[str(prefix / item["path"])] = hashlib.sha256(data).hexdigest()
    require(archived == sources and len(saved["files"]) == len(sources), "receiver archive")
    for name, pin in report["inputs"].items():
        require(archived[str(ROOT / "services/fees" / name)] == pin, name)
    reruns = [
        (OUT / "fees/guarded9-evolution.json", "8dfcbda0b61709e4120da64f2ef8d708ede4d4dbabdc473ee0af08870e7c0ed3"),
        (OUT / "final9-retirement-repeat.json", "bde4d5ef25f87259394cd075d866cc71547de1d14870906a5821d3859b5663f6"),
    ]
    for path, pin in reruns:
        require(digest(path) == pin, path)
        result = json.loads(path.read_bytes())
        require(result["status"] == "PASS" and result["pocketIc"]["sha256"] == HOST, path)
        component(result["scenario"])
        if "stages" in result:
            stage, = result["stages"]
            component(result["baseline"], OUT / "fees/routes8/build/fees.manifest.json")
            component(stage["candidate"], manifest)
            require(stage["verified"] is True, "receiver KEEP")
        else:
            component(result["artifact"], manifest)
            require(result["assertionsPassed"] and result["installedWasmSha256"] == FEES, "receiver repeat")
            require(market_result(path.with_suffix(".log").read_text()) == market, "different retirement result")


def market_result(text):
    line, = [s for s in text.splitlines() if s.startswith("MARKET_KEEP ")]
    return json.loads(line.split(" ", 1)[1])


def verify():
    checker = ROOT / "services/registry/tools/recheck_archive.py"
    require(digest(checker) == "9e326777c33562bbb116370b060efc773159d4770f059c057c86f1eba33ddc10", checker)
    archive = runpy.run_path(str(checker))["validate"](REG, PROOF)
    require(archive["wasm_sha256"] == NEW and archive["scenarios"] == 8 and archive["checks"] == 48, REG)
    require(digest(REG / "native.log") == "06b4c14185e6aa8eddcdf7c1fe986d79a7a3f14b6d4130ec2706d569530d3b5f",
            "33 native tests")
    require(digest(OUT / "ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm") == LEDGER, "ledger")
    plan = json.loads((REG / "report.json").read_bytes())
    # validate() matched every proof input and scenario to the immutable
    # archived bytes. Later registry revisions have different live inputs.
    require(archive["proof_inputs"] == len(plan["inputs"]), "V9 archived registry plan")
    manifests = {}
    for location, wasm in [("candidate8/rangeswap", FROM), ("upgrade89/rangeswap", TO),
                           ("candidate9/rangeswap", POOL), ("index/consent/build/catalog", CATALOG),
                           ("fees/joined9/build/fees", FEES), ("registry/main9/build/registry", OLD),
                           ("registry/guarded9-main/build/registry", NEW)]:
        path = OUT / (location + ".manifest.json")
        image = json.loads(path.read_bytes())
        require(image["wasmSha256"] == digest(OUT / (location + ".wasm")) == wasm, path)
        for output in image["outputs"]:
            component(output, path.parent / Path(output["path"]).name)
        manifests[wasm] = path

    runs = []
    for case in ["mode-keep", "controller-race", "rotation", "rotation-drift", "rotation89", "rotation-drift89"]:
        runs.append((Path(str(REG) + "-" + case), NEW, "registry/test/" + case.removesuffix("89")))
    for case, image, scenario in [
        ("market", FEES, "fees/test/market"), ("market89", FEES, "fees/test/market"),
        ("overflow", FEES, "fees/test/overflow"), ("market-retired", FEES, "upgrades/market-keep"),
        ("scenario", NEW, "liquidity-client/scenario"), ("positions-scenario", NEW, "liquidity-client/positions-scenario"),
        ("replacement-scenario", NEW, "liquidity-client/replacement-scenario"),
        ("consent", CATALOG, "index/test/consent"), ("discovery", CATALOG, "index/test/discovery"),
        ("creator", NEW, "creator/target/guarded"), ("emergency", POOL, "operations/emergency/target/guarded")
    ]:
        runs.append((OUT / ("final9-" + case), image, scenario))
    runs.append((ROOT / "services/release-status/target/guarded9-main", NEW, "release-status/scenario"))

    reports = {}
    for stem, image, scenario in runs:
        result = stem.with_suffix(".json")
        log = Path(str(stem) + ("-run.log" if scenario == "release-status/scenario" else ".log"))
        report = json.loads(result.read_bytes())
        require(report["status"] == "PASS" and report["pocketIc"]["sha256"] == HOST, result)
        component(report["scenario"], ROOT / "services" / (scenario + ".mjs"))
        if scenario == "registry/test/mode-keep":
            component(report["baseline"], manifests[OLD])
            stage, = report["stages"]
            component(stage["candidate"], manifests[NEW])
            require(stage["verified"] is True and stage["preflight"]["status"] == "compiler-policy-match"
                    and stage["preflight"]["baseline"]["wasm_sha256"] == OLD
                    and stage["preflight"]["candidate"]["wasm_sha256"] == NEW, "registry KEEP")
        else:
            component(report["artifact"], manifests[image])
            require(report["assertionsPassed"] is True and report["installedWasmSha256"] == image, result)
        text = log.read_text()
        if stem.name.endswith("89"):
            require(FROM in text and TO in text if image == NEW else TO in text and NEW in text, log)
        if scenario == "upgrades/market-keep":
            market = market_result(text)
            require(market == dict(registry=NEW, catalog=CATALOG, fees=FEES, ledger=LEDGER, atFreeze=22, records=35,
                                   gross=["49939", "10099"], receiver="9", redeemed=[[1, "19900"]],
                                   retained=["2", "1"], **{"from": FROM, "to": TO}), "populated market result")
        reports[str(result.relative_to(ROOT))] = dict(image=image, scenario=scenario, scenarioSha256=report["scenario"]["sha256"],
                                                      reportSha256=digest(result), logSha256=digest(log))
    require(len(reports) == 18, "separate reports")
    verify_receiver(market)
    return dict(archive=archive, market=market, pocketIc=HOST, reports=reports)


if __name__ == "__main__":
    print(json.dumps(verify(), indent=2))
