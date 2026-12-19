"""Recompute the local two-owner cost profile and all receipt identities."""


def _schedule():
    """Each step yields one traced group. Five peers, two credits, two bids and two locks precede it."""
    revision = 11
    saved = [{}, {}]

    def read(owner, label):
        return owner, label, 'pool_account', [[0, 0, 0, revision]]

    def refuse(owner, label, method, key, code):
        return owner, label, method, [[key, code, 0, 0]]

    def group(owner, label, method, start, length):
        nonlocal revision
        rows = []
        for i in range(length):
            revision += 1
            key = start + i
            pool = owner * 64 + (64 if label == 'partial' else (key - 1) % 64 + 1)
            row = [key, 0, pool, revision]
            saved[owner][key] = method, row
            rows.append(row)
        return owner, label, method, rows

    for owner in (0, 1):
        yield read(owner, 'empty')
        for key in range(1, 65):
            yield group(owner, 'create', 'create_pool', key, 1)
        yield refuse(owner, 'cap', 'create_pool', 193, 7)
        yield refuse(owner, 'unbound', 'pool_receipt', 193, 0)
        for key in range(65, 129):
            yield group(owner, 'fund', 'fund_pool', key, 1)
        yield refuse(owner, 'over', 'fund_pool', 194, 6)
    for owner in (0, 1):
        yield read(owner, 'funded')
    for owner in (0, 1):
        yield group(owner, 'partial', 'return_pool_cash', 195, 1)
        for key in range(129, 193):
            yield group(owner, 'return', 'return_pool_cash', key, 1)
        for key in (1, 64, 65, 128, 129, 192, 195):
            method, row = saved[owner][key]
            yield owner, 'replay', method, [row]
            yield owner, 'lookup', 'pool_receipt', [row]
        yield refuse(owner, 'conflict', 'fund_pool', 65, 10)
    for owner in (0, 1):
        yield read(owner, 'restored')


def pool_cost(data, require):
    """Check capture boundaries, all writes and sampled reads, and measured page charges."""
    columns = ('key code poolId revision sent timerSet instructions pageInstructions heapPages '
               'stablePages heapTouched heapDirty stableTouched stableDirty').split()
    count = 2 * 64
    held, locked, wallet = 4_004_000, 501_000, 64 * 10_000_000
    receipts = count * 3 + 2
    expected = dict(journey='M-01', owners=2, pools=count, retained=receipts, quotaRefusals=2,
                    nameBytes=256, peakCash=str(2 * wallet), finalFreeEach=str(wallet),
                    heldEach=str(held), lockedEach=str(locked), reserve=str(2 * (wallet + held + locked)),
                    unchangedLedgers=5, revision=str(11 + receipts), pageBytes=65536, columns=columns)
    require(isinstance(data, dict) and data.keys() == expected.keys() | {'windows', 'instructions'}
            and all(type(data[k]) is type(v) and data[k] == v for k, v in expected.items()),
            'different pool capacity, balances, receipts or profile format')
    windows, totals = data['windows'], data['instructions']
    schedule = list(_schedule())
    require(isinstance(windows, list) and len(windows) == len(schedule) and isinstance(totals, dict),
            'incomplete pool cost profile')
    rows, queries, full_pages = [], [], []
    labels = {label: [] for _, label, _, _ in schedule}
    cycles = dict.fromkeys(labels, 0)
    for i, (window, (owner, label, method, heads)) in enumerate(zip(windows, schedule)):
        require(isinstance(window, dict) and window.keys() == {'owner', 'label', 'method', 'bytes', 'rows', 'cycleDelta'}
                and type(window['owner']) is int and (window['owner'], window['label'], window['method'])
                == (owner, label, method) and isinstance(window['rows'], list)
                and len(window['rows']) == len(heads), f'unexpected pool execution group at {i}')
        size = window['bytes']
        lower, upper = 0, 0
        if method == 'pool_account':
            if label == 'empty':
                lower, upper = 1, 255
            else:
                lower, upper = 64 * expected['nameBytes'] + 1, 32_767
                full_pages.append(size)
        require(type(size) is int and lower <= size <= upper, f'invalid Wire reply size at {i}')
        query = method in ('pool_account', 'pool_receipt')
        delta = window['cycleDelta']
        require(type(delta) is int and 0 <= delta < 2**53 and (query or delta > 0),
                f'invalid pool window cycle charge at {i}')
        cycles[label] += delta
        for j, (row, want) in enumerate(zip(window['rows'], heads)):
            require(isinstance(row, list) and len(row) == len(columns)
                    and all(type(v) is int and 0 <= v < 2**53 for v in row) and row[:4] == want,
                    f'pool request, outcome or counter mismatch at {i}:{j}')
            sample = dict(zip(columns, row))
            require(sample['instructions'] > sample['pageInstructions'] > 0
                    and sample['pageInstructions'] == 80_000 * (sample['heapTouched'] + sample['heapDirty'])
                    and sample['heapDirty'] <= sample['heapTouched'] <= sample['heapPages']
                    and sample['stableDirty'] == sample['stableTouched'] == 0
                    and sample['sent'] == sample['timerSet'] == 0,
                    f'invalid page counts or unexpected outgoing work at {i}:{j}')
            rows.append(sample)
            labels[label].append(sample)
            if query:
                queries.append(sample)

    def cost(group):
        return sum(row['instructions'] for row in group)

    require(totals == {label: cost(group) for label, group in labels.items()}
            and all(type(v) is int and 0 < v < 2**53 for v in totals.values()),
            'pool instruction totals disagree with measured operations')

    def growth(label):
        group = labels[label]
        return dict(count=len(group), instructions=cost(group), cycleDelta=cycles[label], first8Instructions=cost(group[:8]),
                    last8Instructions=cost(group[-8:]), firstInstructions=group[0]['instructions'],
                    lastInstructions=group[-1]['instructions'], peakInstructions=max(r['instructions'] for r in group),
                    pageInstructions=sum(r['pageInstructions'] for r in group))

    return dict(instructions=cost(rows), windows=len(windows), executions=len(rows), sends=0, timerDispatches=0,
                timerSets=sum(r['timerSet'] for r in rows), updates=len(rows)-len(queries), queries=len(queries),
                updateInstructions=cost(rows)-cost(queries), queryInstructions=cost(queries),
                operations={k: growth(k) for k in ('create', 'fund', 'return')},
                fullPageBytes=full_pages, fullPageInstructions=totals['funded'] + totals['restored'],
                partialInstructions=totals['partial'], lookupInstructions=totals['lookup'],
                replayInstructions=totals['replay'], firstHeapPages=rows[0]['heapPages'],
                lastHeapPages=rows[-1]['heapPages'], peakHeapDirtyPages=max(r['heapDirty'] for r in rows),
                peakStableDirtyPages=max(r['stableDirty'] for r in rows), pageBytes=expected['pageBytes'])
