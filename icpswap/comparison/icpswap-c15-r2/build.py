"""Verify the frozen R1 report and the R2 evidence, then check or write info/index.html."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import runpy
from statistics import median

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
APP = ROOT / "rangeswap"
R1 = HERE.parent / "icpswap-c15-r1"
REPORT = ROOT / "info/index.html"
PLAN = "19c8ff0c89c4ff8a3eeb21d45e6356f6eff8c753d91b86a14869ebc46cd21b54"
RESULTS = "47285ff683ab7a0ad9d61f0a3000e18860951006a5f50cfeddcea0cd109f780f"
FOLLOWUP = "730fc1efa9aa9eccf5547e67227c3f67f1dcd7ac8382ec34a43e6925719045bc"
legacy = runpy.run_path(str(R1 / "portable.py"))
check = legacy["check"]


def text(path):
    return path.read_text(encoding="utf-8")


def data(path):
    return json.loads(text(path), object_pairs_hook=legacy["distinct"])


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def once(source, old, new):
    check(source.count(old) == 1, f"Expected a single {old[:60]}")
    return source.replace(old, new)


def records():
    check(digest(HERE / "results.json") == RESULTS, "formal replay digest")
    results = data(HERE / "results.json")
    check(set(results) == set("PVSDHUR"), "proof record inventory")
    initial = data(APP / "evidence/design.json")["models"]["PriceStep"]
    history = data(APP / "services/protocol-claims/evidence.json")
    collector = data(APP / "services/collector15/evidence.json")
    delivery = data(APP / "services/journeys15/model.json")
    vault = data(APP / "evidence/vault.json")
    payout = data(APP / "evidence/arithmetic.json")["payout"]
    for doc in (history, collector, delivery):
        check(doc["implementation"] == "unresolved" and not doc.get("qualified"), "implementation scope")
    counts = dict(H=history["design"], R=history["rotation"], U=collector["model"],
                  S=dict(states=initial["states"], controls=len(initial["controls"]),
                         witnesses=len(initial["witnesses"])),
                  D=dict(states=delivery["distinctStates"], controls=len(delivery["controls"]),
                         witnesses=len(delivery["witnesses"])))
    for key, result in results.items():
        path = APP / result["source"]
        check(path.resolve().is_relative_to(APP) and digest(path) == result["sha256"], key)
        if key in counts:
            check(digest(path.parent / "verification.toml") == result["plan"], f"{key} design plan")
            actual = dict(states=result["states"], controls=len(result["controls"]),
                          witnesses=len(result["witnesses"]))
            check(actual == counts[key] and result["example"] in result["controls"]
                  and result["qualified"] is False and result["implementation"] == "unresolved", key)
        else:
            answers = result["checks"]
            check(answers["base"] == answers["preservation"] == "unsat" and
                  answers["initial"] == result["result"] == "sat" and result["control"] == "preservation", key)
    check(results["P"]["sha256"] == payout["source"] and
          len(results["P"]["checks"]) == payout["obligations"] == 12, "payout")
    check(results["V"]["checks"] == vault["vault"]["checks"] and
          results["V"]["controlSHA256"] == vault["spendReserved"]["sourceSha256"] and
          vault["spendReserved"]["adaHold"] == [0, 985, 984], "vault")
    for mode, change in [("guarded", 0), ("altered", 1)]:
        sample = results["V"]["spend"][mode]
        check(sample == dict(funded=4000, filled=3015, available=0, held=985, remaining=985-change,
                             spent=change, inventoryChange=change), "vault spend control")
    return results


def followup(results):
    folder = HERE / "followup"
    check(digest(folder / "results.json") == FOLLOWUP, "post-review digest")
    post = data(folder / "results.json")
    for path, expected in post["inputs"].items():
        check(digest(folder / path) == expected, path)
    check(post["vault"] == results["V"]["sha256"], "vault source")
    for name, loss in (("guarded", 0), ("altered", 1)):
        case = post[name]
        check(case["boHold"] == [0, 0, 7, 7-loss] and case["inventoryChange"] == loss
              and case["adaHold"] == [0, 985, 985, 985]
              and case["checks"]["guarantee:Frame"] == ("sat" if loss else "unsat"), name)
    keep = post["keep"]
    check(keep["qualified"] is False and keep["implementation"] == "unresolved"
          and len(keep["controls"]) == 4 and len(keep["witnesses"]) == 5, "pool upgrade")
    return post


def fixtures(detail):
    path = APP / "evidence/journeys15/campaign/run-5w_ubhss"
    rows = []
    for case in ("below", "equal", "above"):
        lines = text(path / case / "cli.log").splitlines()
        row, = [json.loads(line.removeprefix("THRESHOLD15 ")) for line in lines if line.startswith("THRESHOLD15 ")]
        check(row["pool"] == detail["images"][1] and row["registry"] == detail["peers"]["registry"]["wasm"],
              "threshold installations")
        rows.append({k: row[k] for k in ("fee", "residual", "available", "reserved", "refund")})
    check([list(row.values()) for row in rows] == [[3, 2, 2, 0, 0], [3, 3, 3, 0, 0], [3, 4, 0, 4, 1]],
          "threshold observations")
    return rows


def assessment(detail):
    plan = data(HERE / "plan.json")
    check(digest(HERE / "plan.json") == PLAN and plan["planSHA256"] == detail["planDigest"], "plan identity")
    scope = data(HERE / "scope.json")
    check(list(scope["rows"]) == [r["id"] for r in detail["rows"]], "row order")
    expected = {"design": (54, [39, 54]), "artifacts": (20, [12, 18]),
                "paired": (22, [17, 19]), "unknown": (4, None)}
    for key, (weight, contributions) in expected.items():
        members = [r for r in detail["rows"] if scope["rows"][r["id"]]["group"] == key]
        check(sum(r["weight"] for r in members) == weight, key)
        check(all((r["median"] is None) == (key == "unknown") for r in members), "unknown rating")
        if contributions:
            check([sum(r["weight"] * r["median"][i] for r in members) / 5 for i in range(2)]
                  == contributions, f"R1 contributions from {key}")
    check(all((r["maskA"], r["maskB"]) == ("11100", "11110")
              for r in detail["rows"][3]["reviews"]), "C04 original votes")
    reviews, missing = [], []
    keys = [row[0] for row in plan["claims"]]
    check(list(scope["claims"]) == keys, "claim order")
    for name in ("Astra", "Fable", "Neon"):
        path = HERE / "assessments" / (name.lower() + ".json")
        if not path.exists():
            missing.append(name)
            continue
        review = data(path)
        check(review["name"] == name and review["plan"] == PLAN and list(review["votes"]) == keys, name)
        for votes in review["votes"].values():
            check(len(votes) == 2 and all(s is None or type(s) is int and s in range(6) for s in votes), name)
        reviews.append(review)
    check(not missing, "R2 requires the three archived reviews")
    disputes = {
        "V": "The original fault spends the same owner’s hold. The claim asks about a different owner.",
        "U": "The original model carries credit through a pool upgrade. It creates the payment hold later. The review question also left the upgraded canister ambiguous.",
    }
    levels = {}
    for key in keys:
        triples = zip(*(r["votes"][key] for r in reviews))
        levels[key] = [None if None in values or (key in disputes and side == 1)
                       else median(values) for side, values in enumerate(triples)]
    results = records()
    refs = {"C04": ["comparison/icpswap-c15-r2/results.json", "rangeswap/ARITHMETIC.md",
                    "rangeswap/services/journeys15/model.json"],
            "C05": ["rangeswap/services/protocol-claims/README.md",
                    "rangeswap/services/collector15/README.md"]}
    check(all((ROOT / path).is_file() for paths in refs.values() for path in paths), "evidence links")
    return dict(plan=plan, planHash=PLAN, scope=scope, reviews=reviews, missing=missing, levels=levels, results=results,
                disputes=disputes, post=followup(results), dust=fixtures(detail), refs=refs,
                audits=[["May 2025 audit", "ICPswap_202505301636.pdf"],
                        ["November 2025 audit", "ICPswap_202511121336.pdf"]])


def render():
    original, overview, detail = legacy["original"]()
    audit = assessment(detail)
    payload = json.dumps(dict(overview=overview, detail=detail, audit=audit),
                         separators=(",", ":"), allow_nan=False)
    payload = payload.replace("<", r"\u003c").replace(">", r"\u003e").replace("&", r"\u0026")
    # Keep the original baseline and measurements reproducible under their own digest.
    section = text(R1 / "section.html")
    section = once(section, "</style>", text(HERE / "assurance.css") + "</style>")
    section = once(section, ' <div id="cmp-scores" class="cmp-panel"></div>', '''
 <div id="cmp-formal" class="cmp-panel"></div>
 <div id="cmp-audit" class="cmp-panel" hidden></div>
 <div id="cmp-scores" class="cmp-panel" hidden></div>''')
    js = once(text(HERE / "renderer.js"), "/*@@ASSURANCE@@*/", text(HERE / "assurance.js"))
    # Reuse the unchanged journey, latency and resource charts from the verified R1 renderer.
    old_js = text(R1 / "renderer.js")
    charts = old_js[old_js.index("function journeys(){"):old_js.index("function gates(){")]
    js = once(js, "/*@@MEASUREMENTS@@*/", charts.rstrip())
    section = once(once(section, "@@JS@@", js), "@@DATA@@", payload)
    begin, end = "<!-- RSX-COMPARE:BEGIN -->", "<!-- RSX-COMPARE:END -->"
    before, _, rest = original.partition(begin)
    _, _, after = rest.partition(end)
    html = before + begin + "\n" + section + end + after
    edits = [
        ("<strong>All 22 user journeys ran locally.</strong> The remaining work includes matching proofs to the current code, testing long-term recovery and obtaining independent review.",
         "<strong>All 22 journeys ran locally.</strong> Z3 proves two mathematical models. TLC checks bounded designs. The exact Wasm still needs a verified link to these results."),
        ('<strong>180</strong><span class="fine">121 pool · 59 registry', '<strong>234</strong><span class="fine">121 pool · 59 registry · 37 fees · 17 index'),
        ('<a class="stat" href="#trace"><span class="slabel"><span data-i="chain"></span>Matched traces</span><strong>7</strong><span class="fine">Build 13 · sampled paths',
         '<a class="stat" href="#cmp-formal"><span class="slabel"><span data-i="chain"></span>Inductive models</span><strong>2</strong><span class="fine">Payout &amp; vault · explore proofs →'),
        ("plus 59 registry cases.", "plus 59 registry, 37 fee receiver and 17 catalog cases."),
        ("Registry V7 passed <b>59</b>.", "Registry V7 passed <b>59</b>, fees V5 passed <b>37</b> and catalog V2 passed <b>17</b>."),
        ("and the suite caught 22 deliberate faults.", "and the suite caught 17 safety faults plus five progress faults."),
        ("Z3 discharged <b>12 payout obligations</b>.", "Z3 passed <b>12 payout checks</b>, including witnesses."),
        ('<div class="assurance" id="layers">', '<p class="fine"><a href="#cmp-formal">Explore seven formal claims and deliberate faults</a> · <a href="#cmp-audit">Inspect the scope of all 12 scores</a></p><div class="assurance" id="layers">'),
        ("['Specification · 22 journeys','SPEC.md']", """['Scoring update · R2','info/RSX-SCORING.md'],['Proof replay guide','comparison/icpswap-c15-r2/README.md'],
 ['Seven design records','comparison/icpswap-c15-r2/results.json'],['Specification · 22 journeys','SPEC.md']"""),
    ]
    for old, new in edits:
        html = once(html, old, new)
    for prohibited in ("@@ASSURANCE@@", "@@MEASUREMENTS@@", "@@DATA@@", "@@JS@@", "/home/devbox/", "/srv/shared/", "/nix/store/"):
        check(prohibited not in html, prohibited)
    return html.encode("utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--write", action="store_true", help="regenerate the local HTML")
    args = parser.parse_args()
    rendered = render()
    if args.write:
        REPORT.write_bytes(rendered)
    check(REPORT.read_bytes() == rendered, "info/index.html differs from reconstruction")
    print("R1 scores, R2 proof records and standalone report verified.", digest(REPORT))
