"""Reconcile each profiled PocketIC window of stall-capacity.mjs."""


def stall_cost(data, require):
    """Validate the timing cohorts and every local method and timer dispatch."""
    expected = dict(waiting=128, firstBatch=64, manual=1, resumed=63, resting=128,
                    archivedId='64', movedId='65', lastId='129', cancelled=2, expired=127,
                    submitted='10100000000', effective='9486000000',
                    heldBefore='129409280', heldAfter='121542272', releasedAtoms='7867008',
                    revisionDelta=261, unchangedLedgers=5, pageBytes=65536)
    require(isinstance(data, dict) and data.keys() == expected.keys() | {'windows', 'instructions'}
            and all(type(data[k]) is type(v) and data[k] == v for k, v in expected.items()),
            'wrong stall capacity, revision or balance')
    methods = {
        **dict.fromkeys(('park', 'full', 'retry'), 'update stage_stall_limit'),
        **dict.fromkeys(('early', 'idle', 'manual'), 'update settle_stages'),
        **dict.fromkeys(('pause', 'resume'), 'update set_dispatch_paused'),
        **dict.fromkeys(('cancel', 'replay', 'foreign', 'moved'), 'update cancel_released'),
        **dict.fromkeys(('first', 'compact', 'expire'), None),
        'page': 'query stage_list',
    }
    labels = ['park'] * 128 + [
        'full', 'early', 'first', 'idle', 'pause', 'retry', 'manual', 'page', 'resume',
        'full', 'cancel', 'park', 'full', 'compact', 'replay', 'foreign', 'retry', 'moved',
        'replay', 'expire', 'replay', 'retry', 'idle',
    ]
    windows, totals = data['windows'], data['instructions']
    require(isinstance(windows, list) and len(windows) == len(labels) and isinstance(totals, dict)
            and totals.keys() == methods.keys(), 'wrong stall profile groups')
    counters = {'instructions', 'sent', 'pageInstructions', 'heapPages', 'stablePages',
                'heapTouched', 'heapDirty', 'stableTouched', 'stableDirty'}
    fields = counters | {'entry', 'outcome'}
    sums = dict.fromkeys(methods, 0)
    dispatches = dict.fromkeys(methods, 0)
    all_rows = []
    for i, (window, label) in enumerate(zip(windows, labels)):
        require(isinstance(window, dict) and window.keys() == {'label', 'rows'}
                and window['label'] == label, f'wrong stall profile order at {i}')
        rows = window['rows']
        require(isinstance(rows, list) and 1 <= len(rows) < 32
                and all(isinstance(r, dict) and r.keys() == fields and isinstance(r['entry'], str)
                        and all(type(r[k]) is int and 0 <= r[k] < 2**53 for k in counters)
                        and r['instructions'] > 0 and r['instructions'] >= r['pageInstructions']
                        and r['heapDirty'] <= r['heapTouched'] <= r['heapPages']
                        and r['stableDirty'] <= r['stableTouched'] <= r['stablePages'] for r in rows),
                f'wrong memory or instruction counters in stall window {label}')
        path = [('callback *' if r['entry'].startswith('callback ') else r['entry'],
                 r['sent'], r['outcome']) for r in rows]
        # A global timer can batch two dispatches. Both executors and both
        # callbacks must be present in this same trace, all with zero sends.
        seen, timers = [], 0
        while path:
            entry, sent, outcome = path.pop(0)
            if entry != 'canister_global_timer':
                seen.append((entry, sent, outcome))
                continue
            require(sent in (1, 2) and outcome == 'no_response'
                    and path[:2 * sent] == [
                        ('canister_update <cdk-rsx internal> timer_executor', 0, 'reply')
                    ] * sent + [('callback *', 0, 'no_response')] * sent,
                    f'unexpected calls in stall window {label}')
            timers += sent
            del path[:2 * sent]
        method = methods[label]
        require(seen == ([('canister_' + method, 0, 'reply')] if method else [])
                and ((method and label != 'resume') or timers > 0)
                and (label not in ('manual', 'page') or timers == 0),
                f'unexpected calls in stall window {label}')
        dispatches[label] += timers
        sums[label] += sum(r['instructions'] for r in rows)
        all_rows.extend(rows)
    require(all(type(total) is int and 0 < total < 2**53 for total in totals.values())
            and totals == sums, 'instruction mismatch in stall windows')
    return dict(instructions=sum(sums.values()), timerDispatches=sum(dispatches.values()),
                firstBatchDispatches=dispatches['first'], resumedDispatches=dispatches['resume'],
                manualInstructions=sums['manual'], compactInstructions=sums['compact'],
                peakHeapDirtyPages=max(r['heapDirty'] for r in all_rows),
                peakStableDirtyPages=max(r['stableDirty'] for r in all_rows), pageBytes=data['pageBytes'])
