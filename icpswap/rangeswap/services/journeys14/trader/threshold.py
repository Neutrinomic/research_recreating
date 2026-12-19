"""Check the fee boundary in two fresh sets and, optionally, a new local run."""
from hashlib import sha256
import json
from pathlib import Path
import runpy
import sys

HERE = Path(__file__).resolve().parent
TOOLS = runpy.run_path(str(HERE / "verify.py"))
require, digest = TOOLS["require"], TOOLS["digest"]
SHARED = "3e8852828847ce16c399fa761b0f295cb26e6f65172a25d7f9a2dd74ba32af22"
CASES = {
    "below": "003ffa2497a5eb38f918dbc39f5762b09c2ea15c7ddccf3c3e540599edbf4f6c",
    "equal": "1255921e4cf1003e31c93f1796a748519b17f506e4961d9a4ff32fda94eafa5a",
    "above": "379a9630870b2a4c056ccfa37c974edb20ac08a373f427651d63db33c8e9f5d0",
}
SAVED = [HERE / "target" / key for key in ("boundary-HjwosrWi", "boundary-KFkq4vLe")]


def verify(extra=None):
    trader = TOOLS["check"]()
    images = {name: trader["outcome"][name] for name in ("pool", "registry")}
    require(digest(HERE / "threshold.mjs") == SHARED, "shared assertions")
    if extra:
        require(extra not in SAVED and extra.parent == HERE / "target", "independent local run")
    logs, outcomes = {}, {}
    for case, delta in zip(CASES, (-1, 0, 1), strict=True):
        scenario = HERE / (case + ".mjs")
        require(scenario.read_text() == "import {threshold} from './threshold.mjs';\n"
                "export {args} from './threshold.mjs';\n" + f"export const seed=ctx=>threshold(ctx,{delta}n);\n",
                scenario)
        fee = 3
        residual = fee + delta
        dust = residual if delta <= 0 else 0
        returned = max(0, delta)
        outcome = dict(**images, fee=fee, residual=residual, available=dust, reserved=residual-dust,
                       refund=returned, outputReserved=2995, outputNet=2993,
                       inputNet=10+dust-fee+returned, block="7")
        outcomes[case] = outcome
        for folder in SAVED + ([extra] if extra else []):
            path = folder / (case + ".json")
            require(digest(path) == CASES[case], path)
            status = json.loads(path.read_bytes())
            require(status["status"] == "PASS" and status["assertionsPassed"] is True
                    and status["pocketIc"]["sha256"] == trader["pocketIc"]
                    and status["artifact"]["sha256"] == digest(TOOLS["MANIFEST"])
                    and status["installedWasmSha256"] == images["registry"]
                    and status["scenario"]["sha256"] == digest(scenario)
                    and status["scenario"]["path"] == str(scenario), case)
            log = path.with_suffix(".log")
            lines = log.read_text().splitlines()
            require(lines == [
                "Wallet, approvals, independent receipts, staging and original-price return verified. " + trader["ledger"],
                "THRESHOLD14 " + json.dumps(outcome, separators=(",", ":")),
                f"Local fresh-install test passed. Report: {path}"], log)
            if folder in SAVED:
                logs[str(log.relative_to(HERE))] = digest(log)
    return dict(scope="ICRC fixtures on local PocketIC, two sets of three fresh unseeded pools",
                shared=SHARED, reports=CASES, logs=logs, outcomes=outcomes)


if __name__ == "__main__":
    if len(sys.argv) > 2:
        raise SystemExit("usage: threshold.py [extra-run-directory]")
    print(json.dumps(verify(Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else None), indent=2))
