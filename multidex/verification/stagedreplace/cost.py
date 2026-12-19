"""Reconstruct the D-06 queue, fee decisions and isolated installed update profiles."""

import json
import re

COLUMNS = ('sent timerSets instructions pageInstructions heapPages stablePages '
           'heapTouched heapDirty stableTouched stableDirty').split()
CASH, LOCK, POOL = 64 * 1_001_000 + 2, 501_000, 15_000_000


def _schedule():
    """Track only open slots, independently of the installed history arrays."""
    # The first mark releases BTC only. Rank the private bids by acceptance
    # sequence, even though each owner's request keys are descending.
    queue = {i + 1: (i // 2 % 2, 1 if i % 2 == 0 else 3, 10_000 - i, 1_000_000)
             for i in range(128)}
    book, plan, free = {}, [], [2, 2]
    sequence, revision = 128, 5 + 2 * 4 + 128

    def change(waiting, pos, refuse):
        nonlocal sequence, revision
        source = queue if waiting else book
        selector = sorted(source)[pos - 1]
        owner, market, old, size = source.pop(selector)
        # All old bids reserve exactly 1,000 fee atoms. A rejected request
        # lands one atom beyond available funds after the fee rises to 1,001.
        refund = size + 1_000
        amount = free[owner] + size if refuse else size - 1
        fee = (amount + 999) // 1_000
        if fee != (1_001 if refuse else 1_000):
            raise ValueError('fee boundary fixture no longer discriminates')
        revision += 1
        key = 5_000 - len(plan)
        sequence += 1
        free[owner] += refund - (0 if refuse else amount + fee)
        early = waiting and bool(book) and not refuse and pos == 1
        decision = [old, selector, int(waiting), key, market, amount, 6 if refuse else 0,
                    1, int(not refuse), 0 if refuse else sequence, revision,
                    14_500_000_000 if early else 15_000_000_000]
        balance = [free[owner], CASH - free[owner], LOCK, POOL, revision]
        plan.append(('refused' if refuse else 'parked', owner, pos, decision, balance))
        if refuse:
            # One different request refills the vacated slot. The refused
            # key remains bound and consumes no private sequence number.
            revision += 1
            free[owner] -= refund
            key, amount = 8_000 - len(plan), size
        queue[sequence] = (owner, market, key, amount)

    for size in (128, 64):
        for refuse in (True, False):
            for position in (size, size // 2 + 1, 1):
                change(True, position, refuse)
        if size == 128:
            priority = sorted(seq for seq, row in queue.items() if row[1] == 1)
            for i, seq in enumerate(priority, 1):
                book[i] = queue.pop(seq)
                revision += 1
    change(False, 64, True)
    change(False, 1, False)
    revision += 2  # shortened successor, then 65 private holds and 62 makers
    expired = [CASH, 0, LOCK, POOL, revision]
    plan += [('replay', owner, pos, decision, expired) for _, owner, pos, decision, _ in plan]
    expected = dict(journey='D-06', owners=2, waiting=128, positions=[1, 65, 128], overLimit=14,
                    released=len(priority), priority=priority, expiredWaiting=len(queue),
                    expiredResting=len(book), earlySequence=140, reused=2, parked=7, refused=7, replayed=14,
                    unchangedLedgers=5, finalFreeEach=str(CASH), lockedEach=str(LOCK), poolEach=str(POOL),
                    reserve=str(2 * (CASH + LOCK + POOL)), revision=str(revision + 3),
                    pageBytes=65536, columns=COLUMNS)
    return expected, plan


def stage_replace_cost(data, require):
    """Check all 28 windows. Never charge the setup, price feeds or audits."""
    expected, plan = _schedule()
    require(isinstance(data, dict) and data.keys() == expected.keys() | {'windows', 'instructions'}
            and all(type(data[k]) is type(v) and data[k] == v for k, v in expected.items())
            and all(type(n) is int for k in ('positions', 'priority') for n in data[k]),
            'D-06 queue priority, capacity, revision, reserve or profile format changed')
    windows, totals = data['windows'], data['instructions']
    require(isinstance(windows, list) and len(windows) == len(plan) and isinstance(totals, dict),
            'incomplete D-06 installed profile')
    groups = {label: dict(count=0, instructions=0, peakInstructions=0, pageInstructions=0,
                          cycleDelta=0, timerSets=0, selfCalls=0) for label in ('parked', 'refused', 'replay')}
    timer = [('canister_global_timer', 'no_response', 1, 1),
             ('canister_update <cdk-rsx internal> timer_executor', 'reply', 0, 2),
             ('callback', 'no_response', 0, 0)]
    all_rows = []

    def integers(values):
        return isinstance(values, list) and all(type(n) is int and 0 <= n < 2**53 for n in values)

    for i, (window, (label, owner, position, decision, balance)) in enumerate(zip(windows, plan)):
        require(isinstance(window, dict)
                and window.keys() == {'label', 'owner', 'position', 'decision', 'balance', 'cycleDelta', 'rows'}
                and integers([window['owner'], window['position'], window['cycleDelta']])
                and (window['label'], window['owner'], window['position']) == (label, owner, position)
                and window['cycleDelta'] > 0, f'wrong D-06 update or cycle delta at window {i}')
        require(integers(window['decision']) and window['decision'] == decision
                and integers(window['balance']) and window['balance'] == balance,
                f'D-06 cancellation, priority, fee or wallet changed at window {i}')
        rows = window['rows']
        # With this schedule one new earliest alarm (key 4989) and one
        # maintenance wake (4988) each run a complete local timer triple.
        wake = label != 'replay' and decision[3] in (4989, 4988)
        require(isinstance(rows, list) and len(rows) == (4 if wake else 1),
                f'incomplete or unexpected D-06 timer work at window {i}')
        path = [('canister_update replace_with_stage', 'reply', 0, int(wake))] + (timer if wake else [])
        group, cost = groups[label], 0
        for row, (entry, outcome, sends, sets) in zip(rows, path):
            require(isinstance(row, dict) and row.keys() == {'entry', 'outcome', 'row'}
                    and row['outcome'] == outcome and isinstance(row['entry'], str)
                    and (bool(re.fullmatch(r'callback \(table index [0-9]+\)', row['entry']))
                         if entry == 'callback' else row['entry'] == entry)
                    and integers(row['row']) and len(row['row']) == len(COLUMNS),
                    f'invalid D-06 execution at window {i} {entry}')
            r = dict(zip(COLUMNS, row['row']))
            require((r['sent'], r['timerSets']) == (sends, sets)
                    and r['instructions'] > r['pageInstructions'] > 0
                    and r['pageInstructions'] == 80_000 * (r['heapTouched'] + r['heapDirty'])
                    and r['heapDirty'] <= r['heapTouched'] <= r['heapPages']
                    and r['stablePages'] == r['stableTouched'] == r['stableDirty'] == 0,
                    f'D-06 external calls, timer or memory accounting changed at window {i} {entry}')
            all_rows.append(r)
            cost += r['instructions']
            group['selfCalls'] += r['sent']
            group['pageInstructions'] += r['pageInstructions']
            group['timerSets'] += r['timerSets']
        group['count'] += 1
        group['cycleDelta'] += window['cycleDelta']
        group['instructions'] += cost
        group['peakInstructions'] = max(group['peakInstructions'], cost)

    require(totals == {label: g['instructions'] for label, g in groups.items()}
            and integers(list(totals.values())), 'D-06 instruction totals do not reconcile')
    summary = {k: v for k, v in expected.items() if k not in ('columns', 'priority')}
    return dict(**summary, ledgerCalls=0, byOperation=groups, instructions=sum(totals.values()),
                selfCalls=sum(g['selfCalls'] for g in groups.values()),
                timerSets=sum(g['timerSets'] for g in groups.values()),
                firstHeapPages=all_rows[0]['heapPages'], lastHeapPages=all_rows[-1]['heapPages'],
                peakHeapDirtyPages=max(r['heapDirty'] for r in all_rows),
                peakStableDirtyPages=max(r['stableDirty'] for r in all_rows))


def controls(original):
    """Reject changed fees, inherited priority, missing exits and misattributed work."""
    from copy import deepcopy

    def require(ok, message):
        if not ok:
            raise ValueError(message)

    profile = stage_replace_cost(original, require)
    count = 0

    def reject(name, edit):
        nonlocal count
        changed = deepcopy(original)
        edit(changed)
        try:
            stage_replace_cost(changed, require)
        except ValueError:
            count += 1
            return
        raise ValueError(f'undetected D-06 change to {name}')

    for field in ('waiting', 'overLimit', 'reused', 'expiredWaiting', 'expiredResting', 'earlySequence', 'released',
                  'parked', 'refused', 'replayed', 'revision', 'finalFreeEach', 'lockedEach',
                  'poolEach', 'reserve', 'unchangedLedgers'):
        reject(field, lambda d: d.update({field: 0}))
    reject('priority', lambda d: d['priority'].reverse())
    reject('missing replay', lambda d: d['windows'].pop())
    reject('reordered positions', lambda d: d['windows'].reverse())
    reject('cycle charge', lambda d: d['windows'][0].update(cycleDelta=0))
    reject('instruction totals', lambda d: d['instructions'].update(parked=1))
    reject('replay dispatch', lambda d: d['windows'][-1]['rows'].append({}))
    for i, part, index in [(0, 'decision', 5), (0, 'decision', 6), (0, 'decision', 7),
                           (3, 'decision', 9), (11, 'decision', 11), (12, 'decision', 2), (13, 'decision', 1),
                           (14, 'decision', 10), (0, 'balance', 0), (3, 'balance', 1),
                           (14, 'balance', 1), (14, 'balance', 2), (14, 'balance', 3)]:
        def edit(d):
            d['windows'][i][part][index] += 1
        reject(f'{i} {part} {index}', edit)
    for j, field in enumerate(COLUMNS):
        def damage(d):
            row = d['windows'][-1]['rows'][0]['row']
            row[j] = 0 if field == 'heapPages' else row[j] + 1
        reject(field, damage)
    if profile['selfCalls']:
        k = next(i for i, w in enumerate(original['windows']) if len(w['rows']) > 1)
        reject('timer target', lambda d: d['windows'][k]['rows'][2].update(entry='other'))
        reject('timer count', lambda d: d['windows'][k]['rows'][2]['row'].__setitem__(1, 1))
        reject('incomplete callback', lambda d: d['windows'][k]['rows'].pop())
        reject('extra send', lambda d: d['windows'][k]['rows'][1]['row'].__setitem__(0, 2))
    return dict(profile=profile, controls=count)


if __name__ == '__main__':
    import argparse
    from pathlib import Path
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument('log', type=Path, help='Local stage-replace-capacity.log')
    reports = [json.loads(line) for line in args.parse_args().log.read_text().splitlines()
               if line.startswith('{"journey":"D-06"')]
    if len(reports) != 1:
        raise ValueError('Expected exactly one D-06 capacity report')
    print(json.dumps(controls(reports[0])))
