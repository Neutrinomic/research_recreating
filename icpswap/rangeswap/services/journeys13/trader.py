"""Check the registered wallet example on saved local fixtures. No subprocesses."""
from hashlib import sha256
import json
from pathlib import Path

APP = Path(__file__).resolve().parents[2]
REPORT = "a4b9011599a60cfbe576f4309ece181c33f3ab7701cdb34bf63c77a5eecf2369"
HOST = "9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4"
SOURCE = "test/wallet/registered13.mjs"
REGISTRY = "target/reg13-strict/final/build/registry"
POOL = "target/candidate13/rangeswap"
LEDGER = "target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm"
FILES = [SOURCE, "test/wallet/wallet.mjs", "test/wallet/accounting.mjs", "test/wallet/prices.mjs",
         "test/chunked.mjs", "test/rehearse.mjs", "peers/ledger/idl.mjs", "test/package-lock.json",
         "services/registry/test/package-lock.json", "services/registry/test/wallet.mjs",
         "services/registry/test/provision.mjs", "services/registry/test/rehearse.mjs"]


def require(ok, label):
    if not ok:
        raise ValueError(f"Unverified local input: {label}")


def digest(name):
    return sha256((APP / name).read_bytes()).hexdigest()


def image(stem, expected):
    manifest = stem + ".manifest.json"
    require(digest(manifest) == expected, manifest)
    data = json.loads((APP / manifest).read_text())
    require(data["canonicalBuild"]["features"] == [] and data["wasmSha256"] == digest(stem + ".wasm"), stem)
    outputs = {item["path"]: item for item in data["outputs"]}
    for ext in ("wasm", "wire.runtime.mjs", "wire.codec.mjs", "wire.ts", "wire.json"):
        path = stem + "." + ext
        require(outputs[str(APP / path)]["sha256"] == digest(path), path)
    return data["wasmSha256"]


def validate(status, event, registry, pool):
    require(status["status"] == "PASS" and status["assertionsPassed"] is True, "assertions")
    require(status["artifact"]["sha256"] == digest(REGISTRY + ".manifest.json")
            and status["installedWasmSha256"] == registry, "registry")
    require(status["scenario"]["sha256"] == digest(SOURCE)
            and status["scenario"]["path"] == str(APP / SOURCE), "scenario")
    require(status["pocketIc"]["sha256"] == HOST, "host")
    require(event == dict(pool=pool, registry=registry, creation="8", used=3015, residual=985,
                          fee=10, output=2995, net=2993, block="7", completed=5), "wallet outcome")


def check():
    registry = image(REGISTRY, "3bdeadc650cc946ce6d86cad596cff18c1eef99aedfa316deb20df5bf9ff1915")
    pool = image(POOL, "703069f83c1fe54da78e487a900b8d3fb3de026f1f59b18a3c9a51c4d9cb54e1")
    ledger = digest(LEDGER)
    require(ledger == "cfbd117cbf8df4f5df9920288ba699c1c5e4a548bb8318a3c59e03270f0eb49b", LEDGER)
    captures = {}
    for run in ("current", "repeat"):
        name = "target/trader13-" + run
        require(digest(name + ".json") == REPORT, run)
        status = json.loads((APP / (name + ".json")).read_text())
        lines = (APP / (name + ".log")).read_text().splitlines()
        event, = [json.loads(x.removeprefix("TRADER13 ")) for x in lines if x.startswith("TRADER13 ")]
        require(sum(x.endswith(ledger) for x in lines) == 1, run)
        validate(status, event, registry, pool)
        captures[run] = dict(report=REPORT, log=digest(name + ".log"))
    for field in event:
        try:
            validate(status, {**event, field: None}, registry, pool)
        except ValueError as exc:
            require(str(exc).endswith("wallet outcome"), field)
        else:
            raise ValueError(f"Changed outcome accepted: {field}")
    return dict(scope="Separate, disposable local installations. One scenario and one identical repeat.",
                outcome=event, ledger=ledger, pocketIc=HOST, refusedFields=list(event), runs=captures,
                inputs={path: digest(path) for path in FILES})


if __name__ == "__main__":
    print(json.dumps(check(), indent=2))
