"""Check the registered trader on disposable local installations. No external calls."""
from hashlib import sha256
import json
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
APP = HERE.parents[2]
REPORT = "b684988266bfc34341e37ba8bbcfcb42aa1e19d00b1de9965aa176855c67e21e"
INPUTS = "25dbb477a6981a4ef77394d80b2fc6017d8e04f6a7b55c77494a9c35dc4960d7"
HOST = "9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4"
MANIFEST = APP / "target/reg14-strict/final/build/registry.manifest.json"
LEDGER = APP / "target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm"
SCENARIO = HERE / "registered.mjs"


def require(ok, label):
    if not ok:
        raise ValueError(f"Unverified local input: {label}")


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def image(path, expected):
    require(digest(path) == expected, path)
    data = json.loads(path.read_text())
    require(data["canonicalBuild"]["features"] == [], path)
    outputs = {item["path"]: item for item in data["outputs"]}
    for ext in ("wasm", "wire.runtime.mjs", "wire.codec.mjs", "wire.ts", "wire.json"):
        file = Path(str(path).removesuffix(".manifest.json") + "." + ext)
        require(outputs[str(file)]["sha256"] == digest(file), file)
    require(data["wasmSha256"] == digest(Path(str(path).removesuffix(".manifest.json") + ".wasm")), path)
    return data["wasmSha256"]


def check(fresh=None):
    pins = HERE / "inputs.sha256"
    require(digest(pins) == INPUTS, pins)
    for line in pins.read_text().splitlines():
        value, name = line.split("  ", 1)
        require(digest(HERE / name) == value, name)
    registry = image(MANIFEST, "4ee6ae6f3489ed7d532a1c770793e7f019ad2774dfc541b6c992f72a0f6e3df1")
    pool = image(APP / "target/candidate14/rangeswap.manifest.json",
                 "98658e48c42eea56ec5c16d0f29e88320a20ec5e4d7cca8b115f80f918ed311a")
    ledger = digest(LEDGER)
    require(ledger == "cfbd117cbf8df4f5df9920288ba699c1c5e4a548bb8318a3c59e03270f0eb49b", LEDGER)
    owner = dict(entries=3, transaction=5, uncertain=2995, before=1, after=0, stalePageRejected=True)
    event = dict(pool=pool, registry=registry, creation="8", used=3015, residual=985,
                 fee=10, output=2995, net=2993, block="7", completed=5)
    previous = json.loads((HERE / "../../journeys13/trader.json").read_text())
    require(previous["outcome"] | dict(pool=pool, registry=registry) == event
            and previous["ledger"] == ledger and previous["pocketIc"] == HOST, "C13 reference")

    def validate(folder, report, lines):
        require(sha256(report).hexdigest() == REPORT, "CLI report")
        status = json.loads(report)
        require(status["status"] == "PASS" and status["assertionsPassed"] is True, "completion")
        require(status["scenario"]["sha256"] == digest(SCENARIO)
                and status["scenario"]["path"] == str(SCENARIO), "scenario")
        require(status["artifact"]["sha256"] == digest(MANIFEST)
                and status["artifact"]["path"] == str(MANIFEST)
                and status["installedWasmSha256"] == registry, "V5")
        require(status["pocketIc"]["sha256"] == HOST, "host")
        expected = ["Wallet, approvals, independent receipts, staging and original-price return verified. " + ledger,
                    "OWNER14 " + json.dumps(owner, separators=(",", ":")),
                    "TRADER14 " + json.dumps(event, separators=(",", ":")),
                    f"Local fresh-install test passed. Report: {folder}/report.json"]
        require(lines == expected, "trader transcript")

    logs = {}
    for key in ["current", "repeat"] + (["new"] if fresh else []):
        folder = fresh if key == "new" else HERE / "target" / key
        report = (folder / "report.json").read_bytes()
        lines = (folder / "run.log").read_text().splitlines()
        validate(folder, report, lines)
        if key != "new":
            logs[key] = digest(folder / "run.log")

    rejected = []
    for label, blob, rows in [
        ("other release", (APP / "target/trader13-current.json").read_bytes(), lines),
        ("stale page", report, [s.replace("true", "false") for s in lines]),
        ("missing receipt", report, lines[:1] + lines[2:]),
        ("repeated payment", report, [s.replace('"net":2993', '"net":5986') for s in lines]),
        ("released hold", report, [s.replace('"uncertain":2995', '"uncertain":0') for s in lines]),
        ("other block", report, [s.replace('"block":"7"', '"block":"8"') for s in lines]),
    ]:
        try:
            validate(folder, blob, rows)
        except ValueError:
            rejected.append(label)
        else:
            raise ValueError(f"Accepted altered record: {label}")
    return dict(scope="Two fresh PocketIC installations. Balances and receipt values match the C13 example.",
                outcome=event, owner=owner, report=REPORT, ledger=ledger, pocketIc=HOST,
                inputs=INPUTS, logs=logs, rejected=rejected)


if __name__ == "__main__":
    if len(sys.argv) > 2:
        raise SystemExit("usage: verify.py [extra-run-directory]")
    print(json.dumps(check(Path(sys.argv[1]).resolve() if len(sys.argv) == 2 else None), indent=2))
