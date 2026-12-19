"""Replay the order safety evidence checks with the application or design manifest."""
import json
from pathlib import Path
import sys
import tomllib

ROOT = Path(__file__).resolve().parent
sys.path.insert(0,str(ROOT.parent))
import audit
from audit import require, fingerprint, digest

EXPECTED = {"exit": (972,9,10), "inventory": (484,16,10)}
INPUTS = "696f7c7eb5a7d91cdb7811fabbf94c83cac3e2d67b0402f2aade28218ea5a93b"
SUMMARIES = "cb386e9470234fc74eb4e967604f73eeaf58787292c915bf428abba66941e2d8"
TRACES = "a8a2581569a5d12a003e94eb3cbce2bfb615077d26a497a5a542d2912eb843fd"


def files():
    pins = {str(f.relative_to(ROOT)):digest(f.read_bytes()) for f in (ROOT / "proof").rglob("*")
            if f.is_file()}
    require(fingerprint(pins)==INPUTS, "order design files")
    return pins


def assess(summaries, traces):
    require(len(summaries)==22 and fingerprint(summaries)==SUMMARIES, "order model summaries")
    require(len(traces)==47 and fingerprint(traces)==TRACES, "order traces")


def check():
    folder = ROOT / "target/design-confirmed"
    report = json.loads((folder/"report.json").read_bytes())
    require(report["schema"]=="cdk-rsx-proof-workspace-v1" and report["status"]=="design-checked"
            and report["designOnly"] is True and report["qualified"] is False
            and report["implementation"]=="unresolved" and report["skipped"]==[]
            and report["cliSha256"]==audit.CLI, "order design scope")
    pins = files()
    require(report["inputs"]==pins, "order model inputs")
    manifest = tomllib.loads((ROOT/"proof/verification.toml").read_text())
    summaries,traces={},{}
    rows=report["checks"]
    folder_label=Path(rows[0]["report"]).parents[1]
    require(len(rows)==22 and len(report["claims"])==2,"order checks")
    for spec,row in zip(manifest["check"],rows,strict=True):
        name=spec["name"]
        args={"{cli}":rows[0]["command"][0],"{tlc}":rows[0]["command"][10],"{out}":str(folder_label/name)}
        require(row["command"]==[args.get(x,x) for x in spec["command"]],name+" command")
        summaries[name]=audit.check_run(folder/name,spec,row,pins,traces,EXPECTED)
    for spec,row in zip(manifest["claim"],report["claims"],strict=True):
        checks=[c["name"] for c in rows if spec["id"] in c["claims"]]
        require(all(row[k]==v for k,v in spec.items()) and row["checks"]==checks and
                row["qualified"] is False and row["qualifiedEvidence"]==[] and
                row["implementation"]=="unresolved" and len(checks)==1+EXPECTED[checks[0]][2],
                spec["id"])
    assess(summaries,traces)


if __name__=="__main__":
    check()
    print("Order models verified. 1,456 bounded states, 25 witnesses and 20 fault controls.")
