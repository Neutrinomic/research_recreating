#!/usr/bin/env python3
"""Interrupt a stalled FOK refund and a repriced limit on isolated local canisters."""
import shutil
import tempfile
from pathlib import Path

from rollback import CHECKS, ROOT, run

SCRIPT = CHECKS / 'stall-trap.mjs'
DECISION = ('Traps at two timer and eight ingress sites preserved the held funds, pending queue, ask and '
            'Rechain tip. One FOK refund and one repriced limit committed. Cancellation by ID '
            'returned the remainder once. All five ledgers matched.')
DIAGNOSTICS = ['LOCAL_STALL_' + policy + '_' + site for policy in ('FOK', 'LIMIT')
               for site in ('DRAFT', 'BOOK', 'LISTENER', 'REPLY', 'TIMER')]
OBSERVED = dict(fokKey=40, key=41, refunded=12_012_000, reserved=24_024_000,
                submitted=1_200_000_000, effective=1_020_000_000, orderId=2,
                gross=10_150_000, takerFee=10_150, makerFee=5_075, improvement=3_653_650,
                held=10_210_200, afterCancel=239_839_850, fills=1, decisions=2,
                cancellations=1, ledgers=5)


def hooks(h):
    # The probes select a verified intermediate state, never a request,
    # maker, deadline or price. They exist only in the throwaway baseline.
    draft = '        let e = staging::decide(d, a)?;'
    timer = '            next = book.wake_at(now)?;'
    terminal = '''
            let refunded = d.stage_count == 1 && d.waiting_limits == 1 && d.archive.head == 1
                && d.economy.working_fills() == 0 && d.economy.user(1).held[0] == 24_024_000
                && d.stages.get(&(1,40)).is_some_and(|r| r.status == 35 && r.source == 5 && r.order_id == 0)
                && d.stages.get(&(1,41)).is_some_and(|r| r.status == 49 && r.order_id == 0);
            let repriced = d.stage_count == 0 && d.waiting_limits == 0 && d.archive.head == 2
                && d.economy.working_fills() == 1 && d.economy.user(1).held[0] == 10_210_200
                && d.stages.get(&(1,41)).is_some_and(|r| r.status == 50 && r.source == 3 && r.order_id == 2
                    && r.price == 1_200_000_000 && r.mark == 1_000_000_000 && r.gross == 10_150_000);
'''
    return {
        'src/venue/reducer.rs': [
            (draft, draft + '''
        if a.op == 30 && e.changes.len() == 1 && ''' + h.caller(80) + ''' {
            let row = &e.changes[0];
            if a.key == 40 && a.side == 5 && row.status == 35 && row.order_id == 0
                && d.economy.user(1).held[0] == 36_036_000 && e.next.user(1).held[0] == 24_024_000 {
                cdk_rsx::trap("LOCAL_STALL_FOK_DRAFT");
            }
            if a.key == 41 && a.side == 3 && row.status == 50 && row.order_id == 2
                && d.economy.user(1).held[0] == 24_024_000 && e.next.user(1).held[0] == 10_210_200 {
                cdk_rsx::trap("LOCAL_STALL_LIMIT_DRAFT");
            }
        }'''),
            (h.APPLY, '''    if p.changes.first().is_some_and(|r| matches!(r.status, 35 | 50))
        && ''' + h.caller(81) + ''' {
        if d.stage_count == 2 && d.archive.head == 1 && d.economy.working_fills() == 0
            && d.stages.get(&(1,40)).is_some_and(|r| r.status == 33)
            && d.economy.user(1).held[0] == 24_024_000 && d.economy.user(1).free[0] == 225_976_000 {
            cdk_rsx::trap("LOCAL_STALL_FOK_BOOK");
        }
        if d.stage_count == 1 && d.archive.head == 2 && d.economy.working_fills() == 1
            && d.stages.get(&(1,41)).is_some_and(|r| r.status == 49)
            && d.economy.user(1).held[0] == 10_210_200 && d.economy.user(1).free[0] == 229_629_650
            && d.economy.user(2).free[0] == 10_144_925 && d.economy.user(2).held[1] == 0
            && d.economy.vault[0] == 7_612 && d.economy.treasury[0] == 7_613 {
            cdk_rsx::trap("LOCAL_STALL_LIMIT_BOOK");
        }
    }
''' + h.APPLY),
        ],
        'src/venue/mod.rs': [
            (h.LISTENER, h.LISTENER.replace('|accepted, _|', '|accepted, block|') + '''
            if accepted.op == 30 && ''' + h.caller(82) + ''' {
                let d = self.memory.read()?;
                let stats = retired::complete(&d.economy, &history)?;
''' + terminal + '''
                if stats.next_index == block + 1 {
                    if refunded { cdk_rsx::trap("LOCAL_STALL_FOK_LISTENER"); }
                    if repriced { cdk_rsx::trap("LOCAL_STALL_LIMIT_LISTENER"); }
                }
            }'''),
        ],
        'src/venue/timer.rs': [
            (timer, timer + '''
            let d = book.memory.read()?;
''' + terminal + '''
            if refunded { cdk_rsx::trap("LOCAL_STALL_FOK_TIMER"); }
            if repriced { cdk_rsx::trap("LOCAL_STALL_LIMIT_TIMER"); }'''),
        ],
        'src/venue/stage_api.rs': [
            (h.RETURN, '    let result = ' + h.RETURN.strip() + ''';
    if result == 0 && ''' + h.caller(83) + ''' {
        let (fok, limit) = root::read(|app| {
            let v = app.venue();
            let d = v.memory.read()?;
            super::retired::complete(&d.economy, &app.history())?;
''' + terminal + '''
            Ok((refunded, repriced))
        });
        if fok { cdk_rsx::trap("LOCAL_STALL_FOK_REPLY"); }
        if limit { cdk_rsx::trap("LOCAL_STALL_LIMIT_REPLY"); }
    }
    result'''),
            (h.STATUS, '''        if key == u64::MAX && ''' + h.caller(86) + ''' {
            let stats = super::retired::complete(&d.economy, &app.history())?;
            let tip = stats.phash.expect("nonempty fixture journal");
            return Ok(StageReceipt {
                code: 200, sequence: stats.local_records, ordinal: stats.next_index,
                key: stats.local_bytes, status: d.stage_count, source: d.waiting_limits,
                order_id: d.archive.head, amount: d.active().first().map_or(0, |row| row.key.into()),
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
    original_exercise, original_identity = h.exercise, h.identity

    def exercise(out, output):
        # The shared staging harness imports this scenario under a fixed
        # relative name. Hash the temporary copy before and after the run.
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
        h.require(saved == h.sha(SCRIPT), 'stale stall scenario copy')
        evidence['inputs'][str(SCRIPT.relative_to(ROOT))] = saved
        return evidence

    h.exercise, h.identity = exercise, identity


if __name__ == '__main__':
    run(__doc__, 'timeout', adapt)
