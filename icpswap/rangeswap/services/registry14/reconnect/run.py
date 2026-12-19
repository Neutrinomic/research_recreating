"""Replay or check the local registry reconnection rehearsal."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import re
import subprocess

HERE = Path(__file__).resolve().parent
APP = HERE.parents[2]
OUT = APP / "target"
SCRIPT = HERE / "scenario.mjs"
HOST = Path("/home/devbox/.local/bin/pocket-ic")
CLI = HOST.with_name("cdk-rsx")
NODE = Path("/run/current-system/sw/bin/node")
PINS = {
    HOST: "9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4",
    CLI: "aa17958b6a4cd709d574991ebc657fb3887a9439c7ed10293d90913a358be727",
    NODE: "8fbe20c42631c5b0ede5b0ac540101da38751e60e5dbe35b975e69c17ed1fd7c",
    SCRIPT: "e9dd66c1536873ded6e787fdf72aaff8f5874717c665445a42d2c794b6f7296f",
}
REGISTRY = {
    "reg13-strict/final/build": "3bdeadc650cc946ce6d86cad596cff18c1eef99aedfa316deb20df5bf9ff1915",
    "reg14-strict/final/build": "4ee6ae6f3489ed7d532a1c770793e7f019ad2774dfc541b6c992f72a0f6e3df1",
}
POOL = {
    "candidate9": "7ba3462efbcc6736a67d466938c75e592017e71d5a57757a5487ebe35d7255db",
    "upgrade910": "f7eca4c5348897efb1b2f2127c9f9d8726300df65bcedb54c1a8aceae146c524",
    "upgrade911": "c9ee2c836275b6f95aed9ce965a04e23f1d11f2fb978e862b7a2c496e1278fb3",
    "upgrade91112": "396059d8f8c0df3e2baf777174a4ee908f8e6282e5f094df6a5900c64865ed28",
    "upgrade9111213": "644bd983e89e59f48ff38624527fca4527478d2d4884ec7db235a5b3c41e45f0",
    "upgrade911121314": "912503f8a8f5fb741acee8f715f5ee3b7016093b1f5071bd114cb1fe29e63d32",
}
MODULES = "8a01d84fe2cf6e7d6c6fbd40cc4eed9fd2e17eeae30dc0b6ce17649751b0d512"
CHECK = "Recovered the fifth registration without its reply. Both clients confirmed one revision and one paid exit."


def require(ok, label):
    if not ok:
        raise ValueError(f"Unexpected {label}")


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def identity(path):
    return dict(path=str(path), sha256=digest(path), bytes=path.stat().st_size)


def chain(stem, pins):
    results = []
    for folder,pin in pins.items():
        path = OUT / folder / (stem + ".manifest.json")
        require(path.resolve() == path and digest(path) == pin, path)
        m = json.loads(path.read_bytes())
        if results:
            require(m["canonicalBuild"]["compatibility"]["upgrade_from"] == results[-1][0], path)
        for suffix in ["wasm","wire.json","wire.runtime.mjs","wire.codec.mjs","wire.ts"]:
            file = path.parent / (stem + "." + suffix)
            require(file.resolve() == file and identity(file) in m["outputs"], file)
        require(digest(path.parent / (stem + ".wasm")) == m["wasmSha256"], path)
        results.append((identity(path),m["wasmSha256"]))
    return results


def inputs():
    for path,pin in PINS.items():
        require(digest(path) == pin, path)
    modules = APP / "services/registry/test/node_modules"
    tree = {str(f.relative_to(modules)):digest(f) for f in modules.rglob("*") if f.is_file()}
    require(sha256(json.dumps(tree,sort_keys=True).encode()).hexdigest() == MODULES, modules)
    for link in [HERE / "node_modules", HERE.parent / "test/node_modules"]:
        require(link.resolve() == modules, link)
    old,new = chain("registry",REGISTRY)
    pools = chain("rangeswap",POOL)
    sources = json.loads(Path(new[0]["path"]).read_bytes())["sources"]
    for path in [
        "services/registry14/test/rotation14.mjs", "services/registry14/test/continuity14.mjs",
        "services/registry/test/rotation11.mjs", "services/registry/test/rotation12.mjs",
        "services/registry/test/rotation13.mjs", "services/registry/test/rehearse.mjs",
        "services/registry/test/wallet.mjs", "test/chunked.mjs", "peers/ledger/idl.mjs",
        "target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm",
    ]:
        require(identity(APP / path) in sources, path)
    return old,new,pools


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("label", nargs="?", default="current")
    parser.add_argument("--run", action="store_true", help="run in a new directory before checking")
    opt = parser.parse_args()
    require(re.fullmatch(r"[a-z0-9][a-z0-9-]{0,40}", opt.label), "run label")
    out = HERE / "target" / opt.label
    require(out.resolve() == out, out)
    log,report = out / "run.log", out / "report.json"
    if opt.run and not (HERE / "node_modules").exists():
        (HERE / "node_modules").symlink_to("../../registry/test/node_modules",target_is_directory=True)
    old,new,pools = inputs()
    if opt.run:
        out.mkdir(parents=True, exist_ok=False)
        work = out / "tmp"
        work.mkdir()
        env = dict(PATH=f"{NODE.parent}:{CLI.parent}", POCKET_IC_BIN=str(HOST),
                   POCKET_IC_LIBRARY_PATH="/run/current-system/sw/lib", TMPDIR=str(work),
                   HOME=str(work), LANG="C.UTF-8")
        names = ["POOL_DIR","POOL_SUCCESSOR_DIR","U911","U91112","U9111213","U911121314"]
        env.update({"RANGESWAP_"+k:str(OUT / v) for k,v in zip(names,POOL,strict=True)})
        cmd = [str(CLI),"upgrade","rehearse","--baseline",old[0]["path"],"--candidate",new[0]["path"],
               "--pocket-ic",str(HOST),"--scenario",str(SCRIPT),"--output",str(report)]
        with log.open("xb") as stream:
            subprocess.run(cmd,env=env,cwd=work,stdout=stream,stderr=subprocess.STDOUT,check=True)
        require(inputs() == (old,new,pools), "inputs after run")
    raw = json.loads(report.read_bytes())
    require(raw["status"] == "PASS" and raw["baseline"] == old[0] and raw["scenario"] == identity(SCRIPT)
            and raw["pocketIc"] == identity(HOST) and raw["ticks"]["submitted"] >= 500,report)
    stage, = raw["stages"]
    require(stage["step"] == 1 and stage["candidate"] == new[0] and stage["verified"] is True
            and "rejection" not in stage and stage["check"] == CHECK, "KEEP assertions")
    pre = stage["preflight"]
    require(pre["status"] == "compiler-policy-match", "registry compiler")
    for role, (manifest,wasm) in [("baseline",old),("candidate",new)]:
        require(pre[role]["manifest"] == manifest["path"] and pre[role]["wasm_sha256"] == wasm, role)
    lines = log.read_text().splitlines()
    prefix = "REGISTRY14_RECONNECT "
    event, = [json.loads(s[len(prefix):]) for s in lines if s.startswith(prefix)]
    require(lines[-1] == f"Local KEEP rehearsal passed. Report: {report}", log)
    require([event[k] for k in ("registry","from","to")] == [new[1],pools[-2][1],pools[-1][1]], "images")
    a,b,c = map(int,event["versions"])
    require((b-a,c-b) == (2,1) and event["replies"] == [2,2] and event["changes"] == [21,22], "recovery")
    for i,net in enumerate(["2996","2997"]):
        x,y = event["balances"][i],event["settled"][i]
        require(x["pool"] == "195000" and x["lp"] == "0" and
                y == dict(x,pool="192001",lp=net,blocks=str(int(x["blocks"])+1)), "paid exit")
    result = dict(status="PASS", runner=digest(Path(__file__)), inputs={p.name:v for p,v in PINS.items()},
                  modules=MODULES, manifests=REGISTRY | POOL, report=digest(report), log=digest(log),
                  observed=event)
    if opt.label == "current" and not opt.run:
        require(json.loads((HERE / "evidence.json").read_bytes()) == result, "retained evidence")
    print(json.dumps(result,indent=2))


if __name__ == "__main__":
    main()
