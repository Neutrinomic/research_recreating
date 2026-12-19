#!/usr/bin/env python3
"""Rehearse targeted ID cancellation on a disposable image and a clean PocketIC control."""
import shutil
import tempfile
from pathlib import Path

from rollback import CHECKS, ROOT, run

SCRIPT = CHECKS / 'handle-trap.mjs'
DECISION = ('Six cancellation traps preserved the live bid, competing key, both wallets, lease and '
            'Rechain tip. After KEEP one ID cancellation refunded 50550500 quote atoms. Both key '
            'retries and the repeated ID left two fills and all five ledgers unchanged.')
DIAGNOSTICS = ['LOCAL_HANDLE_' + tag for tag in
               ('RESOLVED', 'DRAFT', 'WALLET', 'BOOK', 'LISTENER', 'REPLY')]
OBSERVED = dict(key=41, id=3, otherId=1, otherKey=3, heldBefore=60_560_500, heldAfter=10_010_000,
                freeBefore=38_814_250, freeAfter=89_364_750, returned=50_550_500, fills=2,
                fees=225_750, filled=150_000_000, commits=1, ledgers=5)


def hooks(h):
    # The same authenticated owner sends the same ID each time. Whole
    # seconds in the local IC clock select a site in the temporary image.
    clock = 'cdk_rsx::api::time() / 1_000_000_000 % 10'
    submit = '    crate::request(Action::new(who, 31, key))'
    # state.rs and spot.rs are part of the persisted schema identity.
    # Place probes around the unchanged installation of both projections.
    draft = '        let e = staging::decide(d, a)?;'
    install = '        d.economy.install(p.next);'
    return {
        'src/venue/handles.rs': [
            (submit, '''    if key == 41 && ''' + clock + ''' == 3 {
        cdk_rsx::trap("LOCAL_HANDLE_RESOLVED");
    }
    let result = ''' + submit.strip() + ''';
    if result == 0 && key == 41 && ''' + clock + ''' == 8 {
        let closed = crate::root::read(|app| {
            let v = app.venue();
            let d = v.memory.read()?;
            let stats = super::retired::complete(&d.economy, &app.history())?;
            Ok(stats.local_records == d.economy.revision && d.archive.ids[2] == 3
                && d.economy.user(1).held[0] == 10_010_000
                && d.economy.user(1).free[0] == 89_364_750
                && d.stages.get(&(1,41)).is_some_and(|r| r.order_id == 3 && r.status == 18))
        });
        if closed { cdk_rsx::trap("LOCAL_HANDLE_REPLY"); }
    }
    result'''),
        ],
        'src/venue/reducer.rs': [
            (draft, draft + '''
        if a.op == 31 && a.key == 41 && e.next.working_occupancy() == 1
            && d.economy.working_occupancy() == 2 && e.next.working_fills() == 2
            && e.next.user(1).held[0] == 10_010_000 && ''' + clock + ''' == 4 {
            cdk_rsx::trap("LOCAL_HANDLE_DRAFT");
        }'''),
            (install, '''        let closing = d.archive.ids[2] == 3 && d.economy.working_occupancy() == 2
            && d.economy.user(1).held[0] == 60_560_500 && p.next.user(1).held[0] == 10_010_000
            && p.next.user(1).free[0] == 89_364_750 && p.next.user(1).free[1] == 150_000_000
            && p.next.user(2).free[0] == 150_399_500;
        if closing && ''' + clock + ''' == 5 {
            cdk_rsx::trap("LOCAL_HANDLE_WALLET");
        }
''' + install + '''
        if closing && d.economy.working_occupancy() == 1 && d.economy.working_fills() == 2
            && d.economy.user(1).held[0] == 10_010_000 && ''' + clock + ''' == 6 {
            cdk_rsx::trap("LOCAL_HANDLE_BOOK");
        }'''),
        ],
        'src/venue/mod.rs': [
            (h.LISTENER, h.LISTENER.replace('|accepted, _|', '|accepted, block|') + '''
            if accepted.op == 31 && accepted.key == 41 && ''' + clock + ''' == 7 {
                let d = self.memory.read()?;
                let stats = retired::complete(&d.economy, &history)?;
                let lease = self.control(accepted.who)?;
                if stats.next_index == block + 1 && stats.local_records == d.economy.revision
                    && d.economy.working_fills() == 2 && d.economy.user(1).held[0] == 10_010_000
                    && lease.cutoff_ns == accepted.when + 60_000_000_000 {
                    cdk_rsx::trap("LOCAL_HANDLE_LISTENER");
                }
            }'''),
        ],
        'src/venue/stage_api.rs': [
            (h.STATUS, '''        if key == u64::MAX && ''' + h.caller(86) + ''' {
            let stats = super::retired::complete(&d.economy, &app.history())?;
            let tip = stats.phash.expect("nonempty fixture journal");
            return Ok(StageReceipt {
                code: 200, sequence: stats.local_records, ordinal: stats.next_index,
                key: stats.local_bytes, order_id: d.archive.head,
                deadline_ns: d.hard_deadline,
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
        # The shared KEEP harness uses this fixed name for the scenario
        # and its clean-image entry point. Copy only inside the scratch run.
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
        h.require(saved == h.sha(SCRIPT), 'stale ID cancellation scenario copy')
        evidence['inputs'][str(SCRIPT.relative_to(ROOT))] = saved
        return evidence

    h.exercise, h.identity = exercise, identity


if __name__ == '__main__':
    run(__doc__, 'cancel', adapt)
