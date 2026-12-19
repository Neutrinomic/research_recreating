"""Offline controls. Change in-memory copies only, leaving the frozen release intact."""
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from stagedreplace import baseline as gate


def saved(suffix):
    return json.loads((gate.ROOT / f'results/replacements-{suffix}.json').read_bytes())


class FrozenReplacementTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.release, cls.cases = saved('release'), saved('cases')
        cls.runner = saved('workload')['identity']['profiler']
        cls.build = json.loads(gate.REPLACEMENTS.read_bytes())
        cls.policy = json.loads(gate.REPLACEMENTS.with_name('exchange.policies.json').read_bytes())
        cls.summary, cls.sources, cls.archive = gate.replacements_baseline()

    def test_only_retained_files_are_read(self):
        paths = set(self.summary['files']) | set(self.release['poolsBaseline']['files'])
        paths.add('exchange/artifacts/closure/exchange.wire.json')
        seen = set()
        original_open = Path.open

        def guarded(path, *args, **kwargs):
            name = str(path.relative_to(gate.ROOT))
            self.assertIn(name, paths)
            seen.add(name)
            return original_open(path, *args, **kwargs)

        candidate = self.summary['frozenInputs'] | {'src/venue/mod.rs': 'modified'}
        with patch.object(Path, 'open', guarded):
            result = gate.replacements_baseline(candidate=candidate)
        self.assertEqual(paths, seen)
        self.assertEqual(result, (self.summary, self.sources, self.archive))
        self.assertEqual((len(self.sources), len(self.summary['frozenInputs']), self.summary['receipts']),
                         (322, 31, 131))

    def test_changed_frozen_layout(self):
        name = 'src/root/memory/v12.rs'
        with self.assertRaisesRegex(ValueError, name):
            gate.replacements_baseline(candidate=self.summary['frozenInputs'] | {name: '0' * 64})

    def test_wire_limits_and_history(self):
        schema = json.loads(gate.REPLACEMENTS.with_name('exchange.wire.json').read_bytes())
        method, = [m for m in schema['methods'] if m['name'] == 'replacement_receipt']
        method['request']['items'][0]['bits'] = 32
        with self.assertRaisesRegex(ValueError, 'Wire'):
            gate.wire_identity(self.release, schema)
        with self.assertRaisesRegex(ValueError, 'Wire history'):
            gate.replacements_baseline(wire_compatibility=lambda _: self.release['poolsBaseline']['wireCompatibility'])

    def test_different_embedded_receipt(self):
        cases = saved('cases')
        cases['replacementReceipts']['replace-trade'] += ' '
        evidence = (gate.ROOT / 'results/replacements-evidence.tar.gz').read_bytes()
        with self.assertRaisesRegex(ValueError, 'replace-trade'):
            gate.check_evidence(self.release, cases, self.runner, self.sources, evidence)

    def test_keep_must_replay_both_decisions(self):
        name = 'keep-replacements'
        receipt = json.loads(self.cases['replacementReceipts'][name])
        receipt['stages'][1]['check'] = receipt['stages'][0]['check']
        with self.assertRaisesRegex(ValueError, name):
            gate.check_keep(name, receipt, self.release['installed'][name], self.release['manifest'])

    def test_all_nine_trap_families_require_verified_recovery(self):
        self.assertEqual(len(gate.PROBES), 9)
        for suffix, key, family, count in gate.PROBES:
            with self.subTest(family=family):
                name = f'results/replacements-{suffix}.json'
                data = saved(suffix)
                data['reports']['trap']['stages'][0]['verified'] = False
                # Check the semantic gate even if the embedded checksum was recomputed.
                if family != 'paired':
                    del data['receiptSha256']
                    data['receiptSha256'] = gate.digest(json.dumps(data, sort_keys=True, separators=(',', ':')).encode())
                with self.assertRaisesRegex(ValueError, name):
                    gate.check_probe(self.release, self.runner, name, data, key, family, count)

    def test_quota_from_previous_image(self):
        row = saved('quota')
        row['installedWasmSha256'] = self.release['poolsBaseline']['wasm']
        with self.assertRaisesRegex(ValueError, 'pool quota'):
            gate.check_quota(self.release, self.runner, row)

    def test_rule_mismatch_cannot_count_as_success(self):
        report = saved('rule')
        report['reports']['cross']['stages'][0]['stableUnchanged'] = False
        with self.assertRaisesRegex(ValueError, 'rule cross'):
            gate.check_rule(self.release, self.runner, report, self.build, self.sources,
                            Path(self.cases['applicationRoot']), self.policy)

    def test_rule_swapped_manifests(self):
        report = saved('rule')
        report['records']['changed'] = report['records']['clean']
        with self.assertRaisesRegex(ValueError, 'scratch SDK'):
            gate.check_rule(self.release, self.runner, report, self.build, self.sources,
                            Path(self.cases['applicationRoot']), self.policy)

    def test_altered_comparison_totals_and_prior_bundle(self):
        bundle = (gate.ROOT / gate.BEFORE).read_bytes()
        release = saved('release')
        release['replacementComparison']['saved']['instructions'] += 1
        with self.assertRaisesRegex(ValueError, 'replacement comparison'):
            gate.check_comparison(release, self.runner, bundle, self.build)
        with self.assertRaisesRegex(ValueError, 'before-wake'):
            gate.check_comparison(self.release, self.runner, bundle[:-1], self.build)


if __name__ == '__main__':
    unittest.main()
