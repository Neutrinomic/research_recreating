"""Exercise the cross-service checks with altered records held only in memory."""
from copy import deepcopy
import json
from pathlib import Path
import runpy
import unittest

C = runpy.run_path(str(Path(__file__).with_name("check.py")))
SPEC = (C["ROOT"] / "SPEC.md").read_text()
PARITY = (C["ROOT"] / "PARITY.md").read_text()
ROWS = {key: json.loads((C["APP"] / "services" / name).read_bytes()) for key, name in C["EVIDENCE"].items()}
IMAGES = {key: C["image"](*value) for key, value in C["IMAGES"].items()}


class JourneyIndex(unittest.TestCase):
    def test_inventory(self):
        plan = C["JOURNEYS"]
        check = C["inventory"]
        self.assertEqual(len(check(SPEC, PARITY, plan)), 22)
        for key in plan:
            with self.subTest(key=key):
                with self.assertRaises(ValueError):
                    check(SPEC, PARITY, {**plan, key: []})
        with self.assertRaises(ValueError):
            check(SPEC.replace("**J2. Authorize.**", "**J1. Authorize.**"), PARITY, plan)
        with self.assertRaises(ValueError):
            check(SPEC, PARITY.replace("| J21 | Open | Open |", "| J21 | Open | Local |", 1), plan)
        with self.assertRaises(ValueError):
            check(SPEC, PARITY, {**plan, "J6": ["unknown"]})

    def test_changed_results(self):
        check = C["validate"]
        check(IMAGES, ROWS)
        for name, value in [
            ("trader.outcome.net", 5986), ("trader.owner.after", 1), ("trader.owner.stalePageRejected", False),
            ("threshold.outcomes.below.available", 0), ("threshold.outcomes.equal.reserved", 3),
            ("threshold.outcomes.above.reserved", 0), ("threshold.outcomes.above.refund", 2),
            ("wallet.positions.floor", "666202"), ("wallet.replacement.automaticId", "3"),
            ("creator.observed.identity.recovered", 5), ("creator.observed.identity.staleOwnerRejected", False),
            ("returns.transfers.0.3", 5), ("returns.replacement", ROWS["returns"]["retired"]),
            ("authority.controllerOrOriginChanges", 1), ("owner.events.Certified recovery.replay", True),
            ("owner.events.ICRC_EXPORT.held", 0), ("ledgers.paths.provision.tests", {}),
            ("managed.after.direct", 3), ("managed.after.replayPaid", True),
            ("catalog.reactor.reactorConfirmed", 3), ("upgrades.protectedRollbacks", 4),
            ("fees.settlementTwice.governanceNet", "2354"), ("fees.capacityFreshAndKeep.exit.paid", 0),
            ("market.images.catalog", ROWS["fees"]["artifacts"]["catalog"]["wasm"]),
            ("relocated.receipts.preflight", "success"), ("rebuild.wasm", ROWS["relocated"]["relocated"]["sha256"]["wasm"]),
            ("installed.registry", IMAGES["fees"]["wasm"]), ("archive.retainedMethods", 104),
            ("regression.wasm", IMAGES["registry"]["wasm"]), ("registry.reports", {}),
            ("reconnect.observed.registry", IMAGES["catalog"]["wasm"]),
        ]:
            with self.subTest(key=name):
                changed = deepcopy(ROWS)
                parts = [int(k) if k.isdecimal() else k for k in name.split(".")]
                dest = changed
                for key in parts[:-1]:
                    dest = dest[key]
                dest[parts[-1]] = value
                with self.assertRaises(ValueError):
                    check(IMAGES, changed)


if __name__ == "__main__":
    unittest.main()
