"""Recheck the public C15 comparison and reconstruct the frozen R1 report in memory.

Run with python3 -IB portable.py. Uses only the standard library and retained
public files. This checks the published accounting, not the underlying local
installations, private submissions, omitted recordings or browser behavior.
"""

import json
import math
import re
from collections import Counter
from hashlib import sha256
from html.parser import HTMLParser
from pathlib import Path
from statistics import mean, median

HERE = Path(__file__).resolve().parent
PLAN = "f4d8ba46fa365a0deacc71f856aa538a21bc7314ab55d2c3a2f94a1a3d3c029d"
BASELINE = "23c30fec614aede6991e1fb672daf9ca83d55acccf04603f3a7165fbe240dad2"
REPORT = "cf8baa81889e660623b1651377f444a0ec940cfc54a0eea71224fce17762c771"
POOLS = ("icpswap", "rangeswap")
ROUTES = ("direct", "wallet")


def check(condition, label):
    if not condition:
        raise ValueError(label)


def distinct(pairs):
    result = dict(pairs)
    check(len(result) == len(pairs), "duplicate JSON key")
    return result


def number(token):
    value = float(token)
    check(math.isfinite(value), "non-finite JSON number")
    return value


def read(name, digest=None):
    data = (HERE / name).read_bytes()
    if digest is not None:
        check(sha256(data).hexdigest() == digest, f"{name} digest mismatch")
    text = data.decode("utf-8")
    if name.endswith((".json", ".jsonl")):
        def parse(line):
            return json.loads(line, object_pairs_hook=distinct, parse_float=number, parse_constant=number)
        return [parse(line) for line in text.splitlines()] if name.endswith(".jsonl") else parse(text)
    return text


def active(metrics, runs):
    check(len(runs) == 12, "expected three pairs for two routes on two pools")
    for route in ROUTES:
        for i, pool in enumerate(POOLS):
            rows = [r for r in runs if (r["pool"], r["route"]) == (pool, route)]
            label = f"{pool} {route}"
            check([r["run"] for r in rows] == ["pair1", "pair2", "pair3"], label + " pairs")
            for r in rows:
                tag = label + " " + r["run"]
                times, quotes = sorted(r["observed"]), sorted(r["quotes"])
                check(r["n"] == len(times) == len(quotes) == 32, tag + " samples")
                check(min(times + quotes) > 0, tag + " timings")
                # Nearest ranks 16 and 31 of 32. The cycle window includes drain.
                cycles = int(r["beforeCycles"]) - int(r["afterCycles"])
                expected = dict(p50=times[15], p95=times[30], quoteP50=quotes[15],
                                cycles=str(cycles), cyclesPerTrade=cycles / 32,
                                cyclesM=cycles / 32e6, memoryMB=int(r["totalMemory"]) / 1e6,
                                **metrics["oracle"][route])
                for key, value in expected.items():
                    check(r[key] == value, f"{tag} {key}")
            for key in ("p50", "p95", "quoteP50", "cyclesM", "memoryMB", "mintM"):
                samples = [r[key] for r in rows]
                check(metrics[route][i][key] == dict(runs=samples, value=median(samples)),
                      f"{label} {key} summary")
    check(len(metrics["idle"]) == 2, "idle pools")
    for row in metrics["idle"]:
        check(len(row["daily"]) == 4 and sum(row["daily"]) == row["total"], "idle total")


def outcomes(metrics, public, images):
    def recipient_balance(state, asset):
        return int(state["sub1"] if asset == 1 else state["values"][0])

    check([public["original"], public["rewrite"]] == images, "outcome images")
    checkpoints = metrics["outcomes"]["checkpoints"]
    check(metrics["outcomes"] == dict(public, checkpoints=checkpoints), "outcome summary")
    states = checkpoints["A"]
    check(states == checkpoints["B"], "outcome checkpoints differ")
    check(set(states) == {"initial", *public["cases"]} and public["matched"] == len(states) - 1 == 7,
          "outcome cases")
    for case in public["unchanged"]:
        check(states[case] == states["initial"], case + " changed state")
    oracle = public["oracle"]
    check(public["inputOffer"] - oracle["used"] == public["remainder"], "partial fill")
    before = states["partial"]
    for payout in public["payouts"]:
        case, asset = payout["case"], payout["asset"]
        after = states[case]
        vault = 3 * asset + 1
        check(int(before["values"][vault]) - int(after["values"][vault]) == payout["gross"],
              case + " vault debit")
        received = recipient_balance(after, asset) - recipient_balance(before, asset)
        check(received == payout["net"] == payout["gross"] - payout["chargedFee"], case + " payment")
        before = after


def instructions(metrics, profile, images, runtime):
    check([profile["sha256"][k] for k in (*POOLS, "server")] == images + [runtime], "profile images")
    check(profile["completeInstructionCounters"] and profile["identicalBreakdownsAndGross"]
          and not profile["droppedExecutions"] and not profile["truncatedWindows"], "profile completeness")
    repeats = len(profile["runs"])
    check(repeats == metrics["profileRuns"] == 3, "profile runs")
    check(metrics["windows"] == profile["windows"] == repeats * 2 * len(profile["casesPerRun"]) == 24,
          "profile windows")
    check(metrics["instructions"] == profile["means"], "profile summary")
    executions = 0
    for route in ROUTES:
        cases = [r for r in profile["casesPerRun"] if r["route"] == route]
        check({r["direction"] for r in cases} == {"0to1", "1to0"}, route + " directions")
        for pool in POOLS:
            totals = profile["means"][route][pool]
            for key in ("count", "instructions"):
                for group, values in totals.items():
                    check(values[key] == mean(r[pool][group][key] for r in cases),
                          f"{route} {pool} {group} {key}")
                check(sum(totals[k][key] for k in ("submit", "helpers", "callbacks", "timers"))
                      == totals["replicated"][key], "replicated " + key)
                check(totals["quote"][key] + totals["polls"][key] == totals["query"][key], "query " + key)
            count = sum(totals[k]["count"] for k in ("replicated", "query", "inspect"))
            executions += repeats * len(cases) * count
    check(executions == profile["executions"], "profile execution count")


def measurements(detail, evidence):
    metrics = evidence("metrics.json")
    active(metrics, evidence("runs.jsonl"))
    outcomes(metrics, evidence("outcomes/evidence.json"), detail["images"])
    instructions(metrics, evidence("profiles/results.json"), detail["images"], detail["runtime"])
    scale, growth = evidence("scale/summary.json"), evidence("scale/growth.json")
    check([scale["A"], scale["B"]] == detail["images"], "scale images")
    check(scale["rows"] == metrics["scale"] and scale["backlogPerSide"] == 0, "scale summary")
    check(sum(r["nPerSide"] for r in scale["rows"]) == scale["completionsPerSide"] == 384,
          "scale completions")
    check(growth["summarySha256"] == detail["evidence"]["scale/summary.json"], "growth source")
    for row in growth["rows"]:
        for field in ("cyclesPer", "rate", "p50", "p95"):
            check(median(row[field]["allPct"]) == row[field]["pct"], "growth " + field)
    changes = [[r["width"], r["side"], r["cyclesPer"]["pct"]] for r in growth["rows"]]
    check(detail["metrics"] == dict(metrics, growth=changes), "detail metrics")


def review(row, plan, wallet):
    cid = row["id"]
    thresholds = plan["thresholds"].get(cid)
    check(row["thresholds"] == thresholds, cid + " thresholds")
    check([v["reviewer"] for v in row["reviews"]] == plan["reviewers"], cid + " reviewers")
    votes = []
    for vote in row["reviews"]:
        check(vote["id"] == cid, cid + " review ID")
        for i, side in enumerate("AB"):
            mask, score = vote["mask" + side], vote[side.lower()]
            if thresholds or cid == "C11":
                check(mask == "-", cid + " numeric or unknown mask")
                key = "p95" if cid == "C09" else "cyclesM"
                expected = sum(wallet[i][key]["value"] <= n for n in thresholds) if thresholds else None
            else:
                check(re.fullmatch("[01?]{5}", mask), cid + " checklist")
                expected = None if "?" in mask else mask.count("1")
            check(type(score) is type(expected) and score == expected, f"{cid} {vote['reviewer']} {side}")
        votes.append((vote["a"], vote["b"]))
    check(row["flag"] is (len(set(votes)) > 1), cid + " dissent")
    scores = spread = delta = None
    outcome = "unknown"
    if all(None not in pair for pair in votes):
        scores = [median(v) for v in zip(*votes)]
        spread = [max(v) - min(v) for v in zip(*votes)]
        delta = scores[1] - scores[0]
        outcome = "improved" if delta > 0 else "regressed" if delta < 0 else "unchanged"
    check([row[k] for k in ("median", "spread", "delta", "outcome")] == [scores, spread, delta, outcome],
          cid + " decision")


def summary(plan, detail, overview):
    rows, gates, journeys = detail["rows"], detail["gates"], detail["inventory"]
    ids = [r["id"] for r in plan["criteria"]]
    check([r["id"] for r in rows] == ids, "criteria order")
    check(sum(r["weight"] for r in rows) == 100, "total weight")
    check([g["name"] for g in gates] == plan["gates"], "gate names")
    for i, gate in enumerate(gates, 1):
        check(gate["id"] == f"G{i}" and gate["criterion"] in ids, f"G{i} criterion")
    for row, spec in zip(rows, plan["criteria"]):
        cid = row["id"]
        check(all(row[k] == v for k, v in spec.items()), cid + " frozen criterion")
        check(row["gates"] == [g["id"] for g in gates if g["criterion"] == cid], cid + " gates")
        check(row["evidence"] and set(row["evidence"]) <= detail["evidence"].keys(), cid + " evidence")
        review(row, plan, detail["metrics"]["wallet"])
    paired = [r for r in rows if r["median"] is not None]
    weight = sum(r["weight"] for r in paired)
    check(weight > 0, "no paired criteria")
    remaining = [g["id"] for g in gates if g["state"] != "pass"]
    expected = dict(
        comparison=plan["comparison"], planDigest=PLAN, title="ICPSwap vs RangeSwap",
        rowIds=ids, paired=[r["id"] for r in paired], missing=[r["id"] for r in rows if r["median"] is None],
        coverage=100 * weight / sum(r["weight"] for r in rows), weight=weight,
        index=[20 * sum(r["weight"] * r["median"][i] for r in paired) / weight for i in range(2)],
        equalWeight=[20 * mean(r["median"][i] for r in paired) for i in range(2)],
        release="blocked" if remaining else "review required", open=remaining,
        dissent=[r["id"] for r in rows if r["flag"]],
        slices=[j["id"] for j in journeys if j["scope"] == "slice"],
        setup=[j["id"] for j in journeys if j["scope"] == "setup"])
    for key, value in expected.items():
        check(overview[key] == value, "overview " + key)
    check(overview.keys() == expected.keys(), "unexpected overview field")


class Anchors(HTMLParser):
    def __init__(self):
        super().__init__()
        self.ids = set()
        self.targets = set()

    def handle_starttag(self, tag, attrs):
        for key, value in attrs:
            if key == "id":
                check(value and value not in self.ids, f"invalid or duplicate ID {value!r}")
                self.ids.add(value)
            if key == "href" and value and value.startswith("#"):
                self.targets.add(value[1:])


def report(overview, detail):
    previous = read("backup/index.html", BASELINE)
    part = read("section.html")
    renderer = read("renderer.js")
    check(part.count("@@JS@@") == part.count("@@DATA@@") == 1, "section placeholders")
    payload = json.dumps(dict(overview=overview, detail=detail), separators=(",", ":"), allow_nan=False)
    payload = payload.replace("<", r"\u003c").replace(">", r"\u003e").replace("&", r"\u0026")
    part = part.replace("@@JS@@", renderer).replace("@@DATA@@", payload)
    begin, end = "<!-- RSX-COMPARE:BEGIN -->", "<!-- RSX-COMPARE:END -->"
    nav, marker = '<a href="#comparison">Compare</a>', '<section id="roadmap">'
    old_link = '<a href="#roadmap">'
    check(previous.count(old_link) == previous.count(marker) == 1, "baseline navigation")
    html = previous.replace(old_link, nav + old_link).replace(marker, begin + "\n" + part + end + "\n" + marker)
    check(html.count(nav) == html.count(begin) == html.count(end) == 1, "comparison markers")
    anchors = Anchors()
    anchors.feed(html)
    anchors.close()
    anchors.targets.update(re.findall(r'href="#([^"]+)"', renderer))
    check(anchors.targets <= anchors.ids, f"missing anchors {anchors.targets - anchors.ids}")
    rendered = html.encode("utf-8")
    check(sha256(rendered).hexdigest() == REPORT, "historical report digest mismatch")
    return html


def original():
    plan = read("plan.json", PLAN)
    detail, overview = read("detail.json"), read("overview.json")
    check(detail["planDigest"] == detail["evidence"]["plan.json"] == PLAN, "plan identity")
    check(detail["comparison"] == plan["comparison"] and detail["original"] == plan["original"],
          "comparison identity")
    check(detail["images"] == [plan["A"], plan["B"]["pool"]["wasm"]] and detail["peers"] == plan["B"],
          "build identity")
    check([r["reviewer"] for r in detail["reviews"]] == plan["reviewers"], "reviewer order")

    # Only open named public files. Other provenance paths are historical labels.
    def evidence(name):
        return read(name, detail["evidence"][name])

    measurements(detail, evidence)
    journeys, methods = evidence("inventory.jsonl"), evidence("methods.jsonl")
    check(journeys == detail["inventory"] and [j["id"] for j in journeys] == [f"J{i}" for i in range(1, 23)],
          "journey inventory")
    check(Counter(m["build13"] for m in methods) == dict(Local=112, Partial=128, Changed=19, Open=4),
          "historical method totals")
    for journey in journeys:
        original = [m["method"] for m in methods if m["journey"] == journey["id"]]
        check(journey["methods"] == len(original) and journey["original"] == original, journey["id"] + " methods")
    summary(plan, detail, overview)
    return report(overview, detail), overview, detail


def main():
    _, overview, _ = original()
    plan = read("plan.json", PLAN)
    a, b = overview["index"]
    print(f"PASS {plan['comparison']} · {a:.1f} / {b:.1f} · {overview['coverage']:g}% weight"
          f" · release {overview['release']}")
    print(f"PASS frozen R1 report · SHA-256 {REPORT}")
    print("Check the current info/index.html with comparison/icpswap-c15-r2/build.py")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, TypeError, IndexError, ArithmeticError) as error:
        raise SystemExit(f"Comparison check failed: {error}") from None
