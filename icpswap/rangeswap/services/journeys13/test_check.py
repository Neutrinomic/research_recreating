"""Exercise the cross-service verifier without writing to the retained workspace."""
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
import re
import unittest
from unittest.mock import patch

spec = spec_from_file_location("journey_check", Path(__file__).with_name("check.py"))
index = module_from_spec(spec)
spec.loader.exec_module(index)


class JourneyChecks(unittest.TestCase):
    def altered(self, name, mutate):
        read = index.read
        file = index.local(index.CHANNELS.get(name, name))

        def edited(path):
            result = read(path)
            if index.local(path) == file:
                mutate(result)
            return result

        with patch.object(index, "read", edited):
            with self.assertRaises(ValueError):
                index.summarize()

    def test_exact_images(self):
        for name, field in (("wallet", "pool"), ("returns", "registry"), ("installer", "candidate"),
                            ("catalog", "status"), ("pool", "pocketIc")):
            with self.subTest(report=name):
                self.altered(name, lambda item: item.update({field: "changed"}))

    def test_reports_require_the_original_exercises(self):
        self.altered("pool", lambda item: item["trials"].popitem())
        self.altered("icrc", lambda item: item["paths"].pop("provision"))
        self.altered("catalog", lambda item: item["result"].update(reactorConfirmed=3))
        self.altered("fees", lambda item: item["settlementAtoms"].update(governanceNet="1178"))
        self.altered("trader", lambda item: item["runs"]["repeat"].update(report="changed"))
        self.altered("returns", lambda item: item["transfers"][0].__setitem__(3, item["transfers"][0][2]))
        self.altered("pricing", lambda item: item.update(assertionsPassed=False))
        self.altered("routes", lambda item: item["afterKeep"].update(recovered=18))
        self.altered("paired", lambda item: item["trials"].pop("keep"))

    def test_no_skipped_plans_or_failed_wallet_checks(self):
        self.altered("services/authority-checks/target/checked/report.json", lambda d: d.update(skipped=["auth"]))
        self.altered("services/creator/pricing/target/release/report.json",
                     lambda d: d["checks"][2].update(status="bounded"))
        self.altered("services/journeys13/wallet/target/repeated/handoff.json", lambda d: d.update(status="FAIL"))

    def test_files_are_app_local(self):
        for file in ("../SPEC.md", index.APP.parent / "SPEC.md", index.APP):
            with self.assertRaises(ValueError):
                index.local(file)

    def test_the_same_journey_numbers_are_in_the_guide_and_spec(self):
        guide = re.findall(r"^\| (J\d+) ", (index.HERE/"README.md").read_text(), re.M)
        source = re.findall(r"^\*\*(J\d+)\.", (index.APP.parent/"SPEC.md").read_text(), re.M)
        self.assertEqual(source, guide)
        self.assertEqual(source, [f"J{i}" for i in range(1,23)])
        self.assertEqual(guide, list(index.summarize()["journeys"]))


if __name__ == "__main__":
    unittest.main()
