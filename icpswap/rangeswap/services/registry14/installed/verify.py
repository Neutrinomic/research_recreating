"""Verify the frozen local registry 14 run. Read-only, no builds or script imports.

Run from the application root with python3 -I -B services/registry14/installed/verify.py.
The trusted pins below bind the original files. The logs document local tests.
This check provides no IC certificate and does not execute the scenarios.
"""
from copy import deepcopy
from hashlib import sha256
import json
from pathlib import Path
import sys

APP = Path(__file__).absolute().parents[3]
OLD = APP / "target/reg13-strict/final/build"
NEW = APP / "target/reg14-strict/final/build"
OUT = NEW.parent / "installed"
TEST = APP / "services/registry14/test"
ORG = APP / "services/registry/test"
PIC = Path("/home/devbox/.local/bin/pocket-ic")
PIC_HASH = "9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4"
LEDGER = "cfbd117cbf8df4f5df9920288ba699c1c5e4a548bb8318a3c59e03270f0eb49b"
V4 = "3bdeadc650cc946ce6d86cad596cff18c1eef99aedfa316deb20df5bf9ff1915"
V5 = "4ee6ae6f3489ed7d532a1c770793e7f019ad2774dfc541b6c992f72a0f6e3df1"
W4 = "c4037ffaa03d4f8f2c2b98463b8111dac4ea6b116e7665dbed2163a6cc3e07d4"
W5 = "be4306c828c30fd7aeef59d6646357be0408ce09dd78074e139d04ffc4abe6bf"
COMPILER = "3719e18494b6967cd5c64ea6a668e63c9f2ebeadb3afe8c0235fb6f5df7b2932"
# Each aggregate is SHA-256 of a sorted JSON name-to-SHA-256 mapping.
SOURCES = "c2f2da2d10e8ceafcc8ee5b3215f66fdde1c0f42b33f0ea1d548a9455b10c554"
MANIFESTS = "a4d3f69f613a0a3051a53d818561d9aebf72ebdb3ba4f08bebc7f606f0d38829"
EVIDENCE = "70a0db270799c4a353188e864f090cbbf79a33ebe2d8be369af976ab6f0a11a4"
ROUTES = {
    "direct": "candidate13 upgrade1314",
    "single": "candidate12 upgrade1213 upgrade121314",
    "linked": "candidate11 upgrade1112 upgrade111213 upgrade11121314",
    "series": "candidate10 upgrade1011 upgrade101112 upgrade10111213 upgrade1011121314",
    "chain": "candidate9 upgrade910 upgrade911 upgrade91112 upgrade9111213 upgrade911121314",
}
KEEPS = {"rotation14-" + route for route in ROUTES} | {"exit-keep"}
FRESH = {"rotation14-local-" + route for route in ROUTES} | {
    "rotation14-fresh", "rotation14-drift", "rotation14-skipped", "exit-race"}
NAMES = sorted(KEEPS | FRESH)


def require(ok, label):
    if not ok:
        raise ValueError(f"unverified {label}")


def unique(pairs):
    require(len(pairs) == len(dict(pairs)), "duplicate JSON key")
    return dict(pairs)


def parse(data):
    return json.loads(data, object_pairs_hook=unique)


def canonical(obj):
    # Also distinguish Boolean true from integer 1 in the receipt.
    return json.dumps(obj, sort_keys=True, allow_nan=False).encode()


def digest(data):
    return sha256(data).hexdigest()


def read(path):
    require(path.is_file() and path.resolve(strict=True) == path, path)
    return path.read_bytes()


def component(path, data):
    return dict(path=str(path), sha256=digest(data), bytes=len(data))


def script(name):
    return (ORG if name.startswith("exit-") else TEST) / (name + ".mjs")


def inputs():
    files = [script(name) for name in NAMES] + [
        TEST / "rotation14.mjs", TEST / "continuity14.mjs",
        APP / "peers/ledger/idl.mjs", APP / "test/chunked.mjs"]
    files.extend(ORG / (name + ".mjs") for name in
                 ("rotation11", "rotation12", "rotation13", "rehearse", "wallet", "exit", "consent"))
    records = {p: component(p, read(p)) for p in files}
    pins = {str(p.relative_to(APP)): row["sha256"] for p, row in records.items()}
    require(digest(canonical(pins)) == SOURCES, "scenario and helper sources")
    require(digest(read(PIC)) == PIC_HASH, "local PocketIC")
    local = APP / "target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm"
    require(digest(read(local)) == LEDGER, "fixture ledger")
    return {name: records[script(name)] for name in NAMES}


def image(folder, stem, parent=None):
    """Check all executed build outputs at their fixed locations and the incoming edge."""
    path = folder / (stem + ".manifest.json")
    data = read(path)
    manifest = parse(data)
    build = manifest["canonicalBuild"]
    policy = build["compatibility"]
    require(manifest["sourceUnchangedDuringBuild"] is True and policy["status"] == "approved", path)
    if parent is not None:
        require(policy.get("upgrade_from") == parent, f"{folder} predecessor")
    elif stem == "rangeswap":
        require(not policy.get("upgrade_from"), f"{folder} fresh pool")
    outputs = {o["path"]: o for o in manifest["outputs"]}
    require(len(outputs) == len(manifest["outputs"]), f"{folder} duplicate file")
    for suffix in ("wasm", "wire.json", "wire.ts", "wire.runtime.mjs", "wire.codec.mjs"):
        file = folder / f"{stem}.{suffix}"
        record = component(file, read(file))
        require(outputs.get(str(file)) == record, file)
        if suffix == "wasm":
            require(record["sha256"] == manifest["wasmSha256"], file)
    return component(path, data), manifest["wasmSha256"]


def builds():
    old, source = image(OLD, "registry")
    new, target = image(NEW, "registry", old)
    require((old["sha256"], source, new["sha256"], target) == (V4, W4, V5, W5), "registry pins")
    manifests, hashes = {}, {}
    for route in [*ROUTES.values(), "candidate14"]:
        parent = None
        for name in route.split():
            parent, hashes[name] = image(APP / "target" / name, "rangeswap", parent)
            manifests[name] = parent["sha256"]
    require(digest(canonical(manifests)) == MANIFESTS, "21 pool lineage manifests")
    require(hashes["candidate14"] == hashes["upgrade1314"], "direct KEEP image")
    require(len({hashes[r.split()[-1]] for r in ROUTES.values()}) == 5, "distinct destinations")
    return old, new, hashes


def preflight(old, new):
    def row(component, wasm):
        return dict(manifest=component["path"], wasm_sha256=wasm,
                    compiler=dict(identity=COMPILER, raw=COMPILER, scope="compiler/wasm64-unknown-unknown"))
    return dict(baseline=row(old, W4), candidate=row(new, W5), status="compiler-policy-match",
                next_check="If the root changed, check that the candidate declares the installed root as a "
                           "predecessor. Rehearse KEEP with populated state.")


def receipt(name, report, scenario, old, new):
    ticks = report["ticks"]
    require(set(ticks) == {"submitted", "asynchronous", "completed"}
            and all(type(v) is int and v >= 0 for v in ticks.values())
            and ticks["submitted"] > 0
            and ticks["completed"] == ticks["asynchronous"] <= ticks["submitted"], f"{name} ticks")
    expected = dict(status="PASS", scenario=scenario, ticks=ticks,
                    pocketIc=dict(bytes=147501120, path=str(PIC), sha256=PIC_HASH))
    if name in KEEPS:
        check = ("KEEP retained both pending transfers and a refused recovery. Both original ledger payments "
                 "resolved once without another send." if name == "exit-keep" else
                 "Verified registered creation, five history observations, old and new owner receipts and "
                 "one retired position exit.")
        expected.update(baseline=old, stages=[dict(step=1, candidate=new, verified=True,
                                                  preflight=preflight(old, new), check=check)])
    else:
        expected.update(artifact=new, assertionsPassed=True, installedWasmSha256=W5)
    require(canonical(expected) == canonical(report), f"{name} structured result")


def log(name, lines, pools):
    expected = ["Wallet, approvals, independent receipts, staging and original-price return verified. " + LEDGER]
    if name == "exit-race":
        expected.append("Two owners paid once each. Early evidence beat a delayed callback. A separate payment "
                        "drained during pause. Both retained two journal entries.")
    elif name == "rotation14-drift":
        expected.append("Refused restored controllers before the fifth KEEP. "
                        + pools["upgrade9111213"] + " " + pools["upgrade911121314"])
    elif name == "rotation14-skipped":
        expected.append("Skipped registration left the original creation and digest intact. "
                        + " ".join(pools[x] for x in ROUTES["single"].split()))
    elif name != "exit-keep":
        route = name.removeprefix("rotation14-").removeprefix("local-")
        path = ROUTES.get(route, "candidate14 candidate14").split()
        before, after = pools[path[-2]], pools[path[-1]]
        count = 64 if route in ("series", "chain") else 1
        expected.append(f"Verified registered LP, history, activation, growth and retired exit. "
                        f"{route} {before} {after} {count} {count+1}")
        proof = {"path": route, "registry": W5, "from": before, "to": after,
                 "creation": "10", "pool": "xgyck-y3777-77777-aaabq-cai", "observations": 5,
                 "retained": count+2, "final": count+4}
        expected.append("REGISTRY14_CONTINUITY " + json.dumps(proof, separators=(",", ":")))
    kind = "KEEP rehearsal" if name in KEEPS else "fresh-install test"
    expected.append(f"Local {kind} passed. Report: {OUT / (name + '.json')}")
    require(lines == expected, f"{name} log")


def controls(cases, scripts, old, new, pools):
    """Mutate independent copies after validation. Never rewrite a saved receipt."""
    detected = []

    def reject(label, check):
        try:
            check()
        except ValueError:
            detected.append(label)
            return
        raise ValueError(f"control accepted {label}")

    def alter(name, path, value):
        report = deepcopy(cases[name][0])
        target = report
        for key in path[:-1]:
            target = target[key]
        target[path[-1]] = value
        reject(name + "." + ".".join(map(str, path)),
               lambda: receipt(name, report, scripts[name], old, new))

    keep, fresh = "rotation14-direct", "rotation14-local-chain"
    alter(keep, ["status"], "FAIL")
    alter(keep, ["pocketIc", "path"], str(APP / "pocket-ic"))
    alter(keep, ["baseline"], new)
    alter(keep, ["stages", 0, "verified"], 1)
    alter(keep, ["stages", 0, "candidate", "path"], old["path"])
    alter(keep, ["stages", 0, "preflight", "baseline", "wasm_sha256"], W5)
    alter(keep, ["stages", 0, "preflight", "candidate", "wasm_sha256"], W4)
    alter(keep, ["stages", 0, "preflight", "status"], "compiler-policy-mismatch")
    alter(keep, ["stages", 0, "rejection"], "unexpected rejection")
    alter(keep, ["stages"], cases[keep][0]["stages"] * 2)
    alter(fresh, ["scenario", "path"], str(TEST / ".." / "test" / script(fresh).name))
    alter(fresh, ["scenario", "sha256"], scripts[keep]["sha256"])
    alter(fresh, ["installedWasmSha256"], W4)
    alter(fresh, ["assertionsPassed"], False)
    alter(fresh, ["artifact"], old)
    alter(fresh, ["ticks", "completed"], cases[fresh][0]["ticks"]["completed"] + 1)
    alter("exit-keep", ["stages", 0, "check"], "paid")
    reject("duplicate JSON field", lambda: parse('{"verified":false,"verified":true}'))
    for name in NAMES:
        reject(name + ".missing-line", lambda: log(name, cases[name][1][:-1], pools))
    reject("activation", lambda: log(keep, cases[keep][1][:1] + cases[keep][1][2:], pools))
    reject("wrong route", lambda: log(keep, cases[fresh][1][:-1] + cases[keep][1][-1:], pools))
    reject("wrong report", lambda: log(keep, cases[keep][1][:-1] + cases[fresh][1][-1:], pools))
    for key in ("path", "registry", "from", "to", "creation", "pool", "observations", "retained", "final"):
        lines = cases[fresh][1].copy()
        tag, payload = lines[2].split(" ", 1)
        item = parse(payload)
        item[key] = None
        lines[2] = tag + " " + json.dumps(item, separators=(",", ":"))
        reject("continuity." + key, lambda: log(fresh, lines, pools))
    return len(detected)


def check():
    scripts = inputs()
    old, new, pools = builds()
    pre = read(NEW.parent / "preflight.log")
    require(canonical(parse(pre)) == canonical(preflight(old, new)), "separate registry preflight")
    cases, files = {}, {"preflight.log": digest(pre)}
    for name in NAMES:
        raw = read(OUT / (name + ".json"))
        text = read(OUT / (name + ".log"))
        report, lines = parse(raw), text.decode().splitlines()
        receipt(name, report, scripts[name], old, new)
        log(name, lines, pools)
        files["installed/" + name + ".json"] = digest(raw)
        files["installed/" + name + ".log"] = digest(text)
        cases[name] = (report, lines)
    negative = controls(cases, scripts, old, new, pools)
    require(digest(canonical(files)) == EVIDENCE, "frozen receipt and log bytes")
    return dict(status="PASS", keeps=len(KEEPS), fresh=len(FRESH), negativeControls=negative,
                baseline=W4, registry=W5, scenarioInputs=SOURCES, poolManifests=MANIFESTS,
                receipts=EVIDENCE, files=files)


if __name__ == "__main__":
    try:
        print(json.dumps(check(), indent=2, sort_keys=True))
    except (OSError, KeyError, TypeError, ValueError) as error:
        sys.exit(f"Registry 14 verification failed. {error}")
