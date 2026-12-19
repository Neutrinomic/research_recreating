"""Small exact-rational examples for reviewing the SNS economic rules."""
from fractions import Fraction
from pathlib import Path
import json

DAY = 86400
YEAR = 31557600
CIV = 100000000
genesis = 1250000*CIV

def event(label, first, final, span, period, start, end, supply, shares, carry=0):
    def rate(t):
        if span == 0 or t >= span:
            return Fraction(final)
        return final + (first - final) * Fraction(span - t, span)**2
    rates = [rate(period*i) for i in range(start+1,end+1)]
    amount = Fraction(supply * period, YEAR * 10000) * sum(rates) + carry
    awards = [int(amount * power / sum(shares)) for power in shares]
    assert sum(awards) <= int(amount)
    return dict(name=label, initial_bps=first, final_bps=final, transition_seconds=span,
                round_seconds=period, previous_round=start, final_round=end,
                supply_e8s=supply, previous_empty_purse_e8s=carry,
                end_rates_bps=list(map(str,rates)), purse_e8s=str(amount),
                frozen_shares=shares, awards_e8s=awards,
                rollover_e8s=0 if shares else int(amount))

vectors = [
    event('Flat test rate',500,500,0,DAY,0,1,genesis,[2,6,2]),
    event('Transition halfway',700,300,4*DAY,DAY,1,2,genesis,[1,1]),
    event('Catch up across final rate',756,155,4*DAY,DAY,0,5,genesis-20_000,[1,5,17]),
    event('Immediate final rate',600,200,0,DAY,0,1,genesis,[1]),
    event('No proposals',500,500,0,DAY,0,1,genesis,[]),
]
vectors.append(event('Prior empty purse and changed supply',500,500,0,DAY,1,2,genesis-10_000,[5,3],vectors[-1]['rollover_e8s']))
vectors.append(event('Shutdown of issuance at end of transition',500,0,3*DAY,DAY,0,4,genesis,[1,2,3]))
assert vectors[1]['end_rates_bps']==['400']
assert vectors[3]['end_rates_bps']==['200']
assert vectors[-1]['end_rates_bps'][-2:]==['0','0']
Path(__file__).with_name('reward-examples.json').write_text(json.dumps(vectors,indent=2)+'\n')
for case in vectors:
    print(case['name'],case['awards_e8s'],case['rollover_e8s'])
