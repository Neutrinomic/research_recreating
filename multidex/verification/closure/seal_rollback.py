#!/usr/bin/env python3
"""Interrupt one live lookup and four key-closing steps in a local throwaway image."""
import shutil
import tempfile
from pathlib import Path

from rollback import CHECKS, ROOT, run

SCRIPT = CHECKS / 'closure-trap.mjs'
DIAGNOSTICS = ['LOCAL_SEAL_' + tag for tag in ('LIVE', 'DRAFT', 'APPLY', 'LISTENER', 'REPLY')]
DECISION = ('Five traps preserved both wallets, the withdrawal lock, all 128 orders, the lease and '
            'Rechain tip. After KEEP one closure consumed no order ID. The next bid received ID 257. '
            'All five ledger histories matched.')
OBSERVED = dict(key=135, existingKey=136, existingId=257, boId=135, held=10_010_000,
                locked=1_000_000, free=1_988_990_000, commits=1, fills=0, ledgers=5, live=128, probes=28)


def hooks(h):
    # The caller and order terms never select a site in the clean app.
    # In the disposable baseline a fixed local clock selects one trap.
    clock = 'cdk_rsx::api::time() / 1_000_000_000 % 10'
    live = '    let mut before = resolve(&a, true);'
    draft = '        let addition = seal::decide(d, a)?;'
    apply = '    d.economy.revision = receipt.revision;'
    reply = '    let receipt = resolve(&a, true);'
    return {
        'src/spot/query/recovery.rs': [
            (live, live + '''
    if before.code == 0 && before.state == 2 && before.key == 135
        && before.order.as_ref().is_some_and(|o| o.id == 135 && o.status == 1 && o.held == 10_010_000)
        && ''' + clock + ''' == 3 {
        cdk_rsx::trap("LOCAL_SEAL_LIVE");
    }'''),
            (reply, reply + '''
    if receipt.code == 0 && receipt.state == 1 && receipt.key == 135 && receipt.order.is_none()
        && receipt.revision == before.revision + 1 && ''' + clock + ''' == 7 {
        cdk_rsx::trap("LOCAL_SEAL_REPLY");
    }'''),
        ],
        'src/venue/reducer.rs': [
            (draft, draft + '''
        if a.key == 135 && d.seals.is_empty() && d.archive.head == 256
            && d.economy.working_occupancy() == 128 && d.economy.user(1).locked[0] == 1_000_000
            && d.economy.user(2).held[0] == 1_281_280_000 && ''' + clock + ''' == 4 {
            cdk_rsx::trap("LOCAL_SEAL_DRAFT");
        }'''),
        ],
        'src/venue/seal.rs': [
            (apply, apply + '''
    if (owner, key) == (1, 135) && d.seals.len() == 1 && d.seal_counts[0] == 1
        && d.seals.get(&(1,135)).is_some_and(|s| s.revision == d.economy.revision)
        && d.economy.user(1).free[0] == 1_999_000_000 && ''' + clock + ''' == 5 {
        cdk_rsx::trap("LOCAL_SEAL_APPLY");
    }'''),
        ],
        'src/venue/mod.rs': [
            (h.LISTENER, h.LISTENER.replace('|accepted, _|', '|accepted, block|') + '''
            if accepted.op == 36 && accepted.key == 135 && ''' + clock + ''' == 6 {
                let d = self.memory.read()?;
                let stats = retired::complete(&d.economy, &history)?;
                if stats.next_index == block + 1 && d.archive.head == 256
                    && d.seal_counts[0] == 1 && d.economy.user(1).locked[0] == 1_000_000
                    && d.seals.get(&(1,135)).is_some_and(|s| s.revision == stats.next_index) {
                    cdk_rsx::trap("LOCAL_SEAL_LISTENER");
                }
            }'''),
        ],
        'src/venue/stage_api.rs': [
            # A local read of the closure map, quota and raw Rechain tip
            # distinguishes full rollback from an unchanged visible balance.
            (h.STATUS, '''        if key == u64::MAX && ''' + h.caller(86) + ''' {
            let stats = super::retired::complete(&d.economy, &app.history())?;
            let tip = stats.phash.expect("nonempty fixture journal");
            return Ok(StageReceipt {
                code: 200, sequence: stats.local_records, ordinal: stats.next_index,
                key: stats.local_bytes, order_id: d.archive.head,
                amount: d.seals.len() as u128, reserved: d.seal_counts[0] as u128,
                price: d.seal_counts[1] as u128, mark: d.archive.tickets.len() as u128,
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
        # The staging harness imports its clean control under a fixed name.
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
        h.require(saved == h.sha(SCRIPT), 'stale closure scenario copy')
        evidence['inputs'][str(SCRIPT.relative_to(ROOT))] = saved
        return evidence

    h.exercise, h.identity = exercise, identity


if __name__ == '__main__':
    run(__doc__, 'seal', adapt)
