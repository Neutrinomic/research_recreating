"""Compare the mathematical model with the checked-in graph and local artifacts.

Only data and source text are read. No paths supplied inside a manifest are
opened. A source rewrite that changes the reviewed literal table syntax needs
fresh review even if the new Rust is semantically equivalent.
"""
from hashlib import sha256
from pathlib import Path
import json
import re

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
SRC = ROOT / 'services/registry/src'
# Independent forward specification. A terminal path is any suffix with >=2 nodes.
CHAINS = (
    ('CANDIDATE13', 'CANDIDATE14'),
    ('CANDIDATE12', 'UPGRADE1213', 'UPGRADE121314'),
    ('CANDIDATE11', 'UPGRADE1112', 'UPGRADE111213', 'UPGRADE11121314'),
    ('CANDIDATE10', 'UPGRADE1011', 'UPGRADE101112', 'UPGRADE10111213', 'UPGRADE1011121314'),
    ('CANDIDATE9', 'UPGRADE910', 'UPGRADE911', 'UPGRADE91112', 'UPGRADE9111213', 'UPGRADE911121314'),
)
OLDER = {('FIXTURE8', 'CANDIDATE8'), ('FIXTURE9', 'CANDIDATE9'), ('CANDIDATE8', 'UPGRADE89')}
SUPPORT = {name for path in CHAINS for name in path} | {'EXPANDED6', 'CANDIDATE8', 'UPGRADE89'}
PAIRS = OLDER | {pair for p in CHAINS for pair in zip(p, p[1:])}
ANCHORS = {(p[i], p[i+1]): p[i-1] for p in CHAINS for i in range(1, len(p)-1)}
HISTORIES = {p[i:] for p in CHAINS for i in range(len(p)-1)}


def digest(data):
    return sha256(data).hexdigest()


def release(name, parent=None):
    base = ROOT / 'target' / name
    raw = (base / 'rangeswap.manifest.json').read_bytes()
    wasm = (base / 'rangeswap.wasm').read_bytes()
    doc = json.loads(raw)
    actual = digest(wasm)
    assert doc['wasmSha256'] == actual and doc['sourceUnchangedDuringBuild'] is True, name
    out = [item for item in doc['outputs'] if Path(item['path']).name == 'rangeswap.wasm']
    assert len(out) == 1 and out[0]['bytes'] == len(wasm) and out[0]['sha256'] == actual, name
    previous = doc['canonicalBuild']['compatibility'].get('upgrade_from')
    if parent is None:
        assert previous is None, name
    else:
        assert (previous['bytes'], previous['sha256']) == parent, name
    return (len(raw), digest(raw)), actual


def artifacts():
    observed = {}
    for branch in CHAINS:
        parent = None
        for symbol in branch:
            # One Wasm has two build receipts. Use only the KEEP receipt for this edge.
            name = 'upgrade1314' if symbol == 'CANDIDATE14' else symbol.lower()
            parent, wasm = release(name, parent)
            assert symbol not in observed
            observed[symbol] = wasm
    fresh, same = release('candidate14')
    prior, _ = release('candidate13')
    keep, successor = release('upgrade1314', prior)
    assert same == successor == observed['CANDIDATE14'] and fresh != keep
    assert len(set(observed.values())) == len(observed) == 20
    print('21 prepared builds, 20 distinct Wasm digests and 15 exact predecessor manifest links.')
    print('candidate14 and upgrade1314 share bytes, with distinct fresh and KEEP receipts.')
    return observed


def function(text, name):
    return text.split('fn ' + name + '(', 1)[1].split('{', 1)[1].split('\n}', 1)[0]


def compact(text):
    return ''.join(re.sub(r'//[^\n]*', '', text).split())


def source_graph(observed):
    source = (SRC / 'observation.rs').read_text()
    constants = {}
    for name, body in re.findall(r'const (\w+): \[u8; 32\] = \[([^\]]+)\];', source):
        data = bytes(int(x, 16) for x in body.split(',') if x.strip())
        assert len(data) == 32 and name not in constants
        constants[name] = data.hex()
    assert set(constants) == SUPPORT | {'FIXTURE8', 'FIXTURE9'}
    assert len(set(constants.values())) == len(constants)
    assert all(constants[symbol] == value for symbol, value in observed.items())
    support = compact(function(source, 'supports'))
    assert support.startswith('matches!(hash,') and support.endswith(')')
    names = support[len('matches!(hash,'):-1].split('|')
    assert set(names) == SUPPORT and len(names) == len(SUPPORT)
    live = compact(function(source, 'live_pair'))
    assert live.startswith('matches!((from,to),') and live.endswith(')')
    found = live[len('matches!((from,to),'):-1].split('|')
    assert sorted(found) == sorted(f'({a},{b})' for a, b in PAIRS)
    assert compact(function(source, 'upgrade_target')) == (
        'matches!(to,CANDIDATE8|CANDIDATE9)||live_pair(from,to)')
    logic = (SRC / 'book/rotation.rs').read_text()
    body = compact(function(logic, 'anchor')).split('match(from,to){', 1)[1]
    matches = re.findall(r'\((\w+),(\w+)\)=>Some\((\w+)\),', body)
    assert ''.join(f'({a},{b})=>Some({c}),' for a, b, c in matches) + '_=>None,}' == body
    mapping = {(a, b): c for a, b, c in matches}
    assert len(matches) == len(mapping) == len(ANCHORS)
    assert mapping == ANCHORS
    print('Registry literals match 23 history images, 18 live edges and ten reverse anchors.')
    return mapping


def histories(mapping):
    seen = set()
    for path in CHAINS:
        walk = path[-2:]
        while True:
            if len(walk) > 6 or walk in seen:
                raise ValueError('loop or duplicate route')
            seen.add(walk)
            older = mapping.get(walk[:2])
            if older is None:
                break
            walk = (older,) + walk
    return seen


def controls(mapping):
    assert histories(mapping) == HISTORIES and len(HISTORIES) == 15
    # Delete or redirect each inverse edge to another label. Any missing,
    # crossed, repeated or cyclic route must change the exact admitted set.
    tested = 0
    for key, original in mapping.items():
        for replacement in [None, *sorted(SUPPORT - {original})]:
            mutation = dict(mapping)
            if replacement is None:
                del mutation[key]
            else:
                mutation[key] = replacement
            try:
                changed = histories(mutation) != HISTORIES
            except ValueError:
                changed = True
            assert changed, (key, replacement)
            tested += 1
    print(f'All 15 distinct suffixes recovered. All {tested} inverse-table mutations detected.')


def action_widths():
    source = (SRC / 'book/mod.rs').read_text()
    variants = source.split('enum Action {', 1)[1].split('\n}', 1)[0]
    names = re.findall(r'^    (\w+)[ (]', variants, re.M)
    rotations = {i: name for i, name in enumerate(names) if name.startswith('Record')}
    assert rotations == {13: 'RecordUpgrade', 14: 'RecordLinkedUpgrade',
                         16: 'RecordTrailUpgrade', 19: 'RecordSeriesUpgrade',
                         20: 'RecordChainUpgrade'}, rotations
    for tag in [19, 20]:
        decl = compact(variants.split(rotations[tag]+'(', 1)[1].split(')', 1)[0])
        assert decl == ('Authority,rotation::RequestPin,rotation::Evidence,rotation::Link,'
                        f'[rotation::Hop;{tag-17}],')
    live = compact((SRC / 'rotation.rs').read_text().split('#[cfg(test)]', 1)[0])
    assert 'num_requested_changes:Some(20)' in live
    assert 'middle.len()>=3' in live
    assert 'Action::RecordChainUpgrade(auth(),r,evidence,chain,[*first,*second,*third]' in live
    print('Record action positions 13, 14, 16, 19 and 20. Final middle arrays contain two and three hops.')


def main():
    if not __debug__:
        raise RuntimeError('assertions are required')
    controls(source_graph(artifacts()))
    action_widths()


if __name__ == '__main__':
    main()
