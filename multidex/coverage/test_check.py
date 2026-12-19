"""Small regression suite for the review gate, independent of application tests."""
import contextlib
import csv
import hashlib
import io
import json
import runpy
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import check

UPSTREAM = Path("/tmp/public-multidex")


class IndexTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.temp = Path(directory.name)
        for name in ("cases.tsv", "upstream.tsv"):
            (self.temp / name).write_bytes((check.HERE / name).read_bytes())
        here = patch.object(check, "HERE", self.temp)
        here.start()
        self.addCleanup(here.stop)

    def revise(self, name, edit):
        path = self.temp / name
        with path.open(newline="") as src:
            rows = list(csv.reader(src, delimiter="\t"))
        edit(rows)
        with path.open("w", newline="") as dst:
            csv.writer(dst, delimiter="\t").writerows(rows)

    def run_checker(self, *args):
        with patch.object(sys, "argv", ["check.py", *args]), \
                contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            return check.main()

    def reject_modified_record(self, name, field, change, error):
        """Check semantic guards even if someone updates the saved digest."""
        cases = list(check.records("cases.tsv", "id area reference models test status remaining"))
        target = check.PROJECT / "results" / name
        data = json.loads(target.read_text())
        change(data)
        replacement = json.dumps(data)
        review = json.loads(check.REVIEW.read_text())
        review[field] = hashlib.sha256(replacement.encode()).hexdigest()
        local = self.temp / "local.json"
        local.write_text(json.dumps(review))
        read, read_bytes = Path.read_text, Path.read_bytes
        def text(path, *args, **kwargs):
            return replacement if path == target else read(path, *args, **kwargs)
        def raw(path):
            return replacement.encode() if path == target else read_bytes(path)
        with patch.object(check, "REVIEW", local), patch.object(Path, "read_text", text), \
                patch.object(Path, "read_bytes", raw), self.assertRaisesRegex(ValueError, error):
            check.check_local_reviews(cases)

    def test_inventory_and_behavior_have_different_exit_status(self):
        self.assertEqual(self.run_checker(), 0)
        self.assertEqual(self.run_checker("--require-verified"), 1)

    def test_substituting_a_case_is_not_hidden_by_unchanged_count(self):
        self.revise("cases.tsv", lambda rows: rows.__setitem__(1, rows[2]))
        with self.assertRaisesRegex(ValueError, "Missing, duplicate"):
            check.audit(UPSTREAM)

    def test_query_update_mode_drift_is_detected(self):
        def change(rows):
            prefs = next(row for row in rows if row[3] == "getUserPreferences")
            self.assertEqual(prefs[2], "update")
            prefs[2] = "query"
        self.revise("upstream.tsv", change)
        self.assertEqual(self.run_checker(), 2)

    def test_untracked_entry_point_is_detected(self):
        self.revise("upstream.tsv", lambda rows: rows.remove(next(r for r in rows if r[3] == "ai-connect.html")))
        self.assertEqual(self.run_checker(), 2)

    def test_missing_implementation_anchor_is_detected(self):
        def change(rows):
            selected = next(row for row in rows if row[5] == "partial")
            selected[4] = "multidex/test/rehearse.mjs#noSuchJourney"
        self.revise("cases.tsv", change)
        with self.assertRaisesRegex(ValueError, "Missing scenario"):
            check.audit(UPSTREAM)

    def test_source_fixture_is_not_implementation_evidence(self):
        def change(rows):
            selected = next(row for row in rows if row[5] == "open")
            selected[5], selected[6] = "verified", "-"
        self.revise("cases.tsv", change)
        with self.assertRaisesRegex(ValueError, "Test link required"):
            check.audit(UPSTREAM)

    def test_partial_case_cannot_borrow_a_verified_test(self):
        def change(rows):
            selected = next(row for row in rows if row[5] == "partial")
            selected[4] = next(row[4] for row in rows if row[5] == "verified")
            selected[5], selected[6] = "verified", "-"
        self.revise("cases.tsv", change)
        with self.assertRaisesRegex(ValueError, "matching local review"):
            check.audit(UPSTREAM)

    def test_accessibility_requires_the_installed_desk_and_independent_speech_scenario(self):
        cases = list(check.records("cases.tsv", "id area reference models test status remaining"))
        row = next(r for r in cases if r["id"] == "J-10")
        reviewed = json.loads(check.REVIEW.read_text())
        observations = json.loads((check.PROJECT / reviewed["evidence"]).read_text())
        runner = observations["reports"]["stage-view"]["runner"]
        def verify():
            check.check_accessibility(observations, reviewed, row, runner)
        verify()
        for task in ("stage-overlap", "stage-view"):
            changed = row["test"].replace(f"verification/{task}.mjs#seed", f"verification/{task}.mjs#other")
            with self.subTest(task=task), patch.dict(row, test=changed), \
                    self.assertRaisesRegex(ValueError, "supporting record " + task):
                check.check_local_reviews(cases)
        for anchor in ("verification/accessibility/events.mjs#seed", "exchange/client/installed.mjs#exercise",
                       "exchange/client/accessibility.mjs#verifyA11y", "exchange/client/session-check.mjs#verifySession"):
            with self.subTest(anchor=anchor), patch.dict(row, test=row["test"].replace(anchor, "unrelated")), \
                    self.assertRaisesRegex(ValueError, "Missing J-10 desk or assistive test"):
                verify()
        for fields in (dict(scenario="stage-view"), dict(test="exchange/client/installed.mjs#exercise")):
            with self.subTest(fields=fields), patch.dict(reviewed["cases"]["J-10"], fields), \
                    self.assertRaisesRegex(ValueError, "Missing J-10 desk or assistive test"):
                verify()
        for fields in (dict(keyboardReview=False), dict(keyboardTrade=1), dict(widths=[375, 720, 1024, 1366])):
            with self.subTest(fields=fields), patch.dict(observations["journeys"]["desk"], fields), \
                    self.assertRaisesRegex(ValueError, "Incomplete J-10 keyboard desk"):
                verify()
        with patch.dict(observations["reports"]["desk"],
                        receiptSha256=observations["reports"]["stage-view"]["receiptSha256"]), \
                self.assertRaisesRegex(ValueError, "Incomplete J-10 keyboard desk"):
            verify()

    def test_accessibility_rejects_missing_digest_stale_build_and_mixed_simulator(self):
        row = next(r for r in check.records("cases.tsv", "id area reference models test status remaining")
                   if r["id"] == "J-10")
        reviewed = json.loads(check.REVIEW.read_text())
        observations = json.loads((check.PROJECT / reviewed["evidence"]).read_text())
        desk = observations["reports"]["desk"]
        def verify():
            check.check_accessibility(observations, reviewed, row, desk["runner"])
        with patch.dict(reviewed), self.assertRaisesRegex(ValueError, "Missing or changed J-10"):
            del reviewed["accessibility"]
            verify()
        with patch.dict(reviewed, accessibility="0"*64), self.assertRaisesRegex(ValueError, "Missing or changed J-10"):
            verify()
        for field in ("wasm", "manifestSha256"):
            with self.subTest(field=field), patch.dict(observations, {field: "0"*64}), \
                    self.assertRaisesRegex(ValueError, "Invalid J-10 accessibility"):
                verify()
        with patch.dict(desk, runner="0"*64), self.assertRaisesRegex(ValueError, "Invalid J-10 accessibility"):
            verify()

    def test_accessibility_rehashed_reports_still_require_three_runs_and_quiet_ticks(self):
        for edit in (lambda d: d["runs"].pop(),
                     lambda d: d["runs"].__setitem__(1, d["runs"][0]),
                     lambda d: d["runs"][0].update(events=[]),
                     lambda d: d["runs"][0]["receipt"].update(installedWasmSha256="0"*64),
                     lambda d: d["runs"][1]["summary"].update(pairByTab=False),
                     lambda d: d["runs"][1]["summary"].update(silentEvents=1),
                     lambda d: d["runs"][2]["summary"].update(warningExpired=False),
                     lambda d: d["runs"][0]["summary"]["messages"][0].update(count=2),
                     lambda d: d["inputs"].pop("verification/accessibility/check.py"),
                     lambda d: d["inputs"].pop("verification/accessibility/listen.py")):
            with self.subTest(field=edit.__code__.co_firstlineno):
                self.reject_modified_record("guard-accessibility.json", "accessibility", edit,
                                            "Invalid J-10 accessibility")

    def test_changed_operator_simulator_cannot_keep_its_review(self):
        original = Path.read_bytes
        target = check.PROJECT / "operations/fuel.mjs"
        def read(path):
            return b"changed" if path == target else original(path)
        with patch.object(Path, "read_bytes", read), self.assertRaisesRegex(ValueError, "Operator simulation changed"):
            check.audit(UPSTREAM)

    def test_market_recovery_must_still_match_its_receipt(self):
        original = Path.read_bytes
        target = check.PROJECT / "verification/market-view.mjs"
        def read(path):
            return b"changed" if path == target else original(path)
        with patch.object(Path, "read_bytes", read), self.assertRaisesRegex(ValueError, "supporting record market-view"):
            check.audit(UPSTREAM)

    def test_profile_requires_the_installed_timer_measurement(self):
        original = Path.read_bytes
        target = check.PROJECT / "verification/profile-cost.mjs"
        def read(path):
            return b"changed" if path == target else original(path)
        with patch.object(Path, "read_bytes", read), self.assertRaisesRegex(ValueError, "supporting record profile-cost"):
            check.audit(UPSTREAM)

    def test_direct_swaps_require_both_browser_paths_and_the_installed_edges(self):
        original = Path.read_bytes
        for scenario in ("direct-partial", "direct-view", "direct-edge", "direct-cost", "keep-direct"):
            target = check.PROJECT / f"verification/{scenario}.mjs"
            def read(path):
                return b"changed" if path == target else original(path)
            with self.subTest(scenario=scenario), patch.object(Path, "read_bytes", read), \
                    self.assertRaisesRegex(ValueError, "supporting record " + scenario):
                check.audit(UPSTREAM)

    def test_paired_consent_requires_all_installed_paths_and_rollback_controls(self):
        original = Path.read_bytes
        fixtures = {f"verification/{scenario}.mjs": "supporting record " + scenario
                    for scenario in ("paired-view", "paired-swaps", "paired-cost", "paired-edges", "keep-paired")}
        fixtures["results/guard-rollback.json"] = "Paired rollback evidence changed"
        fixtures["verification/replacements/rollback.py"] = "changed paired rollback support"
        fixtures["verification/guard/rollback.py"] = "changed paired rollback support"
        fixtures["verification/closure/rollback.py"] = "changed paired rollback support"
        fixtures["verification/handles/rollback.py"] = "changed paired rollback support"
        fixtures["verification/paired-trap.mjs"] = "changed paired rollback support"
        for path, error in fixtures.items():
            target = check.PROJECT / path
            def read(filename):
                return b"changed" if filename == target else original(filename)
            with self.subTest(path=path), patch.object(Path, "read_bytes", read), \
                    self.assertRaisesRegex(ValueError, error):
                check.audit(UPSTREAM)

    def test_staged_cases_require_live_contention_refunds_browser_and_trap_controls(self):
        cases = list(check.records("cases.tsv", "id area reference models test status remaining"))
        original = Path.read_bytes
        fixtures = {f"verification/{name}.mjs": "supporting record " + name for name in (
            "stage-clock", "stage-races", "stage-priority", "stage-exits", "stage-cost",
            "stage-view", "stage-drain", "keep-stages", "stage-overlap", "enter-overlap", "departure-view")}
        fixtures["results/guard-stage-traps.json"] = "Staged decision evidence changed"
        fixtures["verification/guard/stage_rollback.py"] = "changed staged decision support"
        fixtures["verification/stage-trap.mjs"] = "changed staged decision support"
        for name, error in fixtures.items():
            target = check.PROJECT / name
            def read(path):
                return b"changed" if path == target else original(path)
            with self.subTest(path=name), patch.object(Path, "read_bytes", read), \
                    self.assertRaisesRegex(ValueError, error):
                check.check_local_reviews(cases)

    def test_limit_review_requires_its_own_scenario_links(self):
        cases = list(check.records("cases.tsv", "id area reference models test status remaining"))
        row = next(r for r in cases if r["id"] == "T-01")
        for scenario in ("limit-trade", "limit-view", "limit-priority", "limit-capacity", "keep-limits",
                         "scale-orders", "stage-clock", "stage-priority", "stage-races"):
            prefix = f"verification/{scenario}.mjs#"
            remaining = ",".join(link for link in row["test"].split(",") if not link.startswith(prefix))
            with self.subTest(scenario=scenario), patch.dict(row, test=remaining), \
                    self.assertRaisesRegex(ValueError, "supporting record " + scenario):
                check.check_local_reviews(cases)

    def test_limit_review_cannot_use_the_fok_only_image(self):
        baseline = check.PROJECT / "exchange/artifacts/stages/exchange.wire.json"
        with self.assertRaisesRegex(ValueError, "Incomplete T-01 interface"):
            check.check_limit_interface(json.loads(baseline.read_text())["methods"])

    def test_limit_and_price_controls_stay_bound_to_the_reviewed_build(self):
        cases = list(check.records("cases.tsv", "id area reference models test status remaining"))
        original = Path.read_bytes
        fixtures = {f"verification/{name}.mjs": "supporting record " + name for name in (
            "limit-trade", "limit-view", "limit-priority", "limit-capacity", "keep-limits",
            "handle-trade", "handle-view", "handle-capacity", "keep-handles")}
        fixtures.update({
            "results/guard-cancel-traps.json": "Id cancellation evidence changed",
            "verification/guard/cancel_rollback.py": "changed ID cancellation support",
            "verification/handles/cancel_rollback.py": "changed ID cancellation support",
            "verification/handle-trap.mjs": "changed ID cancellation support",
            "verification/orderhandles/OrderHandles.tla": "changed ID cancellation support",
            "verification/orderhandles/INTEGRATION.md": "changed ID cancellation support",
            "results/guard-price-traps.json": "Price rollback evidence changed",
            "verification/guard/price_rollback.py": "changed price rollback support",
            "verification/price-trap.mjs": "changed price rollback support",
            "results/guard-decision-traps.json": "Limit decision evidence changed",
            "verification/guard/decision_rollback.py": "changed limit decision support",
            "verification/limit-trap.mjs": "changed limit decision support",
            "verification/stagerest/StageRest.tla": "changed limit decision support",
            "verification/stagerest/INTEGRATION.md": "changed limit decision support",
        })
        for name, error in fixtures.items():
            target = check.PROJECT / name
            def read(path):
                return b"changed" if path == target else original(path)
            with self.subTest(path=name), patch.object(Path, "read_bytes", read), \
                    self.assertRaisesRegex(ValueError, error):
                check.check_local_reviews(cases)

    def test_limit_review_rejects_repeated_receipts_and_wrong_reserve(self):
        def duplicate(data):
            reports = data["reports"]
            reports["limit-view"]["receiptSha256"] = reports["limit-trade"]["receiptSha256"]
        def mixed(data):
            data["reports"]["keep-limits"]["runner"] = "0" * 64
        def original_hold(data):
            trade = data["journeys"]["limit-trade"]
            trade["residualHold"] = trade["originalHold"]
        self.reject_modified_record("guard-cases.json", "sha256", duplicate, "reused limit receipts")
        self.reject_modified_record("guard-cases.json", "sha256", mixed, "mixed or reused limit receipts")
        self.reject_modified_record("guard-cases.json", "sha256", original_hold, "Incomplete T-01")

    def test_timeout_reviews_require_both_updates_and_exact_signatures(self):
        baseline = check.PROJECT / "exchange/artifacts/handles/exchange.wire.json"
        with self.assertRaisesRegex(ValueError, "Incomplete T-01 interface"):
            check.check_limit_interface(json.loads(baseline.read_text())["methods"])
        baseline = check.PROJECT / "exchange/artifacts/stall/exchange.wire.json"
        methods = json.loads(baseline.read_text())["methods"]
        for entry in ("stage_stall_limit", "stage_stall_fok"):
            method = next(m for m in methods if m["name"] == entry)
            with self.subTest(entry=entry), patch.dict(method, request={}), \
                    self.assertRaisesRegex(ValueError, "Mismatched stall authorization"):
                check.check_limit_interface(methods)

    def test_closure_requires_both_methods_and_the_complete_ticket(self):
        baseline = check.PROJECT / "exchange/artifacts/stall/exchange.wire.json"
        with self.assertRaisesRegex(ValueError, "Incomplete D-06 interface"):
            check.check_closure_interface(json.loads(baseline.read_text()))
        reviewed = json.loads(check.REVIEW.read_text())
        manifest = json.loads((check.PROJECT / reviewed["evidence"]).read_text())["manifest"]
        wire = json.loads((check.PROJECT / manifest).with_name("exchange.wire.json").read_text())
        methods = {m["name"]: m for m in wire["methods"]}
        check.check_closure_interface(wire)
        for name, mode in (("order_recovery", "update"), ("close_unused_order", "query")):
            with self.subTest(method=name), patch.dict(methods[name], mode=mode), \
                    self.assertRaisesRegex(ValueError, "D-06 authorization"):
                check.check_closure_interface(wire)
        for name in ("order", "order_recovery", "close_unused_order"):
            with self.subTest(method=name), patch.dict(methods[name], request={}), \
                    self.assertRaisesRegex(ValueError, "D-06 authorization"):
                check.check_closure_interface(wire)
        # Mutate the shared output type so method equality alone cannot catch the change.
        decision = methods["order_recovery"]["response"]["items"][0]
        fields = {f["name"]: f for f in wire["types"][decision["name"]]["fields"]}
        ticket = fields["order"]["value"]["item"]
        order = {f["name"]: f for f in wire["types"][ticket["name"]]["fields"]}
        for field in (fields["revision"], fields["state"], fields["key"], fields["deadline_ns"],
                      fields["amount"], fields["order"], order["price"], order["held"], order["filled"]):
            with self.subTest(field=field["name"]), patch.dict(field, value={"k":"bool"}), \
                    self.assertRaisesRegex(ValueError, "D-06 decision"):
                check.check_closure_interface(wire)

    def test_closure_requires_the_linked_browser_races_and_rehearsals(self):
        cases = list(check.records("cases.tsv", "id area reference models test status remaining"))
        row = next(r for r in cases if r["id"] == "D-06")
        for scenario in check.CLOSURE_SCENARIOS:
            prefix = f"verification/{scenario}.mjs#"
            remaining = ",".join(x for x in row["test"].split(",") if not x.startswith(prefix))
            with self.subTest(scenario=scenario), patch.dict(row, test=remaining), \
                    self.assertRaisesRegex(ValueError, "supporting record " + scenario):
                check.check_local_reviews(cases)
        original = Path.read_bytes
        fixtures = {f"verification/{name}.mjs": "supporting record " + name for name in check.CLOSURE_SCENARIOS}
        fixtures.update({
            "results/guard-seal-traps.json": "Seal decision evidence changed",
            "verification/guard/seal_rollback.py": "changed seal decision support",
            "verification/closure/seal_rollback.py": "changed seal decision support",
            "verification/closure-trap.mjs": "changed seal decision support",
            "verification/admission/Admission.tla": "changed seal decision support",
            "verification/stall/timeout_rollback.py": "changed timeout decision support",
        })
        for path, error in fixtures.items():
            target = check.PROJECT / path
            def read(filename):
                return b"changed" if filename == target else original(filename)
            with self.subTest(path=path), patch.object(Path, "read_bytes", read), \
                    self.assertRaisesRegex(ValueError, error):
                check.check_local_reviews(cases)

    def test_closure_cannot_mix_or_reuse_receipts(self):
        for name in check.CLOSURE_SCENARIOS:
            def mixed(data):
                data["reports"][name]["receiptSha256"] = data["reports"]["stall-trade"]["receiptSha256"]
            with self.subTest(name=name):
                self.reject_modified_record("guard-cases.json", "sha256", mixed, "D-06 receipt")

    def test_closure_model_witness_and_fault_substitution(self):
        source = check.PROJECT / "verification/admission/summary.json"
        original = source.read_text()
        def duplicate(summary):
            witnesses = summary["model"]["witnesses"]
            witnesses[-1] = witnesses[0]
        def substitute(summary):
            summary["controls"]["resend"] = summary["controls"]["loss"]
        def missing_ic(summary):
            del summary["model"]["modules"]["ICIngress"]
        def stale_ic(summary):
            summary["model"]["modules"]["ICRules"] = "0"*64
        def wrong_fault(summary):
            summary["controls"]["resend"]["at"] = "Seal"
        def stale_tlc(summary):
            summary["jar"] = "0"*64
        def different_config(summary):
            summary["model"]["config"] = "0"*64
        def stale_runner(summary):
            summary["runner"] = "0"*64
        for change in (duplicate, substitute, missing_ic, stale_ic, wrong_fault, stale_tlc,
                       different_config, stale_runner):
            record = json.loads(original)
            change(record)
            with self.subTest(change=change.__name__), patch.object(Path, "read_text", return_value=json.dumps(record)), \
                    self.assertRaisesRegex(ValueError, "Incomplete D-06 model"):
                check.check_closure_model()

    @staticmethod
    def rehash_receipt(group, name, change):
        def edit(data):
            receipt = json.loads(data[group][name])
            change(receipt)
            raw = json.dumps(receipt)
            data[group][name] = raw
            data["reports"][name]["receiptSha256"] = hashlib.sha256(raw.encode()).hexdigest()
        return edit

    def test_rehashed_closure_receipts_require_the_same_run_and_correct_upgrade_chain(self):
        for task, change, error in (
                ("admission-order", lambda r: r["scenario"].update(sha256="0"*64), "D-06 receipt"),
                ("admission-browser", lambda r: r["pocketIc"].update(sha256="0"*64), "D-06 receipt"),
                ("maker-restart", lambda r: r["ticks"].update(submitted=0), "D-06 receipt"),
                ("admission-cost", lambda r: r["artifact"].update(sha256="0"*64), "D-06 image"),
                ("admission-exit", lambda r: r.update(installedWasmSha256="0"*64), "D-06 image"),
                ("admission-browser", lambda r: r.update(assertionsPassed=False), "D-06 image"),
                ("keep-closure", lambda r: r["baseline"].update(sha256="0"*64), "changed-image D-06"),
                ("keep-closure", lambda r: r["stages"].pop(), "changed-image D-06"),
                ("keep-closure", lambda r: r["stages"][1].update(verified=False), "D-06 KEEP chain"),
                ("keep-closure", lambda r: r["stages"][1]["preflight"]["baseline"].update(
                    manifest=r["baseline"]["path"]), "D-06 KEEP chain"),
                ("keep-closure", lambda r: r["stages"][0]["preflight"]["baseline"].update(
                    wasm_sha256=r["stages"][0]["preflight"]["candidate"]["wasm_sha256"]), "D-06 KEEP chain")):
            with self.subTest(task=task, field=change.__code__.co_firstlineno):
                edit = self.rehash_receipt("closureReceipts", task, change)
                self.reject_modified_record("guard-cases.json", "sha256", edit, error)

    def test_closure_cannot_retry_the_order_cancel_a_winner_or_skip_the_withdrawal(self):
        for task, key, wrong in (
                ("maker-restart", "pending", False), ("maker-restart", "orderSubmissions", 2),
                ("admission-order", "sealed", 7), ("admission-order", "probes", 195),
                ("admission-order", "simultaneous", 0), ("admission-order", "locked", "0"),
                ("admission-order", "partialHeld", "0"), ("admission-order", "schedules", ["PSV"]*7),
                ("admission-browser", "closeSubmissions", 3), ("admission-browser", "withdrawals", 0),
                ("admission-browser", "orderSubmissions", 3), ("admission-browser", "sealed", True),
                ("admission-browser", "winnerHeld", "0"), ("admission-browser", "net", "100000000"),
                ("admission-browser", "lostCloseReplies", 0), ("admission-browser", "browserRestarts", 0),
                ("admission-exit", "withdrawals", 5), ("admission-exit", "finalAlice", "1"),
                ("admission-exit", "observations", [["VOP",0,0]]*6)):
            def edit(data):
                data["journeys"][task][key] = wrong
            with self.subTest(scenario=task, field=key):
                self.reject_modified_record("guard-cases.json", "sha256", edit, "Incomplete D-06")

    def test_closure_profile_must_retain_original_revision_and_make_no_sends(self):
        for label, field, value in (("seal", "sent", 1), ("lookup", "sent", 1), ("cap", "code", 0),
                                    ("replay", "state", 2),
                                    ("lookup", "revision", "0"), ("late", "code", 0),
                                    ("maker", "owner", "alice"), ("reserve", "code", 7)):
            def edit(data):
                windows = data["journeys"]["admission-cost"]["windows"]
                window = next(row for row in windows if row["label"] == label)
                target = window["rows"][0] if field == "sent" else window
                target[field] = value
            with self.subTest(label=label, field=field):
                error = "unexpected send" if field == "sent" else "unexpected closure"
                self.reject_modified_record("guard-cases.json", "sha256", edit, error)

    def test_closure_rollback_must_leave_the_existing_order_and_lock_untouched(self):
        def missing_cut(proof):
            proof["diagnostics"].remove("LOCAL_SEAL_APPLY")
        def changed_control(proof):
            proof["reports"]["control"]["installedWasmSha256"] = proof["builds"]["baseline"]["wasm"]
        def wrong_baseline(proof):
            proof["reports"]["trap"]["baseline"]["sha256"] = proof["identity"]["manifest"]
        def missing_model(proof):
            del proof["identity"]["inputs"]["verification/admission/Admission.tla"]
        def stale_receipt(proof):
            proof["receiptSha256"] = "0"*64
        def double_closure(proof):
            for row in proof["observations"].values():
                row["commits"] = 2
        def spent_lock(proof):
            proof["observations"]["trap"]["locked"] = 0
        for edit, error in ((missing_cut, "changed seal decision support"),
                            (changed_control, "changed seal decision support"),
                            (wrong_baseline, "D-06 rollback images"),
                            (missing_model, "changed seal decision support"),
                            (stale_receipt, "D-06 rollback receipt"),
                            (double_closure, "D-06 seal rollback"), (spent_lock, "D-06 seal rollback")):
            with self.subTest(change=edit.__name__):
                self.reject_modified_record("guard-seal-traps.json", "sealRollback", edit, error)

    def test_pool_interface_preserves_earlier_authority_and_original_receipts(self):
        root = check.PROJECT / "exchange/artifacts"
        with self.assertRaisesRegex(ValueError, "Incomplete pool interface"):
            check.check_pool_interface(json.loads((root / "closure/exchange.wire.json").read_text()))
        wire = json.loads((root / "pools/exchange.wire.json").read_text())
        check.check_pool_interface(wire)
        methods = {m["name"]: m for m in wire["methods"]}
        with patch.dict(methods["order"], request={}), self.assertRaisesRegex(ValueError, "Earlier order"):
            check.check_pool_interface(wire)
        for name in ("pool_account", "pool_receipt", "create_pool", "fund_pool", "return_pool_cash",
                     "close_unused_pool_key"):
            wrong = "update" if methods[name]["mode"] == "query" else "query"
            for change in (dict(mode=wrong), dict(request={})):
                with self.subTest(method=name, change=change), patch.dict(methods[name], change), \
                        self.assertRaisesRegex(ValueError, "pool signature"):
                    check.check_pool_interface(wire)
        for name in ("pool_account", "pool_receipt"):
            response = methods[name]["response"]["items"][0]
            for field in wire["types"][response["name"]]["fields"]:
                with self.subTest(method=name, field=field["name"]), patch.dict(field, name="unused"), \
                        self.assertRaisesRegex(ValueError, "pool signature"):
                    check.check_pool_interface(wire)

    def test_partial_pool_cases_require_linked_implementations(self):
        cases = list(check.records("cases.tsv", "id area reference models test status remaining"))
        for key in ("J-05", "J-14", "M-01"):
            row = next(r for r in cases if r["id"] == key)
            with self.subTest(case=key), patch.dict(row, status="open"), \
                    self.assertRaisesRegex(ValueError, "separate review"):
                check.check_local_reviews(cases)
            for scenario in check.POOL_SCENARIOS:
                if key != "M-01" and scenario == "pool-cost":
                    continue
                wrong = row["test"].replace(f"verification/{scenario}.mjs#", "unrelated.mjs#")
                with self.subTest(case=key, scenario=scenario), patch.dict(row, test=wrong), \
                        self.assertRaisesRegex(ValueError, "supporting record " + scenario):
                    check.check_local_reviews(cases)

    def test_pool_design_requires_all_traces_controls_and_last_return_capacity(self):
        for folder, change, error in (
                ("poolfunding", lambda d: d["model"]["witnesses"].pop(), "pool model"),
                ("poolfunding", lambda d: d["model"]["modules"].pop("Rechain"), "pool model"),
                ("poolfunding", lambda d: d["controls"].popitem(), "pool model"),
                ("poolbounds", lambda d: d["parameters"].update(journal=65537), "pool capacity"),
                ("poolbounds", lambda d: d["inputs"].pop("exchange/src/history.rs"), "pool capacity"),
                ("poolbounds", lambda d: d["obligations"].pop("last_return"), "pool capacity")):
            target = check.PROJECT / "verification" / folder / "summary.json"
            data = json.loads(target.read_text())
            change(data)
            read = Path.read_text
            def modified(path, *args, **kwargs):
                return json.dumps(data) if path == target else read(path, *args, **kwargs)
            with self.subTest(folder=folder, field=change.__code__.co_firstlineno), \
                    patch.object(Path, "read_text", modified), self.assertRaisesRegex(ValueError, error):
                check.check_pool_design()

    def test_rehashed_pool_receipts_require_the_matching_image_and_both_upgrades(self):
        for task, change, error in (
                ("pool-trade", lambda r: r["scenario"].update(sha256="0"*64), "pool receipt"),
                ("pool-missing", lambda r: r["ticks"].update(submitted=0), "pool receipt"),
                ("pool-browser", lambda r: r.update(installedWasmSha256="0"*64), "pool image"),
                ("pool-cost", lambda r: r.update(assertionsPassed=False), "pool image"),
                ("keep-pools", lambda r: r["baseline"].update(sha256="0"*64), "changed-image pool"),
                ("keep-pools", lambda r: r["stages"].pop(), "changed-image pool"),
                ("keep-pools", lambda r: r["stages"][1].update(verified=False), "pool KEEP chain"),
                ("keep-pools", lambda r: r["stages"][0]["preflight"]["baseline"].update(
                    wasm_sha256=r["stages"][1]["preflight"]["baseline"]["wasm_sha256"]), "pool KEEP chain")):
            with self.subTest(task=task, field=change.__code__.co_firstlineno):
                edit = self.rehash_receipt("poolReceipts", task, change)
                self.reject_modified_record("guard-cases.json", "sha256", edit, error)

    def test_pool_funding_cannot_replay_or_spend_holds_and_locks(self):
        for task, key, wrong in (
                ("pool-trade", "schedules", []), ("pool-trade", "contests", ["FP"]),
                ("pool-trade", "conflictingKeys", 0), ("pool-trade", "deficit", "0"),
                ("pool-trade", "held", "0"), ("pool-trade", "locked", "0"),
                ("pool-browser", "poolId", "2"), ("pool-browser", "fundingWrites", 2),
                ("pool-browser", "returnWrites", True), ("pool-browser", "pausedReturn", False),
                ("pool-browser", "openingOrders", 1), ("pool-browser", "restored", "200000000"),
                ("pool-missing", "closed", 2), ("pool-missing", "lateCode", 0),
                ("pool-missing", "winnerCash", "0"), ("pool-missing", "existing", 0)):
            def edit(data):
                data["journeys"][task][key] = wrong
            with self.subTest(task=task, key=key):
                self.reject_modified_record("guard-cases.json", "sha256", edit, "Incomplete pool")

    def test_pool_profile_tracks_original_revisions_and_zero_outgoing_work(self):
        for label, field, error in (
                ("lookup", "poolId", "pool request"), ("replay", "revision", "pool request"),
                ("fund", "sent", "unexpected outgoing"), ("return", "timerSet", "unexpected outgoing"),
                ("partial", "pageInstructions", "invalid page"), ("create", "instructions", "pool instruction")):
            def edit(data):
                cost = data["journeys"]["pool-cost"]
                group = next(row for row in cost["windows"] if row["label"] == label)
                group["rows"][0][cost["columns"].index(field)] += 1
            with self.subTest(label=label, field=field):
                self.reject_modified_record("guard-cases.json", "sha256", edit, error)

    def test_pool_rollback_preserves_pool_ids_wallet_holds_and_ledger_histories(self):
        for edit, error in (
                (lambda d: d["diagnostics"].remove("LOCAL_POOL_RECORDED"), "changed pool decision support"),
                (lambda d: d["identity"]["inputs"].pop("verification/pools/pool_rollback.py"),
                 "changed pool decision support"),
                (lambda d: d["identity"]["inputs"].pop("verification/guard/pool_rollback.py"),
                 "changed pool decision support"),
                (lambda d: d["identity"]["inputs"].pop("verification/poolbounds/summary.json"),
                 "changed pool decision support"),
                (lambda d: d["builds"]["baseline"].update(wasm=d["identity"]["wasm"]), "pool rollback images"),
                (lambda d: d.update(receiptSha256="0"*64), "pool rollback receipt"),
                (lambda d: d["observations"]["control"].update(ledgers=4), "Incomplete pool rollback"),
                (lambda d: d["observations"]["trap"].update(next=4), "Incomplete pool rollback"),
                (lambda d: d["observations"]["trap"].update(returned=100_000_000), "Incomplete pool rollback"),
                (lambda d: d["observations"]["trap"].update(locked=0), "Incomplete pool rollback")):
            with self.subTest(field=edit.__code__.co_firstlineno):
                self.reject_modified_record("guard-pool-traps.json", "poolRollback", edit, error)

    def test_replacement_retains_every_method_and_owner_only_receipt(self):
        root = check.PROJECT / "exchange/artifacts"
        with self.assertRaisesRegex(ValueError, "Incomplete R-10 interface"):
            check.check_replacement_interface(json.loads((root / "pools/exchange.wire.json").read_text()))
        wire = json.loads((root / "replacements/exchange.wire.json").read_text())
        check.check_replacement_interface(wire)
        for data, field in ((wire, "constructor"), (wire, "encoding"), (wire, "format"), (wire["types"], "Action")):
            with self.subTest(field=field), patch.dict(data, {field: {}}), \
                    self.assertRaisesRegex(ValueError, "constructor or journal"):
                check.check_replacement_interface(wire)
        methods = {m["name"]: m for m in wire["methods"]}
        for name in ("replace_order", "order", "pool_receipt", "close_unused_pool_key"):
            with self.subTest(name=name), patch.dict(methods[name], request={}), \
                    self.assertRaisesRegex(ValueError, "Earlier order"):
                check.check_replacement_interface(wire)
        receipt = methods["replacement_receipt"]
        for change in (dict(mode="update"), dict(request=methods["replace_order"]["request"]),
                       dict(response=methods["replace_order"]["response"]), dict(responseBytes=64)):
            with self.subTest(change=change), patch.dict(receipt, change), \
                    self.assertRaisesRegex(ValueError, "R-10 receipt signature"):
                check.check_replacement_interface(wire)
        output = wire["types"][receipt["response"]["items"][0]["name"]]
        for field in output["fields"]:
            with self.subTest(field=field["name"]), patch.dict(field, name="unused"), \
                    self.assertRaisesRegex(ValueError, "R-10 receipt signature"):
                check.check_replacement_interface(wire)

    def test_replacement_requires_exact_race_browser_cost_and_keep_anchors(self):
        cases = list(check.records("cases.tsv", "id area reference models test status remaining"))
        row = next(r for r in cases if r["id"] == "R-10")
        for name in check.REPLACEMENT_SCENARIOS | {"maker-journey", "keep-rollover", "replace-rule"}:
            changed = row["test"].replace(f"verification/{name}.mjs#", "unrelated.mjs#")
            with self.subTest(name=name), patch.dict(row, test=changed), \
                    self.assertRaisesRegex(ValueError, "supporting record " + name):
                check.check_local_reviews(cases)

    def test_replacement_characterization_and_ic_install_faults_are_required(self):
        check.check_replacement_design()
        original = Path.read_bytes
        for name in ("keep.json", "keep.mjs", "check.py"):
            target = check.PROJECT / "verification/replacement" / name
            def read(path):
                return b"changed" if path == target else original(path)
            with self.subTest(name=name), patch.object(Path, "read_bytes", read), \
                    self.assertRaisesRegex(ValueError, "legacy R-10"):
                check.check_replacement_design()
        for name in ("verification/replacementwake/summary.json", "verification/replacementwake/check.py",
                     "exchange/src/venue/timer.rs", "exchange/src/venue/mod.rs", "exchange/src/maker/mod.rs"):
            target = check.PROJECT / name
            def read(path):
                return b"changed" if path == target else original(path)
            with self.subTest(name=name), patch.object(Path, "read_bytes", read), \
                    self.assertRaisesRegex(ValueError, "R-10 timer"):
                check.check_replacement_design()
        summary = check.PROJECT / "verification/replacementic/summary.json"
        for edit in (lambda d: d["model"]["modules"].pop("ICInstall"),
                     lambda d: d["model"]["witnesses"].remove("NeverRaceWon"),
                     lambda d: d["model"].update(distinctStates=267),
                     lambda d: d["controls"].pop("drop"),
                     lambda d: d["controls"]["busy"].update(at="Observe"),
                     lambda d: d["controls"]["reprice"].update(config=d["model"]["config"])):
            data = json.loads(summary.read_text())
            edit(data)
            read = Path.read_text
            def revised(path, *args, **kwargs):
                return json.dumps(data) if path == summary else read(path, *args, **kwargs)
            with self.subTest(change=edit.__code__.co_firstlineno), patch.object(Path, "read_text", revised), \
                    self.assertRaisesRegex(ValueError, "R-10 model"):
                check.check_replacement_design()

    def test_replacement_rehashed_receipts_need_original_images_and_both_upgrades(self):
        for task, change, error in (
                ("replace-trade", lambda r: r["scenario"].update(sha256="0"*64), "R-10 receipt"),
                ("replace-browser", lambda r: r["pocketIc"].update(sha256="0"*64), "R-10 receipt"),
                ("replace-cost", lambda r: r.update(installedWasmSha256="0"*64), "R-10 image"),
                ("replace-trade", lambda r: r.update(assertionsPassed=False), "R-10 image"),
                ("keep-replacements", lambda r: r["baseline"].update(sha256="0"*64), "changed-image R-10"),
                ("keep-replacements", lambda r: r["stages"].pop(), "changed-image R-10"),
                ("keep-replacements", lambda r: r["stages"][1].update(verified=False), "R-10 KEEP chain"),
                ("keep-replacements", lambda r: r["stages"][1]["preflight"]["baseline"].update(
                    manifest=r["baseline"]["path"]), "R-10 KEEP chain")):
            with self.subTest(task=task, field=change.__code__.co_firstlineno):
                edit = self.rehash_receipt("replacementReceipts", task, change)
                self.reject_modified_record("guard-cases.json", "sha256", edit, error)

    def test_replacement_receipts_keep_both_outcomes_and_the_cash_boundary(self):
        for task, key, wrong in (
                ("replace-trade", "preflight", 6), ("replace-trade", "business", [3, 5, 6]),
                ("replace-trade", "retryId", "5"), ("replace-trade", "contending", 1),
                ("replace-trade", "refused", 0), ("replace-trade", "placed", 6),
                ("replace-trade", "locks", "0"), ("replace-trade", "pools", "0"),
                ("replace-browser", "replacements", 3), ("replace-browser", "lostReplies", 1),
                ("replace-browser", "invalidReads", True), ("replace-browser", "refused", 13),
                ("replace-browser", "finalHeld", "0"), ("replace-browser", "otherLocked", "0")):
            def edit(data):
                data["journeys"][task][key] = wrong
            with self.subTest(task=task, key=key):
                self.reject_modified_record("guard-cases.json", "sha256", edit, "Incomplete R-10")

    def test_replacement_cost_requires_receipt_versions_and_reactor_accounting(self):
        for label, field, error in (
                ("refused", "cancelled", "decision mismatch"), ("placed", "placed", "decision mismatch"),
                ("replay", "receiptRevision", "decision mismatch"), ("conflict", "key", "decision mismatch"),
                ("preflight", "code", "decision mismatch"), ("missing", "receiptRevision", "decision mismatch"),
                ("compact", "sent", "sends"), ("refused", "timerSet", "timers"),
                ("lookup", "pageInstructions", "memory accounting"), ("replay", "instructions", "instruction totals")):
            def edit(data):
                cost = data["journeys"]["replace-cost"]
                window = next(row for row in cost["windows"] if row["label"] == label)
                window["row"][cost["columns"].index(field)] += 1
            with self.subTest(label=label, field=field):
                self.reject_modified_record("guard-cases.json", "sha256", edit, error)
        for label in ("placed", "refused", "replay", "missing"):
            def edit(data):
                windows = data["journeys"]["replace-cost"]["windows"]
                window = next(row for row in windows if row["label"] == label)
                window["dispatch"].append(dict(entry="canister_global_timer", outcome="no_response", row=[]))
            with self.subTest(label=label):
                self.reject_modified_record("guard-cases.json", "sha256", edit, "timer dispatch")

    def test_replacement_changed_rule_must_follow_current_release_and_simulator(self):
        reviewed = json.loads(check.REVIEW.read_text())
        observations = json.loads((check.PROJECT / reviewed["evidence"]).read_text())
        runner = observations["reports"]["replace-trade"]["runner"]
        check.check_replacement_rule(observations, reviewed, runner)
        with patch.dict(reviewed, replacementRule="0"*64), self.assertRaisesRegex(ValueError, "rule evidence changed"):
            check.check_replacement_rule(observations, reviewed, runner)
        for field in ("wasm", "manifestSha256"):
            with self.subTest(field=field), patch.dict(observations, {field: "0"*64}), \
                    self.assertRaisesRegex(ValueError, "Mismatched R-10 rule"):
                check.check_replacement_rule(observations, reviewed, runner)
        with self.assertRaisesRegex(ValueError, "Mismatched R-10 rule"):
            check.check_replacement_rule(observations, reviewed, "0"*64)

    def test_replacement_changed_rule_requires_distinct_images_and_original_decisions(self):
        for edit in (lambda d: d["summary"].update(changedWasm=d["summary"]["wasm"]),
                     lambda d: d["summary"].update(rule1=[0, 0]),
                     lambda d: d["summary"].update(rule3=[0, 6]),
                     lambda d: d["summary"].update(unchanged=[5, 0]),
                     lambda d: d["summary"].update(ledgers=4),
                     lambda d: d["summary"].update(payout="0"),
                     lambda d: d["reports"]["matched"]["stages"][1].update(verified=1),
                     lambda d: d["reports"]["control"]["stages"][0].update(check="PASS"),
                     lambda d: d["reports"]["pathOnly"]["stages"][0].update(stableUnchanged=False),
                     lambda d: d["reports"]["cross"]["stages"][0].update(rejection="upgraded"),
                     lambda d: d["records"]["changed"].update(manifest=d["records"]["clean"]["manifest"]),
                     lambda d: d.update(reports={})):
            with self.subTest(field=edit.__code__.co_firstlineno):
                self.reject_modified_record("guard-rule.json", "replacementRule", edit, "R-10 rule")

    def test_replacement_rollback_requires_traps_journal_and_atomic_hold_release(self):
        for edit, error in (
                (lambda d: d["diagnostics"].remove("LOCAL_REPLACE_RECORDED"), "changed replacement decision support"),
                (lambda d: d["identity"]["inputs"].pop("verification/replacements/replace_rollback.py"),
                 "changed replacement decision support"),
                (lambda d: d["identity"]["inputs"].pop("verification/guard/replace_rollback.py"),
                 "changed replacement decision support"),
                (lambda d: d["identity"]["inputs"].pop("verification/replacementic/summary.json"),
                 "changed replacement decision support"),
                (lambda d: d["builds"]["baseline"].update(wasm=d["identity"]["wasm"]), "R-10 rollback images"),
                (lambda d: d.update(receiptSha256="0"*64), "R-10 rollback receipt"),
                (lambda d: d["reports"]["trap"]["stages"][0].update(check="PASS"), "R-10 rollback stage"),
                (lambda d: d["reports"]["trap"]["ticks"].update(
                    submitted=d["reports"]["control"]["ticks"]["submitted"] + 6), "R-10 rollback submissions"),
                (lambda d: d["observations"]["control"].update(refused=13), "Incomplete R-10 rollback"),
                (lambda d: d["observations"]["trap"].update(receipts=1), "Incomplete R-10 rollback"),
                (lambda d: d["observations"]["trap"].update(held=0), "Incomplete R-10 rollback"),
                (lambda d: d["observations"]["trap"].update(locked=0), "Incomplete R-10 rollback")):
            with self.subTest(field=edit.__code__.co_firstlineno):
                self.reject_modified_record("guard-replace-traps.json", "replacementRollback", edit, error)

    def test_staged_replacement_retains_v12_and_both_user_signatures(self):
        root = check.PROJECT / "exchange/artifacts"
        with self.assertRaisesRegex(ValueError, "Incomplete D-06 staged interface"):
            check.check_staged_replacement_interface(json.loads((root / "replacements/exchange.wire.json").read_text()))
        wire = json.loads((root / "staged-replace/exchange.wire.json").read_text())
        check.check_staged_replacement_interface(wire)
        original = Path.read_bytes
        for filename in ("exchange.manifest.json", "exchange.wire.json", "exchange.wasm"):
            target = root / "replacements" / filename
            def read(path):
                return b"changed" if path == target else original(path)
            with self.subTest(filename=filename), patch.object(Path, "read_bytes", read), \
                    self.assertRaisesRegex(ValueError, "D-06 staged predecessor"):
                check.check_staged_replacement_interface(wire)
        for data, field in ((wire, "constructor"), (wire, "encoding"), (wire, "format"), (wire["types"], "Action")):
            with self.subTest(field=field), patch.dict(data, {field: {}}), \
                    self.assertRaisesRegex(ValueError, "constructor or journal"):
                check.check_staged_replacement_interface(wire)
        methods = {m["name"]: m for m in wire["methods"]}
        for name in ("replace_order", "replacement_receipt", "pool_receipt", "close_unused_order"):
            with self.subTest(name=name), patch.dict(methods[name], request={}), \
                    self.assertRaisesRegex(ValueError, "Earlier order"):
                check.check_staged_replacement_interface(wire)
        for name in ("stage_replacement", "replace_with_stage"):
            method = methods[name]
            for change in (dict(mode="update" if name == "stage_replacement" else "query"),
                           dict(request=methods["replace_order"]["request"]),
                           dict(response=methods["replacement_receipt"]["response"]),
                           dict(requestBytes=64), dict(responseBytes=64)):
                with self.subTest(name=name, change=change), patch.dict(method, change), \
                        self.assertRaisesRegex(ValueError, "D-06 staged signature"):
                    check.check_staged_replacement_interface(wire)
            output = wire["types"][method["response"]["items"][0]["name"]]
            for field in output["fields"]:
                with self.subTest(method=name, field=field["name"]), patch.dict(field, name="unused"), \
                        self.assertRaisesRegex(ValueError, "D-06 staged signature"):
                    check.check_staged_replacement_interface(wire)

    def test_partial_staged_replacement_requires_exact_anchors_and_current_source(self):
        cases = list(check.records("cases.tsv", "id area reference models test status remaining"))
        row = next(r for r in cases if r["id"] == "D-06")
        with patch.dict(row, status="open"), self.assertRaisesRegex(ValueError, "D-06 requires a separate review"):
            check.check_local_reviews(cases)
        original = Path.read_bytes
        for task in check.STAGED_REPLACEMENT_SCENARIOS:
            source = f"verification/{task}.mjs"
            target = check.PROJECT / source
            changed = row["test"].replace(source + "#", source + "#invalid_")
            def read(path):
                return b"changed" if path == target else original(path)
            with self.subTest(anchor=task), patch.dict(row, test=changed), \
                    self.assertRaisesRegex(ValueError, "supporting record " + task):
                check.check_local_reviews(cases)
            with self.subTest(source=task), patch.object(Path, "read_bytes", read), \
                    self.assertRaisesRegex(ValueError, "supporting record " + task):
                check.check_local_reviews(cases)

    def test_staged_replacement_model_requires_clock_priority_rollback_and_queue_projection(self):
        check.check_staged_replacement_design()
        directory = check.PROJECT / "verification/stagedreplace/model"
        original = Path.read_bytes
        for filename, error in (("StageReplace.tla", "D-06 staged model"), ("StageReplace.cfg", "D-06 staged model"),
                                ("slots.py", "D-06 queue projection")):
            def read(path):
                return b"changed" if path == directory / filename else original(path)
            with self.subTest(filename=filename), patch.object(Path, "read_bytes", read), \
                    self.assertRaisesRegex(ValueError, error):
                check.check_staged_replacement_design()
        for folder, layer, witness, dropped, error in (
                ("model", "ICInstall", "NeverFresh", "drop", "D-06 staged model"),
                ("phase", "ICIngress", "NeverFresh", "consent", "D-06 phase model"),
                ("exit", "Rechain", "NeverLostExit", "emptyExit", "D-06 exit model")):
            summary = directory.parent / folder / "summary.json"
            for edit in (lambda d: d["model"]["modules"].pop("ICClock"),
                         lambda d: d["model"]["modules"].pop(layer),
                         lambda d: d["model"]["witnesses"].remove(witness),
                         lambda d: d["model"].update(distinctStates=83),
                         lambda d: d["controls"].pop(dropped),
                         lambda d: d["controls"][dropped].update(at="Observe"),
                         lambda d: d["controls"]["trap"].update(config=d["model"]["config"])):
                data = json.loads(summary.read_text())
                edit(data)
                read_text = Path.read_text
                def revised(path, *args, **kwargs):
                    return json.dumps(data) if path == summary else read_text(path, *args, **kwargs)
                with self.subTest(folder=folder, change=edit.__code__.co_firstlineno), \
                        patch.object(Path, "read_text", revised), self.assertRaisesRegex(ValueError, error):
                    check.check_staged_replacement_design()

    def test_staged_replacement_keeps_matching_sdk_receipts_and_preserves_upgrade_chain(self):
        def substitute_compiler(receipt):
            step = receipt["stages"][1]["preflight"]
            for kind in ("baseline", "candidate"):
                step[kind]["compiler"].update(identity="0"*64, raw="0"*64)

        for task, change, error in (
                ("stage-replace-trade", lambda r: r["scenario"].update(sha256="0"*64), "D-06 staged receipt"),
                ("stage-replace-trade", lambda r: r["scenario"].update(path="other.mjs"), "D-06 staged receipt"),
                ("stage-replace-browser", lambda r: r["pocketIc"].update(sha256="0"*64), "D-06 staged receipt"),
                ("stage-replace-browser", lambda r: r.update(assertionsPassed=1), "D-06 staged image"),
                ("stage-replace-exit", lambda r: r["artifact"].update(sha256="0"*64), "D-06 staged image"),
                ("stage-replace-sell", lambda r: r["scenario"].update(bytes=0), "D-06 staged receipt"),
                ("stage-replace-capacity", lambda r: r["ticks"].update(completed=-1), "D-06 staged receipt"),
                ("stage-replace-capacity", lambda r: r.update(installedWasmSha256="0"*64), "D-06 staged image"),
                ("keep-stage-replace", lambda r: r["baseline"].update(sha256="0"*64), "changed-image D-06 staged"),
                ("keep-stage-replace", lambda r: r["stages"].pop(), "changed-image D-06 staged"),
                ("keep-stage-replace", lambda r: r["stages"][1].update(verified=1), "D-06 staged KEEP chain"),
                ("keep-stage-replace", substitute_compiler, "D-06 staged KEEP chain"),
                ("keep-stage-replace", lambda r: r["stages"][1]["preflight"]["baseline"].update(
                    manifest=r["baseline"]["path"]), "D-06 staged KEEP chain")):
            with self.subTest(task=task, field=change.__code__.co_firstlineno):
                edit = self.rehash_receipt("stagedReplacementReceipts", task, change)
                self.reject_modified_record("guard-cases.json", "sha256", edit, error)

    def test_staged_replacement_requires_both_parent_phases_recovery_and_reserves(self):
        for task, field, wrong in (
                ("stage-replace-trade", "commitment", [14, 14, 0]), ("stage-replace-trade", "busy", 0),
                ("stage-replace-trade", "dispatch", ["before", "after"]), ("stage-replace-trade", "queue", [1, 2]),
                ("stage-replace-trade", "staleSelector", 0), ("stage-replace-trade", "epochMismatch", 0),
                ("stage-replace-trade", "refusals", [3, 6]), ("stage-replace-trade", "partialAtoms", "0"),
                ("stage-replace-trade", "pools", "0"), ("stage-replace-trade", "locks", "0"),
                ("stage-replace-browser", "recovered", 1), ("stage-replace-browser", "invalidReads", True),
                ("stage-replace-browser", "lostReplies", 1), ("stage-replace-browser", "parked", 2),
                ("stage-replace-browser", "changedTerms", 0), ("stage-replace-browser", "finalHeld", "0"),
                ("stage-replace-browser", "otherLocked", "0"), ("stage-replace-browser", "unchangedLedgers", 4),
                ("stage-replace-exit", "preDispatchLosses", 0), ("stage-replace-exit", "pending", 1),
                ("stage-replace-exit", "lostPayoutReplies", 0), ("stage-replace-exit", "withdrawals", 2),
                ("stage-replace-exit", "paid", "5000000"), ("stage-replace-exit", "held", "0"),
                ("stage-replace-exit", "unchangedLedgers", 5), ("stage-replace-sell", "feeMismatchAtoms", 0),
                ("stage-replace-sell", "blockedReviews", 0), ("stage-replace-sell", "replacements", 2),
                ("stage-replace-sell", "releasedBase", "50000000"), ("stage-replace-sell", "finalHeld", "0"),
                ("stage-replace-sell", "sellerProceeds", "5995751")):
            def edit(data):
                data["journeys"][task][field] = wrong
            with self.subTest(task=task, field=field):
                self.reject_modified_record("guard-cases.json", "sha256", edit, "Incomplete D-06 staged")

    def test_staged_replacement_profile_keeps_queue_fees_replays_and_call_counts(self):
        data = json.loads((check.PROJECT / "results/guard-cases.json").read_text())
        cost = runpy.run_path(str(check.PROJECT / "verification/stagedreplace/cost.py"))
        self.assertEqual(cost["controls"](data["journeys"]["stage-replace-capacity"])["controls"], 49)
        for change, error in (
                (lambda d: d["priority"].reverse(), "D-06 queue priority"),
                (lambda d: d.update(expiredWaiting=64), "D-06 queue priority"),
                (lambda d: d.update(lockedEach="0"), "D-06 queue priority"),
                (lambda d: d["windows"].pop(), "incomplete D-06 installed profile"),
                (lambda d: d["windows"][0]["decision"].__setitem__(6, 0), "D-06 cancellation"),
                (lambda d: d["windows"][3]["decision"].__setitem__(9, 1), "D-06 cancellation"),
                (lambda d: d["windows"][14]["balance"].__setitem__(1, 1), "D-06 cancellation"),
                (lambda d: d["windows"][-1]["rows"].append({}), "D-06 timer work"),
                (lambda d: d["windows"][11]["rows"].pop(), "D-06 timer work"),
                (lambda d: d["windows"][0]["rows"][0]["row"].__setitem__(0, 1), "D-06 external calls"),
                (lambda d: d["instructions"].update(parked=0), "D-06 instruction totals")):
            def edit(data):
                change(data["journeys"]["stage-replace-capacity"])
            with self.subTest(field=change.__code__.co_firstlineno):
                self.reject_modified_record("guard-cases.json", "sha256", edit, error)

    def test_staged_replacement_requires_atomic_queue_and_hold_rollback(self):
        support = "changed staged replacement support"
        for edit, error in (
                (lambda d: d["diagnostics"].remove("LOCAL_RESTAGE_COMPACT"), support),
                (lambda d: d["identity"]["inputs"].pop("verification/guard/restage_rollback.py"), support),
                (lambda d: d["identity"]["inputs"].pop("verification/stagedreplace/model/summary.json"), support),
                (lambda d: d["identity"]["inputs"].pop("verification/restage-trap.mjs"), support),
                (lambda d: d["builds"]["baseline"].update(wasm=d["identity"]["wasm"]), "D-06 staged rollback images"),
                (lambda d: d.update(receiptSha256="0"*64), "D-06 staged rollback receipt"),
                (lambda d: d["reports"]["trap"]["stages"][0].update(check="PASS"), "D-06 staged rollback stage"),
                (lambda d: d["reports"]["trap"]["ticks"].update(
                    submitted=d["reports"]["control"]["ticks"]["submitted"] + 6), "D-06 staged rollback submissions"),
                (lambda d: d["observations"]["control"].update(refused=13), "Incomplete D-06 staged rollback"),
                (lambda d: d["observations"]["trap"].update(receipts=1), "Incomplete D-06 staged rollback"),
                (lambda d: d["observations"]["trap"].update(waiting=128), "Incomplete D-06 staged rollback"),
                (lambda d: d["observations"]["trap"].update(held=0), "Incomplete D-06 staged rollback"),
                (lambda d: d["observations"]["trap"].update(locked=0), "Incomplete D-06 staged rollback")):
            with self.subTest(field=edit.__code__.co_firstlineno):
                self.reject_modified_record("guard-restage-traps.json", "stagedReplacementRollback", edit, error)

    def test_guard_preserves_all_earlier_signatures_and_replacement_approval_fields(self):
        root = check.PROJECT / "exchange/artifacts"
        previous = json.loads((root / "staged-replace/exchange.wire.json").read_text())
        with self.assertRaisesRegex(ValueError, "Incomplete D-07 price guard interface"):
            check.check_guard_interface(previous)
        wire = json.loads((root / "guard/exchange.wire.json").read_text())
        check.check_guard_interface(wire)
        original = Path.read_bytes
        for filename in ("exchange.manifest.json", "exchange.wire.json", "exchange.wasm"):
            target = root / "staged-replace" / filename
            def read(path):
                return b"changed" if path == target else original(path)
            with self.subTest(filename=filename), patch.object(Path, "read_bytes", read), \
                    self.assertRaisesRegex(ValueError, "D-07 price guard predecessor"):
                check.check_guard_interface(wire)
        with patch.dict(wire["types"], Action={}), self.assertRaisesRegex(ValueError, "constructor or journal"):
            check.check_guard_interface(wire)
        methods = {m["name"]: m for m in wire["methods"]}
        for name in ("replace_with_stage", "stage_replacement", "order", "replace_order", "replacement_receipt"):
            with self.subTest(legacy=name), patch.dict(methods[name], request={}), \
                    self.assertRaisesRegex(ValueError, "Earlier order"):
                check.check_guard_interface(wire)
        for name in ("price_guard", "guard_evidence", "enable_test_price_guard", "replace_guarded",
                     "replace_with_stage_guarded"):
            method = methods[name]
            for change in (dict(mode="update" if method["mode"] == "query" else "query"),
                           dict(request=dict(method["request"], items=method["request"]["items"][:-1])),
                           dict(response=methods["replacement_receipt"]["response"]),
                           dict(requestBytes=64)):
                with self.subTest(method=name, change=change), patch.dict(method, change), \
                        self.assertRaisesRegex(ValueError, "D-07 price guard signature"):
                    check.check_guard_interface(wire)
        quote = wire["types"][methods["price_guard"]["response"]["items"][0]["name"]]
        for field in quote["fields"]:
            with self.subTest(field=field["name"]), patch.dict(field, name="missing"), \
                    self.assertRaisesRegex(ValueError, "D-07 price guard signature"):
                check.check_guard_interface(wire)

    def test_guard_requires_active_scenario_links_even_on_partial_rows(self):
        cases = list(check.records("cases.tsv", "id area reference models test status remaining"))
        for key in ("D-06", "D-07", "R-10", *check.GUARD_ROWS):
            row = next(r for r in cases if r["id"] == key)
            tasks = {"keep-guard"} if key == "R-10" else {"guard-orders"}
            for task in check.GUARD_SCENARIOS if key in ("D-06", "D-07") else tasks:
                marker = f"verification/{task}.mjs#"
                with self.subTest(key=key, task=task), patch.dict(row, test=row["test"].replace(marker, marker+"old_")), \
                        self.assertRaisesRegex(ValueError, f"supporting record {task}"):
                    check.check_local_reviews(cases)
        row = next(r for r in cases if r["id"] == "D-07")
        for anchor in ("verify", "control"):
            with patch.dict(row, test=row["test"].replace(f"guarded-trap.mjs#{anchor}", "guarded-trap.mjs#seed")), \
                    self.assertRaisesRegex(ValueError, "D-07 rollback scenario links"):
                check.check_local_reviews(cases)
        with patch.dict(row, status="open"), self.assertRaisesRegex(ValueError, "D-07 requires a separate review"):
            check.check_local_reviews(cases)

    def test_guard_requires_matching_ic_activation_and_motoko_evidence(self):
        check.check_guard_design()
        original = Path.read_bytes
        for folder, files in (
                ("guard", ["bands.py"]),
                ("guard/activation", ["GuardActivation.tla", "GuardActivation.cfg", "verification.toml",
                                      "summary.json", "rehearse.sh", "check.py"]),
                ("priceadmission/model", ["PriceAdmission.tla", "PriceAdmission.cfg", "summary.json",
                                          "check.py", "boundaries.py", "native_units.py", "rehearse.sh", "verification.toml"]),
                ("priceadmission/motoko", ["fixture.mo.in", "replay.json", "replay.py"])):
            for name in files:
                target = check.PROJECT / "verification" / folder / name
                def changed(path):
                    return original(path) + b" " if path == target else original(path)
                with self.subTest(target=target), patch.object(Path, "read_bytes", changed), \
                        self.assertRaisesRegex(ValueError, "D-07"):
                    check.check_guard_design()

    def test_guard_receipts_bind_same_wasm_and_both_upgrades(self):
        for task, change, error in (
                ("guard-trade", lambda r: r["scenario"].update(sha256="0"*64), "D-07 receipt"),
                ("guard-trade", lambda r: r.update(assertionsPassed=1), "D-07 image"),
                ("guard-orders", lambda r: r["ticks"].update(completed=-1), "D-07 receipt"),
                ("guard-orders", lambda r: r.update(installedWasmSha256="0"*64), "D-07 image"),
                ("guard-browser", lambda r: r["pocketIc"].update(sha256="0"*64), "D-07 receipt"),
                ("guard-browser", lambda r: r["artifact"].update(sha256="0"*64), "D-07 image"),
                ("keep-guard", lambda r: r["baseline"].update(sha256="0"*64), "changed-image D-07"),
                ("keep-guard", lambda r: r["stages"].pop(), "changed-image D-07"),
                ("keep-guard", lambda r: r["stages"][1].update(verified=1), "D-07 KEEP chain"),
                ("keep-guard", lambda r: r["stages"][1]["preflight"]["baseline"].update(
                    wasm_sha256="0"*64), "D-07 KEEP chain")):
            with self.subTest(task=task, field=change.__code__.co_firstlineno):
                edit = self.rehash_receipt("guardReceipts", task, change)
                self.reject_modified_record("guard-cases.json", "sha256", edit, error)

    def test_guard_preserves_price_vs_business_decisions_and_exit_rights(self):
        for task, field, value in (
                ("guard-trade", "legacy", [0, 0]), ("guard-trade", "conversion", True),
                ("guard-trade", "rule", 1), ("guard-trade", "priceRefusals", [24, 25, 6]),
                ("guard-trade", "funding", 24), ("guard-trade", "ageSeconds", [179, 180]),
                ("guard-trade", "replayed", 5), ("guard-browser", "recovered", 1),
                ("guard-browser", "refused", 23), ("guard-browser", "changedTouch", 26),
                ("guard-browser", "stale", 0), ("guard-browser", "invalidReads", 0),
                ("guard-browser", "finalFree", "0"), ("guard-browser", "unchangedLedgers", 4),
                ("guard-orders", "outboundCalls", 1), ("guard-orders", "activationSources", [1]),
                ("guard-orders", "profiles", ["order"]), ("guard-orders", "staleAfterNs", "180000000000"),
                ("guard-orders", "feeAtoms", "84000"), ("guard-orders", "withdrawalAtoms", "0"),
                ("guard-orders", "payoutBlocks", 2), ("guard-orders", "ledgers", 4)):
            def edit(data):
                data["journeys"][task][field] = value
            with self.subTest(task=task, field=field):
                self.reject_modified_record("guard-cases.json", "sha256", edit, "Incomplete D-07 outcomes")

    def test_guarded_replacement_keeps_price_evidence_and_journal_atomic(self):
        support = "changed guarded replacement support"
        for edit, error in (
                (lambda d: d["diagnostics"].remove("LOCAL_GUARDED_RECORDED"), support),
                (lambda d: d["identity"]["inputs"].pop("verification/guard/guarded_rollback.py"), support),
                (lambda d: d["identity"]["inputs"].pop("verification/guard/guarded-trap.mjs"), support),
                (lambda d: d["identity"]["inputs"].pop("verification/priceadmission/model/summary.json"), support),
                (lambda d: d["builds"]["baseline"].update(wasm=d["identity"]["wasm"]), "D-07 rollback images"),
                (lambda d: d.update(receiptSha256="0"*64), "D-07 rollback receipt"),
                (lambda d: d["reports"]["trap"]["stages"][0].update(check="PASS"), "D-07 rollback stage"),
                (lambda d: d["reports"]["trap"]["ticks"].update(
                    submitted=d["reports"]["control"]["ticks"]["submitted"] + 6), "D-07 rollback submissions"),
                (lambda d: d["observations"]["control"].update(refused=6), "Incomplete D-07 rollback"),
                (lambda d: d["observations"]["trap"].update(evidence=1), "Incomplete D-07 rollback"),
                (lambda d: d["observations"]["trap"].update(waiting=128), "Incomplete D-07 rollback"),
                (lambda d: d["observations"]["trap"].update(locked=0), "Incomplete D-07 rollback")):
            with self.subTest(field=edit.__code__.co_firstlineno):
                self.reject_modified_record("guard-guarded-traps.json", "guardedReplacementRollback", edit, error)

    def test_partial_timeout_scope_still_requires_pinned_support(self):
        cases = list(check.records("cases.tsv", "id area reference models test status remaining"))
        for key in ("T-01", "T-03"):
            row = next(r for r in cases if r["id"] == key)
            for name in check.STALL_SCENARIOS:
                prefix = "verification/" + name + ".mjs#"
                remaining = ",".join(link for link in row["test"].split(",") if not link.startswith(prefix))
                with self.subTest(key=key, scenario=name), patch.dict(row, test=remaining), \
                        self.assertRaisesRegex(ValueError, "supporting record " + name):
                    check.check_local_reviews(cases)
        original = Path.read_bytes
        fixtures = {f"verification/{name}.mjs": "supporting record " + name for name in check.STALL_SCENARIOS}
        fixtures.update({
            "results/guard-timeout-traps.json": "Timeout decision evidence changed",
            "verification/guard/timeout_rollback.py": "changed timeout decision support",
            "verification/stall-trap.mjs": "changed timeout decision support",
            "verification/timeoutpolicy/TimeoutPolicy.tla": "changed timeout decision support",
        })
        for path, error in fixtures.items():
            target = check.PROJECT / path
            def read(filename):
                return b"changed" if filename == target else original(filename)
            with self.subTest(path=path), patch.object(Path, "read_bytes", read), \
                    self.assertRaisesRegex(ValueError, error):
                check.check_local_reviews(cases)

    def test_timeout_outcomes_require_distinct_receipts_and_one_release(self):
        for name in check.STALL_SCENARIOS:
            def reused(data):
                reports = data["reports"]
                reports[name]["receiptSha256"] = reports["handle-trade"]["receiptSha256"]
            with self.subTest(name=name):
                self.reject_modified_record("guard-cases.json", "sha256", reused, "reused limit receipts")
        for task, key, wrong in (("stall-trade", "askE8", "980000048"),
                                 ("stall-browser", "refundStatuses", [57, 34]),
                                 ("stall-sweep", "fills", 252),
                                 ("stall-sweep", "heldThenReleased", "306307"),
                                 ("stall-sweep", "vault", "18743"),
                                 ("stall-capacity", "revisionDelta", 262),
                                 ("stall-race", "ageOffsetsNs", [-1, 0, 0]),
                                 ("stall-race", "timer", False)):
            def edit(data):
                data["journeys"][task][key] = wrong
            with self.subTest(task=task, field=key):
                self.reject_modified_record("guard-cases.json", "sha256", edit, "Incomplete stall")
        def skipped_timer(data):
            data["diagnostics"].remove("LOCAL_STALL_FOK_TIMER")
        def wrong_hold(data):
            for row in data["observations"].values():
                row["held"] = row["reserved"]
        def double_refund(data):
            data["observations"]["trap"]["refunded"] *= 2
        for edit, error in ((skipped_timer, "changed timeout decision support"),
                            (wrong_hold, "Timeout rollback"), (double_refund, "Timeout rollback")):
            with self.subTest(change=edit.__name__):
                self.reject_modified_record("guard-timeout-traps.json", "timeoutRollback", edit, error)

    def test_stall_profile_requires_local_trading_and_complete_timer_dispatches(self):
        cost = runpy.run_path(str(check.PROJECT / "verification/stall/cost.py"))["stall_cost"]
        original = (check.PROJECT / "results/guard-cases.json").read_text()
        def fresh():
            return json.loads(original)["journeys"]["stall-capacity"]
        self.assertGreater(cost(fresh(), check.check)["timerDispatches"], 0)
        for entry in ("canister_update stage_stall_limit", "canister_update settle_stages",
                      "canister_update cancel_released", "canister_global_timer"):
            row = fresh()
            victim = next(r for w in row["windows"] for r in w["rows"] if r["entry"] == entry)
            victim["sent"] = 9
            with self.subTest(entry=entry), self.assertRaisesRegex(ValueError, "unexpected calls"):
                cost(row, check.check)
        row = fresh()
        window = next(w for w in row["windows"] if w["label"] == "first")
        callback = next(r for r in window["rows"] if r["entry"].startswith("callback "))
        window["rows"].remove(callback)
        row["instructions"]["first"] -= callback["instructions"]
        with self.assertRaisesRegex(ValueError, "unexpected calls"):
            cost(row, check.check)

    def test_single_id_exit_requires_new_api_owner_and_independent_receipt(self):
        old = check.PROJECT / "exchange/artifacts/limits/exchange.wire.json"
        with self.assertRaisesRegex(ValueError, "Incomplete T-01 interface"):
            check.check_limit_interface(json.loads(old.read_text())["methods"])
        for task, key, wrong in [("handle-trade", "orderId", "41"),
                                 ("handle-view", "cancellationsDelivered", 2),
                                 ("handle-view", "key", "9007199254740992"),
                                 ("handle-view", "returnedOnClose", "101101000"),
                                 ("handle-capacity", "cancelled", 128)]:
            def edit(data):
                data["journeys"][task][key] = wrong
            with self.subTest(task=task, field=key):
                self.reject_modified_record("guard-cases.json", "sha256", edit, "Incomplete single-order")
        def other_order_unlocked(data):
            data["observations"]["control"]["heldAfter"] = 0
        self.reject_modified_record("guard-cancel-traps.json", "handleRollback",
                                    other_order_unlocked, "ID cancellation rollback mismatch")

    def test_id_profile_rejects_unpaired_timers_and_outbound_sends(self):
        cost = runpy.run_path(str(check.PROJECT / "verification/handles/cost.py"))["handle_cost"]
        original = (check.PROJECT / "results/guard-cases.json").read_text()
        def fresh():
            return json.loads(original)["journeys"]["handle-capacity"]
        profile = fresh()
        self.assertGreater(cost(profile, check.check)["timerDispatches"], 0)
        for label in ("close", "foreign", "replay", "last"):
            row = fresh()
            victim = next(r for r in row["handleCalls"][label] if r["entry"] == "canister_update cancel_released")
            victim["sent"] = 1
            with self.subTest(label=label), self.assertRaisesRegex(ValueError, "unexpected calls"):
                cost(row, check.check)
        for change in ("missing", "extra"):
            row = fresh()
            group = row["handleCalls"]["release"]
            i = next(i for i, r in enumerate(group) if r["entry"].startswith("callback "))
            if change == "missing":
                del group[i]
            else:
                group.insert(i, group[i].copy())
            row["instructions"]["release"] = sum(r["instructions"] for r in group)
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, "unexpected calls"):
                cost(row, check.check)

    def test_limit_traps_need_archive_rollback_and_clean_exit(self):
        def missing_cut(data):
            data["diagnostics"].remove("LOCAL_LIMIT_ARCHIVE")
        def changed_control(data):
            data["reports"]["control"]["installedWasmSha256"] = data["builds"]["baseline"]["wasm"]
        def missing_model(data):
            del data["identity"]["inputs"]["verification/stagerest/StageRest.tla"]
        def duplicate_exit(data):
            data["observations"]["trap"]["cancellations"] += 1
        for change, error in ((missing_cut, "changed limit decision support"),
                              (changed_control, "changed limit decision support"),
                              (missing_model, "changed limit decision support"),
                              (duplicate_exit, "T-01 rollback")):
            with self.subTest(change=change.__name__):
                self.reject_modified_record("guard-decision-traps.json", "limitDecisionRollback",
                                            change, error)

    def test_price_cases_each_require_their_own_installed_scenarios(self):
        cases = list(check.records("cases.tsv", "id area reference models test status remaining"))
        for key, extra in (("P-01", "price-cost"), ("P-02", "price-breaker"), ("P-04", "price-breaker")):
            row = next(r for r in cases if r["id"] == key)
            for scenario in ("price-quorum", "price-view", "price-epochs", "keep-marks", extra):
                prefix = f"verification/{scenario}.mjs#"
                remaining = ",".join(link for link in row["test"].split(",") if not link.startswith(prefix))
                with self.subTest(case=key, scenario=scenario), patch.dict(row, test=remaining), \
                        self.assertRaisesRegex(ValueError, "supporting record " + scenario):
                    check.check_local_reviews(cases)

    def test_changed_price_scenario_cannot_keep_its_review(self):
        cases = list(check.records("cases.tsv", "id area reference models test status remaining"))
        original = Path.read_bytes
        for scenario in ("price-quorum", "price-view", "price-cost", "price-epochs", "price-breaker", "keep-marks"):
            target = check.PROJECT / f"verification/{scenario}.mjs"
            def read(path):
                return b"changed" if path == target else original(path)
            with self.subTest(scenario=scenario), patch.object(Path, "read_bytes", read), \
                    self.assertRaisesRegex(ValueError, "supporting record " + scenario):
                check.check_local_reviews(cases)

    def test_retained_fills_require_the_reviewed_upgrade_scenario(self):
        original = Path.read_bytes
        target = check.PROJECT / "verification/keep-fills.mjs"
        def read(path):
            return b"changed" if path == target else original(path)
        with patch.object(Path, "read_bytes", read), self.assertRaisesRegex(ValueError, "supporting record keep-fills"):
            check.audit(UPSTREAM)

    def test_supporting_scenario_must_still_match_its_receipt(self):
        original = Path.read_bytes
        target = check.PROJECT / "verification/cancel-open.mjs"
        def read(path):
            return b"changed" if path == target else original(path)
        with patch.object(Path, "read_bytes", read), self.assertRaisesRegex(ValueError, "supporting record cancel-open"):
            check.audit(UPSTREAM)

    def test_changed_evidence_is_not_a_pass(self):
        review = self.temp / "local.json"
        data = json.loads(check.REVIEW.read_text())
        data["sha256"] = "0" * 64
        review.write_text(json.dumps(data))
        with patch.object(check, "REVIEW", review):
            with self.assertRaisesRegex(ValueError, "Local evidence changed"):
                check.audit(UPSTREAM)


if __name__ == "__main__":
    unittest.main()
