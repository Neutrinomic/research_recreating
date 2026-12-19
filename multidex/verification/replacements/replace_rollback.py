#!/usr/bin/env python3
"""Interrupt both replacement outcomes in a disposable local exchange."""
from pathlib import Path
import re
import shutil
import tempfile

from rollback import CHECKS, ROOT, run

SCRIPT = CHECKS / 'replace-trap.mjs'
SITES = ('PLAN', 'REFUSED', 'REJECTED', 'REPLY', 'ARCHIVE', 'SUCCESS', 'RECORDED')
DIAGNOSTICS = ['LOCAL_REPLACE_' + site for site in SITES]
DECISION = ('Seven traps preserved both wallets, the locked payout, funded pool, full book, '
            'replacement receipts, archive and Rechain tip. After KEEP one refusal and one placement '
            'left two archived parents and successor 129. All five ledger histories matched.')
OBSERVED = dict(refused=6, successor=129, archived=2, receipts=2, held=5_005_000,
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
        commands = ['refuse'] * 4 + ['place'] * 3
        h.require(steps == list(zip('1234678', SITES, commands)), 'incomplete replacement interruptions')
        code = '\n'.join(new for changes in h.HOOKS.values() for _, new in changes)
        h.require(sorted(re.findall(r'cdk_rsx::trap\("(LOCAL_REPLACE_[A-Z]+)"\)', code))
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
    # The disposable observer exposes selected private fields and the entire
    # raw journal tip in an existing DTO. After KEEP the same query must be
    # the standard unknown-stage response.
    return (h.STATUS, '''        if key == u64::MAX && ''' + h.caller(87) + ''' {
            let stats = super::retired::complete(&d.economy, &app.history())?;
            let tip = stats.phash.expect("nonempty fixture journal");
            return Ok(StageReceipt {
                code: 200, sequence: stats.local_records, ordinal: stats.next_index,
                key: stats.local_bytes, order_id: d.archive.head, epoch: d.replacements.len() as u64,
                created_ns: d.archive.tickets.len() as u64, deadline_ns: d.archive.by_id.len() as u64,
                final_ns: d.replaced_key.iter().filter(|&&key| key != 0).count() as u64,
                round: d.economy.head_order(), dispatch_ns: d.archive.ids[0],
                observed_ns: d.archive.ids[127], amount: d.pool_cash, reserved: d.funded_pools as u128,
                gross: u128::from_be_bytes(tip[..16].try_into().unwrap()),
                fee: u128::from_be_bytes(tip[16..].try_into().unwrap()),
                ..Default::default()
            });
        }
''' + h.STATUS)


def hooks(h):
    # Both instrumented and clean images run identical customer commands.
    # Only the throwaway copy consults the test clock to inject faults.
    clock = 'cdk_rsx::api::time() / 1_000_000_000 % 10'
    plan = '    Ok(Change {'
    archive = '        d.archive.retire(&cancelled, &mut d.replaced_key);'
    stored = '    assert!(d.replacements.insert((owner, key), receipt).is_none());'
    return {
        'src/venue/replacement.rs': [
            (plan, '''    if (owner, a.index, a.key, receipt.code) == (1, 11, 21, 6)
        && next.valid_parent(a) && next.revision == d.economy.revision + 1
        && next.user(1).held[0] == 4_004_000 && next.user(1).free[0] == 10_996_000
        && d.economy.user(1).held[0] == 8_008_000 && d.replacements.is_empty()
        && ''' + clock + ''' == 1 {
        cdk_rsx::trap("LOCAL_REPLACE_PLAN");
    }
''' + plan),
            (archive, archive + '''
        if (owner, key) == (1, 22) && d.archive.tickets.len() == 2 && d.archive.by_id.len() == 2
            && d.archive.tickets.get(&(1, 12)).is_some_and(|t| t.id == 2 && t.status == 3)
            && d.archive.ids[0] == 3 && d.archive.head == 128 && d.replacements.len() == 1
            && ''' + clock + ''' == 6 {
            cdk_rsx::trap("LOCAL_REPLACE_ARCHIVE");
        }'''),
            (stored, stored + '''
    if d.replacements.get(&(owner, key)) == Some(&receipt)
        && d.economy.revision == receipt.revision && d.economy.user(1).locked[0] == 501_000
        && d.pool_cash == 25_000_000 && d.funded_pools == 1 {
        if (owner, key, receipt.code) == (1, 21, 6) && d.archive.head == 128
            && d.economy.user(1).free[0] == 10_996_000 && d.economy.user(1).held[0] == 4_004_000
            && ''' + clock + ''' == 2 {
            cdk_rsx::trap("LOCAL_REPLACE_REFUSED");
        }
        if (owner, key, receipt.code) == (1, 22, 0) && d.archive.head == 129
            && d.archive.ids[126] == 129 && d.replaced_key[126] == 12
            && d.economy.user(1).free[0] == 9_995_000 && d.economy.user(1).held[0] == 5_005_000
            && ''' + clock + ''' == 7 {
            cdk_rsx::trap("LOCAL_REPLACE_SUCCESS");
        }
    }'''),
        ],
        'src/venue/mod.rs': [
            (h.LISTENER, h.LISTENER.replace('|accepted, _|', '|accepted, block|') + '''
            if accepted.op == 41 && matches!(accepted.key, 21 | 22) {
                let d = self.memory.read()?;
                let stats = retired::complete(&d.economy, &history)?;
                if stats.next_index == block + 1
                    && d.replacements.get(&(1, accepted.key)).is_some_and(|r|
                        r.revision == stats.next_index && r.old_key == accepted.index && r.rule == 1) {
                    if accepted.key == 21 && d.archive.head == 128 && d.replacements.len() == 1
                        && d.replacements[&(1, 21)].code == 6 && ''' + clock + ''' == 3 {
                        cdk_rsx::trap("LOCAL_REPLACE_REJECTED");
                    }
                    if accepted.key == 22 && d.archive.head == 129 && d.replacements.len() == 2
                        && d.replacements[&(1, 22)].code == 0 && ''' + clock + ''' == 8 {
                        cdk_rsx::trap("LOCAL_REPLACE_RECORDED");
                    }
                }
            }'''),
        ],
        'src/venue/stage_api.rs': [observe(h)],
        'src/maker/api.rs': [
            ('    ReplaceResult {\n        code: receipt.code,', '''    if (old, a.key, receipt.code) == (11, 21, 6)
        && receipt.cancelled && !receipt.placed && receipt.rule == 1
        && ''' + clock + ''' == 4 {
        cdk_rsx::trap("LOCAL_REPLACE_REPLY");
    }
    ReplaceResult {
        code: receipt.code,'''),
        ],
    }


if __name__ == '__main__':
    run(__doc__, 'replace', adapt)
