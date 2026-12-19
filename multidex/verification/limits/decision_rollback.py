#!/usr/bin/env python3
"""Trap a staged-limit release on a full book, then recover locally through KEEP."""
import shutil
import tempfile
from pathlib import Path

from rollback import CHECKS, ROOT, run

SCRIPT = CHECKS / 'limit-trap.mjs'
DECISION = ('Six staged limit traps preserved the original hold, wallets, archive, ask and Rechain tip. '
            'After KEEP one decision retired 127 orders, bought one ckBTC and kept 101101000 quote '
            'atoms for the remainder. Cancellation returned only that hold. All five ledgers matched.')
DIAGNOSTICS = ['LOCAL_LIMIT_' + s for s in ('RELEASE', 'ARCHIVE', 'BOOK', 'RECEIPT', 'LISTENER', 'REPLY')]
OBSERVED = dict(key=41, reserved=202_202_000, orderId=129, retired=127, gross=100_000_000,
                takerFee=100_000, makerFee=50_000, improvement=1_001_000, held=101_101_000,
                filled=100_000_000, remaining=100_000_000, afterCancel=149_900_000,
                fills=1, decisions=1, cancellations=1, ledgers=5)


def hooks(h):
    # These are exact insertion sites in a disposable copy. The keeper
    # principal chooses only the interruption point in the same FIFO action.
    retire = '        d.archive.retire(&d.economy, &mut d.replaced_key);'
    return {
        'src/venue/staging.rs': [
            (h.RELEASE, h.RELEASE + '''
    if compact && row.key == 41 && row.reserved == 202_202_000
        && d.economy.user(row.owner).held[0] == row.reserved && d.waiting_limits == 1
        && base.user(row.owner).held[0] == 0 && base.user(row.owner).free[0] == 250_000_000
        && base.head_order() == 1 && ''' + h.caller(80) + ''' {
        cdk_rsx::trap("LOCAL_LIMIT_RELEASE");
    }'''),
        ],
        'src/venue/reducer.rs': [
            (retire, retire + '''
        if d.archive.head == 128 && d.archive.tickets.len() == 127 && d.archive.by_id.len() == 127
            && d.archive.ids[0] == 128 && d.archive.ids[1] == 0 && d.waiting_limits == 1
            && d.economy.user(1).held[0] == 202_202_000 && ''' + h.caller(81) + ''' {
            cdk_rsx::trap("LOCAL_LIMIT_ARCHIVE");
        }'''),
            (h.APPLY, '''    let probe_limit = d.archive.head == 129 && d.archive.ids[1] == 129
        && d.archive.tickets.len() == 127 && d.economy.working_fills() == 1
        && d.economy.vault[0] == 75_000 && d.economy.treasury[0] == 75_000
        && d.economy.user(1).held[0] == 101_101_000 && d.economy.user(1).free[0] == 48_799_000
        && d.economy.user(1).free[1] == 100_000_000 && d.economy.user(2).free[0] == 99_950_000
        && d.economy.user(2).held[1] == 0;
    if probe_limit && d.stage_count == 1 && d.waiting_limits == 1
        && d.stages.get(&(1,41)).is_some_and(|r| r.status == 17 && r.order_id == 0)
        && ''' + h.caller(82) + ''' {
        cdk_rsx::trap("LOCAL_LIMIT_BOOK");
    }
''' + h.APPLY + '''
    if probe_limit && d.stage_count == 0 && d.waiting_limits == 0
        && d.stage_keys.get(&(1,1)) == Some(&41)
        && d.stages.get(&(1,41)).is_some_and(|r| r.status == 18 && r.order_id == 129
            && r.gross == 100_000_000 && r.fee == 100_000)
        && ''' + h.caller(83) + ''' {
        cdk_rsx::trap("LOCAL_LIMIT_RECEIPT");
    }'''),
        ],
        'src/venue/mod.rs': [
            (h.LISTENER, h.LISTENER.replace('|accepted, _|', '|accepted, block|') + '''
            if accepted.op == 30 && accepted.key == 41 && ''' + h.caller(84) + ''' {
                let d = self.memory.read()?;
                let stats = retired::complete(&d.economy, &history)?;
                if stats.next_index == block + 1 && d.stage_count == 0 && d.waiting_limits == 0
                    && d.economy.working_fills() == 1 && d.archive.head == 129
                    && d.economy.user(1).held[0] == 101_101_000 {
                    cdk_rsx::trap("LOCAL_LIMIT_LISTENER");
                }
            }'''),
        ],
        'src/venue/stage_api.rs': [
            (h.RETURN, '    let result = ' + h.RETURN.strip() + ''';
    if result == 0 && ''' + h.caller(85) + ''' {
        let committed = root::read(|app| {
            let v = app.venue();
            let d = v.memory.read()?;
            let stats = super::retired::complete(&d.economy, &app.history())?;
            Ok(stats.local_records == d.economy.revision && d.stage_count == 0
                && d.waiting_limits == 0 && d.archive.tickets.len() == 127
                && d.economy.working_fills() == 1 && d.archive.head == 129
                && d.economy.user(1).held[0] == 101_101_000
                && d.stages.get(&(1,41)).is_some_and(|r| r.order_id == 129 && r.status == 18))
        });
        if committed { cdk_rsx::trap("LOCAL_LIMIT_REPLY"); }
    }
    result'''),
            (h.STATUS, '''        if key == u64::MAX && ''' + h.caller(86) + ''' {
            let stats = super::retired::complete(&d.economy, &app.history())?;
            let tip = stats.phash.expect("nonempty fixture journal");
            return Ok(StageReceipt {
                code: 200, sequence: stats.local_records, ordinal: stats.next_index,
                key: stats.local_bytes, status: d.stage_count, source: d.waiting_limits,
                order_id: d.archive.head, amount: d.archive.tickets.len() as u128,
                reserved: d.archive.by_id.len() as u128,
                gross: u128::from_be_bytes(tip[..16].try_into().unwrap()),
                fee: u128::from_be_bytes(tip[16..].try_into().unwrap()),
                ..Default::default()
            });
        }
''' + h.STATUS),
        ],
    }


def adapt(h):
    h.HOOKS = h.paired.HOOKS = hooks(h)
    h.DECISION, h.DIAGNOSTICS, h.OBSERVED = DECISION, DIAGNOSTICS, OBSERVED
    h.SCRIPT = SCRIPT
    original_exercise, original_identity, original_check = h.exercise, h.identity, h.check

    def exercise(out, output):
        # The v8 harness requires its working scenario to be named
        # stage-trap.mjs. Give it a byte-identical copy only under target/.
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
        h.require(saved == h.sha(SCRIPT), 'stale limit scenario copy')
        evidence['inputs'][str(SCRIPT.relative_to(ROOT))] = saved
        return evidence

    def check(data):
        h.require(all(r['ticks']['submitted'] > 128 for r in data['reports'].values()),
                  'missing full-book history')
        original_check(data)

    h.exercise, h.identity, h.check = exercise, identity, check


if __name__ == '__main__':
    run(__doc__, 'decision', adapt)
