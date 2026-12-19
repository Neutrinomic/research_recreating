"""Confirm the four unsupported authority methods and the owner's exit in the local fixtures."""
from pathlib import Path
from hashlib import sha256
import json
import runpy

HERE=Path(__file__).resolve().parent
APP=HERE.parents[2]
ROOT=APP/"target/reg14-strict"
OLD=APP/"target/reg13-strict/final/build/registry.manifest.json"
REPORTS={
    "fresh":"f46db44ecc76eec847f040ecf695084b8614301e42cf7ae68b9c7cfcdc481241",
    "keep":"82c2297cc2be5db77d335a635d7a6cb2048db51a8b05c534796684c8b9b38249",
}
LOGS={
    "fresh":"76e3beacbb22b3b4ad04d228ff18b1a90bc1dca23f01e007f44b8876027e0f52",
    "keep":"8e06e94b3411064aed193992019175d46c7ae851761966b7781c7e10c29b2641",
}


def require(ok, label):
    if not ok:
        raise ValueError(f"mismatch or missing evidence for {label}")


def digest(p):
    require(p.is_file() and p.resolve()==p,p)
    h=sha256()
    with p.open("rb") as f:
        for chunk in iter(lambda:f.read(1024*1024),b""):
            h.update(chunk)
    return h.hexdigest()


def identity(p):
    return dict(path=str(p),bytes=p.stat().st_size,sha256=digest(p))


def verify():
    prepare=HERE/"prepare.py"
    require(digest(prepare)=="97a10e653992a2c11938ce9b4973000356201e63f56e2cb83642889e88d1f9bb",prepare)
    fixture=runpy.run_path(str(prepare))
    files=fixture["generate"]()
    for name,file in files.items():
        path=HERE/"target"/name
        require(path.resolve()==path and path.read_bytes()==file,name)
    v4,v5=fixture["V4"],fixture["V5"]
    manifest=ROOT/"final/build/registry.manifest.json"
    require(digest(manifest)=="4ee6ae6f3489ed7d532a1c770793e7f019ad2774dfc541b6c992f72a0f6e3df1" and
            digest(OLD)=="3bdeadc650cc946ce6d86cad596cff18c1eef99aedfa316deb20df5bf9ff1915","registries")
    case=identity(HERE/"target/scenario.mjs")
    note="Two targets, unchanged controllers, zero origin delegation. One gross withdrawal of 100 with fee 3 paid once at block 2."
    for kind,expected in REPORTS.items():
        report=HERE/f"target/{kind}.json"
        log=report.with_suffix(".log")
        require(digest(report)==expected and digest(log)==LOGS[kind],kind)
        data=json.loads(report.read_bytes())
        require(data["status"]=="PASS" and data["scenario"]==case and
                data["pocketIc"]["sha256"]=="9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4",kind)
        if kind=="fresh":
            require(data["artifact"]==identity(manifest) and data["installedWasmSha256"]==v5
                    and data["assertionsPassed"] is True,kind)
        else:
            stage,=data["stages"]
            require(data["baseline"]==identity(OLD) and stage["candidate"]==identity(manifest) and
                    stage["preflight"]==json.loads((ROOT/"final/preflight.log").read_bytes()) and
                    stage["verified"] is True and stage["check"]=="V4 to V5 preserved both clients, memberships and owner credit. "+note,kind)
        lines=log.read_text().splitlines()
        rows=[json.loads(line.removeprefix("BOUNDARY ")) for line in lines if line.startswith("BOUNDARY ")]
        require(rows==[dict(registry=v,pool=fixture["POOL"],tiers=[3000,500],calls=20,direct=12,getters=6,
                            unsupportedConsent=7,ownerGross=100,unchanged=True) for v in ([v4,v5] if kind=="keep" else [v5])],kind)
        require(lines.count("EXIT "+note)==1,kind)
    return dict(reports=REPORTS,logs=LOGS,unsupportedMethods=4,
                controllerOrOriginChanges=0,netPerFixture=97,confirmation="refusal and exit only")


if __name__=="__main__":
    print(json.dumps(verify(),indent=2))
