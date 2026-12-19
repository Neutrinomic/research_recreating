"""Verify the five retained V6 registered ledger replays, or run fresh local copies."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile


HERE = Path(__file__).resolve().parent
APP = HERE.parents[2]
STAGE = HERE.parent / "target/exact"
IMAGE = STAGE / "build/registry.manifest.json"
POOL = APP / "target/candidate14/rangeswap.manifest.json"
OLD = APP / "target/registered14v5"
OUT = APP / "target/registered14v6"
EVIDENCE = HERE / "evidence.json"
CLI = Path("/home/devbox/.cargo/bin/cdk-rsx")
NODE = Path("/run/current-system/sw/bin/node")
PIC = Path("/home/devbox/.local/bin/pocket-ic")
BW = Path("/nix/store/1hdv13fdl67zzkjaydylpmnlxvfmcgf2-bubblewrap-0.12.0/bin/bwrap")
HISTORY = "1af6711e833817fb76d888af4a795508c26a603ff8bf2f31af263bfbd6cdb481"
OWNER = {
    "report": "01260e2ccb4b24175e75903a4b9bfaecc60a0e0b337beec04b516c74988b59ba",
    "log": "244b8f673b08af162a923948f5bbc25d6f573e52d800c5e825cd4ef424102a71",
    "scenario": "271b8e7bf383cd479be74290a8660c7eaf2373b53eec85f9b14b266d52f3ab6e",
}
PINS = {
    BW: "3d619661c3c86317b436eb3074712e3a92eb9392a8231623fb4bc30df4175ea4",
    HERE.parent / "stage.py": "b07ea95b2f8a267b42222b8e7be4facb26ce77fda182e843bd29d40b218443fd",
    APP / "services/registry14/owner/check.mjs": "9445dcc79e08bfdbe455339893f37d2a8b103c05c8312f546275fdde85fc2a72",
    APP / "services/owner-activity/client.mjs": "9a9437293eda92db513f78541eb2a823d922459e433f8af45a6f7a69313873c4",
    APP / "services/owner-activity/receipt.mjs": "442440cb1a922cbbde5ec0f96b6af22e24366796fa1b760cb54a795c239984d9",
}
# The scenario uses the existing local SDK without invoking npm.
MODULES = {
    "test": "6df784ec4bcf5d8de588beda5e7c08704915f1d8d3fb234a336abddce8efc460",
    "services/registry/test": "8a01d84fe2cf6e7d6c6fbd40cc4eed9fd2e17eeae30dc0b6ce17649751b0d512",
    "services/standard-review": "ccec76c7b67d383d8f52c08407f732a95b1514a0cad561e7d856ac7ca0f36243",
    "services/receipts": "733f5f203715ae7ad6d207b94d8e29662bee2beb52ad650b9dd19ca96defb4d6",
}
MANAGED = ("official", "receipts", "history", "route")
OBSERVATIONS = ("PROVISIONED", "REGISTERED_ICRC", "Activated empty pool", "Official ICRC ledgers",
                "STANDARD", "ICRC_OWNER", "ICRC_EXPORT", "Certified recovery")


def require(ok, label):
    if not ok:
        raise ValueError(f"unverified {label}")


def digest(data):
    return sha256(data).hexdigest()


def read(path, pin=None):
    require(path.is_file() and path.resolve(strict=True) == path, path)
    data = path.read_bytes()
    if pin is not None:
        require(digest(data) == pin, path)
    return data


def record(path):
    data = read(path)
    return dict(path=str(path), sha256=digest(data), bytes=len(data))


def parse(data):
    def unique(pairs):
        require(len(dict(pairs)) == len(pairs), "duplicate JSON key")
        return dict(pairs)
    return json.loads(data, object_pairs_hook=unique)


def canonical(obj):
    return json.dumps(obj, sort_keys=True, allow_nan=False).encode()


def image(path, stem, wasm):
    manifest = parse(read(path))
    require(manifest["sourceUnchangedDuringBuild"] is True and manifest["wasmSha256"] == wasm, path)
    files = {f["path"]: f for f in manifest["outputs"]}
    require(len(files) == len(manifest["outputs"]), path)
    for suffix in ("wasm", "wire.json", "wire.ts", "wire.codec.mjs", "wire.runtime.mjs"):
        file = path.with_name(f"{stem}.{suffix}")
        require(record(file) == files[str(file)], file)
        if suffix == "wasm":
            require(files[str(file)]["sha256"] == wasm, file)
    return manifest["canonicalBuild"]["compatibility"]


def inputs():
    old = parse(read(APP / "services/registry14/ledgers/evidence.json", HISTORY))
    for path, pin in PINS.items():
        read(path, pin)
    for path in (CLI, NODE, PIC):
        read(path.resolve(strict=True), old["tools"][path.name])
    for key, pin in old["inputs"].items():
        read(APP / key, pin)
    for key, pin in MODULES.items():
        root = APP / key / "node_modules"
        hashes = {}
        for path in root.rglob("*"):
            require(not path.is_symlink(), path)
            if path.is_file():
                hashes[str(path.relative_to(root))] = digest(path.read_bytes())
        require(root.resolve() == root and digest(canonical(hashes)) == pin, root)
    require((APP / "services/owner-activity/node_modules").resolve() == APP / "test/node_modules", "owner SDK")
    require(record(APP / "target/reg14-strict/final/build/registry.manifest.json") ==
            old["manifests"]["registry"], "V5 manifest")
    require(record(POOL) == old["manifests"]["pool"], "C14 manifest")
    image(POOL, "rangeswap", old["pool"])
    verified = parse(read(STAGE / "verified.log"))
    preflight = parse(read(STAGE / "preflight.log"))
    prior = parse(read(APP / "target/reg14-strict/final/candidate.verify"))
    require(verified["manifest"] == str(IMAGE) and verified["compiler"] == prior["compiler"]
            and preflight["status"] == "compiler-policy-match" and preflight["baseline"] == prior
            and preflight["candidate"] == verified, "V5 to V6 preflight")
    wasm = verified["wasm_sha256"]
    policy = image(IMAGE, "registry", wasm)
    require(policy["status"] == "approved" and policy["upgrade_from"] == old["manifests"]["registry"]
            and old["registry"] != wasm, "V6 successor")
    require(OUT.resolve() == OUT, OUT)
    return old, dict(registry=wasm, manifest=record(IMAGE), pool=old["pool"], poolManifest=record(POOL),
                     fixture=old["fixture"], ledgerHashes=old["ledgerHashes"], tools=old["tools"],
                     stageReceipt=digest(read(STAGE / "verified.log")), previousEvidence=HISTORY)


def adapters(old, spec, prepare=False):
    if prepare:
        OUT.mkdir(exist_ok=True)
    modules = OUT / "node_modules"
    if prepare and not modules.is_symlink():
        modules.symlink_to("../../services/receipts/node_modules", target_is_directory=True)
    require(modules.resolve(strict=True) == APP / "services/receipts/node_modules", modules)
    pins = {}
    for folder, names in (("final-managed", (*MANAGED, "provisioned")), ("owner", ("history",))):
        target = OUT / folder / "target"
        require(target.resolve() == target, target)
        if prepare:
            target.mkdir(parents=True, exist_ok=True)
        require(target.is_dir(), target)
        for name in names:
            key = Path(folder) / (name + ".mjs")
            source, dest = OLD / key, OUT / key
            pin = OWNER["scenario"] if folder == "owner" else old["inputs"][str(source.relative_to(APP))]
            raw = read(source, pin)
            before, after = old["registry"].encode(), spec["registry"].encode()
            require(raw.count(before) == int(name in ("official", "provisioned", "route")), key)
            expected = raw.replace(before, after)
            if prepare and not dest.exists():
                with dest.open("xb") as stream:
                    stream.write(expected)
            require(read(dest) == expected, key)
            pins[str(key)] = digest(expected)
        require({p.name for p in target.parent.iterdir()} ==
                {"target", *(name + ".mjs" for name in names)}, folder)
    return pins


def templates(old, spec):
    cases = {}
    original = old["paths"]["provision"]["tests"]
    for name in (*MANAGED, "owner"):
        if name == "owner":
            source = OLD / "owner/history.mjs"
            prior = APP / "services/registry14/owner/target/primary"
            pins = OWNER
        else:
            source = OLD / "final-managed" / (name + ".mjs")
            prior = source.parent / "target" / name
            pins = original[name]
        path = OUT / source.relative_to(OLD)
        report = parse(read(prior.with_suffix(".json"), pins["report"]))
        require(report["status"] == "PASS" and report["assertionsPassed"] is True
                and report["scenario"] == record(source) and report["pocketIc"] == record(PIC)
                and report["artifact"] == old["manifests"]["registry"]
                and report["installedWasmSha256"] == old["registry"], name)
        report.update(scenario=record(path), artifact=spec["manifest"], installedWasmSha256=spec["registry"])
        log = read(prior.with_suffix(".log"), pins["log"]).decode()
        log = log.replace(old["registry"], spec["registry"])
        cases[name] = path, report, log.replace(str(prior.with_suffix(".json")), "{report}")
    return cases


def run(cases):
    # A private network namespace has only loopback for the PocketIC server.
    # The RSX executable and all inputs, including the adapters, are read-only.
    out = Path(tempfile.mkdtemp(dir=OUT, prefix="run-"))
    print("Local PocketIC", out, flush=True)
    env = dict(PATH=str(NODE.parent), HOME=str(Path.home()), CARGO_NET_OFFLINE="true",
               npm_config_offline="true", POCKET_IC_BIN=str(PIC),
               POCKET_IC_LIBRARY_PATH="/run/current-system/sw/lib")
    for name, (path, _, _) in cases.items():
        scratch = path.parent / "target"
        print("Testing", name, flush=True)
        with (out / (name + ".log")).open("xb") as log:
            subprocess.run([BW, "--unshare-net", "--die-with-parent", "--ro-bind", "/", "/",
                            "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp",
                            "--bind", out, out, "--bind", scratch, scratch, "--chdir", APP,
                            CLI, "test", "--artifact", IMAGE, "--scenario", path, "--pocket-ic", PIC,
                            "--output", out / (name + ".json")], env=env, check=True,
                           stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT)
    return out


def comparable(log):
    # Only the timestamp preceding PocketIC's archive creation diagnostics varies.
    return re.sub(r"(?m)^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{9} UTC: (?=\[Canister [a-z0-9-]+\] \[spawn\] )",
                  "{time} UTC: ", log)


def check_case(report, log, expected, text):
    require(canonical(report) == canonical(expected), "report")
    require(comparable(log) == comparable(text), "log")


def controls(report, log):
    """Run on private in-memory copies of the owner case after a successful check."""
    altered = {
        "nonBoolean": (dict(report, assertionsPassed=1), log),
        "wrongImage": (dict(report, installedWasmSha256="0" * 64), log),
        "wrongBlock": (report, log.replace('"index":5', '"index":6')),
        "doubledCredit": (report, log.replace('"credit":100', '"credit":200')),
        "releasedHold": (report, log.replace('"reserved":198', '"reserved":0')),
        "missingExport": (report, log.replace("ICRC_EXPORT ", "")),
        "changedAck": (report, log.replace('"acknowledged":8', '"acknowledged":7')),
        "retried": (report, log.replace('"replay":false', '"replay":true')),
    }
    for label, (candidate, modified) in altered.items():
        try:
            check_case(candidate, modified, report, log)
        except ValueError:
            continue
        raise ValueError(f"accepted altered evidence {label}")
    return sorted(altered)


def replay(cases, out):
    require(out.parent == OUT and out.name.startswith("run-") and out.resolve() == out, out)
    require({p.name for p in out.iterdir()} ==
            {name + suffix for name in cases for suffix in (".log", ".json")}, "report inventory")
    tests = {}
    for name, (_, expected, text) in cases.items():
        path = out / (name + ".json")
        raw = read(path)
        report = parse(raw)
        log = read(out / (name + ".log"))
        try:
            check_case(report, log.decode(), expected, text.replace("{report}", str(path)))
        except ValueError as exc:
            raise ValueError(f"{path} {exc}") from exc
        observed = {tag: parse(line[len(tag)+1:]) for line in log.decode().splitlines()
                    for tag in OBSERVATIONS if line.startswith(tag + " ")}
        tests[name] = dict(report=digest(raw), log=digest(log), submittedTicks=report["ticks"]["submitted"],
                           observed=observed)
        if name == "owner":
            tests[name]["rejectedControls"] = controls(report, log.decode())
    return tests


def main(args):
    old, spec = inputs()
    if args.prepare or args.capture or args.run:
        receipt = subprocess.check_output([sys.executable, "-I", "-B", HERE.parent / "stage.py", "--verify-only"])
        require(receipt == read(STAGE / "preflight.log"), "stage verification")
    spec["adapters"] = adapters(old, spec, prepare=args.prepare)
    cases = templates(old, spec)
    if args.prepare:
        print("Checked adapters", OUT)
        return
    if args.capture:
        require(not EVIDENCE.exists(), EVIDENCE)
        folders = []
        for _ in range(2):
            folder = run(cases)
            replay(cases, folder)
            folders.append(folder.name)
    else:
        folders = parse(read(EVIDENCE))["runs"]
    require(len(folders) == len(set(folders)) == 2, "independent captures")
    first, repeat = (replay(cases, OUT / name) for name in folders)
    for name in cases:
        require(first[name] == dict(repeat[name], log=first[name]["log"]), name + " repeat")
    summary = dict(**spec, runs=folders, tests=first, repeatLogs={k:v["log"] for k,v in repeat.items()})
    encoded = (json.dumps(summary, indent=2, sort_keys=True) + "\n").encode()
    if args.capture:
        require((inputs()[1] | dict(adapters=adapters(old, spec))) == spec, "unchanged inputs")
        with EVIDENCE.open("xb") as stream:
            stream.write(encoded)
    require(read(EVIDENCE) == encoded, EVIDENCE)
    if args.run:
        extra = replay(cases, run(cases))
        for name in cases:
            require(first[name] == dict(extra[name], log=first[name]["log"]), name + " replay")
    print("PASS five local registered ledger cases and five matching repeats")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--prepare", action="store_true", help="materialize and check six adapters")
    mode.add_argument("--capture", action="store_true", help="create two fresh runs and evidence once")
    mode.add_argument("--run", action="store_true", help="verify retained evidence then run five fresh cases")
    mode.add_argument("--verify", action="store_true", help="only verify retained evidence (default)")
    main(parser.parse_args())
