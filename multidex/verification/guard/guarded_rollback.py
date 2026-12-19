#!/usr/bin/env python3
"""Interrupt rule 2 cancellation, price evidence, journal commits and the caller's reply."""
from pathlib import Path
import re
from runpy import run_path
import shutil
import tempfile

from rollback import RESTAGE, ROOT, run

SCRIPT = Path(__file__).with_name('guarded-trap.mjs').resolve()
SITES = ('PLAN', 'COMPACT', 'PARKED', 'RECORDED', 'REFUSED', 'REJECTED', 'REPLY')
DIAGNOSTICS = ['LOCAL_GUARDED_' + site for site in SITES]
DECISION = ('Seven traps preserved both wallets, the locked payout, funded pool, full queue, '
            'price evidence and Rechain tip. After KEEP one placement and one price refusal '
            'left 127 staged limits and successor 129. All five ledger histories matched.')


def hooks(h, previous):
    # Reuse the two pre-commit sites and the full active-prefix inspector.
    # Only the disposable input receives these clock-selected interruptions.
    old = previous['hooks'](h)
    result = {}
    for path in ('src/venue/staging/replace.rs', 'src/venue/staging.rs', 'src/venue/stage_api.rs'):
        result[path] = [(site, patch.replace('LOCAL_RESTAGE_', 'LOCAL_GUARDED_'))
                        for site, patch in old[path]]
    status, observer = result['src/venue/stage_api.rs'][0]
    count = '            counts[0] = n as u32;'
    h.require(observer.count(count) == 1, 'staged observer count changed')
    result['src/venue/stage_api.rs'] = [(status, observer.replace(count, count + '''
            assert!(d.guard_revision > 0);
            assert_eq!(d.guard_receipts.len() as u64, n);
            if n == 1 {
                let proof = d.guard_receipts[&(1, 21)];
                assert_eq!((proof.epoch, proof.round, proof.mark, proof.touch, proof.source),
                           (1, 1, 500_000_000, 0, 1));
                assert!(proof.observed_ns > 0 && proof.observed_ns <= proof.applied_ns
                    && proof.applied_ns <= d.stage_replacements[&(1, 21)].when_ns);
            }'''))]
    clock = 'cdk_rsx::api::time() / 1_000_000_000 % 10'
    # Stop in the narrow interval after writing evidence and before
    # inserting the paired decision row. Both indexes must roll back.
    saved = '''        assert!(
            d.guard_receipts
                .insert((change.owner, change.key), evidence)
                .is_none()
        );'''
    result['src/venue/stage_replace.rs'] = [(saved, saved + '''
        if change.owner == 1 && change.receipt.rule == 2 && d.guard_revision > 0
            && d.guard_receipts.get(&(1, change.key)) == Some(&evidence)
            && !d.stage_replacements.contains_key(&(1, change.key))
            && (evidence.epoch, evidence.round, evidence.mark, evidence.touch, evidence.source)
                == (1, 1, 500_000_000, 0, 1)
            && d.economy.user(1).locked[0] == 501_000 && d.pool_cash == 25_000_000
            && d.economy.user(2).held[0] == 126_126_000 && d.stage_head == 129
            && d.stage_replacement_counts[0] == 1 && d.stages[&(1, 11)].status == 20 {
            if (change.key, code, d.stage_count, d.waiting_limits) == (21, 0, 128, 128)
                && d.guard_receipts.len() == 1 && d.stage_replacements.is_empty()
                && change.receipt.sequence == 129 && d.pending[127].key == 21
                && d.economy.user(1).free[0] == 5_991_000 && d.economy.user(1).held[0] == 9_009_000
                && ''' + clock + ''' == 3 {
                cdk_rsx::trap("LOCAL_GUARDED_PARKED");
            }
            if (change.key, code, d.stage_count, d.waiting_limits) == (22, 24, 127, 127)
                && d.guard_receipts.len() == 2 && d.stage_replacements.len() == 1
                && d.stage_replacement_counts[24] == 1 && d.stages[&(1, 12)].status == 20
                && !d.stages.contains_key(&(1, 22)) && d.pending[126].key == 21
                && d.economy.user(1).free[0] == 9_995_000 && d.economy.user(1).held[0] == 5_005_000
                && ''' + clock + ''' == 6 {
                cdk_rsx::trap("LOCAL_GUARDED_REFUSED");
            }
        }''')]
    result['src/venue/mod.rs'] = [
        (h.LISTENER, h.LISTENER.replace('|accepted, _|', '|accepted, block|') + '''
            if accepted.op == 42 && matches!(accepted.key, 21 | 22) {
                let d = self.memory.read()?;
                let stats = retired::complete(&d.economy, &history)?;
                if stats.next_index == block + 1
                    && d.guard_receipts.len() == d.stage_replacements.len()
                    && d.guard_receipts.get(&(1, accepted.key)).is_some_and(|p|
                        (p.epoch, p.round, p.mark, p.touch, p.source) == (1, 1, 500_000_000, 0, 1))
                    && d.stage_replacements.get(&(1, accepted.key)).is_some_and(|r|
                        r.revision == stats.next_index && r.old_key == accepted.index && r.rule == 2) {
                    if accepted.key == 21 && d.stage_count == 128 && d.stage_replacements.len() == 1
                        && d.stage_replacements[&(1, 21)].code == 0 && ''' + clock + ''' == 4 {
                        cdk_rsx::trap("LOCAL_GUARDED_RECORDED");
                    }
                    if accepted.key == 22 && d.stage_count == 127 && d.stage_replacements.len() == 2
                        && d.stage_replacements[&(1, 22)].code == 24 && ''' + clock + ''' == 7 {
                        cdk_rsx::trap("LOCAL_GUARDED_REJECTED");
                    }
                }
            }''')]
    reply = '    assert!(receipt.cancelled);'
    result['src/venue/guard/api.rs'] = [(reply, reply + '''
    if (receipt.old_key, receipt.key, receipt.code) == (12, 22, 24)
        && !receipt.parked && receipt.sequence == 0 && receipt.rule == 2
        && ''' + clock + ''' == 8 {
        cdk_rsx::trap("LOCAL_GUARDED_REPLY");
    }''')]
    return result


def adapt(h):
    previous = run_path(str(RESTAGE))
    h.HOOKS = h.paired.HOOKS = hooks(h, previous)
    h.DECISION, h.DIAGNOSTICS, h.SCRIPT = DECISION, DIAGNOSTICS, SCRIPT
    h.OBSERVED = dict(previous['OBSERVED'], refused=24, evidence=2)
    original_exercise, original_identity, original_check = h.exercise, h.identity, h.check

    def exercise(out, output):
        # The shared KEEP and unchanged-candidate runner loads stage-trap.mjs.
        with tempfile.TemporaryDirectory(dir=out) as folder:
            h.SCRIPT = Path(folder) / 'stage-trap.mjs'
            try:
                shutil.copyfile(SCRIPT, h.SCRIPT)
                original_exercise(out, output)
            finally:
                h.SCRIPT = SCRIPT

    def identity():
        evidence = original_identity()
        saved = evidence['inputs'].pop(str(h.SCRIPT.relative_to(ROOT)))
        h.require(saved == h.sha(SCRIPT), 'stale guarded replacement scenario')
        evidence['inputs'][str(SCRIPT.relative_to(ROOT))] = saved
        steps = re.findall(r"await trap\((\d+), '([A-Z]+)', (\w+)\);", SCRIPT.read_text())
        commands = ['place'] * 4 + ['refuse'] * 3
        h.require(steps == list(zip('1234678', SITES, commands)), 'incomplete guarded interruptions')
        code = '\n'.join(new for changes in h.HOOKS.values() for _, new in changes)
        h.require(sorted(re.findall(r'cdk_rsx::trap\("(LOCAL_GUARDED_[A-Z]+)"\)', code))
                  == sorted(DIAGNOSTICS), 'incorrect guarded interruptions in disposable image')
        return evidence

    def check(data):
        trap, control = data['reports']['trap'], data['reports']['control']
        h.require(trap['pocketIc'] == control['pocketIc'] and trap['pocketIc']['bytes'] > 0
                  and trap['ticks']['submitted'] >= control['ticks']['submitted'] + len(SITES)
                  and control['artifact']['bytes'] == h.CANDIDATE.stat().st_size,
                  'mixed runner, missing interruptions or stale guard control')
        for result in (trap, control):
            h.require(result['ticks']['asynchronous'] == result['ticks']['completed'] == 0,
                      'unexpected asynchronous work during guarded replacement')
        original_check(data)

    h.exercise, h.identity, h.check = exercise, identity, check


if __name__ == '__main__':
    run(__doc__, 'guarded')
