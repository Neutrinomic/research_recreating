"""Offline controls. Change in-memory copies only, leaving the frozen release intact."""
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from guard import baseline as gate


def saved(suffix):
    return json.loads((gate.ROOT / f'results/staged-replace-{suffix}.json').read_bytes())


def update_checksum(report):
    del report['receiptSha256']
    raw = json.dumps(report, sort_keys=True, separators=(',', ':')).encode()
    report['receiptSha256'] = gate.digest(raw)


class FrozenStagedTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.release, cls.cases = saved('release'), saved('cases')
        cls.runner = saved('workload')['identity']['profiler']
        cls.build = json.loads(gate.STAGED.read_bytes())
        cls.policy = json.loads(gate.STAGED.with_name('exchange.policies.json').read_bytes())
        cls.summary, cls.sources, cls.archive = gate.staged_baseline()

    def test_only_retained_files_are_read(self):
        paths = set(self.summary['files']) | set(self.release['poolsBaseline']['files'])
        paths.update(self.release['replacementsBaseline']['files'])
        paths.add('exchange/artifacts/closure/exchange.wire.json')
        seen = set()
        original_open = Path.open

        def guarded(path, *args, **kwargs):
            name = str(path.relative_to(gate.ROOT))
            self.assertIn(name, paths)
            seen.add(name)
            return original_open(path, *args, **kwargs)

        def verify_wire(path):
            self.assertEqual(path, gate.STAGED)
            return self.release['wireCompatibility']

        candidate = self.summary['frozenInputs'] | {'src/venue/mod.rs': 'modified'}
        with patch.object(Path, 'open', guarded):
            result = gate.staged_baseline(candidate=candidate, wire_compatibility=verify_wire)
        self.assertEqual(paths, seen)
        self.assertEqual(result, (self.summary, self.sources, self.archive))
        self.assertEqual((len(self.sources), len(self.summary['frozenInputs']), self.summary['receipts']),
                         (338, 33, 137))

    def test_changed_frozen_layout(self):
        name = 'src/root/memory/v13.rs'
        with self.assertRaisesRegex(ValueError, name):
            gate.staged_baseline(candidate=self.summary['frozenInputs'] | {name: '0' * 64})

    def test_missing_venue_layout(self):
        candidate = self.summary['frozenInputs'].copy()
        del candidate['src/venue/memory/v11.rs']
        with self.assertRaisesRegex(ValueError, 'src/venue/memory/v11.rs'):
            gate.staged_baseline(candidate=candidate)

    def test_wire_limits_and_history(self):
        schema = json.loads(gate.STAGED.with_name('exchange.wire.json').read_bytes())
        method, = [m for m in schema['methods'] if m['name'] == 'stage_replacement']
        method['request']['items'][0]['bits'] = 32
        with self.assertRaisesRegex(ValueError, 'Wire'):
            gate.wire_identity(self.release, schema)
        method['request']['items'][0]['bits'] = 64
        update, = [m for m in schema['methods'] if m['name'] == 'replace_with_stage']
        update['requestBytes'] -= 1
        with self.assertRaisesRegex(ValueError, 'Wire'):
            gate.wire_identity(self.release, schema)
        with self.assertRaisesRegex(ValueError, 'Wire history'):
            gate.staged_baseline(wire_compatibility=lambda _: self.release['poolsBaseline']['wireCompatibility'])

    def test_different_embedded_receipt(self):
        cases = saved('cases')
        cases['stagedReplacementReceipts']['stage-replace-trade'] += ' '
        evidence = (gate.ROOT / 'results/staged-replace-evidence.tar.gz').read_bytes()
        with self.assertRaisesRegex(ValueError, 'stage-replace-trade'):
            gate.check_evidence(self.release, cases, self.runner, self.sources, evidence)

    def test_keep_must_replay_both_decisions(self):
        name = 'keep-stage-replace'
        receipt = json.loads(self.cases['stagedReplacementReceipts'][name])
        receipt['stages'][1]['check'] = receipt['stages'][0]['check']
        with self.assertRaisesRegex(ValueError, name):
            gate.check_keep(name, receipt, self.release['installed'][name], self.release['manifest'])

    def test_all_ten_trap_families_require_verified_recovery(self):
        self.assertEqual(len(gate.PROBES), 10)
        for suffix, key, family, count in gate.PROBES:
            with self.subTest(family=family):
                name = f'results/staged-replace-{suffix}.json'
                data = saved(suffix)
                data['reports']['trap']['stages'][0]['verified'] = False
                # Check the semantic gate even if the embedded checksum was recomputed.
                if family != 'paired':
                    update_checksum(data)
                with self.assertRaisesRegex(ValueError, name):
                    gate.check_probe(self.release, self.runner, name, data, key, family, count)

    def test_equal_but_incorrect_rollback_balances(self):
        release, data = saved('release'), saved('restage-traps')
        for row in data['observations'].values():
            row['locked'] = 0
        key = 'stagedReplacementRollback'
        release[key]['controls'] = data['observations']
        update_checksum(data)
        with self.assertRaisesRegex(ValueError, 'restage custody after rollback'):
            gate.check_probe(release, self.runner, 'results/staged-replace-restage-traps.json',
                             data, key, 'restage', 7)

    def test_quota_from_previous_image(self):
        row = saved('quota')
        row['installedWasmSha256'] = self.release['replacementsBaseline']['wasm']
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

    def test_three_distinct_speech_runs_required(self):
        speech = saved('accessibility')
        speech['runs'][2] = speech['runs'][0]
        with self.assertRaisesRegex(ValueError, 'independent speech'):
            gate.check_speech(self.release, self.runner, speech, self.sources)

    def test_speech_must_use_archived_client(self):
        speech = saved('accessibility')
        speech['inputs']['exchange/client/desk.js'] = '0' * 64
        with self.assertRaisesRegex(ValueError, 'speech inputs'):
            gate.check_speech(self.release, self.runner, speech, self.sources)

    def test_quiet_warning_must_not_interrupt_spoken_receipts(self):
        speech = saved('accessibility')
        events = speech['runs'][0]['events']
        start = next(i for i, e in enumerate(events) if e['text'] == 'Begin warning check')
        events.insert(start + 1, events[0])
        with self.assertRaisesRegex(ValueError, 'quiet interval'):
            gate.check_speech(self.release, self.runner, speech, self.sources)

    def test_speech_must_match_spoken_cancellation(self):
        speech = saved('accessibility')
        event, = [e for e in speech['runs'][1]['events'] if 'Cancelled' in e['text']]
        event['audio']['sha256'] = '0' * 64
        with self.assertRaisesRegex(ValueError, 'spoken Cancelled'):
            gate.check_speech(self.release, self.runner, speech, self.sources)

    def test_staged_partial_and_pending_exit_outcomes(self):
        for suffix, field, reason in [('trade', 'partialAtoms', 'staged priority'),
                                      ('browser', 'otherLocked', 'browser recovery'),
                                      ('exit', 'held', 'exit during lost reply'),
                                      ('sell', 'sellerProceeds', 'staged sell review')]:
            with self.subTest(suffix=suffix):
                release = saved('release')
                release['journeys']['stage-replace-' + suffix][field] = '0'
                with self.assertRaisesRegex(ValueError, reason):
                    gate.check_staged(release)

    def test_changed_release_digest(self):
        original_read = Path.read_bytes

        def changed(path):
            data = original_read(path)
            return data + b' ' if path.name == 'staged-replace-release.json' else data

        with patch.object(Path, 'read_bytes', changed), self.assertRaisesRegex(ValueError, 'staged-replace-release'):
            gate.staged_baseline()


if __name__ == '__main__':
    unittest.main()
