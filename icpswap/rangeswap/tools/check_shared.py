"""Run every TLA+ module in RSX 0.1.5's exported verification/proofs directory.

Only the pinned TLC JAR executes. Stage the models in fresh directories so
the generated reducer instances never modify the original SDK export.
"""
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory, mkdtemp

TARGET = Path(__file__).resolve().parents[1] / "target"
PROOFS = TARGET / "full-kit/verification/proofs"
JAR_HASH = "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88"
PROOFS_HASH = "977aa80219a8be74b7fe72b1b861a7066c462a77ef6ecde9481d56bf1ad21075"
ENTRY = {"Progress": "AsyncDelivery", "Base": "DeliveryInduction",
         "Step": "DeliveryInduction", "Duplicate": "Notices"}
CONTROLS = {"Duplicate": "Monotone", "BlindRetry": "NoBlindRetry",
            "FreeOnTimeout": "CallbackAccounting", "ShipOnAck": "PaidBeforeShipping",
            "PayAgain": "Once"}


def cases(files):
    for path, body in files.items():
        if path.endswith(".cfg"):
            name = Path(path).stem
            yield name, ENTRY.get(name, name), body, None

    # The SDK generates these positive configurations in owner_laws.py
    # and transaction_expiry.py rather than distributing separate files.
    yield "OwnerChecks", "OwnerChecks", b"INIT Init\nNEXT Next\nINVARIANTS Safety\n", None
    yield "Expiry", "TransactionExpiry", (
        b'INIT Init\nNEXT Next\nCONSTANT Bug = "None"\nINVARIANTS AtMostOnce Inductive NoExpiredEffect\n'
    ), None
    yield "ExpiryStep", "TransactionExpiry", (
        b'INIT Inductive\nNEXT Hold\nCONSTANT Bug = "None"\nINVARIANTS AtMostOnce Closed NoExpiredEffect\n'
    ), None

    # Match the TLA+ side of the SDK's reducer_graph.py. This tests each
    # graph invariant, without claiming native executable correspondence.
    for model in ("Bank", "Nested", "NoticeRules", "SequenceGraph", "StreetRows"):
        yield model, "ReducerGraph", b"INIT Init\nNEXT Next\nINVARIANT Invariant\n", model

    # Exercise SDK fault selectors related to swap payment recovery.
    safety = files["async-delivery/AsyncDelivery.cfg"]
    for fault in ("BlindRetry", "FreeOnTimeout"):
        yield fault, "AsyncDelivery", safety.replace(b"None", fault.encode()), None
    order = files["async-delivery/Order.cfg"]
    yield "ShipOnAck", "Order", order.replace(b"ShipOnAck = FALSE", b"ShipOnAck = TRUE"), None
    settlement = files["owner-turns/Settlement.cfg"].split(b"PROPERTY")[0]
    safety = settlement.replace(b"Available", b"Spec")
    yield "PayAgain", "Settlement", safety.replace(b"None", b"PayAgain"), None


def check(case, output, modules):
    name, entry, config, graph = case
    transcript = output / f"{name}.log"
    (output / f"{name}.cfg").write_bytes(config)
    with TemporaryDirectory(dir=output) as temp:
        stage = Path(temp)
        for file, body in modules.items():
            if graph and file == "ReducerGraph.tla":
                body = body.replace(b"RG_APP_MODULE", graph.encode())
            (stage / file).write_bytes(body)
        with transcript.open("x") as log:
            result = subprocess.run(
                ["java", f"-Djava.io.tmpdir={stage}", "-XX:+UseParallelGC", "-Xmx512m",
                 "-cp", str(output / "tool/tlc.jar"), "tlc2.TLC", "-workers", "1",
                 "-fp", "0", "-seed", "1", "-metadir", "states",
                 "-config", str(output / f"{name}.cfg"), f"{entry}.tla"],
                cwd=stage, env={"PATH": os.environ["PATH"]}, timeout=180,
                stdout=log, stderr=subprocess.STDOUT,
            )
    text = transcript.read_text()
    loaded = set(re.findall(r"^Semantic processing of module (\w+)$", text, re.M))
    errors = re.findall(r"^Error: (.*)$", text, re.M)
    counts = re.findall(r"^(\d+) states generated, (\d+) distinct states found, "
                        r"(\d+) states left on queue\.$", text, re.M)
    if len(counts) != 1 or entry not in loaded or (graph and graph not in loaded):
        raise RuntimeError(f"Missing TLC result or module in {transcript}")
    generated, distinct, queued = map(int, counts[0])
    if name in CONTROLS:
        expected = CONTROLS[name]
        ok = (result.returncode == 12 and errors == [f"Invariant {expected} is violated.",
              "The behavior up to this point is:"] and "State 2:" in text)
        status = f"expected {expected} violation"
    else:
        ok = (result.returncode == 0 and not errors and queued == 0 and
              "Model checking completed. No error has been found." in text and
              (b"PROPERTY" not in config or "Finished checking temporal properties" in text))
        status = "checked"
    if not ok or not distinct or "Finished in " not in text:
        raise RuntimeError(f"Unexpected result in {transcript}")
    print(f"{name}: {status}, {distinct} distinct states", flush=True)
    return dict(case=name, entry=entry, result=status, generated=generated, distinct=distinct,
                queued=queued, loadedModules=sorted(loaded), configSha256=sha256(config).hexdigest())


def main():
    jar = Path(os.environ["TLC_JAR"]).read_bytes()
    if sha256(jar).hexdigest() != JAR_HASH:
        raise ValueError("Expected the RSX-pinned TLC 1.7.4 JAR")
    files = {path.relative_to(PROOFS).as_posix(): path.read_bytes()
             for path in sorted(PROOFS.rglob("*")) if path.suffix in {".cfg", ".tla"}}
    digest = sha256(b"".join(path.encode() + b"\0" + sha256(body).digest()
                             for path, body in files.items())).hexdigest()
    if digest != PROOFS_HASH:
        raise ValueError("Export the RSX 0.1.5 IC kit to target/full-kit first. See SHARED.md")
    modules = {Path(path).name: body for path, body in files.items() if path.endswith(".tla")}
    output = Path(mkdtemp(dir=TARGET, prefix="shared-checks-"))
    print(output, flush=True)
    (output / "tool").mkdir()
    (output / "tool/tlc.jar").write_bytes(jar)
    with ThreadPoolExecutor(max_workers=4) as executor:
        rows = list(executor.map(lambda case: check(case, output, modules), cases(files)))
    inventory = {Path(file).stem for file in modules}
    loaded = set().union(*(row["loadedModules"] for row in rows))
    if inventory - loaded:
        raise RuntimeError(f"Missing modules {inventory - loaded}")
    report = dict(sdk="0.1.5", proofsSha256=digest, jarSha256=JAR_HASH,
                  checkedModules=sorted(inventory), cases=rows)
    (output / "summary.json").write_text(json.dumps(report, indent=2) + "\n")


if __name__ == "__main__":
    main()
