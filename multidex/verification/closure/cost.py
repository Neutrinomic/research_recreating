"""Reconcile the PocketIC measurements and decisions in admission-cost.mjs."""


def closure_cost(data, require):
    """Validate every operation, caller, key, revision, charge and outbound call."""
    # Five peers, two credits, one payout lock, two books of 128 orders
    # and one cancel-through action precede the first request.
    initial = 5 + 2 + 1 + 2 * 128 + 1
    expected = dict(journey='D-06', live=128, seals=128, quotaRefusals=1, peerSeals=1,
                    retained=128, orderId='257', newHold='10010000', lockedBefore='1000000',
                    netReserved='1998999000', makerHeld='1271270000', finalFree='2000000000',
                    initialRevision=str(initial), revisionDelta=135, unchangedLedgers=5, pageBytes=65536)
    require(isinstance(data, dict) and data.keys() == expected.keys() | {'windows', 'instructions'}
            and all(type(data[k]) is type(v) and data[k] == v for k, v in expected.items()),
            'wrong closure capacity, revision, ticket or balance')
    schedule = []

    def step(label, method, key, *, owner='alice', code=0, state=None, delta=None):
        kind = 'query' if method == 'order_recovery' else 'update'
        row = dict(label=label, owner=owner, key=str(key), code=code)
        if state is not None:
            row.update(state=state, revision=str(initial + delta))
        schedule.append((row, f'canister_{kind} {method}'))

    close, lookup = 'close_unused_order', 'order_recovery'
    keys = [135, *range(1, 127), 2**64 - 1]
    step('full', 'order', 135, code=7)
    step('missing', lookup, 135, state=0, delta=0)
    for i, key in enumerate(keys, 1):
        step('seal', close, key, state=1, delta=i)
    step('cap', close, 127, code=7, state=0, delta=128)
    step('unbound', lookup, 127, state=0, delta=128)
    for i in [1, 128]:
        step('replay', close, keys[i - 1], state=1, delta=i)
    step('conflict', close, 135, code=10, state=0, delta=128)
    for i in [1, 64, 128]:
        step('lookup', lookup, keys[i - 1], state=1, delta=i)
    step('maker', close, 135, owner='bo', state=2, delta=128)
    step('peer', close, 1, owner='bo', state=1, delta=129)
    step('vacate', 'cancel', 129, owner='bo')
    for key in [135, 2**64 - 1]:
        step('late', 'order', key, code=10)
    step('place', 'order', 127)
    step('winner', close, 127, state=2, delta=131)
    step('cancel', 'cancel', 127)
    step('reserve', 'prepare_withdraw', 902)
    step('release', 'cancel_transfer', 902)
    step('release', 'cancel_transfer', 901)
    step('retained', close, 135, state=1, delta=1)

    windows, totals = data['windows'], data['instructions']
    sums = dict.fromkeys((w['label'] for w, _ in schedule), 0)
    require(isinstance(windows, list) and len(windows) == len(schedule) and isinstance(totals, dict)
            and totals.keys() == sums.keys(), 'incomplete closure profile')
    counters = {'instructions', 'pageInstructions', 'heapPages', 'stablePages', 'sent',
                'heapTouched', 'heapDirty', 'stableTouched', 'stableDirty'}
    timer = [('canister_global_timer', 1, 'no_response'),
             ('canister_update <cdk-rsx internal> timer_executor', 0, 'reply'),
             ('callback *', 0, 'no_response')]
    executions, writes, queries, timers = [], [], [], []
    for i, (window, (want, entry)) in enumerate(zip(windows, schedule)):
        require(isinstance(window, dict) and window.keys() == want.keys() | {'rows'}
                and all(type(window[k]) is type(v) and window[k] == v for k, v in want.items()),
                f'unexpected closure operation or result at window {i}')
        rows = window['rows']
        require(isinstance(rows, list) and len(rows) in (1, 4)
                and all(isinstance(row, dict) and row.keys() == counters | {'entry', 'outcome'}
                        and isinstance(row['entry'], str)
                        and all(type(row[k]) is int and 0 <= row[k] < 2**53 for k in counters)
                        and row['instructions'] > row['pageInstructions']
                        and row['heapDirty'] <= row['heapTouched'] <= row['heapPages']
                        and row['stableDirty'] <= row['stableTouched'] <= row['stablePages']
                        for row in rows),
                f'invalid closure instruction or page counters at window {i}')
        path = [('callback *' if row['entry'].startswith('callback ') else row['entry'],
                 row['sent'], row['outcome']) for row in rows]
        label = want['label']
        require(path[0] == (entry, 0, 'reply') and (len(rows) == 1 or
                label in {'vacate', 'place', 'cancel', 'reserve'} and path[1:] == timer),
                f'unexpected send or incomplete timer group at window {i}')
        if label == 'seal':
            writes.append(rows[0])
        if entry.startswith('canister_query '):
            queries.append(rows[0])
        timers.extend(rows[1:])
        executions.extend(rows)
        sums[label] += sum(row['instructions'] for row in rows)
    require(all(type(v) is int and 0 < v < 2**53 for v in totals.values())
            and totals == sums, 'closure instruction totals disagree with measured windows')

    query_cost = sum(r['instructions'] for r in queries)
    timer_cost = sum(r['instructions'] for r in timers)
    return dict(instructions=sum(sums.values()), closureSends=0, timerDispatches=len(timers) // 3,
                timerInstructions=timer_cost, windows=len(windows),
                queries=len(queries), queryInstructions=query_cost,
                updates=len(windows) - len(queries), updateInstructions=sum(sums.values()) - query_cost - timer_cost,
                sealInstructions=sums['seal'], firstSealInstructions=writes[0]['instructions'],
                lastSealInstructions=writes[-1]['instructions'],
                first16Instructions=sum(r['instructions'] for r in writes[:16]),
                last16Instructions=sum(r['instructions'] for r in writes[-16:]),
                peakSealInstructions=max(r['instructions'] for r in writes),
                sealPageInstructions=sum(r['pageInstructions'] for r in writes),
                replayInstructions=sums['replay'], lookupInstructions=sums['lookup'],
                quotaInstructions=sums['cap'], lateOrderInstructions=sums['late'],
                firstHeapPages=writes[0]['heapPages'], lastHeapPages=writes[-1]['heapPages'],
                peakHeapDirtyPages=max(r['heapDirty'] for r in executions),
                peakStableDirtyPages=max(r['stableDirty'] for r in executions), pageBytes=data['pageBytes'])
