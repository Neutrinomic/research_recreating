#!/usr/bin/env python3
"""Interrupt pool creation, funding and return on a disposable local image."""
import re
import shutil
import tempfile
from pathlib import Path

from rollback import CHECKS, ROOT, run

SCRIPT = CHECKS / 'pool-trap.mjs'
SITES = ('CREATE', 'PLAN', 'APPLY', 'RECORDED', 'RETURN', 'REPLY')
DIAGNOSTICS = ['LOCAL_POOL_' + site for site in SITES]
DECISION = ('Six traps preserved both wallets, holds, payout locks, closed keys, pool indexes and '
            'the Rechain tip. After KEEP one full return restored 250 ckUSDC. The next pool received ID 3. '
            'All five ledger histories matched.')
OBSERVED = dict(pool=2, next=3, funded=50_000_000, returned=50_000_000, free=250_000_000,
                held=4_004_000, locked=501_000, otherCash=9_000_000, commits=4, closures=2, ledgers=5)


def adapt(h):
    h.HOOKS = h.paired.HOOKS = hooks(h)
    h.DECISION, h.DIAGNOSTICS, h.OBSERVED = DECISION, DIAGNOSTICS, OBSERVED
    h.SCRIPT = SCRIPT
    original_exercise, original_identity = h.exercise, h.identity

    def exercise(out, output):
        # The existing KEEP and release runners both import this exact name.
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
        h.require(saved == h.sha(SCRIPT), 'stale pool scenario copy')
        evidence['inputs'][str(SCRIPT.relative_to(ROOT))] = saved
        # The scenario must request every named fault once, on a distinct tick.
        steps = re.findall(r"await trap\((\d+), '([A-Z]+)', (\w+)\);", SCRIPT.read_text())
        commands = ['create', 'fund', 'fund', 'fund', 'withdraw', 'withdraw']
        h.require(steps == list(zip('134578', SITES, commands)), 'incomplete pool interruptions')
        code = '\n'.join(new for changes in h.HOOKS.values() for _, new in changes)
        h.require(all(code.count(f'cdk_rsx::trap("{tag}")') == 1 for tag in DIAGNOSTICS),
                  'missing or repeated pool interruption in disposable image')
        return evidence

    h.exercise, h.identity = exercise, identity


def observe(h):
    # The observer's read exists only on the instrumented baseline. Check the
    # actual byte count, blocks and hash as well as both owner indexes, totals,
    # receipt count and pending full-return rights on each side of a trap.
    return (h.STATUS, '''        if key == u64::MAX && ''' + h.caller(86) + ''' {
            let stats = super::retired::complete(&d.economy, &app.history())?;
            let tip = stats.phash.expect("nonempty fixture journal");
            return Ok(StageReceipt {
                code: 200, sequence: stats.local_records, ordinal: stats.next_index,
                key: stats.local_bytes, order_id: d.archive.head, epoch: d.pool_head,
                created_ns: d.pools.len() as u64, deadline_ns: d.pool_ids.len() as u64,
                final_ns: d.pool_keys.len() as u64, round: d.seals.len() as u64,
                dispatch_ns: d.pool_counts[0] as u64, observed_ns: d.pool_counts[1] as u64,
                amount: d.pool_cash, reserved: d.funded_pools as u128,
                price: d.pools.get(&2).map_or(0, |row| row.cash),
                mark: d.pools.get(&1).expect("Bo's pool").cash,
                gross: u128::from_be_bytes(tip[..16].try_into().unwrap()),
                fee: u128::from_be_bytes(tip[16..].try_into().unwrap()),
                ..Default::default()
            });
        }
''' + h.STATUS)


def hooks(h):
    # All six failed requests have the same terms as the clean controls.
    # Only the throwaway baseline reads the test clock to select a site.
    clock = 'cdk_rsx::api::time() / 1_000_000_000 % 10'
    create = '        assert!(d.pools.insert(id, *row).is_none());'
    plan = '    Ok(Change {'
    apply = '    d.economy.user_mut(owner).free[0] = receipt.wallet_after;'
    returned = '    d.funded_pools = active;\n    assert!(d.pool_keys.insert((owner, key), receipt).is_none());\n    d.economy.revision = receipt.revision;'
    reply = '        assert_eq!(receipt.pool_id, a.index);'
    return {
        'src/venue/pool.rs': [
            (create, create + '''
        if (owner, key, id) == (1, 11, 2) && d.pool_head == 2
            && d.pool_counts[0] == 1 && d.pool_ids.get(&(1, 1)) == Some(&2)
            && d.pools.get(&2).is_some_and(|p| p.owner == 1 && p.created_key == 11)
            && !d.pool_keys.contains_key(&(1, 11)) && ''' + clock + ''' == 1 {
            cdk_rsx::trap("LOCAL_POOL_CREATE");
        }'''),
            (plan, '''    if (owner, a.op, a.key, pool_id) == (1, FUND, 12, 2)
        && free == 250_000_000 && wallet_after == 200_000_000
        && cash_after == 50_000_000 && total == 59_000_000 && active == 2
        && d.pool_cash == 9_000_000 && d.funded_pools == 1 && ''' + clock + ''' == 3 {
        cdk_rsx::trap("LOCAL_POOL_PLAN");
    }
''' + plan),
            (apply, apply + '''
    if (owner, key, id) == (1, 12, 2)
        && d.economy.user(1).free[0] == 200_000_000
        && d.pools.get(&2).is_some_and(|p| p.cash == 50_000_000)
        && !d.pool_keys.contains_key(&(1, 12)) && d.pool_cash == 9_000_000
        && ''' + clock + ''' == 4 {
        cdk_rsx::trap("LOCAL_POOL_APPLY");
    }'''),
            (returned, returned + '''
    if (owner, key, id) == (1, 13, 2)
        && d.economy.user(1).free[0] == 250_000_000
        && d.pool_cash == 9_000_000 && d.funded_pools == 1
        && d.pools.get(&2).is_some_and(|p| p.cash == 0)
        && d.pool_keys.get(&(1, 13)).is_some_and(|r| r.revision == d.economy.revision)
        && ''' + clock + ''' == 7 {
        cdk_rsx::trap("LOCAL_POOL_RETURN");
    }'''),
        ],
        'src/venue/mod.rs': [
            (h.LISTENER, h.LISTENER.replace('|accepted, _|', '|accepted, block|') + '''
            if accepted.op == pool::FUND && accepted.key == 12 && accepted.index == 2
                && ''' + clock + ''' == 5 {
                let d = self.memory.read()?;
                let stats = retired::complete(&d.economy, &history)?;
                if stats.next_index == block + 1 && d.pool_cash == 59_000_000
                    && d.funded_pools == 2 && d.economy.user(1).held[0] == 4_004_000
                    && d.economy.user(1).locked[0] == 501_000
                    && d.pool_keys.get(&(1, 12)).is_some_and(|r| r.revision == stats.next_index) {
                    cdk_rsx::trap("LOCAL_POOL_RECORDED");
                }
            }'''),
        ],
        'src/venue/pool_api.rs': [
            (reply, reply + '''
        if result == 0 && a.op == pool::RETURN && a.key == 13 && a.index == 2
            && receipt.cash_after == 0 && receipt.wallet_after == 250_000_000
            && ''' + clock + ''' == 8 {
            cdk_rsx::trap("LOCAL_POOL_REPLY");
        }'''),
        ],
        'src/venue/stage_api.rs': [observe(h)],
    }


if __name__ == '__main__':
    run(__doc__, 'pool', adapt)
