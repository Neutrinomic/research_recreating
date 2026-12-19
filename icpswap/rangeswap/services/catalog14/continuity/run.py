"""Rehearse or verify a local KEEP from the original growth catalog to V2."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import re
import subprocess

HERE = Path(__file__).resolve().parent
APP = HERE.parents[2]
OUT = APP / "target"
HOST = Path("/home/devbox/.local/bin/pocket-ic")
CLI = HOST.with_name("cdk-rsx")
NODE = Path("/run/current-system/sw/bin/node")
SCENARIO = HERE / "scenario.mjs"
PINS = {
    HOST: "9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4",
    CLI: "aa17958b6a4cd709d574991ebc657fb3887a9439c7ed10293d90913a358be727",
    NODE: "8fbe20c42631c5b0ede5b0ac540101da38751e60e5dbe35b975e69c17ed1fd7c",
    SCENARIO: "7ffb7bb33e77e50728e1c1a07e8d37db75e9167e7507a26e9897756941eea8d0",
}
MODULES = {
    "services/index/test": "b47a7843d7f4df87a35632a60c278fbc11327a38eac26204610e4e871e5a5439",
    "services/registry/test": "8a01d84fe2cf6e7d6c6fbd40cc4eed9fd2e17eeae30dc0b6ce17649751b0d512",
    "test": "6df784ec4bcf5d8de588beda5e7c08704915f1d8d3fb234a336abddce8efc460",
}
V1 = OUT / "index/catalog-growth-v1/build/catalog.manifest.json"
V2 = OUT / "index/catalog-growth-v2/build/catalog.manifest.json"
POOL = OUT / "candidate14/rangeswap.manifest.json"
REGISTRY = OUT / "reg14-strict/final/build/registry.manifest.json"
MANIFESTS = {
    V1: "841df0c89a2ebd07b935490b6404dd526c264f68f57ac47d98d39ac44397ea62",
    V2: "86a3a5f4b16750d444f487b5a2d6487b511a6d6d9348423a82bf0d6b478d535a",
    POOL: "98658e48c42eea56ec5c16d0f29e88320a20ec5e4d7cca8b115f80f918ed311a",
    REGISTRY: "4ee6ae6f3489ed7d532a1c770793e7f019ad2774dfc541b6c992f72a0f6e3df1",
}
CHECK = ("Both catalog clients retained ownership, consent and grants. Scans resumed and restarted, "
         "three fills exported once and replacement preserved the retired LPs.")


def require(ok, label):
    if not ok:
        raise ValueError(f"Unexpected {label}")


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def identity(path):
    return dict(path=str(path), sha256=digest(path), bytes=path.stat().st_size)


def inputs():
    for path,pin in PINS.items():
        require(digest(path) == pin, path)
    for name,pin in MODULES.items():
        root = APP / name / "node_modules"
        tree = {str(f.relative_to(root)):digest(f) for f in root.rglob("*") if f.is_file()}
        require(sha256(json.dumps(tree,sort_keys=True).encode()).hexdigest() == pin, root)
    require((HERE / "node_modules").resolve() == APP / "services/index/test/node_modules", "scenario modules")
    images = {}
    for path,pin in MANIFESTS.items():
        require(path.resolve() == path and digest(path) == pin, path)
        m = json.loads(path.read_bytes())
        if path == V2:
            require(m["canonicalBuild"]["compatibility"]["upgrade_from"] == identity(V1), "catalog predecessor")
        for suffix in ["wasm","wire.json","wire.runtime.mjs","wire.codec.mjs","wire.ts"]:
            file = path.with_name(path.name.split(".")[0] + "." + suffix)
            require(file.resolve() == file and identity(file) in m["outputs"], file)
            if suffix == "wasm":
                require(digest(file) == m["wasmSha256"], file)
        images[path] = m["wasmSha256"]
    # Each helper comes from the reviewed release that owns it. Compare
    # recorded source identities without opening archived source locations.
    for manifest,files in [
        (V1,["services/index/test/rehearse.mjs","services/index/test/consent.mjs"]),
        (REGISTRY,["services/registry/test/rehearse.mjs","services/registry/test/wallet.mjs"]),
        (POOL,["test/rehearse.mjs","test/chunked.mjs","peers/ledger/idl.mjs",
               "target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm"]),
    ]:
        build = json.loads(manifest.read_bytes())
        root = Path(build["canonicalBuild"]["manifest_path"]).parents[0 if manifest == POOL else 2]
        for file in files:
            saved = [row["sha256"] for row in build["sources"] if row["path"] == str(root / file)]
            require(saved == [digest(APP / file)], file)
    return images


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("label", nargs="?", default="current")
    parser.add_argument("--run", action="store_true", help="run PocketIC in a fresh directory")
    opt = parser.parse_args()
    require(re.fullmatch(r"[a-z0-9][a-z0-9-]{0,40}", opt.label), "run label")
    out = HERE / "target" / opt.label
    require(out.resolve() == out, out)
    log,report = out / "run.log", out / "report.json"
    if opt.run and not (HERE / "node_modules").exists():
        (HERE / "node_modules").symlink_to("../../index/test/node_modules",target_is_directory=True)
    images = inputs()
    if opt.run:
        out.mkdir(parents=True, exist_ok=False)
        work = out / "tmp"
        work.mkdir()
        env = dict(PATH=f"{NODE.parent}:{CLI.parent}", POCKET_IC_BIN=str(HOST),
                   POCKET_IC_LIBRARY_PATH="/run/current-system/sw/lib", TMPDIR=str(work),
                   HOME=str(work), LANG="C.UTF-8", RANGESWAP_POOL_DIR=str(POOL.parent),
                   RANGESWAP_REGISTRY_DIR=str(REGISTRY.parent))
        cmd = [str(CLI),"upgrade","rehearse","--baseline",str(V1),"--candidate",str(V2),
               "--pocket-ic",str(HOST),"--scenario",str(SCENARIO),"--output",str(report)]
        with log.open("xb") as stream:
            subprocess.run(cmd,env=env,cwd=work,stdout=stream,stderr=subprocess.STDOUT,check=True)
        require(inputs() == images, "unchanged inputs")
    raw = json.loads(report.read_bytes())
    require(raw["status"] == "PASS" and raw["baseline"] == identity(V1)
            and raw["scenario"] == identity(SCENARIO) and raw["pocketIc"] == identity(HOST)
            and raw["ticks"]["submitted"] > 139,report)
    stage, = raw["stages"]
    require(stage["step"] == 1 and stage["candidate"] == identity(V2) and stage["verified"] is True
            and "rejection" not in stage and stage["check"] == CHECK, "KEEP assertions")
    pre = stage["preflight"]
    require(pre["status"] == "compiler-policy-match", "catalog compiler")
    for role,manifest in [("baseline",V1),("candidate",V2)]:
        require(pre[role]["manifest"] == str(manifest) and pre[role]["wasm_sha256"] == images[manifest], role)
    lines = log.read_text().splitlines()
    prefix = "CATALOG14_CONTINUITY "
    event, = [json.loads(s[len(prefix):]) for s in lines if s.startswith(prefix)]
    require(lines[-1] == f"Local KEEP rehearsal passed. Report: {report}", log)
    require(event["pool"] == images[POOL] and event["registry"] == images[REGISTRY], "peer hashes")
    a,b,c = map(int,event["revisions"])
    x,y = map(int,event["creations"])
    require(0 < a < b < c and 0 < x < y and event["adminChanges"] == 3, "pool and policy revisions")
    require(event["initial"] == ["1","2","3"] and event["saved"] == "3"
            and event["limits"] == ["3064384","5161536"], "archive continuity")
    result = dict(status="PASS", runner=digest(Path(__file__)), inputs={p.name:v for p,v in PINS.items()},
                  modules=MODULES, images={str(p.relative_to(OUT)):dict(manifest=MANIFESTS[p],wasm=h)
                                           for p,h in images.items()},
                  report=digest(report), log=digest(log), observed=event)
    if opt.label == "current" and not opt.run:
        require(json.loads((HERE / "evidence.json").read_bytes()) == result, "retained evidence")
    print(json.dumps(result,indent=2))


if __name__ == "__main__":
    main()
