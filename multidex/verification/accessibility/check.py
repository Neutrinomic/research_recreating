#!/usr/bin/env python3
"""Check the keyboard and speech evidence independently of display or audio hardware."""
from argparse import ArgumentParser
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import subprocess

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
APP = ROOT / "exchange"
IMAGE = APP / "artifacts/guard"
RESULT = ROOT / "results/guard-accessibility.json"
RUNNER = "9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4"
TOOLS = dict(chromium="142.0.7444.59", espeak="1.52.0.1", atspi="2.56.2",
             chromiumLauncher="14ffcb8f89567d689bedf9bd69a21152b0195db5119f0c389f72b164d7df20ce",
             voiceEngine="78fb4834963f95d7cd8095ed0c0dcce5ebc337445c9afcd30f3a3ddfff821e0b",
             atspiLibrary="2b760e62de63b9a377e1dda3ddaae0bb1da3eb24767eb339fd8f6081bf20066b")
OUTCOMES = [
    ("Resting", "Order #1 · Resting · 0 ckBTC filled · 0 ckUSDC in fees.", 200680,
     "2e83f4440363a0c99f3059259f7d5b379a9c93a0aa98f88da3db3812e359f1a9"),
    ("Cancelled", "Order #1 · Cancelled · 0 ckBTC filled · 0.001 ckBTC cancelled · 0 ckUSDC in fees.",
     335040, "9cdde180662943b8bdc63dc14ccd6fc43f2d8d4061e4845513781cac6ac3776d"),
]
MARKERS = ["Begin warning check", "End warning check", "End order check"]


def require(value, message):
    if not value:
        raise ValueError(f"J-10 {message}")


def digest(file):
    return sha256(file.read_bytes()).hexdigest()


def sources():
    return {str(p.relative_to(ROOT)): digest(p) for p in
            (HERE / "events.mjs", HERE / "listen.py", HERE / "run.sh", HERE / "check.py",
             APP / "client/desk.js", APP / "client/index.html", APP / "client/marks.mjs",
             APP / "client/desk.css", APP / "test/desk.mjs", APP / "test/ledgers.mjs")}


def same(a, b):
    return json.dumps(a, sort_keys=True) == json.dumps(b, sort_keys=True)


def check_run(item, manifest, wasm):
    r, rows = item["receipt"], item["events"]
    script = HERE / "events.mjs"
    require(r["status"] == "PASS" and r["assertionsPassed"] is True
            and r["installedWasmSha256"] == wasm and r["artifact"]["sha256"] == manifest
            and r["pocketIc"]["sha256"] == RUNNER and r["scenario"]["sha256"] == digest(script)
            and r["scenario"]["bytes"] == script.stat().st_size
            and same(r["ticks"], dict(submitted=56, asynchronous=0, completed=0)),
            "wrong installation or incomplete browser test")
    require(rows and all(
        e.get("kind") == "object:text-changed:insert" and e.get("live") == "polite"
        and e.get("role") == "status" and e["text"].strip()
        and type(e["audio"]["bytes"]) is int and e["audio"]["bytes"] > 10_000
        and re.fullmatch(r"[a-f0-9]{64}", e["audio"]["sha256"]) and "error" not in e
        for e in rows), "missing live event or audio")
    indices = [i for i, e in enumerate(rows) if e["id"] == "probe"]
    require([rows[i]["text"] for i in indices] == MARKERS and indices[1] == indices[0] + 1
            and indices[2] == len(rows) - 1, "unexpected notification during quiet interval or missing marker")
    snapshots = [i for i, e in enumerate(rows)
                 if e["id"] == "priceNotice" and e["text"].startswith("ckBTC snapshot · ")]
    require(len(snapshots) == 1 and snapshots[0] < indices[0], "missing price response before warning test")
    messages = []
    last = indices[1]
    for label, text, size, checksum in OUTCOMES:
        ids = [i for i, e in enumerate(rows) if label in e["text"]]
        require(len(ids) == 1 and last < ids[0] < indices[-1], "repeated, missing or unordered " + label)
        last = ids[0]
        event = rows[last]
        require((event["text"], event["id"]) == (text, "status")
                and same(event["audio"], dict(bytes=size, sha256=checksum)), "different spoken " + label)
        messages.append(dict(outcome=label, count=1, bytes=size))
    require(same(item["summary"], dict(journey="J-10", viewport=[320, 568], warningExpired=True,
            silentEvents=0, chromium=TOOLS["chromium"], forcedColors=True, dismissed=1, pairByTab=True,
            horizontalScroll=False, messages=messages, markers=3, ledgers=5)), "changed journey")
    return r["scenario"]["path"]


def validate(data, manifest, wasm, runner):
    require(data["manifest"] == manifest and data["wasm"] == wasm and data["runner"] == runner == RUNNER
            and data["tools"] == TOOLS and data["inputs"] == sources(), "different application, tool or input")
    require(len(data["runs"]) == 3 and
            len({check_run(item, manifest, wasm) for item in data["runs"]}) == 3,
            "three independent installations required")
    return dict(runs=3, markers=3, receiptEvents=2, routineEvents=0, speech="eSpeak NG", viewport=[320, 568])


def collect(path):
    require(not (path / "reader.log").read_bytes(), "reader errors")
    for name in ("events.mjs", "listen.py"):
        require(digest(path / "verification" / name) == digest(HERE / name), "different browser or reader")
    def lines(name):
        return (path / name).read_text().splitlines()
    summary, = [json.loads(line) for line in lines("check.log") if line.startswith('{"journey":"J-10"')]
    receipt = json.loads((path / "events.json").read_bytes())
    require(Path(receipt["scenario"]["path"]) == path / "verification/events.mjs", "wrong run directory")
    return dict(receipt=receipt, summary=summary, events=[json.loads(line) for line in lines("events.jsonl")])


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--collect", type=Path, nargs=3)
    mode.add_argument("--check", action="store_true")
    args = parser.parse_args()
    manifest = digest(IMAGE / "exchange.manifest.json")
    wasm = digest(IMAGE / "exchange.wasm")
    if args.collect:
        chromium, speech = map(Path, (os.environ["CHROMIUM_PATH"], os.environ["ESPEAK"]))
        atspi = Path(os.environ["ATSPI_HOME"])
        require(digest(chromium) == TOOLS["chromiumLauncher"] and digest(speech) == TOOLS["voiceEngine"]
                and digest(atspi / "lib/libatspi.so.0") == TOOLS["atspiLibrary"]
                and TOOLS["espeak"] in subprocess.check_output([speech, "--version"], text=True)
                and TOOLS["chromium"] in subprocess.check_output([chromium, "--version"], text=True)
                and TOOLS["atspi"] in atspi.name, "different local tools")
        data = dict(manifest=manifest, wasm=wasm, runner=RUNNER, tools=TOOLS, inputs=sources(),
                    runs=[collect(p.resolve()) for p in args.collect])
    else:
        data = json.loads(RESULT.read_bytes())
    print(json.dumps(validate(data, manifest, wasm, RUNNER)))
    if args.collect:
        with RESULT.open("x") as handle:
            print(json.dumps(data, ensure_ascii=False, indent=2), file=handle)

