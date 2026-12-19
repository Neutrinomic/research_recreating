"""Recalculate the published SNS/Civic scorecard offline. This checks the report, not the binaries."""
import hashlib
import json
from pathlib import Path
from statistics import median

REPORT = Path(__file__).resolve().parents[1] / "info" / "index.html"
R1_SHA = "f39c909bd4ffc6263373c5878298a6c01cc3388269acb093f00d6d7e48b6e6c7"


def check(ok, label):
    if not ok:
        raise ValueError(f"Comparison check failed for {label}")


def payload(html, name):
    marker = f'<script type="application/json" id="cmp-{name}">'
    check(html.count(marker) == 1, name)
    return html.split(marker, 1)[1].split("</script>", 1)[0]


def verify(html):
    raw = payload(html, "data")
    check(hashlib.sha256(raw.encode()).hexdigest() == R1_SHA, "unchanged R1 reviewer packet")
    data = json.loads(raw)
    audit = json.loads(payload(html, "audit"))
    detail, overview = data["detail"], data["overview"]
    policy = audit["policy"]
    encoded = json.dumps(policy, indent=2, ensure_ascii=False) + "\n"
    check(hashlib.sha256(encoded.encode()).hexdigest() == audit["digest"], "checklist identity")
    check(policy["basis"] == detail["comparison"] == overview["comparison"], "pair")
    check(policy["planDigest"] == detail["planDigest"] == overview["planDigest"], "plan")
    rows = {r["id"]: r for r in detail["rows"]}
    check(len(rows) == 12 and rows.keys() == audit["rows"].keys(), "all criteria")
    check(sum(r["weight"] for r in rows.values()) == 100, "weights")
    for row in rows.values():
        for side in "AB":
            votes = [v[side]["score"] for v in row["reviews"]]
            value = None if None in votes else median(votes)
            check(len(votes) == 3 and value == row["result"][side]["median"], row["id"])
    check(rows["C03"]["gate"] == {"A": "Unknown", "B": "Blocked"}, "held withdrawal")
    check(rows["C03"]["result"]["B"]["median"] == 0, "observed failure")
    paired = [r for r in rows.values() if r["result"]["paired"]]
    weight = sum(r["weight"] for r in paired)
    check((len(paired), weight) == (7, 53), "paired work")
    claims = audit["claims"]
    check([c["name"] for c in claims] == policy["subjects"], "voting rules")
    check(len(claims) == 2 and len(policy["layers"]) == 5, "checklist size")
    sources = detail["evidence"] | audit["extra"]
    check(len(sources) == 100, "source set")
    # Keep R1 evidence classes specific to the observation. No model or proof credit
    # for operational recovery, client compatibility or participant experience.
    for key, row in audit["rows"].items():
        if key != "C04":
            check(all(not set(tags.split()) & {"M", "F", "Q"} for tags in row["tags"].values()), key)
    for side in "AB":
        count = 0
        for claim in claims:
            check(len(claim[side]) == 5 and not claim[side][-1], "no implementation proof")
            for ids in claim[side]:
                for ref in ids:
                    item = sources[ref]
                    check(item["side"] == side and item["build"] == detail["builds"][side], ref)
                    check(set(item["tags"].split()) & {"M", "F", "Q"}, "formal basis")
                count += int(bool(ids))
        check(count == {"A": 0, "B": 5}[side], "formal inventory")
        measurements = detail["measurements"]
        runs = measurements["60"][side]["runs"]
        passing = [b["rate"] for b in measurements["60"][side]["bands"] if b["passAll"]]
        costs = [b["cycles"] / b["n"] for r in runs for b in r["rates"] if b["rate"] == 40]
        actions = sum(side == "A" or a["scope"] == "partial" for a in detail["actions"])
        seats = max(int(n) for n, fixture in measurements.items()
                    if all(b["incorrect"] == b["pending"] == b["refused"] == 0
                           for run in fixture[side]["runs"] for b in run["rates"]))
        grades = {
            "C06": sum(actions >= x for x in (1, 5, 10, 15, 19)),
            "C09": sum(max(passing, default=0) >= x for x in (20, 40, 60, 90, 120)),
            "C10": sum(median(costs) <= x * 1_000_000 for x in (30, 24, 18, 12, 6)),
            "C11": sum(seats >= x for x in (6, 60, 1000, 5000, 10000)),
        }
        for key, grade in grades.items():
            check(grade == rows[key]["result"][side]["median"], key)
        for key in ("summary", "equalWeights"):
            weights = {r["id"]: r["weight"] if key == "summary" else 1 for r in paired}
            total = sum(weights.values())
            points = sum(w * rows[k]["result"][side]["median"] for k, w in weights.items())
            result = overview[key]
            check(result[side] == 20 * points / total and result["winner"] is None, key)
            check(result["weight"] == total and result["paired"] == len(paired), "denominator")
            change = weights["C04"] * (count / 2 - rows["C04"]["result"][side]["median"])
            print(f"{side} {key}   R1 {result[side]:.1f}   Astra sensitivity {20*(points+change)/total:.1f}")
    print("PASS   R1 packet, 12 criteria, 100 evidence references and two voting rules")


if __name__ == "__main__":
    verify(REPORT.read_text(encoding="utf-8"))
