"""Reconcile local order-ID schedules with the reviewed balances, including other active orders."""


def check_handles(data, require):
    rows = []
    outcomes = {
        'sold': ('48849500', '200000000', '150500', '150750', 2),
        'half': ('99374750', '150000000', '125250', '112875', 2),
        'cancelled': ('149900000', '100000000', '100000', '75000', 1),
        'unreleased': ('250000000', '0', '0', '0', 0),
    }
    outcomes['expired'] = outcomes['cancelled']

    def expected(name, phase, **extra):
        free, bought, fee, bucket, fills = outcomes[phase]
        rows.append(dict(name=name, phase=phase, free=free, bought=bought, held='0',
                         buyerFee=fee, eachFeeAccount=bucket, fills=fills, **extra))

    for name in ['cancel_released', 'cancel_stage', 'cancel', 'paused-rotation-half', 'overdue']:
        expected(name, 'half' if name == 'paused-rotation-half' else 'cancelled')
    for boundary in ('hard', 'lease', 'release'):
        for offset in (-1, 0, 1):
            for first in ('other', 'id'):
                if boundary == 'release':
                    phase = 'expired' if first == 'other' and offset < 0 else 'unreleased'
                elif offset < 0:
                    phase = 'cancelled' if first == 'id' else 'sold'
                else:
                    phase = 'expired'
                only_id = boundary == 'release'
                for rotated in ([False] if only_id else [False, True]):
                    for method in (['cancel_released'] if only_id else ['cancel_released','cancel_stage','cancel']):
                        expected(f'{boundary}-{first}', phase, offset=offset, method=method, rotated=rotated)
    require(data['handle-trade'] == dict(journey='T-03', key='41', orderId='3', collisionKey='3',
            protectedId='1', unchangedLedgers=5, refusals=[1, 1, 5]+[8]*10, schedules=83, results=rows),
            'single-order cancellation schedules or balance drift')
    require(data['handle-view'] == dict(journey='T-03', key='9007199254740993', orderId='3',
            decoyKey='3', tabs=2, staleReviews=2, cancellationsAttempted=2, cancellationsDelivered=1,
            mismatchedReceipts=1, payoutAttempts=1, heldAtReview='101101000', returnedOnClose='50550500',
            decoyHeld='1001000', cash='99374750', base='150000000', fees='225750', unchangedLedgers=5),
            'single-order browser authorization or recovery drift')
