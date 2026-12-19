"""Verify the frozen text captures from Git without invoking any archived code."""
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path

APP = Path(__file__).resolve().parents[1] / "rangeswap"
SERVICES = APP / "services"
ARCHIVE = APP / "evidence/journeys15"


def check(ok, reason):
    if not ok:
        raise ValueError(reason)


def verify(manifest, pin, group):
    raw = manifest.read_bytes()
    check(sha256(raw).hexdigest() == pin, manifest)
    files = {}
    for line in raw.decode().splitlines():
        digest, name = line.split("  ", 1)
        check(name not in files, name)
        if name.startswith(("run-", "target/")):
            parts = ("recorded" if part == "target" else part for part in Path(name).parts)
            path = ARCHIVE / group / Path(*parts)
        else:
            path = manifest.parent / name
        check(path.resolve() == path and path.is_file(), path)
        data = path.read_bytes()
        check(sha256(data).hexdigest() == digest, path)
        files[name] = data
    return files


def main():
    campaign = verify(SERVICES / "journeys15/SHA256SUMS",
                      "7f50c9316a9894cac26ddb5d67b7c5d6d66817dc0fa4f80d0755cc25f82e074d",
                      "campaign")
    regressions = verify(SERVICES / "protocol-claims/regressions/evidence.sha256",
                         "8d37464e2fe3f98b3768f9be25251b83bf93026d38e306d4d474b58437f1dc1a",
                         "regressions")
    summary = json.loads(campaign["evidence.json"])
    images = {summary["images"][role]["wasm"] for role in ("fees", "registry")}
    cases = set(summary["results"])
    runs = {name.split("/")[0] for name in campaign if name.startswith("run-")}
    check(len(cases) == 22 and len(runs) == 3, "campaign coverage")
    for run in runs:
        for case in cases:
            name = f"{run}/{case}/report.json"
            record = json.loads(campaign[name])
            check(record["status"] == "PASS" and record["assertionsPassed"] is True, name)
            check(record["installedWasmSha256"] in images, name)
            if run in summary["batches"]:
                expected = summary["batches"][run][case]
                check(sha256(campaign[name]).hexdigest() == expected["report"], name)
                check(sha256(campaign[f"{run}/{case}/cli.log"]).hexdigest() == expected["log"], name)

    reports = [name for name in campaign if name.endswith("/checks/report.json")]
    check(len(reports) == 2, "delivery checks")
    for name in reports:
        report = json.loads(campaign[name])
        check(report["status"] == "checks-passed" and report["qualified"] is False
              and report["implementation"] == "unresolved", name)
        counts = Counter(item["status"] for item in report["checks"])
        check(counts == {"bounded": 1, "fault-detected": 8, "app-command-passed": 2}, name)
        installed = json.loads(campaign[name.removesuffix("report.json") + "installed/report.json"])
        check(installed["status"] == "PASS" and installed["assertionsPassed"] is True, name)

    print(f"Verified {len(campaign)} campaign and {len(regressions)} regression files.")
    print("Recorded 3 runs of 22 scenarios and 2 delivery checks. Wasm correspondence unresolved.")


if __name__ == "__main__":
    main()
