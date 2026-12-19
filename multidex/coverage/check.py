#!/usr/bin/env python3
"""Check the reviewed parity inventory against the pinned source and both specs.

This is a completeness check on the index. It does not execute a business scenario.
"""
import argparse
import csv
import hashlib
import json
import re
import runpy
import subprocess
import sys
from collections import Counter
from pathlib import Path

HERE = Path(__file__).resolve().parent
PROJECT = HERE.parent
REVISION = "087d668bfece20ccdc0646e284c55848b8d407ec"
INTERFACES = {
    "backend": {"update": 149, "query": 131, "composite_query": 3},
    "bridge": {"update": 10, "query": 7},
    "archive": {"update": 2, "query": 8},
}
EXPECTED = dict(J=15, F=6, T=9, P=6, M=8, E=6, C=5, G=5, H=6, R=10)
SUPPLEMENTAL = 24
UI = "src/frontend/src/"
ROUTER = UI + "main.js"
ARB = "src/arb/main.mo"
REVIEW = HERE / "local.json"
STALL_SCENARIOS = {"stall-trade", "stall-race", "stall-browser", "stall-capacity", "keep-stall", "stall-sweep"}
CLOSURE_SCENARIOS = {"maker-restart", "admission-order", "admission-browser",
                     "admission-cost", "admission-exit", "keep-closure"}
POOL_SCENARIOS = {"pool-trade", "pool-browser", "pool-cost", "pool-missing", "keep-pools"}
POOL_ROWS = {"J-05", "J-14", "M-01"}
REPLACEMENT_SCENARIOS = {"replace-trade", "replace-cost", "replace-browser", "keep-replacements"}
STAGED_REPLACEMENT_SCENARIOS = {"stage-replace-trade", "stage-replace-capacity", "stage-replace-browser",
                                "stage-replace-exit", "stage-replace-sell", "keep-stage-replace"}
GUARD_SCENARIOS = {"guard-trade", "guard-orders", "guard-browser", "keep-guard"}
GUARD_ROWS = {"T-01", "T-02", "T-08", "T-09", "D-21"}


def check(ok, error):
    if not ok:
        raise ValueError(error)


def check_local_reviews(cases):
    """A test name alone cannot qualify a row or follow changed sources."""
    def digest(path):
        return hashlib.sha256(path.read_bytes()).hexdigest()

    reviewed = json.loads(REVIEW.read_text())
    check(reviewed["evidence"] == "results/guard-cases.json", "Expected the guarded price inventory")
    verified = {row["id"]: row for row in cases if row["status"] == "verified"}
    check(set(verified) == set(reviewed["cases"]), "Verified rows require a matching local review")
    evidence = PROJECT / reviewed["evidence"]
    check(digest(evidence) == reviewed["sha256"], "Local evidence changed")
    observations = json.loads(evidence.read_text())
    check(observations["manifest"] == "exchange/artifacts/guard/exchange.manifest.json",
          "Expected the guarded price candidate")
    manifest = PROJECT / observations["manifest"]
    check(digest(manifest) == observations["manifestSha256"]
          and digest(manifest.with_name("exchange.wasm")) == observations["wasm"],
          "Local build changed")
    release = json.loads(manifest.read_text())
    wire = manifest.with_name("exchange.wire.json")
    wire_sha = digest(wire)
    check(release["wasmSha256"] == observations["wasm"]
          and [o["sha256"] for o in release["outputs"] if Path(o["path"]).name == wire.name] == [wire_sha],
          "Local build and interface mismatch")
    interface = json.loads(wire.read_text())
    if "T-01" in verified:
        check_limit_interface(interface["methods"])
    check_closure_interface(interface)
    check_guard_interface(interface)
    original = Path(observations["applicationRoot"])
    inputs = 0
    for source in release["sources"]:
        path = Path(source["path"])
        if path.is_relative_to(original) and path.relative_to(original).parts[0] not in ("target", "artifacts"):
            local = PROJECT / "exchange" / path.relative_to(original)
            check(digest(local) == source["sha256"], f"Local review source changed at {local}")
            inputs += 1
    check(inputs == observations["localInputs"] and inputs > 0, "Incomplete local review sources")
    if "C-05" in verified:
        extra = observations["extraInputs"]
        check(set(extra) == {"operations/fuel.mjs", "operations/fuel.test.mjs"}
              and all(digest(PROJECT / path) == sha for path, sha in extra.items()),
              "Operator simulation changed")
        fuel = observations["journeys"]["treasury"]
        check(fuel["sends"] == fuel["confirmed"] == len(set(fuel["ledgerIds"])) == 2
              and fuel["notices"] == 6 and fuel["gross"] == "200000000"
              and fuel["simulatedCycles"] == "28" and fuel["customerReserve"] == "100000000",
              "Incomplete operator isolation evidence")
    # Keep each decision tied to its supporting installed scenarios.
    prices = {"price-quorum", "price-view", "price-epochs", "keep-marks"}
    staged = {"stage-clock","stage-view","stage-cost","stage-priority","stage-exits","stage-races","stage-drain","keep-stages"}
    limits = {"limit-trade", "limit-view", "limit-priority", "limit-capacity", "keep-limits",
              "scale-orders", "stage-clock", "stage-priority", "stage-races",
              "handle-trade", "handle-view", "handle-capacity", "keep-handles"} | STALL_SCENARIOS
    required = {"P-03":staged | {"price-epochs", "price-breaker"},
                "T-01":limits,
                "T-06":staged | {"deadline-race"},
                "J-13":{"departure-view","stage-exits","stage-races","stage-view","deadline-race"},
                "J-08":{"enter-overlap","stage-overlap","stage-priority"},
                "J-10":{"stage-overlap","stage-view"},
                "P-01":prices | {"price-cost"},
                "P-02":prices | {"price-breaker"},
                "P-04":prices | {"price-breaker"},
                "P-05":{"market-view"}, "J-09":{"cancel-reply","cancel-open","late-order"}, "C-05":{"treasury"},
                "J-04":{"paired-view","paired-edges","keep-paired"},
                "T-08":{"paired-swaps","paired-edges","paired-view","paired-cost","keep-paired"},
                "T-09":{"paired-swaps","paired-edges","paired-view","paired-cost","keep-paired"},
                "D-03":{"profile-view","profile-api","keep-profile","profile-cost"},
                "D-21":{"direct-swaps","direct-view","direct-partial","direct-cost","direct-edge",
                        "keep-direct","scale-swaps"},
                "R-03":{"rollover","keep-rollover","keep-fills","conservation","execution","scale-orders","scale-swaps"},
                "R-02":{"exit-at-limit","deadline-race","exit-race","keep-mixed","conservation"}}
    # T-03 is only partially covered. Keep its tested wallet paths traceable
    # without inferring support for unimplemented pool or shield rules.
    required["T-03"] = STALL_SCENARIOS
    # Recovery with retained consent covers wallet orders only.
    required["D-06"] = CLOSURE_SCENARIOS | STAGED_REPLACEMENT_SCENARIOS | GUARD_SCENARIOS
    check(any(row["id"] == "D-06" and row["status"] == "partial" for row in cases),
          "D-06 requires a separate review of pool orders and recovery after local storage loss")
    # Guarded limit checks do not establish parity for the source's market
    # order mode, AMM or the real USD value of a ckUSDC unit.
    required["D-07"] = GUARD_SCENARIOS
    check(any(row["id"] == "D-07" and row["status"] == "partial" for row in cases),
          "D-07 requires a separate review of market orders and AMM freshness")
    for key in GUARD_ROWS:
        required[key] = required.get(key, set()) | {"guard-orders"}
    # These exercises cover cash movements only. They cannot qualify a financed
    # order, a loan or isolated-market enforcement.
    for key in POOL_ROWS:
        check(any(row["id"] == key and row["status"] == "partial" for row in cases),
              f"{key} requires a separate review of financed positions")
        required[key] = POOL_SCENARIOS if key == "M-01" else POOL_SCENARIOS - {"pool-cost"}
    # Keep the new paths traceable even while the case is under review.
    required["R-10"] = REPLACEMENT_SCENARIOS | {"maker-journey", "keep-rollover", "keep-guard"}
    if "R-10" in verified:
        review = reviewed["cases"]["R-10"]
        check(review["scenario"] == "keep-replacements"
              and review["test"] == "verification/keep-replacements.mjs#verify",
              "R-10 requires the replacement KEEP review")
    for row in cases:
        key = row["id"]
        if key not in verified and key not in POOL_ROWS and key not in ("D-06", "D-07", "R-10") \
                and not (key == "T-03" and "T-01" in verified):
            continue
        tests = row["test"].split(",")
        if key == "D-07":
            check({"verification/guard/guarded-trap.mjs#verify", "verification/guard/guarded-trap.mjs#control"}
                  <= set(tests), "Missing D-07 rollback scenario links")
        if key == "R-10":
            # The changed-rule run is a disposable variant, outside the ordinary candidate report.
            check("verification/replace-rule.mjs#verify" in tests, "Missing supporting record replace-rule")
        for task in required.get(key, ()):
            path = "verification/" + task + ".mjs"
            ref = observations["reports"].get(task, {})
            if key in ("R-10", "D-06", "J-10") or task in STALL_SCENARIOS | POOL_SCENARIOS | GUARD_SCENARIOS:
                linked = path + ("#verify" if task.startswith("keep-") else "#seed") in tests
            else:
                linked = any(t.startswith(path + "#") for t in tests)
            check(ref.get("scenario") == path and linked
                  and ref.get("sourceSha256") == digest(PROJECT / path)
                  and task in observations["journeys"], f"Missing or changed supporting record {task}")

    def rollback(label, field, suffix, scenario, trigger, sites, controls=("control",)):
        target = PROJECT / f"results/guard-{suffix}.json"
        check(digest(target) == reviewed[field], f"{label.capitalize()} evidence changed")
        proof = json.loads(target.read_text())
        build, reports = proof["identity"], proof["reports"]
        runner = observations["reports"][trigger]["runner"]
        script = {"seal": "verification/closure-trap.mjs", "guarded": "verification/guard/guarded-trap.mjs"}.get(
            scenario, f"verification/{scenario}-trap.mjs")
        supporting = {"verification/handles/rollback.py", "verification/closure/rollback.py",
                      "verification/pools/rollback.py", "verification/replacements/rollback.py",
                      "verification/stagedreplace/rollback.py", "verification/guard/rollback.py",
                      "verification/guard/PLAN.md", "verification/priceadmission/model/PriceAdmission.tla",
                      "verification/priceadmission/model/summary.json", script}
        if scenario != "paired":
            wrapper = {"limit":"decision", "handle":"cancel", "stall":"timeout"}.get(scenario, scenario)
            supporting.add(f"verification/guard/{wrapper}_rollback.py")
        if scenario == "stall":
            supporting.update(("verification/timeoutpolicy/TimeoutPolicy.tla",
                               "verification/stall/timeout_rollback.py",
                               "verification/stages/decision_rollback.py"))
        if scenario == "seal":
            supporting.update(("verification/admission/Admission.tla", "verification/closure/seal_rollback.py"))
        if scenario == "pool":
            supporting.update(("verification/pools/pool_rollback.py", "verification/poolfunding/PoolFunding.tla",
                               "verification/poolbounds/check.py", "verification/poolbounds/summary.json"))
        if scenario == "replace":
            supporting.update(("verification/replacements/replace_rollback.py",
                               "verification/replacement/INTEGRATION.md", "verification/replacementic/Replacement.tla",
                               "verification/replacementic/summary.json"))
        if scenario in ("restage", "guarded"):
            supporting.update(("verification/stagedreplace/restage_rollback.py",
                               "verification/stagedreplace/REFERENCE.md", "verification/stagedreplace/model/slots.py",
                               "verification/stagedreplace/model/StageReplace.tla",
                               "verification/stagedreplace/model/summary.json"))
        if scenario in ("pool", "seal", "replace", "restage", "guarded"):
            supporting.update(("verification/stages/decision_rollback.py", "verification/paired/rollback.py",
                               "verification/route/probe.py", "verification/staging/API.md",
                               "verification/staging/CONTRACT.md", "ledger-fixtures/release.json",
                               "ledger-fixtures/pin.mjs"))
        if scenario == "handle":
            supporting.add("verification/handles/cancel_rollback.py")
            supporting.update(("verification/orderhandles/OrderHandles.tla", "verification/orderhandles/INTEGRATION.md"))
        if scenario == "limit":
            supporting.add("verification/limits/decision_rollback.py")
            supporting.update(("verification/stagerest/StageRest.tla", "verification/stagerest/INTEGRATION.md"))
        check(build["manifest"] == observations["manifestSha256"]
              and build["wasm"] == observations["wasm"]
              and build["wire"] == wire_sha
              and build["localSources"] == inputs
              and proof["runner"] == runner
              and proof["diagnostics"] == [f"LOCAL_{scenario.upper()}_{name}" for name in sites]
              and set(reports) == {"trap", *controls}
              and all(r["status"] == "PASS" and r["pocketIc"]["sha256"] == runner
                      for r in reports.values())
              and all(reports[name]["assertionsPassed"] is True
                      and reports[name]["artifact"]["sha256"] == build["manifest"]
                      and reports[name]["installedWasmSha256"] == build["wasm"] for name in controls)
              and len(reports["trap"]["stages"]) == 1 and reports["trap"]["stages"][0]["verified"] is True
              and supporting <= build["inputs"].keys()
              and reports["trap"]["scenario"]["sha256"] == build["inputs"][script]
              and all(digest(PROJECT / name) == sha for name, sha in build["inputs"].items()),
              f"Missing or changed {label} support")
        return proof

    if "T-08" in verified:
        rollback("paired rollback", "stagesRollback", "rollback", "paired", "paired-edges",
                 ("COMPACTED", "SALE", "PURCHASE", "RECEIPT", "COMMITTED", "KILLED"), ("paid", "killed"))
    if verified.keys() & {"P-01", "P-02", "P-03", "P-04", "T-01"}:
        rollback("price rollback", "priceRollback", "price-traps", "price", "price-quorum",
                 ("QUORUM", "TIMEOUT", "ROTATION"))
    if verified.keys() & {"P-03", "T-06", "J-08", "J-13", "T-01"}:
        rollback("staged decision", "stageDecisionRollback", "stage-traps", "stage", "stage-races",
                 ("RELEASE", "BOOK", "RECEIPT", "LISTENER", "REPLY"))
    if "T-01" in verified:
        decision = rollback("limit decision", "limitDecisionRollback", "decision-traps", "limit", "limit-trade",
                            ("RELEASE", "ARCHIVE", "BOOK", "RECEIPT", "LISTENER", "REPLY"))
        cancellation = rollback("ID cancellation", "handleRollback", "cancel-traps", "handle", "handle-trade",
                                ("RESOLVED", "DRAFT", "WALLET", "BOOK", "LISTENER", "REPLY"))
        timeout = rollback("timeout decision", "timeoutRollback", "timeout-traps", "stall", "stall-trade",
                           [f"{kind}_{site}" for kind in ("FOK", "LIMIT")
                            for site in ("DRAFT", "BOOK", "LISTENER", "REPLY", "TIMER")])
        journeys = observations["journeys"]
        verify_handle_exits(journeys, cancellation["observations"])
        verify_stall(journeys, timeout["observations"])
        review = reviewed["cases"]["T-01"]
        check(review["scenario"] == "limit-trade" and review["test"] == "verification/limit-trade.mjs#seed",
              "T-01 requires the worked trade review")
        receipts = [observations["reports"][name] for name in limits]
        check(all(r["runner"] == decision["runner"] and r["submissions"] > 0
                  and re.fullmatch(r"[a-f0-9]{64}", r["receiptSha256"]) for r in receipts)
              and len({r["receiptSha256"] for r in receipts}) == len(receipts),
              "Missing, mixed or reused limit receipts")
        check_limit_outcomes(observations["journeys"], decision["observations"])
    seal = rollback("seal decision", "sealRollback", "seal-traps", "seal", "admission-order",
                    ("LIVE", "DRAFT", "APPLY", "LISTENER", "REPLY"))
    check_closure_model()
    check_receipts(observations, seal["runner"], "D-06", "closureReceipts", CLOSURE_SCENARIOS,
                   "keep-closure", "stall")
    check_closure_outcomes(observations["journeys"], seal)
    pool = rollback("pool decision", "poolRollback", "pool-traps", "pool", "pool-trade",
                    ("CREATE", "PLAN", "APPLY", "RECORDED", "RETURN", "REPLY"))
    check_pool_design()
    check_receipts(observations, pool["runner"], "pool", "poolReceipts", POOL_SCENARIOS,
                   "keep-pools", "closure")
    check_pool_outcomes(observations["journeys"], pool)
    replacement = rollback("replacement decision", "replacementRollback", "replace-traps", "replace", "replace-trade",
                           ("PLAN", "REFUSED", "REJECTED", "REPLY", "ARCHIVE", "SUCCESS", "RECORDED"))
    check_replacement_design()
    check_receipts(observations, replacement["runner"], "R-10", "replacementReceipts", REPLACEMENT_SCENARIOS,
                   "keep-replacements", "pools")
    check_replacement_outcomes(observations["journeys"], replacement)
    check_replacement_rule(observations, reviewed, replacement["runner"])
    restage = rollback("staged replacement", "stagedReplacementRollback", "restage-traps", "restage",
                       "stage-replace-trade", ("PLAN", "COMPACT", "PARKED", "RECORDED", "REFUSED", "REJECTED", "REPLY"))
    check_staged_replacement_design()
    check_receipts(observations, restage["runner"], "D-06 staged", "stagedReplacementReceipts",
                   STAGED_REPLACEMENT_SCENARIOS, "keep-stage-replace", "replacements")
    check_staged_replacement_outcomes(observations["journeys"], restage)
    guarded = rollback("guarded replacement", "guardedReplacementRollback", "guarded-traps", "guarded",
                       "guard-trade", ("PLAN", "COMPACT", "PARKED", "RECORDED", "REFUSED", "REJECTED", "REPLY"))
    check_guard_design()
    check_receipts(observations, guarded["runner"], "D-07", "guardReceipts", GUARD_SCENARIOS,
                   "keep-guard", "staged-replace")
    check_guard_outcomes(observations["journeys"], guarded)
    check("J-10" in verified, "Missing J-10 accessibility review")
    check_accessibility(observations, reviewed, verified["J-10"], restage["runner"])
    for key, review in reviewed["cases"].items():
        report = observations["reports"][review["scenario"]]
        check(review["test"] in verified[key]["test"].split(",") and review["decision"].strip()
              and digest(PROJECT / report["scenario"]) == report["sourceSha256"],
              f"Missing or changed reviewed case {key}")


def check_accessibility(observations, reviewed, row, runner):
    """Bind the keyboard desk and the separate assistive client to the same installed image."""
    review = reviewed["cases"]["J-10"]
    live = "verification/accessibility/events.mjs#seed"
    anchors = {live, "exchange/client/installed.mjs#exercise", "exchange/client/accessibility.mjs#verifyA11y",
               "exchange/client/session-check.mjs#verifySession"}
    check(review["scenario"] == "desk" and review["test"] == live
          and anchors <= set(row["test"].split(",")), "Missing J-10 desk or assistive test")
    report = observations["reports"]["desk"]
    desk = observations["journeys"]["desk"]
    check(report["scenario"] == "exchange/test/desk.mjs" and report["runner"] == runner
          and type(report["submissions"]) is int and report["submissions"] > 0
          and re.fullmatch(r"[a-f0-9]{64}", report["receiptSha256"])
          and sum(r["receiptSha256"] == report["receiptSha256"] for r in observations["reports"].values()) == 1
          and desk["journey"] == "Local ICRC desk" and desk["widths"] == [320, 375, 720, 1024, 1366]
          and desk["keyboardReview"] is True and desk["keyboardTrade"] is True,
          "Incomplete J-10 keyboard desk evidence")
    path = PROJECT / "results/guard-accessibility.json"
    raw = path.read_bytes() if path.is_file() else None
    check(raw is not None and reviewed.get("accessibility") == hashlib.sha256(raw).hexdigest(),
          "Missing or changed J-10 accessibility evidence")
    validator = "verification/accessibility/check.py"
    try:
        data = json.loads(raw)
        check(data["inputs"][validator] == hashlib.sha256((PROJECT / validator).read_bytes()).hexdigest(),
              "Changed speech validator")
        validate = runpy.run_path(str(PROJECT / validator))["validate"]
        validate(data, observations["manifestSha256"], observations["wasm"], runner)
    except (ValueError, KeyError, TypeError, IndexError) as error:
        raise ValueError(f"Invalid J-10 accessibility evidence — {error}") from error


def record(**fields):
    return dict(k="record", fields=[dict(name=k, value=v) for k, v in fields.items()])


def resolve(wire, value, depth=0):
    """Follow Wire references without depending on generated TypeN numbers."""
    check(depth <= 32, "Invalid Wire type depth")
    if isinstance(value, list):
        return [resolve(wire, item, depth + 1) for item in value]
    if isinstance(value, dict):
        if value.get("k") == "ref":
            check(value.keys() == {"k", "name"} and value["name"] in wire["types"], "Invalid Wire type")
            return resolve(wire, wire["types"][value["name"]], depth + 1)
        return {k: resolve(wire, v, depth + 1) for k, v in value.items()}
    return value


def check_guard_interface(wire):
    """Keep legacy replay methods available alongside the explicit rule 2 approvals."""
    root = PROJECT / "exchange/artifacts/staged-replace"
    prior = (root / "exchange.wire.json").read_bytes()
    check(hashlib.sha256(prior).hexdigest() == "2acab7468929c65e179737e7d07021b5912b7c798ab017d20c21177c3abdd373"
          and hashlib.sha256((root / "exchange.manifest.json").read_bytes()).hexdigest()
          == "03645db9798638c04abc0e27b2c0eaf8d09aed2bc492b46ff1624e637201d558"
          and hashlib.sha256((root / "exchange.wasm").read_bytes()).hexdigest()
          == "c0cac23f5c4fffd94ddbc406cd402f66f9527b76616b3fec712500217fb43977",
          "Changed D-07 price guard predecessor")
    previous = json.loads(prior)
    check_staged_replacement_interface(previous)
    u8, u64, u128 = (dict(k="u", bits=bits) for bits in (8, 64, 128))
    flag = dict(k="bool")
    quote = record(code=u8, rule=u8, asset=u8, side=u8, price=u128, epoch=u64, round=u64, mark=u128,
                   touch=u128, observed_ns=u64, applied_ns=u64, source=u8, now_ns=u64, conversion=u8)
    approval = [u64, u128, u128]  # round, mark and best opposing price
    signatures = {
        "enable_test_price_guard": ("begin_prices", [u64], u8),
        "price_guard": ("stage_replacement", [u8, u8, u128], quote),
        "guard_evidence": ("stage_replacement", [u64], quote),
        "replace_guarded": ("replace_order", [u64, u64, u8, u8, u128, u128, u64, u64, *approval], None),
        "replace_with_stage_guarded": ("replace_with_stage",
                                       [u64, u64, flag, u64, u8, u8, u128, u128, u64, u64, flag, *approval], None),
    }
    check_extension("D-07 price guard", wire, previous, signatures)


def check_staged_replacement_interface(wire):
    """Keep the original private receipt and require an explicit phase and public or private parent ID."""
    root = PROJECT / "exchange/artifacts/replacements"
    prior = (root / "exchange.wire.json").read_bytes()
    check(hashlib.sha256(prior).hexdigest() == "3b663d47f1a13dcabd259d55f16c9f026abdc0afcf0aa089c7625705d1841e96"
          and hashlib.sha256((root / "exchange.manifest.json").read_bytes()).hexdigest()
          == "c1265584c21080c7359e6533445953a37da613f5ca3aa17b7340d1ad95e1c18d"
          and hashlib.sha256((root / "exchange.wasm").read_bytes()).hexdigest()
          == "69d57c17326a6efe5940ec40dccaa2eb17f1bd5f373e9f7189a316999cee2345",
          "Changed D-06 staged predecessor")
    previous = json.loads(prior)
    check_replacement_interface(previous)
    u8, u64, u128 = (dict(k="u", bits=bits) for bits in (8, 64, 128))
    flag = dict(k="bool")
    receipt = record(code=u8, cancelled=flag, parked=flag, key=u64, rule=u8, old_key=u64, parent_id=u64,
                     waiting=flag, asset=u8, side=u8, amount=u128, price=u128, epoch=u64, deadline_ns=u64,
                     extended=flag, sequence=u64, revision=u64, when_ns=u64)
    signatures = {
        "replace_with_stage": ("replace_order", [u64, u64, flag, u64, u8, u8, u128, u128, u64, u64, flag], receipt),
        "stage_replacement": ("replacement_receipt", [u64], receipt),
    }
    check_extension("D-06 staged", wire, previous, signatures)


def check_extension(label, wire, previous, signatures):
    """A missing response override means the earlier method's exact result type must be reused."""
    current = {row["name"]: row for row in wire["methods"]}
    old = {row["name"]: row for row in previous["methods"]}
    check(len(wire["methods"]) == len(old) + len(signatures) and current.keys() == old.keys() | signatures.keys(),
          f"Incomplete {label} interface")
    check(wire.keys() == previous.keys() and "Action" in wire["types"]
          and all(resolve(wire, wire[k]) == resolve(previous, previous[k]) for k in wire.keys() - {"methods", "types"})
          and resolve(wire, wire["types"]["Action"]) == resolve(previous, previous["types"]["Action"]),
          f"{label} constructor or journal format changed")
    check(all(resolve(wire, current[name]) == resolve(previous, row) for name, row in old.items()),
          "Earlier order or custody interface changed")
    for name, (source, args, response) in signatures.items():
        template = resolve(previous, old[source])
        expected = dict(template, name=name, request=dict(template["request"], items=args))
        if response is not None:
            expected["response"] = dict(template["response"], items=[response])
        check(resolve(wire, current[name]) == expected, f"Mismatched {label} signature for {name}")


def check_replacement_interface(wire):
    """Keep the original update, return the outcome of both decisions to the caller only."""
    path = PROJECT / "exchange/artifacts/pools/exchange.wire.json"
    prior = path.read_bytes()
    check(hashlib.sha256(prior).hexdigest() == "a934873497f56708455a47b340a143ada3bbe8671552004e605b62c8e19f7c62",
          "Changed R-10 predecessor interface")
    previous = json.loads(prior)
    check_pool_interface(previous)
    current = {row["name"]: row for row in wire["methods"]}
    old = {row["name"]: row for row in previous["methods"]}
    check(len(wire["methods"]) == 82 and current.keys() == old.keys() | {"replacement_receipt"},
          "Incomplete R-10 interface")
    check(wire.keys() == previous.keys() and "Action" in wire["types"]
          and all(resolve(wire, wire[k]) == resolve(previous, previous[k]) for k in wire.keys() - {"methods", "types"})
          and resolve(wire, wire["types"]["Action"]) == resolve(previous, previous["types"]["Action"]),
          "R-10 constructor or journal format changed")
    check(all(resolve(wire, current[name]) == resolve(previous, row) for name, row in old.items()),
          "Earlier order or custody interface changed")
    u8, u64, u128 = (dict(k="u", bits=bits) for bits in (8, 64, 128))
    flag = dict(k="bool")
    receipt = record(code=u8, cancelled=flag, placed=flag, key=u64, rule=u8, old_key=u64, asset=u8,
                     side=u8, amount=u128, price=u128, deadline_ns=u64, revision=u64, when_ns=u64)
    # The existing private pool lookup has the exact caller/key request and reply limits.
    template = resolve(previous, old["pool_receipt"])
    expected = dict(template, name="replacement_receipt", response=dict(template["response"], items=[receipt]))
    check(resolve(wire, current["replacement_receipt"]) == expected, "Mismatched R-10 receipt signature")


def check_pool_interface(wire):
    """Only the caller supplies authority. Keep exact atom quantities and original balance receipts."""
    u8, u64, u128 = (dict(k="u", bits=bits) for bits in (8, 64, 128))
    text, flag = dict(k="text"), dict(k="bool")
    pool = record(pool_id=u64, name=text, isolated=flag, cash=u128, revision=u64)
    wallet = record(code=u8, revision=u64, free=u128, held=u128, locked=u128, cash=u128,
                    pools=dict(k="list", item=pool))
    receipt = record(code=u8, op=u8, key=u64, pool_id=u64, name=text, isolated=flag, amount=u128,
                     wallet_after=u128, cash_after=u128, revision=u64, when_ns=u64)
    methods = {
        "pool_account": ("query", [], wallet),
        "pool_receipt": ("query", [u64], receipt),
        "create_pool": ("update", [u64, text, flag], receipt),
        "fund_pool": ("update", [u64, u64, u128], receipt),
        "return_pool_cash": ("update", [u64, u64, u128], receipt),
        "close_unused_pool_key": ("update", [u64], receipt),
    }
    current = {row["name"]: row for row in wire["methods"]}
    path = PROJECT / "exchange/artifacts/closure/exchange.wire.json"
    prior = json.loads(path.with_name("exchange.manifest.json").read_text())
    check([o["sha256"] for o in prior["outputs"] if Path(o["path"]).name == path.name]
          == [hashlib.sha256(path.read_bytes()).hexdigest()], "Earlier interface evidence changed")
    previous = json.loads(path.read_text())
    old = {row["name"]: row for row in previous["methods"]}
    check(len(old) == 75 and len(wire["methods"]) == 81 and current.keys() == old.keys() | methods.keys(),
          "Incomplete pool interface")
    check(all(resolve(wire, current[name]) == resolve(previous, row) for name, row in old.items()),
          "Earlier order or custody interface changed")
    for name, (mode, args, response) in methods.items():
        template = dict(k="extension-tuple", extensions=[], projected=True)
        row = current[name]
        check(row["mode"] == mode and row["request"] == dict(template, items=args)
              and resolve(wire, row["response"]) == dict(template, items=[response]),
              f"Mismatched pool signature for {name}")


def check_closure_interface(wire):
    """Keep the original order's authorization and the returned ticket separate."""
    names = {"order", "order_recovery", "close_unused_order"}
    methods = [m for m in wire["methods"] if m["name"] in names]
    check(len(methods) == 3 and {m["name"] for m in methods} == names, "Incomplete D-06 interface")
    order, read, close = (next(m for m in methods if m["name"] == name)
                          for name in ("order", "order_recovery", "close_unused_order"))
    u8, u64, u128 = (dict(k="u", bits=bits) for bits in (8, 64, 128))
    request = dict(k="extension-tuple", extensions=[], projected=True,
                   items=[u8, u64, u8, u128, u128, u8, u64])
    check(order["mode"] == close["mode"] == "update"
          and order["request"] == close["request"] == request
          and read == dict(close, name="order_recovery", mode="query"),
          "Mismatched D-06 authorization signature")

    ticket = record(id=u64, route_peer=u64, key=u64, side=u8, kind=u8, status=u8, amount=u128,
                    price=u128, filled=u128, remaining=u128, gross=u128, fee=u128, held=u128,
                    created_ns=u64, deadline_ns=u64)
    decision = record(code=u8, state=u8, asset=u8, key=u64, side=u8, amount=u128, price=u128,
                      kind=u8, deadline_ns=u64, revision=u64, order=dict(k="option", item=ticket))
    check(resolve(wire, close["response"]) == dict(request, items=[decision]), "Mismatched D-06 decision signature")


def check_closure_model():
    """Require each modeled outcome and its deliberate faults, including lost responses."""
    check_model("D-06", "admission", "Admission", "AdmissionSafety", 1596, 10, 18)


def check_pool_design():
    """Keep the IC traces and the arithmetic for reserving a last return tied to the checked design."""
    check_model("pool", "poolfunding", "PoolFunding", "PoolSafety", 305, 9, 26)
    bounds = json.loads((PROJECT / "verification/poolbounds/summary.json").read_text())
    inputs = {"verification/poolbounds/check.py", "exchange/src/state.rs", "exchange/src/history.rs",
              "exchange/src/engine.rs", "exchange/src/spot/units.rs"}
    obligations = {"last_return", "first_funding", "ordinary", "protected_write", "all_returns", "floor",
                   "fund", "return", "deposit_ceiling"}
    check(bounds["scope"] == "Conditional debt-free pool design, no deployed correspondence"
          and bounds["parameters"] == dict(seats=16, pools=1024, journal=65536, legacy=1024,
                                          depositRows=48, ceiling=str(48 * 10**25), wallet=str(10**28))
          and bounds["inputs"] == {p: hashlib.sha256((PROJECT / p).read_bytes()).hexdigest() for p in inputs}
          and bounds["obligations"].keys() == obligations
          and all(re.fullmatch("[0-9a-f]{64}", digest) for digest in bounds["obligations"].values()),
          "Incomplete pool capacity evidence")


def check_replacement_design():
    """Do not retrofit successor receipts into unsupported legacy cancellations."""
    folder = PROJECT / "verification/replacement"
    pins = {
        "check.py": "8ff703c74ffdb76b24dad7c38bce5dff38063f307a98d59baa9d8b595c05fd5a",
        "keep.mjs": "786989ec47d400f96299cfaf06ef1d52cf4a6e861c8b6b564778b6e06bdb9a67",
        "keep.json": "02d6585c4f948f97a68f7b4cda39c7f630062b0bc95d5fdc6afc462262b9e7fb",
    }
    check(all(hashlib.sha256((folder / f).read_bytes()).hexdigest() == sha for f, sha in pins.items()),
          "Changed legacy R-10 characterization")
    legacy = runpy.run_path(str(folder / "check.py"))
    legacy["check"](json.loads((folder / "keep.json").read_text()))
    check_model("R-10", "replacementic", "Replacement", "ReplacementSafety", 268, 22, 29, install=True)
    # Keep the no-extra-timer measurements tied to the reviewed clock proof
    # and its source boundary. The release gate reruns Z3 separately.
    wake = (PROJECT / "verification/replacementwake/summary.json").read_bytes()
    check(hashlib.sha256(wake).hexdigest() == "996ff742ed953737846fa906f1c2bd8496cf934d4b91c3d732cec6fd11b35e78",
          "Changed R-10 timer obligations")
    timing = json.loads(wake)
    check(timing["witnesses"] == timing["controls"] == len(timing["obligations"]) == 12
          and {"price_24", "price_25", "price_26"} <= timing["obligations"].keys()
          and all(hashlib.sha256((PROJECT / name).read_bytes()).hexdigest() == sha
                  for name, sha in timing["inputs"].items()), "Changed R-10 timer inputs")


def check_staged_replacement_design():
    """Include the IC clock, upgrade and queue projection checks used by staged replacements."""
    directory = PROJECT / "verification/stagedreplace/model"
    check(hashlib.sha256((directory / "slots.py").read_bytes()).hexdigest()
          == "824974d52d2618a3d65f46dfe8941550b7bee7b470d1a2828e0048da9d1160e8",
          "Changed D-06 queue projection")
    check_model("D-06 staged", "stagedreplace/model", "StageReplace", "StageReplaceSafety",
                84, 20, 30, install=True, clock=True,
                pin="78d76c79724f6f6481cde72ce2835d37285c0132503aa70a89fcf7fcb8ef503a")
    check_model("D-06 phase", "stagedreplace/phase", "Phase", "PhaseSafety", 108, 21, 33, clock=True,
                pin="f6e0f62e017b9a0c66b8a029c4610d8ff2b8e75ead69ad0dcd38e116bc07c681")
    check_model("D-06 exit", "stagedreplace/exit", "Exit", "ExitSafety", 74, 9, 20, clock=True,
                pin="0e76d0ed45ee8e517d75454fe98697206504c5e7bc3dc90cb2e5965492c39d83")


def check_guard_design():
    """Keep admission and activation separate. Both model checks are design-only."""
    root = PROJECT / "verification"
    admission = root / "priceadmission/model"
    activation = root / "guard/activation"
    comparison = root / "priceadmission/motoko"

    def digest(path):
        return hashlib.sha256(path.read_bytes()).hexdigest()

    def pinned(folder, filename, expected):
        raw = (folder / filename).read_bytes()
        check(hashlib.sha256(raw).hexdigest() == expected, f"Changed D-07 evidence in {folder.name}/{filename}")
        return json.loads(raw)

    prices = pinned(admission, "summary.json", "5dc984ec1fec2fcc7d73659c1191c662c83381b269f72877aa0fa1132c9674a1")
    profile = pinned(activation, "summary.json", "dc6fb1181a4461d3cafc5c6ca85c52dd0a699bffc3408a3992e6c72db8be9793")
    replay = pinned(comparison, "replay.json", "fb8d084b2b341d32229340a02aa4ff0e949fdcef03f6862cf897b5c2b2e758be")
    # The release gate reruns the RSX checks and the compiled predicate
    # comparison. Here their runners must still be the reviewed inputs.
    inputs = {
        "guard/bands.py": "1ff48b174fa6614ad08ae0baceb8638339ca59a0c51dc8586f406d18875bd78c",
        "priceadmission/model/native_units.py": "93ff8cce3fed0961ff9836bfed4dc3c7441ab19dac7eac252fb70d2eefdac1b8",
        "priceadmission/model/rehearse.sh": "3d18e041445107b1d3485a0c0f423d7b09fd56542c18972985003ea7a7970ec1",
        "priceadmission/model/verification.toml": "b682b97ac28099d590844b05bddb19d1c7c63985c9e050f9ef41c9bbb4f81a1a",
    }
    check(all(digest(root / path) == sha for path, sha in inputs.items()), "Changed D-07 price check")
    model = prices["model"]
    check(prices["target"] == profile["target"] == "ic" and prices["jar"] == profile["jar"]
          and prices["cli"] == profile["cli"] == "cdk-rsx-cli 0.1.5"
          and prices["property"] == "PriceAdmissionSafety" and model["outcome"] == "bounded"
          and model["distinctStates"] == 90 and len(model["witnesses"]) == 27 and len(prices["controls"]) == 37
          and model["modules"]["PriceAdmission"] == digest(admission / "PriceAdmission.tla")
          and model["config"] == digest(admission / "PriceAdmission.cfg")
          and prices["runner"] == digest(admission / "check.py")
          and prices["arithmetic"]["runner"] == digest(admission / "boundaries.py")
          and prices["arithmetic"]["cases"] == 330_752, "Incomplete D-07 admission model")
    check(profile["property"] == "GuardActivationSafety" and profile["status"] == "design-checked"
          and profile["implementation"] == "unresolved" and profile["distinctStates"] == 347
          and len(profile["witnesses"]) == 20 and len(profile["controls"]) == 15
          and profile["modules"].keys() == {"ICClock", "ICIngress", "ICRules", "ICInstall", "ICManagement",
                                        "Rechain", "GuardActivation"}
          and all(profile["modules"][m] == h for m, h in model["modules"].items() if m != "PriceAdmission")
          and all(profile["inputs"]["proof/" + name] == digest(activation / name)
                  for name in ("GuardActivation.cfg", "GuardActivation.tla", "verification.toml"))
          and all(digest(activation / name) == h for name, h in profile["runner"].items()),
          "Incomplete D-07 activation model")
    check(replay["verdicts"]["bypass"] == 10 and replay["history"] + replay["samples"] == 1_524
          and len(replay["controls"]) == 10
          and all(digest((admission if name == "boundaries.py" else comparison) / name) == h
                  for name, h in replay["inputs"].items()), "Changed D-07 Motoko comparison")


def check_replacement_rule(observations, reviewed, runner):
    """KEEP under the same pricing rule cannot establish replay under a changed rule."""
    data = (PROJECT / "results/guard-rule.json").read_bytes()
    check(hashlib.sha256(data).hexdigest() == reviewed["replacementRule"], "R-10 rule evidence changed")
    report = json.loads(data)
    validator = runpy.run_path(str(PROJECT / "verification/guard/rule.py"))
    try:
        summary = validator["check"](report)
    except (ValueError, KeyError, TypeError, IndexError) as error:
        raise ValueError(f"Invalid R-10 rule evidence — {error}") from error
    expected = dict(manifest=observations["manifestSha256"], wasm=observations["wasm"], runner=runner,
                    changedWasm=summary["changedWasm"], rule1=[0, 6], rule3=[5, 0], unchanged=[0, 0],
                    payout="500000", ledgers=5)
    check(re.fullmatch(r"[a-f0-9]{64}", summary["changedWasm"]) and summary["changedWasm"] != expected["wasm"]
          and json.dumps(summary, sort_keys=True) == json.dumps(expected, sort_keys=True)
          == json.dumps(report["summary"], sort_keys=True), "Mismatched R-10 rule outputs")


def check_model(label, folder, module_name, invariant, states, traces, controls, *,
                install=False, clock=False, pin=None):
    directory = PROJECT / "verification" / folder
    saved = (directory / "summary.json").read_text()
    summary = json.loads(saved)
    check(summary["runner"] == hashlib.sha256((directory / "check.py").read_bytes()).hexdigest(),
          f"Incomplete {label} model evidence, changed runner")
    reviewed = runpy.run_path(str(directory / "check.py"))
    module = (directory / f"{module_name}.tla").read_bytes()
    cfg = (directory / f"{module_name}.cfg").read_bytes()
    model = summary["model"]
    witnesses = re.findall(r"^(Never\w+) ==", module.decode(), re.M)
    faults = set(re.findall(r'Fault [=#] "(\w+)"', module.decode()))
    required = {"ICIngress", "ICRules", "Rechain"}
    if install:
        required.add("ICInstall")
    fault_sites = reviewed["FAULTS"]
    if clock:
        required.add("ICClock")
        # These runners check the full sequence and save the last action in the compact summary.
        check(tuple(reviewed["TRACES"]) == fault_sites, f"Changed {label} control traces")
        fault_sites = {name: steps[-1] for name, steps in reviewed["TRACES"].items()}
    check(summary["target"] == "ic" and summary["property"] == invariant
          and summary["cli"] == "cdk-rsx-cli 0.1.5" and summary["jar"] == reviewed["JAR_HASH"]
          and model["config"] == hashlib.sha256(cfg).hexdigest()
          and reviewed["SDK"].keys() == required
          and model["modules"] == {**reviewed["SDK"], module_name: hashlib.sha256(module).hexdigest()}
          and model["outcome"] == "bounded" and model["distinctStates"] == states
          and model["witnesses"] == witnesses == list(reviewed["WITNESSES"]) and len(set(witnesses)) == traces
          and len(faults) == controls and summary["controls"].keys() == faults == fault_sites.keys()
          and all(row["refuted"] == invariant and row["at"] == fault_sites[fault]
                  and row["config"] == hashlib.sha256(cfg.replace(b'"none"', f'"{fault}"'.encode())).hexdigest()
                  for fault, row in summary["controls"].items())
          and (pin is None or hashlib.sha256(saved.encode()).hexdigest() == pin),
          f"Incomplete {label} model evidence")


def check_receipts(observations, runner, label, key, required, upgrade, predecessor):
    """Bind the supporting receipts to the actual scenario, simulator, Wasm and KEEP path."""
    receipts = observations[key]
    reports = observations["reports"]
    check(receipts.keys() == required, f"Missing or unexpected {label} receipts")
    check(all(report["runner"] == runner for report in reports.values()), f"Mixed {label} simulators")
    hashes = Counter(row["receiptSha256"] for row in reports.values())
    manifest, wasm = observations["manifestSha256"], observations["wasm"]
    for task, encoded in receipts.items():
        report = reports[task]
        receipt = json.loads(encoded)
        sha = hashlib.sha256(encoded.encode()).hexdigest()
        check(sha == report["receiptSha256"] and hashes[sha] == 1
              and receipt["status"] == "PASS"
              and receipt["scenario"]["sha256"] == report["sourceSha256"]
              and Path(receipt["scenario"]["path"]).parts[-2:] == ("verification", task + ".mjs")
              and receipt["scenario"]["bytes"] == (PROJECT / report["scenario"]).stat().st_size
              and receipt["pocketIc"]["sha256"] == report["runner"] == runner
              and type(report["submissions"]) is int and report["submissions"] > 0
              and type(receipt["ticks"]["submitted"]) is int
              and receipt["ticks"]["submitted"] == report["submissions"]
              and type(receipt["ticks"]["asynchronous"]) is int
              and type(receipt["ticks"]["completed"]) is int
              and receipt["ticks"]["asynchronous"] == receipt["ticks"]["completed"] >= 0,
              f"Missing, mixed or reused {label} receipt {task}")
        if task != upgrade:
            check(receipt["assertionsPassed"] is True and receipt["artifact"]["sha256"] == manifest
                  and receipt["installedWasmSha256"] == wasm, f"Wrong {label} image in {task}")
            continue
        prior = PROJECT / "exchange/artifacts" / predecessor
        baseline = hashlib.sha256((prior / "exchange.manifest.json").read_bytes()).hexdigest()
        before = hashlib.sha256((prior / "exchange.wasm").read_bytes()).hexdigest()
        stages = receipt["stages"]
        check(receipt["baseline"]["sha256"] == baseline and before != wasm
              and len(stages) == 2 and [s["check"] for s in stages] == observations["journeys"][task],
              f"Missing changed-image {label} KEEP")
        previous = receipt["baseline"]["path"]
        candidate = stages[0]["candidate"]
        compiler = stages[0]["preflight"]["candidate"]["compiler"]
        for step, stage in enumerate(stages, 1):
            flight = stage["preflight"]
            check(type(stage["step"]) is int and stage["step"] == step
                  and stage["verified"] is True and "rejection" not in stage
                  and stage["candidate"] == candidate and candidate["sha256"] == manifest
                  and flight["status"] == "compiler-policy-match"
                  and flight["baseline"]["manifest"] == previous
                  and flight["candidate"]["manifest"] == stage["candidate"]["path"]
                  and flight["baseline"]["compiler"] == flight["candidate"]["compiler"] == compiler
                  and compiler["scope"] == "compiler/wasm64-unknown-unknown"
                  and all(re.fullmatch(r"[a-f0-9]{64}", compiler[k]) for k in ("identity", "raw"))
                  and flight["baseline"]["wasm_sha256"] == before
                  and flight["candidate"]["wasm_sha256"] == wasm,
                  f"Mismatched {label} KEEP chain")
            previous, before = stage["candidate"]["path"], wasm


def check_staged_replacement_outcomes(journeys, restage):
    """Keep waiting, resting, preflight refusal and committed cancellation outcomes distinct."""
    def exact(actual, expected, label):
        check(json.dumps(actual, sort_keys=True) == json.dumps(expected, sort_keys=True),
              f"Incomplete D-06 staged {label}")

    exact(journeys["stage-replace-trade"], dict(journey="D-06", commitment=[14, 0, 14], busy=7,
          staleSelector=13, epochMismatch=10, refusals=[3, 6, 12], dispatch=["before", "equal", "after"],
          sides=["buy", "sell"], queue=[2, 3], partialAtoms="50000000", locks="1002000", pools="30000000",
          ledgers=5), "replacement decisions and races")
    exact(journeys["stage-replace-browser"], dict(journey="D-06", browserRestarts=1, replacements=2,
          lostReplies=2, refused=6, invalidReads=1, recovered=2, parked=1, changedTerms=2, finalFree="4990000",
          finalHeld="10010000", otherLocked="501000", unchangedLedgers=5), "desk recovery")
    exact(journeys["stage-replace-exit"], dict(journey="D-06", preDispatchLosses=1, emptyReads=3,
          browserRestarts=1, pending=True, withdrawals=1, lostPayoutReplies=1, paid="4999000",
          fee="1000", held="10010000", unchangedLedgers=4), "withdrawal during unresolved replacement")
    exact(journeys["stage-replace-sell"], dict(journey="D-06", parentReads=2, feeMismatchAtoms=1,
          blockedReviews=1, replacements=1, reviewedBase="50000000", releasedBase="40000000", finalFree="10000000",
          finalHeld="30000000", sellerProceeds="5995750", unchangedLedgers=5), "released sell and fee review")
    exact(journeys["keep-stage-replace"], [
          "Changed KEEP preserved two immediate receipts and a partial fill. After two lost replies the "
          "waiting replacement took fresh priority and the resting replacement recorded cancellation only.",
          "Repeated KEEP restored the expiry timer. Bo filled first and Alice rested. Returning 15 ckUSDC left "
          "the refusal final. Both clients agreed and one 0.5 ckUSDC payout reconciled across five ledgers."
          ], "KEEP outcomes")
    validator = PROJECT / "verification/stagedreplace/cost.py"
    check(hashlib.sha256(validator.read_bytes()).hexdigest()
          == "f67b43c9ee32f8ebaf6baaaac44802b3e8a4faed25b36ac47e6c3b2569574340",
          "Changed D-06 staged capacity validator")
    cost = runpy.run_path(str(validator))
    profile = cost["stage_replace_cost"](journeys["stage-replace-capacity"], check)
    totals = dict(journey="D-06", owners=2, waiting=128, positions=[1, 65, 128], released=64,
                  expiredWaiting=66, expiredResting=62, parked=7, refused=7, replayed=14,
                  earlySequence=140, finalFreeEach="64064002", lockedEach="501000", poolEach="15000000",
                  reserve="159130004", unchangedLedgers=5, ledgerCalls=0, timerSets=8, selfCalls=2)
    exact({name: profile[name] for name in totals}, totals, "queue and call counts")
    exact({name: [operation[k] for k in ("count", "timerSets", "selfCalls")]
           for name, operation in profile["byOperation"].items()},
          dict(parked=[7, 4, 1], refused=[7, 4, 1], replay=[14, 0, 0]), "profile coverage")
    check_replacement_rollback(restage, "D-06 staged", guarded=False)


def check_guard_outcomes(journeys, guarded):
    """Distinguish a changed approval from a price refusal that actually cancelled the parent."""
    def exact(name, expected):
        check(json.dumps(journeys[name], sort_keys=True) == json.dumps(expected, sort_keys=True),
              f"Incomplete D-07 outcomes in {name}")

    exact("guard-trade", dict(journey="D-06", rule=2, conversion=1, legacy=[23, 23], priceRefusals=[24, 25, 26],
                              funding=6, ageSeconds=[180, 181], replayed=6, fees="15000", ledgers=5))
    exact("guard-browser", dict(journey="D-06", rule=2, conversion=1, reviews=3, changedTouch=23, refused=26,
                                stale=22, parked=1, lostReplies=2, browserRestarts=1, invalidReads=1, recovered=2,
                                finalFree="19990000", filled="100000000", fees="15000", unchangedLedgers=5))
    exact("guard-orders", dict(rule=2, activationSources=[1, 2],
                               profiles=["enable_test_price_guard", "order", "maker_batch", "stage_fok", "stage_limit",
                                         "stage_stall_fok", "stage_stall_limit", "direct_swap", "cross_swap", "partial_swap"],
                               outboundCalls=0, staleAfterNs="180000000001", fills=7, feeAtoms="83998",
                               withdrawalAtoms="1003963000", payoutBlocks=1, ledgers=5))
    exact("keep-guard", [
        "Changed KEEP preserved three legacy decisions. Four fresh marks enabled the guard once. "
        "Two guarded successors and two price refusals retained their evidence.",
        "Repeated KEEP preserved the guard. Publisher rotation refunded one waiting hold. Both clients "
        "replayed decisions. Five ledgers reconciled a fresh-price fill and a payout during stale pricing."
    ])
    check_replacement_rollback(guarded, "D-07", guarded=True)


def check_replacement_rollback(proof, label, *, guarded):
    expected = dict(refused=6, successor=129, waiting=127, receipts=2, held=5_005_000, locked=501_000,
                    pooled=25_000_000, free=9_995_000, otherHeld=126_126_000, commits=2, ledgers=5)
    if guarded:
        expected.update(refused=24, evidence=2)
    check(json.dumps(proof["observations"], sort_keys=True) ==
          json.dumps(dict(control=expected, trap=expected), sort_keys=True), f"Incomplete {label} rollback")
    trap, control = proof["reports"]["trap"], proof["reports"]["control"]
    record = "price evidence" if guarded else "replacement receipts"
    refusal = "price refusal" if guarded else "refusal"
    check(trap["stages"][0]["check"] ==
          f"Seven traps preserved both wallets, the locked payout, funded pool, full queue, {record} "
          f"and Rechain tip. After KEEP one placement and one {refusal} left 127 staged limits and successor 129. "
          "All five ledger histories matched.", f"Incomplete {label} rollback stage")
    check(trap["pocketIc"] == control["pocketIc"]
          and all(type(r["ticks"]["submitted"]) is int and r["ticks"]["asynchronous"] == r["ticks"]["completed"] == 0
                  for r in (trap, control))
          and trap["ticks"]["submitted"] >= control["ticks"]["submitted"] + len(proof["diagnostics"]),
          f"Incomplete {label} rollback submissions")
    check_rollback_images(proof, label)


def check_replacement_outcomes(journeys, replacement):
    """Distinguish a missing request and an accepted cancellation with a refused successor."""
    def exact(actual, expected, label):
        check(json.dumps(actual, sort_keys=True) == json.dumps(expected, sort_keys=True),
              f"Incomplete R-10 {label}")

    exact(journeys["replace-trade"], dict(journey="R-10", schedules=["BSR", "BRS", "SBR", "SRB", "RBS", "RSB"],
          placed=4, refused=2, contending=2, preflight=7, retryId="4", business=[3, 12, 5, 6],
          pools="30000000", locks="1002000", restored="30000000", ledgers=5), "replacement decisions and races")
    exact(journeys["replace-browser"], dict(journey="R-10", browserRestarts=1, replacements=2, lostReplies=2,
          refused=6, invalidReads=1, recovered=2, placed=1, finalFree="4990000", finalHeld="10010000",
          otherLocked="501000", unchangedLedgers=5), "desk recovery")
    exact(journeys["keep-replacements"], [
          "Changed KEEP kept the legacy refusal unknown and its linked success replayable. Lost replies to a "
          "full-book replacement and a partial bid refusal produced one new ticket and two durable receipts.",
          "Repeated KEEP kept both outcomes after returning 15 ckUSDC from the pool. The original busy bid "
          "became order 133. Both clients agreed and a single 0.5 ckUSDC payout reconciled on all five ledgers."
          ], "KEEP outcomes")
    cost = runpy.run_path(str(PROJECT / "verification/replacements/cost.py"))
    profile = cost["replacement_cost"](journeys["replace-cost"], check)
    # No order in this profile introduces an earlier deadline. Follow-up
    # timer work must be absent, including on committed cancellations.
    totals = dict(windows=336, executions=336, updates=304, queries=32, sends=0, directSends=0,
                  externalSends=0, timerSets=0, timerDispatches=0)
    exact({name: profile[name] for name in totals}, totals, "timer and call counts")
    exact({name: operation["count"] for name, operation in profile["operations"].items()},
          dict(placed=126, compact=2, refused=128, replay=16, conflict=16, lookup=16, preflight=16, missing=16),
          "profile coverage")
    expected = dict(refused=6, successor=129, archived=2, receipts=2, held=5_005_000, locked=501_000,
                    pooled=25_000_000, free=9_995_000, otherHeld=126_126_000, commits=2, ledgers=5)
    exact(replacement["observations"], dict(control=expected, trap=expected), "rollback")
    trap, control = replacement["reports"]["trap"], replacement["reports"]["control"]
    exact(trap["stages"][0]["check"],
          "Seven traps preserved both wallets, the locked payout, funded pool, full book, "
          "replacement receipts, archive and Rechain tip. After KEEP one refusal and one placement "
          "left two archived parents and successor 129. All five ledger histories matched.", "rollback stage")
    check(trap["pocketIc"] == control["pocketIc"]
          and all(type(r["ticks"]["submitted"]) is int and r["ticks"]["asynchronous"] == r["ticks"]["completed"] == 0
                  for r in (trap, control))
          and trap["ticks"]["submitted"] >= control["ticks"]["submitted"] + len(replacement["diagnostics"]),
          "Incomplete R-10 rollback submissions")
    check_rollback_images(replacement, "R-10")


def check_pool_outcomes(journeys, pool):
    """Cash only. A replay may neither spend twice nor create a position."""
    def exact(actual, expected, label):
        check(json.dumps(actual, sort_keys=True) == json.dumps(expected, sort_keys=True),
              f"Incomplete pool {label}")

    exact(journeys["pool-trade"], dict(journeys=["J-05", "J-14", "M-01"],
          schedules=[[1, 2, 50_000_000], [2, 1, 1]], contests=["FP", "PF", "both"],
          lostReplies=2, walletAfter="200000000", cashAfter="50000000", held="7007000", locked="602000",
          concurrent=2, conflictingKeys=11, rejectedNames=13, pools=[64, 2], deficit="1",
          paid="249999001", remainingUSD="16609000", reconciled=5), "cash movements and races")
    exact(journeys["pool-browser"], dict(journey="J-14", created=2, poolId="3", lostFundingReplies=1,
          browserRestarts=1, alteredReceipts=1, staleReviews=1, missingPoolReads=1, pausedReturn=True,
          fundingWrites=1, returnWrites=1, openingOrders=0, freeAfter="200000000", funded="50000000",
          restored="250000000", held="4004000", otherLocked="501000", netPayout="49999000",
          unchangedLedgers=4), "browser consent and exit")
    exact(journeys["pool-missing"], dict(journey="J-14", absentFunding=2, closeRequests=2, lostClosure=1,
          browserRestarts=1, closed=1, existing=1, lateCode=10, priorCash="50000000", winnerCash="25000000",
          returnWrites=2, restored="250000000", held="4004000", otherLocked="501000", unchangedLedgers=5),
          "unused key closure and winning funding")
    exact(journeys["keep-pools"], [
          "Changed-image KEEP preserved a closure, partial bid, fill and payout lock. Alice funded pool 2 "
          "with 50 ckUSDC despite a lost reply. Bo funded pool 1 with all 9 and left one atom.",
          "Same-image KEEP retained three named pools and both owners’ receipts. Both returned their cash "
          "while paused. The old client cancelled the bid and paid out once. All five ledgers reconciled."
          ], "KEEP outcomes")
    costs = runpy.run_path(str(PROJECT / "verification/pools/cost.py"))
    costs["pool_cost"](journeys["pool-cost"], check)
    expected = dict(pool=2, next=3, funded=50_000_000, returned=50_000_000, free=250_000_000,
                    held=4_004_000, locked=501_000, otherCash=9_000_000, commits=4, closures=2, ledgers=5)
    exact(pool["observations"], dict(control=expected, trap=expected), "rollback")
    check_rollback_images(pool, "pool")


def check_closure_outcomes(journeys, seal):
    """A read cannot place an order. An explicit closure cannot unwind a prior trade."""
    def exact(actual, expected, label):
        # Reject booleans substituted for counts, even when Python True == 1.
        check(json.dumps(actual, sort_keys=True) == json.dumps(expected, sort_keys=True),
              f"Incomplete D-06 {label}")

    exact(journeys["maker-restart"], dict(journey="D-06", live=128, replacements=128,
          through=257, refusal=7, browserRestarts=1, orderSubmissions=1, statusChecks=2,
          capacityReturned=True, pending=True, finalHeld="0", unchangedLedgers=5), "initial refusal")
    hold = 10_000_000 + 10_000
    schedules = ["PSV", "PVS", "SPV", "SVP", "VPS", "VSP", "PVRS"]
    probes = 2 * 2 * 7  # Two callers, two operations, original or one of six changed terms.
    exact(journeys["admission-order"], dict(journey="D-06", schedules=schedules, sealed=5, placed=2,
          probes=probes * len(schedules), simultaneous=1, variants=8, partialGross="5000000",
          partialHeld=str(hold // 2), locked="1000000", unchangedLedgers=5), "placement and closure races")
    exact(journeys["admission-browser"], dict(journey="D-06", live=128, browserRestarts=1,
          orderSubmissions=2, lostOrderReplies=2, closeSubmissions=2, lostCloseReplies=1, sealed=1,
          existing=1, withdrawals=1, net=str(100_000_000 - 1000), winnerHeld=str(hold),
          unchangedLedgers=4), "browser consent and exit")
    exact(journeys["admission-exit"], dict(observations=[
          ["OPV",7,0], ["OVP",7,0], ["POV",7,0], ["PVO",6,0], ["VOP",0,6], ["VPO",6,0]],
          withdrawals=6, net=str(6 * (hold - 1000)), finalAlice="0",
          makerHeld=str(127 * hold), ledgerBlocks=15), "withdrawal competition")
    costs = runpy.run_path(str(PROJECT / "verification/closure/cost.py"))
    costs["closure_cost"](journeys["admission-cost"], check)
    expected = dict(key=135, existingKey=136, existingId=257, boId=135, held=hold, locked=1_000_000,
                    free=2_000_000_000 - hold - 1_000_000, commits=1, fills=0, ledgers=5, live=128,
                    probes=probes)
    exact(seal["observations"], dict(control=expected, trap=expected), "seal rollback")
    check_rollback_images(seal, "D-06")


def check_rollback_images(proof, label):
    """A disposable instrumented baseline and its clean control must be distinct."""
    trap, control = proof["reports"]["trap"], proof["reports"]["control"]
    stage = trap["stages"][0]
    flight = stage["preflight"]
    check(trap["ticks"]["submitted"] > control["ticks"]["submitted"] > 0
          and control["scenario"]["sha256"] == proof["identity"]["wrapper"]
          and stage["step"] == 1 and "rejection" not in stage
          and flight["status"] == "compiler-policy-match"
          and flight["baseline"]["compiler"] == flight["candidate"]["compiler"]
          and trap["baseline"]["sha256"] != stage["candidate"]["sha256"]
          and flight["baseline"]["wasm_sha256"] not in (flight["candidate"]["wasm_sha256"], proof["identity"]["wasm"])
          and all(proof["builds"][role] == dict(manifest=ref["sha256"], wasm=flight[role]["wasm_sha256"],
                                               wire=proof["identity"]["wire"])
                  for role, ref in [("baseline", trap["baseline"]), ("candidate", stage["candidate"])]),
          f"Mismatched {label} rollback images")
    fields = {k: v for k, v in proof.items() if k != "receiptSha256"}
    body = json.dumps(fields, sort_keys=True, separators=(",", ":")).encode()
    check(proof["receiptSha256"] == hashlib.sha256(body).hexdigest(), f"Mismatched {label} rollback receipt")


def check_limit_interface(methods):
    """A FOK-only image cannot exercise a separately authorized resting limit."""
    expected = {"stage_fok": "update", "stage_limit": "update", "cancel_stage": "update",
                "stage_detail": "query", "stage_list": "query", "protocol_fees": "query",
                "cancel_released": "update", "stage_stall_limit": "update", "stage_stall_fok": "update"}
    actual = [(m["name"], m["mode"]) for m in methods if m["name"] in expected]
    check(sorted(actual) == sorted(expected.items()), "Incomplete T-01 interface")
    by_name = {m["name"]: m for m in methods}
    for suffix in ("fok", "limit"):
        extended = "stage_stall_" + suffix
        check(by_name[extended] == dict(by_name["stage_" + suffix], name=extended),
              "Mismatched stall authorization signature")


def verify_stall(journeys, recovery):
    """Validate opt-in, inward E8 rounding and settlement even after a trap."""
    trade, race = journeys["stall-trade"], journeys["stall-race"]
    desk, load = journeys["stall-browser"], journeys["stall-capacity"]
    full = journeys["stall-sweep"]
    # Independent maker fee and priority fixture. The second pass omits
    # a self quote, an expired quote and one ask just above the collar.
    lots = [[102000,100000,98000][i % 3] for n in range(2) for i in range(127)
            if n == 0 or i not in (3, 58, 121)]
    check(full["orders"] == 256 and full["fills"] == len(lots) and full["unchangedLedgers"] == 5
          and full["gross"] == str(sum(lots))
          and full["maker"] == str(sum(g // 2000 for g in lots))
          and full["taker"] == str(sum(g // 1000 for g in lots))
          and full["vault"] == str(sum((g // 1000 + g // 2000) // 2 for g in lots))
          and full["heldThenReleased"] == str(3 * 102102)
          and len(full["profiles"]) == 2
          and all(p["sent"] == 0 and p["instructions"] > p["pageInstructions"] > 0
                  for p in full["profiles"]), "Incomplete stall sweep")
    mark = 1_000_000_049
    assets = {"ckBTC", "ckETH", "ICP", "ckSOL"}
    scenarios = {"no-mark", "dust", "tight-buy", "tight-sell", "fok-stall", "fok-short", "fok-full"}
    scenarios.update(asset + "-" + side for asset in assets for side in ("buy", "sell"))
    check(trade["journey"] == race["journey"] == desk["journey"] == "T-03"
          and all(row["unchangedLedgers"] == 5 for row in (trade, race, desk, load))
          and Counter(trade["markets"]) == Counter(assets) and Counter(trade["cases"]) == Counter(scenarios)
          and trade["partials"] == trade["selfCloses"] == 8 and trade["fills"] == 26
          and trade["markE8"] == str(mark)
          and trade["bidE8"] == str(mark * 102 // 100) and trade["askE8"] == str((mark * 98 + 99) // 100)
          and race["startOffsetsNs"] == race["ageOffsetsNs"] == race["deadlineOffsetsNs"] == [-1, 0, 1]
          and race["staged"] == 31 and race["serialSchedules"] == 18 and race["activeRefusals"] == 2
          and (race["serialFresh"], race["serialStall"], race["serialCancelled"]) == (4, 5, 9)
          and race["terminalCodes"] == [54, 55, 56]
          and all(race[k] is True for k in ("barrier", "timer", "tailPreserved"))
          and desk["submissions"] == 3 and desk["lostReplies"] == 2
          and desk["refundStatuses"] == [57, 35] and desk["mismatchedReceipts"] == desk["cancellations"] == 1
          and load["waiting"] == load["resting"] == 128 and load["revisionDelta"] == 261
          and load["cancelled"] == 2 and load["expired"] == 127
          and len(journeys["keep-stall"]) == 2
          and all(isinstance(row, str) and row.startswith(prefix) for row, prefix in zip(
              journeys["keep-stall"], ("Changed-image KEEP", "Same-image KEEP"))),
          "Incomplete stall observations")
    r = recovery["control"]
    check(r == recovery["trap"] and r["decisions"] == 2 and r["ledgers"] == 5
          and r["fills"] == r["cancellations"] == 1
          and (r["fokKey"], r["key"], r["orderId"]) == (40, 41, 2)
          and r["refunded"] == 12_012_000 and r["reserved"] == 24_024_000
          and all(str(r[k]) == desk[k] for k in ("submitted", "effective", "held"))
          and (r["submitted"], r["effective"], r["held"]) == (1_200_000_000, 1_020_000_000, 10_210_200)
          and r["gross"] == 10_150_000 and r["takerFee"] == 10_150 and r["makerFee"] == 5_075
          and r["improvement"] == r["reserved"] - r["held"] - r["gross"] - r["takerFee"] == 3_653_650
          and r["afterCancel"] == 250_000_000 - r["gross"] - r["takerFee"]
          and desk["cash"] == str(r["afterCancel"]) and desk["base"] == "100000000"
          and desk["fees"] == str(r["makerFee"] + r["takerFee"]),
          "Timeout rollback did not reproduce the browser settlement")


def verify_handle_exits(journeys, outcome):
    """Include the new exit in T-01 while broader T-03 parity remains incomplete."""
    trade, view = journeys["handle-trade"], journeys["handle-view"]
    load = journeys["handle-capacity"]
    check(trade["key"] == "41" and trade["orderId"] == trade["collisionKey"] == "3"
          and trade["protectedId"] == "1" and trade["schedules"] == len(trade["results"]) == 83
          and sum(r.get("rotated") is True for r in trade["results"]) == 36
          and trade["refusals"] == [1,1,5]+[8]*10
          and [r["name"] for r in trade["results"][:3]] == ["cancel_released", "cancel_stage", "cancel"]
          and all(r["free"] == "149900000" and r["held"] == "0" and r["fills"] == 1
                  for r in trade["results"][:3])
          and view["key"] == "9007199254740993" and view["orderId"] == view["decoyKey"] == "3"
          and view["staleReviews"] == view["tabs"] == view["cancellationsAttempted"] == 2
          and view["mismatchedReceipts"] == view["payoutAttempts"] == view["cancellationsDelivered"] == 1
          and view["returnedOnClose"] == "50550500" and view["decoyHeld"] == "1001000"
          and load["cancelled"] == 129 and load["fullRefusals"] == 4 and len(journeys["keep-handles"]) == 2
          and view["unchangedLedgers"] == trade["unchangedLedgers"] == load["unchangedLedgers"] == 5,
          "Incomplete single-order cancellation evidence")
    check(outcome["control"] == outcome["trap"], "ID cancellation rollback mismatch")
    outcome = outcome["control"]
    check(outcome["returned"] == 50550500 and outcome["heldAfter"] == 10010000
          and outcome["commits"] == 1 and outcome["fills"] == 2 and outcome["fees"] == 225750,
          "ID cancellation rollback mismatch")


def check_limit_outcomes(journeys, recovery):
    """Keep the original reserve, post-fill remainder and final exit distinct."""
    trade, view = journeys["limit-trade"], journeys["limit-view"]
    priority, capacity = journeys["limit-priority"], journeys["limit-capacity"]
    check(trade["journey"] == priority["journey"] == view["journey"] == "T-01"
          and trade["dispatchOffsetsNs"] == [-1_000_000_000, 0, 1_000_000_000]
          and trade["originalHold"] == "202202000"
          and trade["residualHold"] == view["holdAfterRelease"] == "101101000"
          and trade["partialFree"] == "48799000"
          and trade["schedules"] == len(trade["results"]) == 11
          and view["holdAfterSale"] == "50550500" and view["lostReplies"] == 2
          and len(priority["directions"]) == 8
          and capacity["waiting"] == capacity["resting"] == capacity["expired"] == 128
          and all(row["unchangedLedgers"] == 5 for row in (trade, view, priority, capacity))
          and len(journeys["keep-limits"]) == 2, "Incomplete T-01 installed observations")
    result = recovery["control"]
    check(result == recovery["trap"] and result["reserved"] == 202_202_000
          and result["held"] == 101_101_000 and result["afterCancel"] == 149_900_000
          and result["retired"] == 127 and result["ledgers"] == 5
          and result["fills"] == result["decisions"] == result["cancellations"] == 1,
          "T-01 rollback did not reproduce the clean remainder and exit")


def records(path, fields):
    with (HERE / path).open(encoding="utf-8", newline="") as src:
        reader = csv.DictReader(src, delimiter="\t")
        check(reader.fieldnames == fields.split(), f"Unexpected header in {path}")
        for row in reader:
            check(None not in row and all(v and v == v.strip() for v in row.values()),
                  f"Empty, untrimmed or extra cell in {path}:{reader.line_num}")
            yield row


def published_methods(source, actor):
    """Match only method declarations in these three generated files.

    Generated methods are aligned at one indentation. Variants inside result
    types have semicolons too, so determine mode at the end of each declaration.
    """
    prefix = " service {" if actor == "archive" else "service : {"
    indent = "   " if actor == "archive" else "  "
    start = source.index("\n" + prefix + "\n") + 1
    end = source.index("\n" + indent[:-2] + "}", start)
    head = re.compile(r"^" + indent + r"(\w+): \(", re.M)
    found = list(head.finditer(source, start, end))
    counts = Counter()
    for i, method in enumerate(found):
        stop = found[i + 1].start() if i + 1 < len(found) else end
        declaration = source[method.start():stop].strip()
        match = re.search(r"\)(?: (query|composite_query))?;$", declaration)
        check(match, f"Unexpected method syntax in {actor}.{method[1]}")
        mode = match[1] or "update"
        counts[mode] += 1
        yield mode, method[1], 1 + source.count("\n", 0, method.start())
    check(counts == INTERFACES[actor], f"{actor} method counts changed to {counts}")


def surfaces(upstream):
    def read(name):
        return (upstream / name).read_text(encoding="utf-8")

    for actor in INTERFACES:
        path = f"candid/{actor}.did"
        for mode, name, line in published_methods(read(path), actor):
            yield path, line, mode, name

    # The simulation actor has no published .did at this revision.
    for i, text in enumerate(read(ARB).splitlines(), 1):
        method = re.match(r"  public (query|shared \(msg\)) func (\w+)\(", text)
        if method:
            yield ARB, i, "query" if method[1] == "query" else "update", method[2]

    lists = {"VALID_TABS": "tab", "ACCT_TABS": "account", "STATS_TABS": "platform"}
    maps = {"ROUTE_TO_TAB": "route", "ROUTE_ALIASES": "shortcut",
            "INTELLI_SLUG_TO_TOKEN": "intelli", "TAB_DEFAULT_SUB": "default",
            "STATS_TOKEN_TO_SLUG": "platform_slug"}
    for i, text in enumerate(read(ROUTER).splitlines(), 1):
        decl = re.match(r"const (\w+) = (.+);", text)
        if not decl:
            continue
        key, value = decl.groups()
        if key in lists:
            for token in json.loads(value.removeprefix("new Set(").removesuffix(")")):
                yield ROUTER, i, lists[key], token
        if key in maps:
            for a, b in re.findall(r'"?([\w-]+)"?: "([\w/-]+)"', value):
                yield ROUTER, i, maps[key], a + "=" + b

    for i, text in enumerate(read(UI + "docs.js").splitlines(), 1):
        slug = re.match(r'    slug: "([\w-]+)",', text)
        if slug:
            yield UI + "docs.js", i, "guide", slug[1]
    for i, text in enumerate(read(UI + "explorer.js").splitlines(), 1):
        if 'new URLSearchParams(location.search).get("dxq")' in text:
            yield UI + "explorer.js", i, "share", "dxq"
    for path in sorted((upstream / "src/frontend").rglob("*.html")):
        yield path.relative_to(upstream).as_posix(), 1, "document", path.name


def acceptance_ids():
    source = (PROJECT / "MULTIDEX.md").read_text(encoding="utf-8")
    ids = re.findall(r"^(?:\| |- \*\*)([A-Z]+-\d+)\b", source, re.M)
    expected = [f"{family}-{n:02}" for family, count in EXPECTED.items()
                for n in range(1, count + 1)]
    check(Counter(ids) == Counter(expected), "Spec acceptance IDs changed, check the review matrix")
    review = (PROJECT / "SAFETY_AND_FAIRNESS.md").read_text(encoding="utf-8")
    gates = re.findall(r"^\| ([^|]+?) \|", review.split("## 5. Evidence before opening a contest")[1], re.M)
    check(gates[0] == "Test" and len(gates) == 7, "Safety review gates changed")
    return expected, gates[1:]


def audit(upstream):
    def git(*args):
        return subprocess.check_output(["git", "-C", upstream, *args], text=True).strip()

    check(git("rev-parse", "HEAD") == REVISION, f"Reference must be at {REVISION}")
    check(not git("diff", "--name-only", "HEAD", "--", "src", "tests", "docs", "candid",
                  "scripts", "vite.config.mjs"),
          "Tracked source or fixtures in reference checkout have local changes")

    catalog = list(records("upstream.tsv", "source line kind name area"))
    indexed = [(r["source"], int(r["line"]), r["kind"], r["name"]) for r in catalog]
    actual = list(surfaces(upstream))
    check(Counter(indexed) == Counter(actual), "Unindexed, duplicated or changed method or route")
    check(len(actual) == len(set(actual)), "Duplicate methods or routes in source")
    areas = {r["area"] for r in catalog}

    ids, gates = acceptance_ids()
    expected = ids + [f"S-{n:02}" for n in range(1, len(gates)+1)]
    expected += [f"D-{n:02}" for n in range(1, SUPPLEMENTAL+1)]
    cases = list(records("cases.tsv", "id area reference models test status remaining"))
    check(Counter(r["id"] for r in cases) == Counter(expected), "Missing, duplicate or unreviewed case")
    check(areas <= {r["area"] for r in cases}, "Reference surface has no journey mapping")
    suites = set(git("ls-files", "tests/*.test.mjs", "tests/*.test.mo", "tests/test_*.sh",
                     "tests/smoke/*.mjs").splitlines())
    uncovered = suites - {p for row in cases for p in row["reference"].split(",")}
    check(not uncovered, f"Reference test sources missing from case index — {sorted(uncovered)}")
    for row in cases:
        key = row["id"]
        check(row["area"] in areas | {"recovery", "conservation", "ranked", "deployment"},
              f"Unmapped area for {key}")
        if key.startswith("S-") and row["status"] != "verified":
            check(row["remaining"].startswith(gates[int(key[2:])-1] + " — "),
                  f"Review requirement moved at {key}")
        for path in row["reference"].split(","):
            check((upstream / path).is_file(), f"Missing upstream reference {path} for {key}")
        if row["models"] != "-":
            for model in row["models"].split(","):
                check((PROJECT / "multidex/proof" / model).is_dir(), f"Missing model {model} for {key}")
        status = row["status"]
        check(status in {"open", "partial", "verified"}, f"Unexpected status for {key}")
        check((status == "open") == (row["test"] == "-"), f"Test link required for {key} at {status}")
        if row["test"] != "-":
            for link in row["test"].split(","):
                path, sep, needle = link.partition("#")
                code = (PROJECT / path).read_text(encoding="utf-8")
                if needle == "script":
                    check(path.endswith(".mjs") and "assert." in code,
                          f"Missing script assertions in {link} for {key}")
                    continue
                check(sep and needle and re.search(r"\b(?:fn|function)\s+" + re.escape(needle) + r"\s*\(", code),
                      f"Missing scenario {link} for {key}")
        check((status == "verified") == (row["remaining"] == "-"), f"Review the remaining work for {key}")

    check_local_reviews(cases)
    arb = sum(path == ARB for path, *_ in actual)
    published = sum(path.startswith("candid/") for path, *_ in actual)
    print(f"Reference {REVISION[:12]} · {published} published methods · {arb} arb methods · "
          f"{len(actual) - arb - published} UI entries · {len(suites)} source test files")
    print(f"Review index · {len(ids)} spec scenarios · {len(gates)} safety gates · "
          f"{SUPPLEMENTAL} additional cases")
    for label, selection in [("Spec", [r for r in cases if r["id"] in ids]), ("All", cases)]:
        counts = Counter(row["status"] for row in selection)
        print(f"{label} · {counts['open']} open · {counts['partial']} partial · "
              f"{counts['verified']} reviewed as verified")
    return [row["id"] for row in cases if row["status"] != "verified"]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--upstream", type=Path, default=Path("/tmp/public-multidex"))
    parser.add_argument("--require-verified", action="store_true",
                        help="Also fail if any reviewed case lacks complete evidence")
    args = parser.parse_args()
    try:
        remaining = audit(args.upstream)
    except (OSError, ValueError, IndexError, KeyError, TypeError, subprocess.CalledProcessError) as e:
        print(f"Inventory check failed — {e}", file=sys.stderr)
        return 2
    if remaining:
        print(f"Behavioral parity remains unverified for {len(remaining)} cases.")
        if args.require_verified:
            print("Outstanding cases — " + ", ".join(remaining), file=sys.stderr)
            return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
