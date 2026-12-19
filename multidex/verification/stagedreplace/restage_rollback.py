#!/usr/bin/env python3
"""Interrupt both staged replacement outcomes in a disposable local exchange."""
from pathlib import Path
import re
import shutil
import tempfile

from rollback import CHECKS, ROOT, run

SCRIPT = CHECKS / 'restage-trap.mjs'
SITES = ('PLAN', 'COMPACT', 'PARKED', 'RECORDED', 'REFUSED', 'REJECTED', 'REPLY')
DIAGNOSTICS = ['LOCAL_RESTAGE_' + site for site in SITES]
DECISION = ('Seven traps preserved both wallets, the locked payout, funded pool, full queue, '
            'replacement receipts and Rechain tip. After KEEP one placement and one refusal '
            'left 127 staged limits and successor 129. All five ledger histories matched.')
OBSERVED = dict(refused=6, successor=129, waiting=127, receipts=2, held=5_005_000,
                locked=501_000, pooled=25_000_000, free=9_995_000, otherHeld=126_126_000,
                commits=2, ledgers=5)


def adapt(h):
    h.HOOKS = h.paired.HOOKS = hooks(h)
    h.DECISION, h.DIAGNOSTICS, h.OBSERVED = DECISION, DIAGNOSTICS, OBSERVED
    h.SCRIPT = SCRIPT
    original_exercise, original_identity, original_check = h.exercise, h.identity, h.check

    def exercise(out, output):
        # The shared KEEP and unchanged-candidate control runner requires
        # this basename. Verify the copied scenario against its real input.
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
        h.require(saved == h.sha(SCRIPT), 'stale replacement scenario copy')
        evidence['inputs'][str(SCRIPT.relative_to(ROOT))] = saved
        steps = re.findall(r"await trap\((\d+), '([A-Z]+)', (\w+)\);", SCRIPT.read_text())
        commands = ['place'] * 4 + ['refuse'] * 3
        h.require(steps == list(zip('1234678', SITES, commands)), 'incomplete replacement interruptions')
        code = '\n'.join(new for changes in h.HOOKS.values() for _, new in changes)
        h.require(sorted(re.findall(r'cdk_rsx::trap\("(LOCAL_RESTAGE_[A-Z]+)"\)', code))
                  == sorted(DIAGNOSTICS), 'incorrect interruption sites in disposable image')
        return evidence

    def check(data):
        # Compare the real simulator and manifest independently of the
        # aggregate observations and their self-reported fingerprint.
        for name, result in data['reports'].items():
            runner = result['pocketIc']
            h.require(runner['sha256'] == data['runner'] and runner['bytes'] > 0,
                      f'{name} PocketIC identity changed')
            h.require(result['ticks']['asynchronous'] == result['ticks']['completed'] == 0,
                      f'unexpected asynchronous work in {name}')
        trap, control = data['reports']['trap'], data['reports']['control']
        h.require(trap['pocketIc'] == control['pocketIc']
                  and trap['ticks']['submitted'] >= control['ticks']['submitted'] + len(SITES)
                  and control['artifact']['bytes'] == h.CANDIDATE.stat().st_size,
                  'mixed runner, missing interruptions or stale replacement control')
        original_check(data)

    h.exercise, h.identity, h.check = exercise, identity, check


def observe(h):
    # The disposable observer verifies the complete active prefix against
    # the fixture's independent order. Checking the sequence alone in a
    # public page would miss corruption of the private FIFO index.
    return (h.STATUS, '''        if key == u64::MAX && ''' + h.caller(87) + ''' {
            let stats = super::retired::complete(&d.economy, &app.history())?;
            let tip = stats.phash.expect("nonempty fixture journal");
            let n = d.stage_replacements.len() as u64;
            let mut counts = [0u32; 13];
            counts[0] = n as u32;
            assert_eq!(d.stage_replacement_counts, counts);
            let ordered = d.active().iter().enumerate().filter(|(i, r)| {
                let seq = *i as u64 + 1 + n;
                let pair = match seq {
                    1 | 2 => (1, seq + 10),
                    3..=128 => (2, 229 - seq),
                    129 => (1, 21),
                    _ => return false,
                };
                (r.owner, r.key) == pair && d.stages.get(&pair).is_some_and(|s|
                    s.sequence == seq && s.status == 17 && s.asset == r.asset
                    && s.created_ns == r.created_ns && s.deadline_ns == r.deadline_ns
                    && s.epoch == r.epoch && d.stage_keys.get(&(s.owner, s.ordinal)) == Some(&r.key))
            }).count();
            return Ok(StageReceipt {
                code: 200, sequence: stats.local_records, ordinal: stats.next_index,
                key: stats.local_bytes, order_id: d.stage_head, epoch: n,
                created_ns: d.stages.len() as u64, deadline_ns: d.stage_keys.len() as u64,
                final_ns: d.stage_replacement_counts[0] as u64,
                round: d.stage_count as u64, dispatch_ns: d.waiting_limits as u64,
                observed_ns: ordered as u64, amount: d.pool_cash, reserved: d.funded_pools as u128,
                gross: u128::from_be_bytes(tip[..16].try_into().unwrap()),
                fee: u128::from_be_bytes(tip[16..].try_into().unwrap()),
                ..Default::default()
            });
        }
''' + h.STATUS)


def hooks(h):
    # Only the disposable baseline receives the test clock selectors.
    clock = 'cdk_rsx::api::time() / 1_000_000_000 % 10'
    plan = '    Ok((effect, 0))'
    compact = '        d.stage_count = kept as u8;'
    stored = '''    assert!(
        d.stage_replacements
            .insert((change.owner, change.key), change.receipt)
            .is_none()
    );'''
    reply = '    assert!(receipt.cancelled);'
    return {
        'src/venue/staging/replace.rs': [
            (plan, '''    if (owner, a.index, a.key, a.op) == (1, 11, 21, 42)
        && effect.next.revision == d.economy.revision + 1
        && effect.changes.len() == 2 && effect.changes[0].status == 20
        && effect.changes[1].sequence == 129 && effect.changes[1].reserved == 5_005_000
        && effect.next.user(1).held[0] == 9_009_000 && effect.next.user(1).free[0] == 5_991_000
        && d.economy.user(1).held[0] == 8_008_000 && d.stage_replacements.is_empty()
        && d.stage_count == 128 && ''' + clock + ''' == 1 {
        cdk_rsx::trap("LOCAL_RESTAGE_PLAN");
    }
''' + plan),
        ],
        'src/venue/staging.rs': [
            (compact, compact + '''
        if (old, kept, d.waiting_limits) == (128, 127, 127)
            && d.stage_head == 128 && d.stages[&(1, 11)].status == 20
            && d.pending[0].key == 12 && d.pending[126].key == 101
            && d.pending[127].key == 0 && !d.stages.contains_key(&(1, 21))
            && d.stage_replacements.is_empty() && ''' + clock + ''' == 2 {
            cdk_rsx::trap("LOCAL_RESTAGE_COMPACT");
        }'''),
        ],
        'src/venue/stage_replace.rs': [
            (stored, stored + '''
    if d.economy.user(1).locked[0] == 501_000 && d.economy.user(2).held[0] == 126_126_000
        && d.pool_cash == 25_000_000 && d.funded_pools == 1 && d.stage_head == 129
        && d.stage_replacement_counts[0] == 1 && d.stages[&(1, 11)].status == 20 {
        if d.stage_replacements.len() == 1 && d.stage_count == 128 && d.waiting_limits == 128
            && d.stage_replacements[&(1, 21)].sequence == 129 && d.pending[127].key == 21
            && d.economy.user(1).free[0] == 5_991_000 && d.economy.user(1).held[0] == 9_009_000
            && ''' + clock + ''' == 3 {
            cdk_rsx::trap("LOCAL_RESTAGE_PARKED");
        }
        if d.stage_replacements.len() == 2 && d.stage_count == 127 && d.waiting_limits == 127
            && d.stage_replacements[&(1, 22)].code == 6 && d.stage_replacement_counts[6] == 1
            && d.stages[&(1, 12)].status == 20 && !d.stages.contains_key(&(1, 22))
            && d.pending[0].key == 226 && d.pending[126].key == 21
            && d.economy.user(1).free[0] == 9_995_000 && d.economy.user(1).held[0] == 5_005_000
            && ''' + clock + ''' == 6 {
            cdk_rsx::trap("LOCAL_RESTAGE_REFUSED");
        }
    }'''),
        ],
        'src/venue/mod.rs': [
            (h.LISTENER, h.LISTENER.replace('|accepted, _|', '|accepted, block|') + '''
            if accepted.op == 42 && matches!(accepted.key, 21 | 22) {
                let d = self.memory.read()?;
                let stats = retired::complete(&d.economy, &history)?;
                if stats.next_index == block + 1
                    && d.stage_replacements.get(&(1, accepted.key)).is_some_and(|r|
                        r.revision == stats.next_index && r.old_key == accepted.index && r.rule == 1) {
                    if accepted.key == 21 && d.stage_count == 128 && d.stage_replacements.len() == 1
                        && d.stage_replacements[&(1, 21)].code == 0 && ''' + clock + ''' == 4 {
                        cdk_rsx::trap("LOCAL_RESTAGE_RECORDED");
                    }
                    if accepted.key == 22 && d.stage_count == 127 && d.stage_replacements.len() == 2
                        && d.stage_replacements[&(1, 22)].code == 6 && ''' + clock + ''' == 7 {
                        cdk_rsx::trap("LOCAL_RESTAGE_REJECTED");
                    }
                }
            }'''),
        ],
        'src/venue/stage_api.rs': [observe(h)],
        'src/venue/stage_replace_api.rs': [
            (reply, reply + '''
    if (receipt.old_key, receipt.key, receipt.code) == (12, 22, 6)
        && !receipt.parked && receipt.sequence == 0 && receipt.rule == 1
        && ''' + clock + ''' == 8 {
        cdk_rsx::trap("LOCAL_RESTAGE_REPLY");
    }'''),
        ],
    }


if __name__ == '__main__':
    run(__doc__, 'restage', adapt)
