"""Reconstruct the R-10 two-owner schedule and validate every measured execution."""

import re


def _schedule():
    # 5 ledger bindings, 2 credits, 2 long-lived bids, 2 payout locks,
    # 2 pools and top-ups, plus a bid cancelled before the first round.
    revision = 5 + 2 * 5 + 2
    head = slots = 3
    saved = []
    for i in range(128):
        owner = i % 2
        parent = 1 + (i // 2) * 3
        slots += 1
        head += 1
        revision += 1  # fresh bid
        for offset, dollars, code in [(0, 3 + owner, 0), (1, 20 + owner, 6)]:
            revision += 1
            old = parent + offset
            label = 'refused' if code else 'placed'
            if not code:
                if slots == 128:
                    slots = 2  # retain only the two unrelated bids
                    label = 'compact'
                slots += 1
                head += 1
            identity = [old, old + 1, dollars * 100_000_000, code, 1, int(code == 0), revision]
            saved.append((owner, identity))
            yield owner, label, identity, head

    # Recover the *same* decisions after both customers return pool cash.
    # A conflict changes the requested price but leaves the receipt intact.
    for i in (0, 1, 62, 63, 64, 65, 125, 127):
        for owner, identity in saved[2*i:2*i+2]:
            yield owner, 'lookup', identity, head
            yield owner, 'replay', identity, head
            old, key, price = identity[:3]
            yield owner, 'conflict', [old, key, price + 100_000_000, 10, 0, 0, identity[-1]], head
            for label, code in [('missing', 0), ('preflight', 8)]:
                yield owner, label, [10_000 + old, 20_000 + key, price, code, 0, 0, 0], head


def _wire_length(label, identity):
    # One extension byte, six single-byte fields, then seven unsigned
    # varints. This local run's nonzero nanosecond stamps take nine bytes.
    if label == 'missing':
        return 16  # the echoed key takes three bytes, all other fields are zero
    if label != 'lookup':
        return 0  # update response lengths are outside this measurement
    parent, key, price, _, _, _, revision = identity
    fields = (parent, key, 100_000_000, price, 0, revision)
    return 7 + 9 + sum(max(1, (n.bit_length() + 6) // 7) for n in fields)


def replacement_cost(data, require):
    """Only accept the current build's idle scheduler profile."""
    return _validate(data, require, prior=False)


def _validate(data, require, *, prior):
    """Check all schedules, receipt versions, numerical limits and page charges."""
    columns = ('parent key price code cancelled placed receiptRevision sent timerSet instructions '
               'pageInstructions heapPages stablePages heapTouched heapDirty stableTouched stableDirty').split()
    plan = list(_schedule())
    free, hold, lock, pool = 15_000_000, 4_004_000, 501_000, 10_000_000
    expected = dict(journey='R-10', owners=2, placed=128, refused=128, retained=256, head=plan[-1][3],
                    archived=2 * (128 - 2), compactedAt=[h for _, kind, _, h in plan if kind == 'compact'],
                    finalFreeEach=str(free + pool), heldEach=str(hold), lockedEach=str(lock),
                    reserve=str(2 * (free + hold + lock + pool)), unchangedLedgers=5,
                    revision=str(plan[255][2][-1] + 2), pageBytes=65536, columns=columns)
    require(isinstance(data, dict) and data.keys() == expected.keys() | {'windows', 'instructions'}
            and all(type(data[k]) is type(v) and data[k] == v for k, v in expected.items())
            and all(type(n) is int for n in data['compactedAt']),
            'replacement balances, counts, compaction IDs or profile format changed')
    windows, totals = data['windows'], data['instructions']
    require(isinstance(windows, list) and len(windows) == len(plan) and isinstance(totals, dict),
            'incomplete replacement profile')
    groups = {label: [] for _, label, _, _ in plan}
    cycles = dict.fromkeys(groups, 0)
    rows, sizes, later = [], [], []
    notifications = [('canister_global_timer', 'no_response', 1, 1),
                     ('canister_update <cdk-rsx internal> timer_executor', 'reply', 0, 0),
                     ('callback', 'no_response', 0, 0)]

    def execution(charges, sent, timers, where):
        require(isinstance(charges, list) and len(charges) == len(columns) - 7
                and all(type(n) is int and 0 <= n < 2**53 for n in charges),
                f'invalid replacement counters at {where}')
        r = dict(zip(columns[7:], charges))
        require((r['sent'], r['timerSet']) == (sent, timers)
                and r['instructions'] > r['pageInstructions'] > 0
                and r['pageInstructions'] == 80_000 * (r['heapTouched'] + r['heapDirty'])
                and r['heapDirty'] <= r['heapTouched'] <= r['heapPages']
                and r['stablePages'] == r['stableTouched'] == r['stableDirty'] == 0,
                f'replacement sends, timers or memory accounting changed at {where}')
        return r

    for i, (window, (owner, label, identity, _)) in enumerate(zip(windows, plan)):
        require(isinstance(window, dict) and window.keys() == {'owner', 'label', 'bytes', 'cycleDelta', 'row', 'dispatch'}
                and type(window['owner']) is int and (window['owner'], window['label']) == (owner, label),
                f'replacement window order changed at {i}')
        size, delta, row = window['bytes'], window['cycleDelta'], window['row']
        query = label in ('lookup', 'missing')
        wake = prior and label in ('placed', 'compact', 'refused')
        require(type(size) is int and size == _wire_length(label, identity)
                and type(delta) is int and 0 <= delta < 2**53 and (query or delta > 0),
                f'wrong Wire length or cycle delta at {i}')
        if query:
            sizes.append(size)
        require(isinstance(row, list) and len(row) == len(columns)
                and all(type(n) is int and 0 <= n < 2**53 for n in row)
                and row[:len(identity)] == identity, f'replacement decision mismatch at {i}')
        main = execution(row[len(identity):], 0, int(wake), i)
        rows.append(main)
        dispatch = window['dispatch']
        require(isinstance(dispatch, list) and len(dispatch) == (3 if wake else 0),
                f'incomplete or unexpected replacement timer dispatch at {i}')
        work = []
        for task, (entry, outcome, sends, timers) in zip(dispatch, notifications):
            require(isinstance(task, dict) and task.keys() == {'entry', 'outcome', 'row'}
                    and task['outcome'] == outcome and isinstance(task['entry'], str)
                    and (bool(re.fullmatch(r'callback \(table index [0-9]+\)', task['entry']))
                         if entry == 'callback' else task['entry'] == entry),
                    f'unexpected replacement timer execution at {i}')
            task_cost = execution(task['row'], sends, timers, f'{i} {entry}')
            rows.append(task_cost)
            work.append(task_cost)
            later.append(task_cost)
        groups[label].append({name: main[name] + sum(t[name] for t in work)
                              for name in ('instructions', 'pageInstructions')})
        cycles[label] += delta

    def cost(group):
        return sum(r['instructions'] for r in group)

    require(totals == {label: cost(group) for label, group in groups.items()}
            and all(type(n) is int and 0 < n < 2**53 for n in totals.values()),
            'replacement instruction totals do not reconcile')

    def describe(label):
        group = groups[label]
        result = dict(count=len(group), instructions=cost(group), cycleDelta=cycles[label],
                      pageInstructions=sum(r['pageInstructions'] for r in group),
                      peakInstructions=max(r['instructions'] for r in group))
        if len(group) >= 16:
            result.update(first8Instructions=cost(group[:8]), last8Instructions=cost(group[-8:]))
        return result

    reads = totals['lookup'] + totals['missing']
    return dict(instructions=cost(rows), windows=len(windows), executions=len(rows),
                sends=sum(r['sent'] for r in rows), externalSends=0, directSends=0,
                timerSets=sum(r['timerSet'] for r in rows), timerDispatches=len(later)//3,
                dispatchInstructions=cost(later), updates=len(windows)-len(sizes), queries=len(sizes),
                updateInstructions=cost(rows)-reads, queryInstructions=reads,
                placedInstructions=totals['placed'] + totals['compact'],
                compactInstructions=[r['instructions'] for r in groups['compact']],
                operations={label: describe(label) for label in groups},
                maxReceiptBytes=max(sizes), firstHeapPages=rows[0]['heapPages'],
                lastHeapPages=rows[-1]['heapPages'], peakHeapDirtyPages=max(r['heapDirty'] for r in rows),
                peakStableDirtyPages=max(r['stableDirty'] for r in rows), pageBytes=expected['pageBytes'])


def controls(original, *, prior=False):
    """Change one property at a time in memory. Never rewrite a retained result."""
    from copy import deepcopy

    def require(ok, message):
        if not ok:
            raise ValueError(message)

    result = _validate(original, require, prior=prior)

    def rejected(name, change):
        altered = deepcopy(original)
        change(altered)
        try:
            _validate(altered, require, prior=prior)
        except ValueError:
            return 1
        raise ValueError(f'Undetected change to {name}')

    count = 0
    for name in ('heldEach', 'lockedEach', 'finalFreeEach', 'reserve', 'unchangedLedgers',
                 'revision', 'archived', 'head', 'retained', 'compactedAt', 'placed', 'refused'):
        count += rejected(name, lambda d: d.update({name: 0}))
    count += rejected('incomplete run', lambda d: d['windows'].pop())
    count += rejected('reordered executions', lambda d: d['windows'].reverse())
    count += rejected('window owner', lambda d: d['windows'][2].update(owner=0))
    count += rejected('compact label', lambda d: d['windows'][124].update(label='placed'))
    count += rejected('query length', lambda d: d['windows'][-2].update(bytes=17))
    count += rejected('cycle charge', lambda d: d['windows'][0].update(cycleDelta=0))
    count += rejected('totals', lambda d: d['instructions'].update(placed=1))
    count += rejected('replay dispatch', lambda d: d['windows'][257]['dispatch'].append({}))
    count += rejected('missing receipt', lambda d: d['windows'][-2]['row'].__setitem__(6, 1))
    count += rejected('preflight result', lambda d: d['windows'][-1]['row'].__setitem__(3, 0))
    if prior:
        count += rejected('timer missing', lambda d: d['windows'][0]['dispatch'].pop())
        count += rejected('timer target', lambda d: d['windows'][1]['dispatch'][1].update(entry='other'))
        count += rejected('callback', lambda d: d['windows'][0]['dispatch'][2].update(outcome='trap'))
        count += rejected('timer extra send', lambda d: d['windows'][0]['dispatch'][0]['row'].__setitem__(0, 2))
        count += rejected('timer memory charge', lambda d: d['windows'][1]['dispatch'][0]['row'].__setitem__(3, 0))
    else:
        count += rejected('unexpected timer', lambda d: d['windows'][0]['dispatch'].append({}))
    for j, field in enumerate(original['columns']):
        # The second window records an accepted cancellation followed by
        # insufficient cash. It has a receipt, no successor and no sends.
        def edit(d):
            row = d['windows'][1]['row']
            row[j] = 0 if field == 'heapPages' else row[j] + 1
        count += rejected(field, edit)
    return dict(profile=result, controls=count)


if __name__ == '__main__':
    import argparse
    import json
    from pathlib import Path
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument('log', type=Path, help='Local replace-cost.log produced by paths.sh')
    reports = [json.loads(line) for line in args.parse_args().log.read_text().splitlines()
               if line.startswith('{"journey":"R-10"')]
    if len(reports) != 1:
        raise ValueError('Expected exactly one R-10 report')
    print(json.dumps(controls(reports[0])))
