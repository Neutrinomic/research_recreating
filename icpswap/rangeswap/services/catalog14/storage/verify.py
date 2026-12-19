"""Recheck the installed local storage rehearsal using only saved files."""
import json
import sys
from hashlib import sha256
from pathlib import Path

HERE = Path(__file__).resolve().parent
INDEX = HERE.parents[2] / "target/index"
FIXTURE = INDEX / "catalog-growth-v2-measurement"
RELEASE = INDEX / "catalog-growth-v2/build"
PREFIX, SHARED = 32_768, 967_232
LIMIT = 1_000_000 + 127 * PREFIX
HOST = "9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4"


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def read(path):
    return json.loads(path.read_bytes())


def check_inputs():
    for line in (HERE / "inputs.sha256").read_text().splitlines():
        expected, file = line.split("  ", 1)
        assert digest(HERE / file) == expected, file
    methods = []
    for path in [FIXTURE, RELEASE]:
        manifest = read(path / "catalog.manifest.json")
        assert manifest["wasmSha256"] == digest(path / "catalog.wasm")
        assert (b"canister_update populate_for_measurement" in (path / "catalog.wasm").read_bytes()) == (path == FIXTURE)
        methods.append({item["name"]: item["mode"] for item in read(path / "catalog.wire.json")["methods"]})
    assert "populate_for_measurement" not in methods[1]
    assert methods[0] == {**methods[1], "populate_for_measurement": "update"}
    files = read(FIXTURE / "catalog.manifest.json")["sources"]
    assert [item["sha256"] for item in files if item["path"].endswith("/test/growth_seed.rs")] == [
        digest(HERE / "growth_seed.rs")]
    assert LIMIT == 128 * PREFIX + SHARED == 5_161_536


def summarize(folder):
    report = read(folder / "report.json")
    assert report["status"] == "PASS"
    assert report["pocketIc"]["sha256"] == HOST
    assert report["scenario"]["sha256"] == digest(HERE / "capacity.mjs")
    assert report["baseline"]["sha256"] == digest(FIXTURE / "catalog.manifest.json")
    stage, = report["stages"]
    assert stage["candidate"]["sha256"] == digest(RELEASE / "catalog.manifest.json")
    assert stage["step"] == 1 and stage["verified"] is True
    pre = stage["preflight"]
    assert pre["status"] == "compiler-policy-match"
    assert pre["baseline"]["compiler"]["identity"] == pre["candidate"]["compiler"]["identity"]
    fixture, release = [digest(path / "catalog.wasm") for path in [FIXTURE, RELEASE]]
    assert fixture != release and pre["baseline"]["wasm_sha256"] == fixture
    assert pre["candidate"]["wasm_sha256"] == release
    lines = (folder / "profile.log").read_text().splitlines()

    def records(prefix):
        return [json.loads(line[len(prefix):]) for line in lines if line.startswith(prefix)]

    peer, = records("CATALOG_PEERS ")
    assert peer == {"rangeswap": digest(INDEX.parent / "expanded8/rangeswap.wasm"),
                    "ledger": digest(INDEX.parent / "ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm")}
    prefix, = records("STORAGE14_PREFIX ")
    final, = records("STORAGE14_FULL ")
    assert prefix["pools"] == final["pools"] == 128 and prefix["order"] == final["order"]
    assert int(prefix["rows"]) == LIMIT - 6
    counts = list(map(int, final["counts"]))
    assert counts == [1_000_000] + [PREFIX] * 127 and sum(counts) == LIMIT
    assert (int(final["backlog"]), int(final["remaining"]), int(final["saved"])) == (SHARED, 0, 2)
    checkpoints = [("empty", 0, 0)]
    checkpoints.extend(("seed", 1, n) for n in (PREFIX, 65_536, 250_000, 500_000, 999_997))
    checkpoints.extend(("seed", n, n * PREFIX + SHARED - 3) for n in range(16, 128, 16))
    checkpoints.extend([("seed", 128, LIMIT-6), ("restored", 128, LIMIT-6),
                        ("shared-spent", 128, LIMIT-3), ("full", 128, LIMIT)])
    points = records("STORAGE14_POINT ")
    assert [(p["phase"], p["pools"], int(p["rows"])) for p in points] == checkpoints
    for p in points:
        assert p["module"] == (fixture if p["phase"] in ("empty", "seed") else release)
        for key in ("heap", "stable", "bytes", "cycles", "idle", "rows"):
            p[key] = int(p[key])
        assert p["bytes"] >= p["heap"] > 0 and p["stable"] == 0
        assert p["cycles"] > 0 and p["idle"] > 0
    assert all(b["heap"] >= a["heap"] for a, b in zip(points, points[1:]))
    v1 = [json.loads(line.split(" ", 1)[1]) for line in (INDEX / "catalog-growth-v1-profile.log").read_text().splitlines()
          if line.startswith("CATALOG_GROWTH ")][-1]
    assert (int(v1["rows"]), int(v1["heap"])) == (64 * PREFIX + SHARED, 556_859_392)
    return dict(pocket_ic=HOST, inputs=digest(HERE / "inputs.sha256"), fixture=fixture, release=release,
                peers=peer, pools=len(counts), prefix=PREFIX, shared=SHARED, total=sum(counts),
                restored_rows=int(prefix["rows"]), protected_backlog=int(final["backlog"]),
                heap_growth=points[-1]["heap"] - points[0]["heap"],
                additional_rows_vs_v1=LIMIT - int(v1["rows"]),
                additional_heap_vs_v1=points[-1]["heap"] - int(v1["heap"]), checkpoints=points)


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("verification requires Python assertions")
    check_inputs()
    if sys.argv[1] != "--inputs":
        print(json.dumps(summarize(Path(sys.argv[1])), indent=2))
