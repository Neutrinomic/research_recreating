"""Stage the approved executable scope separately from the service-wide design.

No verification commands run here. Review the printed plan before running it.
"""
import json
from pathlib import Path
import shutil
import tempfile
import tomllib

ROOT = Path(__file__).resolve().parents[1]
# A witness under a real scheduler exercises a finite path, not its fairness.
CLAIMS = {
    "SafeFunding", "SafeStaged", "SafeAdmission", "SafePriceStep", "SafeTrade",
    "SafeWalletSwap", "SafeSettlement", "SafeVault", "SafeDispatch",
    "SafeEvidence", "SafeLiquidity", "SafeOrderExit", "SafeRecord", "SafeReceipts",
}
FILES = ["src", "Cargo.toml", "Cargo.lock", "rust-toolchain.toml", "build.rs", "design",
         "test/package.json", "test/package-lock.json", "test/rehearse.mjs", "test/benchmark.mjs", "test/chunked.mjs",
         "test/liquidity.mjs", "test/fees.mjs", "test/recovery.mjs", "test/consent.mjs",
         "test/consent-recovery.mjs", "test/order-refresh.mjs", "test/continuity.mjs",
         "test/forwarding-batch.mjs", "test/forwarding.mjs", "test/projections.mjs",
         "test/explain.mjs", "test/history.mjs", "test/payouts.mjs", "test/automation.mjs", "test/retirement.mjs", "test/monitor.mjs", "test/wallet",
         "peers/ledger/src", "peers/ledger/Cargo.toml", "peers/ledger/Cargo.lock",
         "peers/ledger/ledger.did", "peers/ledger/idl.mjs", "proof"]
WASM = Path("target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm")


def stage():
    work = Path(tempfile.mkdtemp(prefix="implementation-", dir=ROOT / "target"))
    for name in [*FILES, "test/node_modules", WASM]:
        src = ROOT / name
        dst = work / name
        dst.parent.mkdir(exist_ok=True, parents=True)
        if src.is_dir():
            shutil.copytree(src, dst)
        else:
            shutil.copy2(src, dst)
    path = work / "proof/verification.toml"
    original = tomllib.loads(path.read_text())
    plan = ["version = 1", "inputs = " + json.dumps(FILES + [str(WASM)])]
    def entry(kind, row):
        plan.append(f"\n[[{kind}]]")
        plan.extend(f"{k} = {json.dumps(v)}" for k,v in row.items())
    claims = [row for row in original["claim"] if row["id"] in CLAIMS]
    if len(claims) != len(CLAIMS):
        raise SystemExit("Check slice claim mapping")
    for row in claims:
        entry("claim", row)
    for check in original["check"]:
        if set(check["claims"]) <= CLAIMS:
            entry("check", check)
    def add(name, kind, cmd, ids):
        entry("check", dict(name=name, kind=kind, claims=sorted(ids), command=cmd))
    add("native", "custom", ["cargo","test","--locked","--offline","--lib"],
        {"SafePriceStep","SafeVault","SafeTrade","SafeSettlement","SafeAdmission","SafeDispatch","SafeWalletSwap"})
    add("build", "build", ["{cli}","build", "--features", "local-fixtures", "--name","rangeswap","--locked","--source-file",str(WASM),"--out-dir","{out}"], CLAIMS)
    checks = {
        "rehearse": CLAIMS - {"SafeLiquidity", "SafeOrderExit"},
        "liquidity": {"SafeLiquidity", "SafeOrderExit", "SafeSettlement", "SafeVault"},
        "payouts": {"SafeSettlement", "SafeDispatch"},
        "explain": {"SafeAdmission"},
        "history": {"SafeAdmission", "SafeSettlement"},
        "automation": {"SafeLiquidity", "SafeOrderExit", "SafeDispatch"},
        "consent": {"SafeAdmission", "SafeWalletSwap"},
        "consent-recovery": {"SafeStaged", "SafeAdmission", "SafeSettlement"},
        "order-refresh": {"SafeOrderExit", "SafeDispatch", "SafeSettlement"},
        "continuity": {"SafeAdmission", "SafeLiquidity", "SafeSettlement"},
        "forwarding": {"SafeRecord"},
        "forwarding-batch": {"SafeRecord"},
        "projections": {"SafeLiquidity", "SafeOrderExit"},
        "fees": {"SafeSettlement", "SafeDispatch", "SafeReceipts"},
        "recovery": {"SafeStaged", "SafeReceipts", "SafeEvidence"},
        "monitor": {"SafeDispatch", "SafeSettlement"},
        "retirement": {"SafeDispatch", "SafeSettlement", "SafeVault"},
        "wallet/scenario": {"SafeAdmission", "SafeStaged", "SafeWalletSwap"},
    }
    for scenario, ids in checks.items():
        add("installed-" + scenario.split("/")[0], "installed", [
            "{cli}", "test", "--artifact", "{run}/build/rangeswap.manifest.json",
            "--scenario", f"test/{scenario}.mjs", "--pocket-ic", "{pocketic}",
            "--output", "{out}.json",
        ], ids)
    path.write_text("\n".join(plan)+"\n")
    print(work)


if __name__ == "__main__":
    stage()
