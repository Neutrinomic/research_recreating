"""Run the exchange's spot matcher and packing routine against two local wallets."""
import json
from pathlib import Path
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
SRC = HERE.parents[1] / 'exchange/src'


def exercise():
    state = (SRC / 'state.rs').read_text().splitlines()
    consts = [next(line for line in state if line.startswith(f'pub(crate) const {name}:'))
              for name in ('ASSETS', 'DECIMALS', 'PRICE')]
    spot = (SRC / 'spot.rs').read_text()
    matcher = spot[spot.index('const ORDERS:'):spot.index('pub(crate) fn apply(')]
    rollover = (SRC / 'spot/query/rollover.rs').read_text()
    packed = rollover[rollover.index('impl Data {'):]
    if matcher.count(', NyxusData') != 3 or 'pub(crate) fn packed(' not in packed:
        raise ValueError('review matcher extraction')
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        entry = root / 'main.rs'
        entry.write_text('\n'.join([
            *consts, f'#[path={json.dumps(str(SRC / "spot/units.rs"))}] mod units;',
            'use units::{MAX_AMOUNT, cost, fees, hold};',
            matcher.replace(', NyxusData', ''), packed, (HERE / 'probe.rs').read_text(),
        ]))
        subprocess.run(['rustc', '--edition=2024', '-C', 'overflow-checks=yes', '-A', 'dead_code',
                        entry], cwd=root, check=True, timeout=60)
        output = subprocess.check_output([root / 'main'], cwd=root, text=True, timeout=20)
    return json.loads(output)


if __name__ == '__main__':
    print(json.dumps(exercise(), sort_keys=True))
