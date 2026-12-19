"""Stage the two installed recovery proofs in a fresh source snapshot.

Build the ledger peer and install the pinned test dependencies first. Run from
rangeswap/ after reviewing the proof plan, fixture, helpers and scenarios.

    work=$(python3 -I -B tools/qualify.py)
    cd "$work"
    cdk-rsx proof doctor --design-only
    cdk-rsx proof check --design-only --out-dir target/design
    cdk-rsx proof doctor
    cdk-rsx proof check --offline --qualify --out-dir target/qualified

Only the staged verification.toml is replaced. No commands run here.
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
    "peers/ledger/src", "peers/ledger/Cargo.toml", "peers/ledger/Cargo.lock",
    "peers/ledger/ledger.did", "peers/ledger/idl.mjs", WASM,
]
TRACES = [
    "verification/FundingTrace.tla", "verification/FundingTrace.cfg",
    "verification/PaymentTrace.tla", "verification/PaymentTrace.cfg",
    "test/ledger-trace.mjs", "test/funding-trace.mjs", "test/payment-trace.mjs",
]
CLAIMS = ["SafeFunding", "SafeSettlement"]


def plan(original, inputs):
    lines = ["version = 1", "inputs = " + json.dumps(inputs)]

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

    def workflow(claim, graph, module, invariant, witness, mapping):
        entry("check", dict(
            name=f"{graph}-trace", kind="workflow", claims=[claim], invariant=invariant,
            mapping=mapping, command=[
                "{cli}", "prove", "--build-manifest", manifest,
                "--workflow", f"design/{graph}.takt.json", "--tlc-jar", "{tlc}",
                "--invariants", f"verification/{module}.tla", "--witness", witness,
                "--trace-scenario", f"test/{'funding' if graph == 'swap' else graph}-trace.mjs",
                "--out-dir", "{out}", "--bounded",
            ],
        ))

    workflow(
        "SafeFunding", "swap", "FundingTrace", "FundOnce", "NeverLostPull",
        "FundOnce limits the pull handler to one attempt per execution. The installed "
        "ledger retains enough allowance and balance to repeat the debit. Its unique "
        "transfer, both balances and the held refund bind one recovered pull to the "
        "owner after a lost reply. The fixture checks the concrete amount and fee.",
    )
    workflow(
        "SafeSettlement", "payment", "PaymentTrace", "TransferOnce", "NeverLostPayout",
        "TransferOnce limits this payout handler to one attempt per execution. The "
        "installed samples show the output reserved after a committed transfer with "
        "a lost reply and consumed on matching block zero. The refund is independently "
        "complete. Both competing withdrawals fail. The peer has a local history.",
    )
    return "\n".join(lines) + "\n"


def stage(source):
    inputs = SOURCES.copy()
    if (source / "test/chunked.mjs").exists():
        inputs.append("test/chunked.mjs")
    work = Path(tempfile.mkdtemp(prefix="qualification-", dir=ROOT / "target"))

    def copy(base, name):
        src, dst = base / name, work / name
        dst.parent.mkdir(exist_ok=True, parents=True)
        if src.is_dir():
            shutil.copytree(src, dst)
        else:
            shutil.copy2(src, dst)

    for name in inputs + ["test/node_modules"]:
        copy(source, name)
    for name in TRACES:
        copy(ROOT, name)
    path = work / "proof/verification.toml"
    original = tomllib.loads(path.read_text())
    path.write_text(plan(original, inputs + TRACES))
    print(work)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=ROOT,
                        help="Use a saved app snapshot with the current trace adapters")
    stage(parser.parse_args().source.resolve())
