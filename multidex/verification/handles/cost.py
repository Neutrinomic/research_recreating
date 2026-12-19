"""Verify the complete PocketIC trace saved by handle-capacity.mjs."""


def handle_cost(data, require):
    """Reconcile the 301 profiled operations and count only Reactor self-dispatches."""
    expected = dict(waiting=128, resting=128, markets=4, owners=2, fullRefusals=4,
                    foreignRefusals=2, futureRefusals=2, cancelled=129, replayed=4,
                    archivedId='64', movedId='65', lastId='129', bidHold='64704640',
                    releasedAskAtoms='10000000000000000', revisionDelta=387,
                    unchangedLedgers=5, pageBytes=65536)
    require(isinstance(data, dict) and data.keys() == expected.keys() | {'handleCalls', 'instructions'}
            and all(type(data[k]) is type(v) and data[k] == v for k, v in expected.items()),
            'wrong order ID capacity, revision or balance')
    methods = dict(park=['update stage_limit'] * 129, full=['update stage_limit'] * 4,
                   publish=(['update begin_prices'] + ['update report_price'] * 4) * 5,
                   release=['update report_price'] * 5, page=['query stage_list'])
    for label, count in dict(foreign=2, future=2, close=1, replay=4, moved=1, drain=126, last=1).items():
        methods[label] = ['update cancel_released'] * count
    calls, totals = data['handleCalls'], data['instructions']
    require(isinstance(calls, dict) and isinstance(totals, dict)
            and calls.keys() == methods.keys() == totals.keys(), 'wrong order ID profile groups')

    timer = [('canister_global_timer', 1, 'no_response'),
             ('canister_update <cdk-rsx internal> timer_executor', 0, 'reply'),
             ('callback *', 0, 'no_response')]
    double = [('canister_global_timer', 2, 'no_response'), timer[1], timer[1], timer[2], timer[2]]
    counters = {'instructions', 'sent', 'pageInstructions', 'heapPages', 'stablePages',
                'heapTouched', 'heapDirty', 'stableTouched', 'stableDirty'}
    fields = counters | {'entry', 'outcome'}
    dispatches = 0
    for label, rows in calls.items():
        # Each operation was captured in a fresh window of fewer than 32 executions.
        require(isinstance(rows, list) and len(methods[label]) <= len(rows) <= 31 * len(methods[label])
                and all(isinstance(r, dict) and r.keys() == fields and isinstance(r['entry'], str)
                        and all(type(r[k]) is int and 0 <= r[k] < 2**53 for k in counters)
                        and r['instructions'] > 0 and r['instructions'] >= r['pageInstructions']
                        and r['heapDirty'] <= r['heapTouched'] <= r['heapPages']
                        and r['stableDirty'] <= r['stableTouched'] <= r['stablePages'] for r in rows),
                f'wrong memory or instruction counters in order ID window {label}')
        require(type(totals[label]) is int and 0 < totals[label] < 2**53
                and totals[label] == sum(r['instructions'] for r in rows),
                f'instruction mismatch in order ID window {label}')
        path = [('callback *' if r['entry'].startswith('callback ') else r['entry'],
                 r['sent'], r['outcome']) for r in rows]
        # No exchange update or callback may send anything. Only a complete
        # timer group accounts for a send, including both callbacks in a batch.
        seen, timers, i = [], 0, 0
        while i < len(path):
            if (label == 'publish' and seen and seen[-1] == ('canister_update begin_prices', 0, 'reply')
                    and path[i:i+5] == double):
                timers += 2
                i += 5
            elif path[i:i+3] == timer:
                timers += 1
                i += 3
            else:
                seen.append(path[i])
                i += 1
        require(seen == [('canister_' + method, 0, 'reply') for method in methods[label]]
                and (label != 'release' or timers >= len(seen)),
                f'unexpected calls in order ID window {label}')
        dispatches += timers
    rows = [r for group in calls.values() for r in group]
    return dict(instructions=sum(totals.values()), timerDispatches=dispatches,
                peakHeapDirtyPages=max(r['heapDirty'] for r in rows),
                peakStableDirtyPages=max(r['stableDirty'] for r in rows), pageBytes=data['pageBytes'])
