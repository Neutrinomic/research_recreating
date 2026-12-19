"""Validate a completed local RSX design-only run and print a portable summary."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import tomllib

ROOT = Path(__file__).resolve().parents[1]
JAR = "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88"


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def require(condition, context):
    if not condition:
        raise SystemExit(f"Inconsistent or incomplete proof report for {context}")


def summarize(run):
    report = json.loads((run / "report.json").read_bytes())
    require(report["status"] == "design-checked" and report["designOnly"]
            and not report["skipped"] and report["implementation"] == "unresolved", run)
    inputs = {str(p.relative_to(ROOT)): digest(p) for p in (ROOT / "proof").rglob("*") if p.is_file()}
    require(inputs == report["inputs"], "current proof inputs")
    plan = tomllib.loads((ROOT / "proof/verification.toml").read_text())
    require([c["name"] for c in plan["check"]] == [c["name"] for c in report["checks"]], "plan")
    result = dict(sdk="0.1.5", scope="Finite IC application design. Independent searches, no implementation verification.",
                  status=report["status"], implementation=report["implementation"],
                  planSha256=inputs["proof/verification.toml"], cliSha256=report["cliSha256"],
                  tlcSha256=JAR, models={}, temporal={})
    claims = {}
    for spec, row in zip(plan["check"], report["checks"], strict=True):
        name = spec["name"]
        require(row["claims"] == spec["claims"] == [row["operator"]], name)
        data = run / name / "summary.json"
        require(digest(data) == row["sha256"], name)
        check = json.loads(data.read_bytes())
        cmd = spec["command"]
        src = Path(cmd[cmd.index("--model") + 1])
        cfg = Path(cmd[cmd.index("--config") + 1]) if "--config" in cmd else src.with_suffix(".cfg")
        require(check["sourceSha256"][src.name] == inputs[str(src)]
                and check["configSha256"] == inputs[str(cfg)] and check["jarSha256"] == JAR
                and check["target"] == "ic" and check["standards"] == ["icrc"]
                and src.stem == check["module"] and src.stem in check["loadedModules"], name)
        claim = row["operator"]
        if spec["kind"] == "model":
            safety, *paths = check["results"]
            require(row["status"] == check["status"] == safety["outcome"] == "bounded"
                    and safety["queuedAtExit"] == 0 and paths and claim not in claims, name)
            require(row["witnesses"] == [p["case"] for p in paths]
                    and all(p["outcome"] == "witness" and p["actions"] for p in paths), name)
            is_time = row["propertyKind"] == "temporal"
            require(claim in check["properties" if is_time else "invariants"], name)
            group, key = ("temporal", claim) if is_time else ("models", src.stem)
            item = {k: check[k] for k in ("module", "target", "standards", "loadedModules",
                                          "invariants", "properties", "configSha256")}
            item.update(sourceSha256=inputs[str(src)], states=safety["distinctStates"],
                        witnesses={p["case"]: p["actions"] for p in paths}, controls={})
            claims[claim] = result[group][key] = item
        else:
            item = claims[claim]
            counter = check["counterexample"]
            require(spec["kind"] == "control" and row["status"] == "fault-detected"
                    and check["status"] == "refuted" and counter == row["counterexample"]
                    and item["module"] == src.stem and spec["violation"] == claim, name)
            if item["properties"]:
                require(counter["properties"] == [claim]
                        and 1 <= counter["cycleStart"] <= len(counter["actions"]) + 1, name)
            else:
                require(counter["invariant"] == claim and not counter["initial"] and counter["actions"], name)
            item["controls"][name] = dict(configSha256=inputs[str(cfg)],
                                          **{k: v for k, v in counter.items() if k != "log"})
    require(set(claims) == {c["id"] for c in plan["claim"]}
            and all(item["controls"] for item in claims.values()), "claim coverage")
    result["counts"] = dict(safetyModels=len(result["models"]),
                            summedSafetyStates=sum(m["states"] for m in result["models"].values()),
                            safetyWitnesses=sum(len(m["witnesses"]) for m in result["models"].values()),
                            temporalClaims=len(result["temporal"]),
                            controls=sum(len(m["controls"]) for m in claims.values()))
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("run", type=Path, help="directory containing report.json and per-check results")
    print(json.dumps(summarize(parser.parse_args().run), indent=2))
