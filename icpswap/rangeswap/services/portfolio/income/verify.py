"""Verify the J10 and J12 local proof receipts. No network, child process or IC calls."""
from copy import deepcopy
from hashlib import sha256
import json
from pathlib import Path
import re
import sys
import tomllib

ROOT = Path(__file__).resolve().parent
SAVED = ROOT / "target/audit-0XJ2zdcb"
REGISTRY = (ROOT / "../../../target/reg14-strict/final/build/registry.manifest.json").resolve()
STATES = {"Claims": 444, "Pages": 132}
TESTS = {"unit": 43, "regression": 39}


def require(ok, label):
    if not ok:
        raise ValueError(label)


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def read(path):
    return json.loads(path.read_bytes())


def pin(path):
    return dict(path=str(path), sha256=digest(path), bytes=path.stat().st_size)


def report(folder, plan, inputs, pins, design):
    path = folder / "report.json"
    r = read(path)
    require(r["inputs"] == inputs and r["cliSha256"] == pins["cdk-rsx"], "proof inputs")
    require(r["status"] == ("design-checked" if design else "checks-passed")
            and r["designOnly"] is design and r["implementation"] == "unresolved", path)
    checks = plan["check"]
    require(len(checks) == 21 and r["skipped"] == (
        ["pins", "unit", "regression", "income", "handoff"] if design else []), "omitted checks")
    cmd = r["checks"][0]["command"]
    tlc = cmd[cmd.index("--tlc-jar")+1]
    require(digest(Path(cmd[0])) == pins["cdk-rsx"] and
            digest(Path(tlc)) == pins["tla2tools-1.7.4.jar"], "model tools")
    for step, event in zip(checks[:16] if design else checks, r["checks"], strict=True):
        name = step["name"]
        require(all(step[key] == event[key] for key in ("name", "kind", "claims")), name)
        subs = {"{cli}": cmd[0], "{tlc}": tlc, "{pocketic}": "/home/devbox/.local/bin/pocket-ic",
                "{out}": str(folder/name), "{out}.json": str(folder/(name+".json"))}
        args = step["command"]
        require(event["command"] == [subs.get(x,x) for x in args], name+" command")
        if step["kind"] == "custom":
            require(event["status"] == "app-command-passed" and event["exitCode"] == 0, name)
            continue
        model = Path(args[args.index("--model")+1])
        cfg = args[args.index("--config")+1] if "--config" in args else str(model.with_suffix(".cfg"))
        module = model.stem
        summary = folder/name/"summary.json"
        s = read(summary)
        require(s["target"] == "ic" and s["module"] == module and
                s["jarSha256"] == pins["tla2tools-1.7.4.jar"] and
                s["sourceSha256"][model.name] == inputs[str(model)] and
                s["configSha256"] == inputs[cfg] and digest(summary) == event["sha256"]
                and event["report"] == str(summary) and event["operator"] == step["claims"][0], name)
        if module == "Claims":
            require({"ICRules", "ICRCLedger"} <= set(s["loadedModules"]), name+" imports")
        if step["kind"] == "model":
            safety, *witnesses = s["results"]
            cases = [args[i+1] for i,x in enumerate(args) if x == "--witness"]
            require(s["status"] == event["status"] == safety["outcome"] == "bounded" and
                    event["exitCode"] == 0 and safety["queuedAtExit"] == 0 and
                    event["distinctStates"] == safety["distinctStates"] == STATES[module] and
                    len(cases) == (4 if module == "Claims" else 6) and
                    cases == event["witnesses"] == [w["case"] for w in witnesses] and
                    all(w["outcome"] == "witness" and w["case"] == w["expectedViolation"]
                        for w in witnesses), name)
        else:
            require(event["status"] == "fault-detected" and event["exitCode"] == 1 and
                    s["status"] == "refuted" and s["counterexample"] == event["counterexample"] and
                    s["counterexample"]["invariant"] == step["violation"] and
                    s["counterexample"]["actions"] and not s["counterexample"]["initial"], name)
    return digest(path)


def observation(data, pins):
    require([data[k+"Hash"] for k in ("pool","registry","ledger")] ==
            [pins[name+".wasm"] for name in ("rangeswap","registry","rangeswap_ledger")], "images")
    require(data["creation"] == "10" and data["positions"] == 33 and
            data["principal"] == ["126125","29243"] and data["afterTransfer"] == [32,1],
            "ownership and full reduction")
    require(data["rejected"] == ["wrong-signer","cancelled","lost-page","transfer"] and
            data["retired"] == "retired" and data["replay"] is True and data["secondClaim"] is True,
            "interruptions and replay")
    calls = {
        "direct": dict(pool_by_creation=10, metadata=10, pool_terms=5, positions=5, position=33),
        "overview": dict(growth_capacity=2, pool_by_creation=2, metadata=2, pool_terms=1,
                         position_page=2, positions=2, batch_income=2, owner_activity=1),
    }
    sizes = dict(direct=dict(sent=266, received=4049), overview=dict(sent=127, received=1533))
    require(data["requests"] == dict(byMethod=calls, payloadBytes=sizes, **{
        k:sum(v.values()) for k,v in calls.items()}), "generated Wire requests")
    # Recompute the earned amounts with independent fixed tick vectors.
    # Only IDs 1 and 33 were active in [-60, 60) during both trades.
    q, h = 1 << 96, 1 << 128
    lower = 78_990_846_045_029_531_151_608_375_686
    upper = 79_466_191_966_197_645_195_421_774_833
    def liquidity(n):
        return min(n*upper//(upper-q), n*q//(q-lower))
    total = liquidity(30000) + liquidity(1200)
    def earned(n):
        growth = [((atoms*3000 + 999999)//1000000)*h//total for atoms in (20000,18000)]
        gross = [delta*liquidity(n)//h for delta in growth]
        return [v - (2*v)//10 for v in gross]
    large, small = earned(30000), earned(1200)
    fees = [3,2]
    net = [n-f for n,f in zip(large,fees)]
    income = [a+b for a,b in zip(large,small)]
    strings = lambda xs: list(map(str,xs))
    require(data["fees"] == strings(fees) and data["income"] == strings(income), "pool income")
    expected = [dict(gross=str(g), fee=str(f), wallet=str(w), available=str(d))
                for g,f,w,d in zip(income,fees,net,small)]
    require(data["estimate"] == expected, "claim estimates")
    require(data["paid"] == dict(position="1", reserved=str(large[1]), blocks=["2","9"],
                                  wallet=strings(net), available=["0","0"]), "ledger payouts")
    require(data["dust"] == dict(position="33", reserved="0", blocks=[None,None],
                                  wallet=["0","0"], available=strings(small)), "spendable credit")


def verify(folder):
    pins = {}
    manifest = ROOT/"inputs.sha256"
    require(digest(manifest) == "f03dc77297607d109c41c51b786cc215bef3faa48b09d9627700ebd09513ea36",
            "dependency list")
    files = []
    for line in manifest.read_text().splitlines():
        h,key = line.split("  ")
        p = ROOT/key
        require(digest(p) == h,key)
        pins[p.name] = h
        files.append(key+": OK")
    checked = folder/"checked"
    require((checked/"pins.log").read_text().splitlines() == files,"checked paths")
    config = ROOT/"proof/verification.toml"
    require(digest(config) == "746b1dbde41467fb6b22794278ecc1317574ffd4a47fd07c2a5e2049fdf04327",
            "plan")
    plan = tomllib.loads(config.read_text())
    inputs = {}
    for key in plan["inputs"]:
        path = ROOT/key
        for p in path.rglob("*") if path.is_dir() else [path]:
            if p.is_file():
                inputs[str(p.relative_to(ROOT))] = digest(p)
    reports = {kind:report(folder/kind, plan, inputs, pins, kind=="design")
               for kind in ("design","checked")}
    for name,count in TESTS.items():
        log = (checked/(name+".log")).read_text()
        for label,n in dict(pass_count=count,tests=count,fail=0,skipped=0,cancelled=0,todo=0).items():
            require(re.findall("^ℹ "+label.removesuffix("_count")+r" (\d+)$",log,re.M) == [str(n)],
                    name+" "+label)
    def fresh(name, script, prefix):
        installed = read(checked/(name+".json"))
        ticks = installed["ticks"]
        require(installed["status"] == "PASS" and installed["assertionsPassed"] is True and
                installed["installedWasmSha256"] == pins["registry.wasm"] and
                installed["artifact"] == pin(REGISTRY) and installed["scenario"] == pin(ROOT/script)
                and installed["pocketIc"] == pin(Path("/home/devbox/.local/bin/pocket-ic"))
                and ticks["submitted"] > 0 and ticks["asynchronous"] == ticks["completed"], name)
        data, = [json.loads(line[len(prefix):]) for line in (checked/(name+".log")).read_text().splitlines()
                 if line.startswith(prefix)]
        return data

    data = fresh("income", "scenario.mjs", "INCOME_EVIDENCE ")
    observation(data,pins)
    handoff = fresh("handoff", "handoff.mjs", "INCOME_HANDOFF ")
    def action(v):
        require(v == dict(creation="10", stale="stale", request="38", position="1",
                          moved=["46","41"], released=["46","0"], reserved=["0","0"],
                          toSubaccount="39", retired="retired", dust=["2","2"],
                          writes=["liquidity_detailed","liquidity_detailed","return_refused",
                                  "liquidity_detailed"]), "wallet actions")
    action(handoff)
    # Force single-field disagreements, including an apparently paid dust leg.
    reject = 0
    for keys in ("poolHash", "registryHash", "ledgerHash", "creation", "positions", "principal.0",
                 "income.1", "fees.0", "afterTransfer.1", "requests.overview", "requests.direct",
                 "requests.payloadBytes.direct.received", "requests.byMethod.overview.positions",
                 "replay", "secondClaim", "retired", "rejected.2", "estimate.0.fee",
                 "estimate.1.wallet", "estimate.0.available", "paid.wallet.1", "paid.blocks.0",
                 "paid.reserved", "dust.available.0", "dust.blocks.1", "dust.wallet.0"):
        bad = deepcopy(data)
        cursor = bad
        *parents,key = [int(x) if x.isnumeric() else x for x in keys.split(".")]
        for k in parents:
            cursor = cursor[k]
        cursor[key] = "7"
        try:
            observation(bad,pins)
        except ValueError:
            reject += 1
        else:
            raise ValueError("altered observation accepted "+keys)
    for key in handoff:
        try:
            action({**handoff, key: None})
        except ValueError:
            reject += 1
        else:
            raise ValueError("altered wallet accepted "+key)
    return dict(inputs=inputs, reports=reports, tests=TESTS, observations=data, handoff=handoff,
                rejectedEdits=reject, installed={name:digest(checked/name)
                for name in ("income.log","income.json","handoff.log","handoff.json")})


if __name__ == "__main__":
    if len(sys.argv) == 2:
        print(json.dumps(verify(Path(sys.argv[1]).resolve()),indent=2,sort_keys=True))
    else:
        require(verify(SAVED) == read(ROOT/"evidence.json"),"saved evidence")
        print("Checked 21 RSX tasks, 82 client tests and two installed LP scenarios. Rejected 37 edits.")
