"""Stage isolated LP and order payment proofs, leaving the app plan unchanged.

Use the pinned CLI, test dependencies and ledger fixture used for the pool.
Review the generated proof plan and scenarios before execution.

    work=$(python3 -I -B tools/qualify_exits.py)
    cd "$work"
    cdk-rsx proof doctor --design-only
    cdk-rsx proof check --design-only --out-dir target/design
    cdk-rsx proof doctor
    cdk-rsx proof check --offline --qualify --out-dir target/qualified

Only the Takt payment has a matched lifecycle. The position and order decisions
preceding payment are checked separately by the scenarios and design models.
"""
import argparse
import json
from pathlib import Path
import shutil
import tempfile
import tomllib

ROOT = Path(__file__).resolve().parents[1]
WASM = "target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm"
SOURCES = [
    "src", "Cargo.toml", "Cargo.lock", "rust-toolchain.toml", "build.rs", "design",
    "proof", "test/package.json", "test/package-lock.json", "test/rehearse.mjs",
    "test/chunked.mjs", "test/liquidity.mjs", "test/automation.mjs", "peers/ledger/src",
    "peers/ledger/Cargo.toml", "peers/ledger/Cargo.lock",
    "peers/ledger/ledger.did", "peers/ledger/idl.mjs", WASM,
]
CASES = [
    ("lp-close", "LpCloseTrace", "SafeLiquidity",
     "A partial burn leaves tick 60 at zero net and positive gross. The installed "
     "checks cross it, deny an unauthorized close and burn the remaining ID. Both "
     "payment samples check the two remaining seed ticks and zero active liquidity."),
    ("lp-income", "LpIncomeTrace", "SafeSettlement",
     "An approved delegate transfers the whole position with its income. Only the "
     "new owner can claim. Its eight atoms are reserved through a lost reply. The "
     "installed checks also bind the one-atom protocol share and reject any second payout."),
    ("order-fill", "OrderFillTrace", "SafeOrderExit",
     "After reaching -181 below the lower boundary -180, a stale generation cannot "
     "burn. Only the current worker closes the ID. Both samples preserve the filled "
     "exit and independently observed ledger transfer. A later cancellation fails."),
    ("order-cancel", "OrderCancelTrace", "SafeOrderExit",
     "An upper order reverses from tick 180 to 179 before execution. The worker "
     "restores the resting order without burning. Cancellation alone closes it. Both "
     "samples retain one dust atom and the same recorded exit despite a stale worker."),
    ("reactor-fill", "ReactorFillTrace", "SafeOrderExit",
     "An activated pool with no seed liquidity crosses the upper order. Reactor "
     "replaces an expired delivery after a dispatch pause. The replacement burns "
     "once and both receipts show the empty tick map. An independent ICRC block "
     "confirms exactly one transfer and the user cannot spend the reserved proceeds."),
]
CLAIMS = sorted({case[2] for case in CASES})
COMMON = "verification/PositionPayout.tla"
TRACES = [COMMON, "test/position-payout.mjs"]
for case, module, _, _ in CASES:
    TRACES.extend([f"verification/{module}.tla", f"verification/{module}.cfg",
                   f"test/{case}-trace.mjs"])


def plan(original):
    lines = ["version = 1", "inputs = " + json.dumps(SOURCES + TRACES)]

    def entry(kind, row):
        lines.append(f"\n[[{kind}]]")
        lines.extend(f"{k} = {json.dumps(v)}" for k, v in row.items())

    for claim in original["claim"]:
        if claim["id"] in CLAIMS:
            entry("claim", claim)
    for check in original["check"]:
        if check["kind"] in {"model", "control"} and check["claims"][0] in CLAIMS:
            entry("check", check)
    manifest = "{run}/build/rangeswap.manifest.json"
    entry("check", dict(name="build", kind="build", claims=CLAIMS, command=[
        "{cli}", "build", "--features", "local-fixtures", "--name", "rangeswap", "--locked", "--source-file", WASM,
        "--out-dir", "{out}",
    ]))
    entry("check", dict(name="positions", kind="installed", claims=CLAIMS, command=[
        "{cli}", "test", "--artifact", manifest, "--scenario", "test/liquidity.mjs",
        "--pocket-ic", "{pocketic}", "--output", "{out}.json",
    ]))
    for case, module, claim, mapping in CASES:
        entry("check", dict(
            name=case, kind="workflow", claims=[claim], invariant="TransferOnce",
            mapping=mapping + " TransferOnce limits the payout handler to one attempt "
            "per execution. The prior local actions are installed assertions. The "
            "ordered workflow match covers only the resulting payment.",
            command=[
                "{cli}", "prove", "--build-manifest", manifest,
                "--workflow", "design/payment.takt.json", "--tlc-jar", "{tlc}",
                "--module", COMMON, "--invariants", f"verification/{module}.tla",
                "--witness", "NeverMissing", "--trace-scenario", f"test/{case}-trace.mjs",
                "--out-dir", "{out}", "--bounded",
            ],
        ))
    return "\n".join(lines) + "\n"


def stage(source):
    target = ROOT / "target"
    target.mkdir(exist_ok=True)
    work = Path(tempfile.mkdtemp(prefix="exit-qualification-", dir=target))

    def copy(base, name):
        src, dst = base / name, work / name
        dst.parent.mkdir(exist_ok=True, parents=True)
        if src.is_dir():
            shutil.copytree(src, dst)
        else:
            shutil.copy2(src, dst)

    for name in SOURCES + ["test/node_modules"]:
        copy(source, name)
    for name in TRACES:
        copy(ROOT, name)
    path = work / "proof/verification.toml"
    path.write_text(plan(tomllib.loads(path.read_text())))
    print(work)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=ROOT,
                        help="Use a saved app snapshot with the current trace adapters")
    stage(parser.parse_args().source.resolve())
