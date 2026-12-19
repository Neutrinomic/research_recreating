"""Recheck immutable local pool images, commitments and PocketIC reports.

No live canister calls, simulator execution, or code extracted from archives.
Use the retained files and compare the emitted summary to the approved digest.
"""
import json
from pathlib import Path
import runpy
from hashlib import sha256

APP = Path(__file__).resolve().parents[1]
OUT = APP / "target"
PREVIOUS = APP / "tools/verify_indexed.py"
RELEASES = {
    "candidate12": (
        "14c1f58b191a7fe7281897d07012e1e844fc5cb390475037bddb1ebb1733096a",
        "52c1d136ba6a5a4c7e3883d69587dbc6aee8e97c4b114728d4e8dfe356b4b7f6", None),
    "upgrade1112": (
        "e8152a649ca122a5501923fff552b51d773d3de4432feface2b7ac38c0775f25",
        "20c2740beae29de1a7264c28b2ac2f2fa1770929bc3dbf5767f52b5fef5de745", "candidate11"),
    "upgrade91112": (
        "4707dffed11b9b0306ca7915ffc849f0212a1267fc883318698b5bfabdfa873e",
        "396059d8f8c0df3e2baf777174a4ee908f8e6282e5f094df6a5900c64865ed28", "upgrade911"),
    "upgrade101112": (
        "bb9fa5634cac3ddccada8f21fd3749586ffd273d061099d45f45c51827741270",
        "b02282dceb114e8dbcb9ae495b6a25c22d3dfd4db03ecd3d2e52d380980f086e", "upgrade1011"),
}
PROOFS = {
    "plan12-integrated": ("08fec4ae35e86445e7f350f489f693ab89b07042c25407b0090cc6d8cdb31222", 48, 0),
    "qualified12": ("cf3d8d50700eb4154c2557603b45b5c0ce54194824eb6bb5d0b1115f1308a9c2", 7, 2),
    "qualified-exit12": ("fa45926ab01ee1938bdc70f716272ca0295f9711333531e19c68c3ec817d5c7c", 13, 5),
    "renewals12-d1": ("4585bba1ec60b8733cd02351bfde203277431ad2b10cf831f0b00757568d8cb7", 11, 0),
}


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def require(condition, label):
    if not condition:
        raise ValueError(f"mismatch in {label}")


def load(path):
    return json.loads(path.read_bytes())


def verify_images():
    require(digest(PREVIOUS) == "1ad117c3e16d54a4d117fed588bbd253f91b9c1522417df69d307c7e6884e0b6", PREVIOUS)
    indexed = runpy.run_path(str(PREVIOUS))
    prior, reader = indexed["trusted_code"]()
    _, _, pins, hashes, _ = indexed["verify_images"](prior, reader)
    old_init, old_methods = prior["methods"]("candidate11")
    images, program, interface = {}, None, None
    for name, (wasm, pin, prev) in RELEASES.items():
        path = OUT / name / "rangeswap.manifest.json"
        require(digest(path) == pin, path)
        hashes[name] = wasm
        pins[name] = pin
        manifest = load(path)
        policy = manifest["canonicalBuild"]["compatibility"]
        require(not policy["aliases"]["entries"], name)
        if prev:
            require(policy["upgrade_from"]["sha256"] == pins[prev], name)
        else:
            require(not policy.get("upgrade_from"), name)
        images[name], files = reader["archive"](name)
        snapshot = OUT / ("src-" + name)
        require(all(digest(snapshot / f) == h for f, h in files.items()), snapshot)
        require({str(p.relative_to(snapshot)) for p in (snapshot / "src").rglob("*.rs")} ==
                {n for n in files if n.startswith("src/") and n.endswith(".rs")}, "source closure")
        base = Path(manifest["canonicalBuild"]["manifest_path"]).parent
        indexed = {Path(s["path"]): s["sha256"] for s in manifest["sources"]}
        for peer in ("target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm",
                     "target/trusted_cycles.wasm"):
            require(indexed[base / peer] == digest(APP / peer), peer)
        # A KEEP build temporarily used the predecessor directory. Re-read
        # its frozen input tree after the original directory was restored.
        scoped = {str(f.relative_to(base)): h for f, h in indexed.items() if f.is_relative_to(base)}
        require(len(scoped) == 508 and all(digest(snapshot / f) == h for f, h in scoped.items()), name)
        wire = prior["methods"](name)
        if program is not None:
            require(files == program and wire == interface, name)
        program, interface = files, wire
    init, methods = interface
    require(init == old_init and len(old_methods) == 91 and all(methods[n] == v for n, v in old_methods.items()),
            "retained Wire contracts")
    added = sorted(methods.keys() - old_methods.keys())
    require(added == ["assist_reconcile_renewal_at", "reconcile_renewal_at", "renew_withdrawal",
                      "renewal_capacity", "renewal_status", "resume_renewal", "verify_renewal_receipt"], added)
    return prior, images, program, pins, hashes, dict(retained=len(old_methods), added=added)


def plans(files):
    result = {}
    for stem, (pin, count, traces) in PROOFS.items():
        path = OUT / stem / "report.json"
        require(digest(path) == pin, path)
        d = load(path)
        modeled = stem == "renewals12-d1"
        require(len(d["checks"]) == count and not d["skipped"] and
                d["status"] == ("design-checked" if modeled else "checks-passed"), path)
        if modeled:
            check = d["checks"][0]
            require(check["distinctStates"] == 2176 and len(check["witnesses"]) == 7, stem)
            require(sum(c["kind"] == "control" for c in d["checks"]) == 10, stem)
            for file, value in d["inputs"].items():
                require(digest(APP / "verification/renewals" / file) == value, file)
        else:
            for name, value in files.items():
                if name.startswith("src/") or name in ("Cargo.lock", "Cargo.toml", "build.rs"):
                    require(d["inputs"][name] == value, name)
            require(d["qualified"] == bool(traces), stem)
            build, = [c for c in d["checks"] if c["kind"] == "build"]
            manifest = path.parent / "build/rangeswap.manifest.json"
            require(digest(manifest) == build["sha256"] and
                    digest(manifest.parent / "rangeswap.wasm") == load(manifest)["wasmSha256"], manifest)
        for c in d["checks"]:
            status = {"model": "bounded", "control": "fault-detected", "custom": "app-command-passed",
                      "build": "verified", "installed": "PASS", "workflow": "conditional"}
            require(c["status"] == status[c["kind"]], c["name"])
            if "report" in c:
                report = Path(c["report"])
                require(report.resolve().is_relative_to(path.parent) and digest(report) == c["sha256"], report)
        require(sum(c["kind"] == "workflow" for c in d["checks"]) == traces, stem)
        result[stem] = dict(pin=pin, checks=count, implementation=d["implementation"], traces=traces,
                            states=sum(c.get("distinctStates", 0) for c in d["checks"]))
    return result


def trials(prior, pins, hashes):
    results = {}
    def receipt(stem, script):
        path = OUT / (stem + ".json")
        d = load(path)
        require(d["status"] == "PASS" and d["pocketIc"]["sha256"] == prior["HOST"], path)
        require(Path(d["scenario"]["path"]).resolve() == APP / (script + ".mjs")
                and d["scenario"]["sha256"] == digest(APP / (script + ".mjs")), script)
        results[stem] = digest(path)
        return d

    def fresh(stem, script, name):
        d = receipt(stem, script)
        require(d["artifact"]["sha256"] == pins[name] and
                d["installedWasmSha256"] == hashes[name] and d["assertionsPassed"] is True, stem)

    scripts = {**prior["SCENARIOS"], "guarded": "services/guarded-exit/guarded",
               "compatible": "services/guarded-exit/compatibility", "activated": "test/renewal/activated"}
    for stem, image in (("c12", "candidate12"), ("release1112", "upgrade1112"),
                        ("release91112", "upgrade91112"), ("release101112", "upgrade101112")):
        for case in prior["CASES"] + ["guarded", "compatible", "activated"]:
            fresh(stem + "-" + case, scripts.get(case, "test/" + case), image)
    for case in ("lp-edges", "lp-funded-refusal", "lp-growth", "lp-retirement", "lp-sweep"):
        fresh("c12-" + case, "test/" + case, "candidate12")

    def keep(stem, script, src, sequence, rollback=False):
        d = receipt(stem, script)
        require(d["baseline"]["sha256"] == pins[src] and len(sequence) == len(d["stages"]), stem)
        for stage, dest in zip(d["stages"], sequence, strict=True):
            pre = stage["preflight"]
            require(stage["candidate"]["sha256"] == pins[dest] and stage["verified"] is True
                    and pre["baseline"]["wasm_sha256"] == hashes[src]
                    and pre["candidate"]["wasm_sha256"] == hashes[dest]
                    and pre["status"] == "compiler-policy-match", stem)
            if rollback:
                require("business fence required" in stage["rejection"] and stage["stableUnchanged"] is True, stem)
            else:
                require("rejection" not in stage, stem)
            src = dest
        return stage.get("check", "")

    for suffix in ("1112", "91112", "101112"):
        dest = "upgrade" + suffix
        source = RELEASES[dest][2]
        keep("renewal-trusted_keep" + suffix, "test/trusted_keep", source, [dest])
        for purpose in ("ordinary", "rollback"):
            actual = keep("renewal3-" + purpose + suffix, "test/renewal/ordinary", source, [dest],
                          rollback=purpose == "rollback")
            if purpose == "ordinary":
                require(actual.startswith("Selected order retained and paid once."), actual)
    require(digest(OUT / "exit12-test/terminal.mjs") == digest(APP / "test/renewal/terminal.mjs"),
            "same prefix")
    control = keep("exit12-test/control4", "target/exit12-test/terminal", "candidate11", ["candidate11"])
    require("both exhausted assets and u64::MAX with 4,000 unused per ledger" in control, control)
    final = keep("exit12-test/keep12", "test/renewal/recovery", "candidate11", ["upgrade1112"])
    require(final == "Restored 32,784 requests with u64::MAX and both original exit budgets exhausted. "
            "Nine renewed refusals, two shared slots, two payments on separate ledgers at block 2. "
            "One lost reply reconciled. Preserved original history and high. 32795 admissions and 32890 records.",
            final)
    offer = keep("consent12/offer/rehearsal-1", "test/renewal/offer", "candidate11", ["upgrade1112"])
    prefix = final + " ICRC-21 preflight checks "
    require(offer.startswith(prefix) and json.loads(offer[len(prefix):]) ==
            dict(fresh=11, shared=2, replay=22, repriced=1, refused=117, resume=11, verify=3, reconcile=1),
            "ICRC-21 offer")
    require(len(results) == 97, "pool reports")
    return results


def main():
    prior, images, program, pins, hashes, wire = verify_images()
    bounds = APP / "verification/renewals/Envelope.smt2"
    require(digest(bounds) == "aa5bc525a42fb9295973b19b097c8c55c37fc3773be7c560ccb320209883ebd3", bounds)
    data = dict(scope="Frozen build 12 local pool evidence only", images=images, wire=wire, bounds=digest(bounds),
                plans=plans(program), trials=trials(prior, pins, hashes), pocketIc=prior["HOST"])
    print(json.dumps(data, indent=2))


if __name__ == "__main__":
    main()
