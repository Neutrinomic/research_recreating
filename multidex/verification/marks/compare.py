"""Compare the ledger exchange's numeric helper directly with the pinned Motoko feed."""
from argparse import ArgumentParser
from hashlib import sha256
import json
from pathlib import Path
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'reference'))
import oracle

# Preserve case identities, direction, output and eligibility at the known
# one-atom boundaries. Version changes require checking all fields again.
REVIEWED = '2e8a7f232264e93afa64bedb9bf4386c80d7041fc4833b20cb9bfc1757e8a6a4'


def require(ok, message):
    if not ok:
        raise ValueError(message)


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def compare(inputs, source):
    ref = ROOT / 'verification/prices/math/summary.json'
    require(digest(ref) == digest(inputs / 'summary.json'), 'Unreviewed arithmetic run')
    trace = json.loads(ref.read_bytes())
    for name in ('reference/oracle.py', 'exchange/src/prices/math.rs'):
        require(digest(ROOT / name) == trace['sources'][name], f'Source drift in {name}')
    corpus = trace['differential']
    vectors, actual = inputs / 'vectors.txt', inputs / 'actual.txt'
    require(digest(vectors) == corpus['vectors_sha256'] and digest(actual) == corpus['output_sha256'],
            'Changed actor arithmetic vectors or results')
    samples = [[v[i] for i in (0, 2, 3, 1, 4, 5, 6, 7)] for v in oracle.vectors()]
    require(len(samples) == corpus['counts']['remapped'] == 518
            and vectors.read_text().splitlines()[:518] == ['P ' + ' '.join(map(str,v)) for v in samples],
            'Original USD and USDT samples do not align')
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp)
        for name in ('Fixed.mo', 'PriceFeed.mo'):
            text = oracle.run(['git', 'show', f'{oracle.REVISION}:src/backend/lib/{name}'], source)
            (path / name).write_text(text)
        require(oracle.run([oracle.MOC, '--version'], path).startswith('Motoko compiler 1.9.0 '),
                'Unexpected Motoko version')
        # Preserve configured slot order even for floating-point summation.
        fixture = oracle.MOTOKO.replace('i < 2', 'i == 0 or i == 3')
        require(fixture != oracle.MOTOKO, 'Missing currency selection')
        (path / 'Marks.mo').write_text(fixture + ''.join(f'one({v});\n' for v in samples))
        upstream = oracle.run([oracle.MOC, '--package', 'core', oracle.CORE,
                               '--implicit-package=core', '-r', 'Marks.mo'], path).splitlines()
    differences = []
    for i, (line, row) in enumerate(zip(upstream, actual.read_text().splitlines()[:518], strict=True)):
        values = row.split()
        require(len(values) == 8 and values[3] in ('0','1'), f'Bad Rust result {i}')
        values[3] = 'true' if values[3] == '1' else 'false'
        for field, a, b in zip(oracle.FIELDS, line.split(), values[:7], strict=True):
            if a != b:
                require(field == 'price' and abs(int(a)-int(b)) == 1, f'Case {i} {field} {a} versus {b}')
                differences.append(f'{i} {a} {b} {values[3]}')
    count = sum(x.endswith('true') for x in differences)
    require(sha256('\n'.join(differences).encode()).hexdigest() == REVIEWED, 'Unexpected differences')
    print(f'Compared {len(samples)} Motoko and custody rows, {len(differences)} known one-atom differences, '
          f'{count} with passing quality. All six remaining fields matched.')


if __name__ == '__main__':
    parser = ArgumentParser(description=__doc__)
    parser.add_argument('inputs', type=Path, help='Checked prices/math output directory')
    parser.add_argument('--source', type=Path, default=Path('/tmp/public-multidex'))
    args = parser.parse_args()
    compare(args.inputs, args.source)
