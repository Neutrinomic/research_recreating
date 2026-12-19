"""Offline compatibility comparison for registry Wire JSON. No generated code is run."""

import copy
import hashlib
import json
from pathlib import Path
import sys


PRIOR = "24210481bd4d47c9f7c95b77ce5d04b9f20b834d54f597dde6dd8e2cc39a5ff4"


def require(condition, label):
    if not condition:
        raise ValueError(f"Wire mismatch for {label}")


def digest(data):
    return hashlib.sha256(data).hexdigest()


def unique(pairs):
    result = dict(pairs)
    require(len(pairs) == len(result), "duplicate JSON key")
    return result


def expand(value, types, stack=()):
    if isinstance(value, list):
        return [expand(v, types, stack) for v in value]
    if not isinstance(value, dict):
        return value
    if value.get("k") == "ref":
        name = value["name"]
        require(set(value) == {"name", "k"} and name not in stack and name in types, name)
        return expand(types[name], types, (*stack, name))
    return {k: expand(v, types, stack) for k, v in value.items()}


def load(path):
    directory = (path if path.is_dir() else path.parent).resolve()
    data = (directory / "registry.manifest.json").read_bytes()
    manifest = json.loads(data, object_pairs_hook=unique)
    wire = directory / "registry.wire.json"
    payload = wire.read_bytes()
    outputs = [o for o in manifest["outputs"] if o["path"] == str(wire)]
    require(len(outputs) == 1 and outputs[0]["bytes"] == len(payload)
            and outputs[0]["sha256"] == digest(payload), wire)
    root = json.loads(payload, object_pairs_hook=unique)
    types = root.pop("types")
    rows = root.pop("methods")
    methods = {row["name"]: expand(row, types) for row in rows}
    require(len(rows) == len(methods), "duplicate method")
    return dict(manifest=digest(data), wire=digest(payload)), expand(root, types), methods


def additions(prior):
    def method(name, mode, args, reply):
        base = prior["growth_capacity" if mode == "query" else "reconcile_at"]
        return dict(base, name=name, mode=mode, request=dict(base["request"], items=args),
                    response=dict(base["response"], items=[reply]))

    def record(**fields):
        return dict(k="record", fields=[dict(name=k, value=v) for k, v in fields.items()])

    def optional(item):
        return dict(k="option", item=item)

    party = dict(k="principal")
    u8, u16, u32, u64 = (dict(k="u", bits=n) for n in (8, 16, 32, 64))
    status = record(owner=party, ledger=party, fee=u64, revision=u16, available=u64,
                    high=u64, pending=u32, rights=u32, remaining=u8, next_sequence=u32,
                    protected=u32, shared=u32, allowance=u32, anchor=u64, retry_after=u64,
                    now=u64, code=u8)
    receipt = record(code=u8, owner=party, sequence=u32, ledger=party, gross=u64, fee=u64,
                     revision=u16, anchor=u64, expires=u64, state=u8, created=u64, resolved=u64,
                     block=optional(u64))
    return {m["name"]: m for m in [
        method("exit_status", "query", [], optional(status)),
        method("exit_receipt", "query", [u32], receipt),
        method("withdraw_exit", "update", [party, u32, party, u64, u64, u16, u64, u64], receipt),
        method("reconcile_exit", "update", [u32, optional(u64)], dict(k="bool")),
    ]}


def compare(expected, actual):
    require(set(expected) == set(actual), "method set")
    # JSON comparison distinguishes booleans from integers and keeps list order.
    for name in sorted(expected):
        require(json.dumps(expected[name], sort_keys=True) == json.dumps(actual[name], sort_keys=True), name)


def controls(expected):
    faults = [
        ("operation", "mode", "update"),
        ("exit_receipt", "requestBytes", 1),
        ("withdraw_exit", "request", expected["reconcile_exit"]["request"]),
        ("reconcile_exit", "response", expected["exit_status"]["response"]),
    ]
    for name, key, wrong in faults:
        changed = copy.deepcopy(expected)
        changed[name][key] = wrong
        try:
            compare(expected, changed)
        except ValueError:
            continue
        raise AssertionError(f"Negative control failed for {name} {key}")
    return len(faults)


def verify(prior, newer=None):
    before, initial, old = load(prior)
    require(before["wire"] == PRIOR and len(old) == 55, "pinned V2 interface")
    extra = additions(old)
    require(set(extra).isdisjoint(old), "prior method reused")
    expected = {**old, **extra}
    tested = controls(expected)
    if newer is None:
        return dict(status="baseline-only", baseline=before, expectedAdditions=sorted(extra), controls=tested)
    after, current, new = load(newer)
    compare({"constructor-and-format": initial}, {"constructor-and-format": current})
    compare(expected, new)
    return dict(status="PASS", prior=before, candidate=after, preserved=len(old), methods=sorted(old),
                additions=sorted(extra), controls=tested,
                priorExpandedSha256=digest(json.dumps(old, sort_keys=True).encode()),
                expandedAdditionsSha256=digest(json.dumps(extra, sort_keys=True).encode()))


if __name__ == "__main__":
    if len(sys.argv) not in (2, 3):
        raise SystemExit("usage: check_wire.py v2Directory [v3Directory]")
    print(json.dumps(verify(*map(Path, sys.argv[1:])), indent=2))
