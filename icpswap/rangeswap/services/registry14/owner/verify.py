"""Verify caller-only history around a local ICRC archive recovery."""
from hashlib import sha256
from pathlib import Path
import json
import runpy

HERE=Path(__file__).resolve().parent
APP=HERE.parents[2]
POOL="ab4d593bed33302774386b249e35f2175e1c48edf7acfa6cee01a4c9c1b81369"
REGISTRY="be4306c828c30fd7aeef59d6646357be0408ce09dd78074e139d04ffc4abe6bf"
REPORT="01260e2ccb4b24175e75903a4b9bfaecc60a0e0b337beec04b516c74988b59ba"
LOGS={"primary":"244b8f673b08af162a923948f5bbc25d6f573e52d800c5e825cd4ef424102a71",
      "repeat":"744cfccd8ef9e23e522d57804becb746a65cbecebb7db74d7e2204ce4b6554b6"}
INPUTS={
    HERE/"check.mjs":"9445dcc79e08bfdbe455339893f37d2a8b103c05c8312f546275fdde85fc2a72",
    HERE/"prepare.py":"df9547eb0d03a6cb365ab58d7abcb9fadb5a5241da7446561687d74d0eb0b969",
    APP/"services/owner-activity/client.mjs":"9a9437293eda92db513f78541eb2a823d922459e433f8af45a6f7a69313873c4",
    APP/"services/owner-activity/receipt.mjs":"442440cb1a922cbbde5ec0f96b6af22e24366796fa1b760cb54a795c239984d9",
    APP/"test/wallet/accounting.mjs":"68587bff8117a1fb71e36ff956e2cdb0f8852c6271a591f7737a2d045e28728f",
    HERE.parent/"ledgers/verify.py":"854bb7afb3eb7d36d6a590e0e955edf6ff469ba30b3a8d9f58d8033dfd09ce67",
    HERE.parent/"ledgers/evidence.json":"1af6711e833817fb76d888af4a795508c26a603ff8bf2f31af263bfbd6cdb481",
}


def require(ok, label):
    if not ok:
        raise ValueError(f"mismatch or missing evidence for {label}")


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def verify():
    for path,pin in INPUTS.items():
        require(path.resolve()==path and digest(path)==pin,path)
    scenario=runpy.run_path(str(HERE/"prepare.py"))
    require(scenario["generate"]()==scenario["OUT"].read_bytes(),"insertions")
    ledgers=runpy.run_path(str(HERE.parent/"ledgers/verify.py"))
    prior,data=ledgers["inputs"]()
    require(ledgers["verify"](prior,data)==json.loads(ledgers["EVIDENCE"].read_bytes()),"ledger inputs")
    events={
        "ICRC_OWNER":dict(pool=POOL,queries=30,requests=7,recovered=8,archivedBlock=5,
                          credit=100,reserved=198,unresolved=7,privateAcks=8),
        "ICRC_EXPORT":dict(pool=POOL,sequence=8,transaction=9,certifiedLegs=9,acknowledged=8,held=198),
        "Certified recovery":dict(pool=POOL,index=5,credit=100,replay=False,controls=22,archivedA=10),
    }
    for name,pin in LOGS.items():
        report=HERE/f"target/{name}.json"
        log=report.with_suffix(".log")
        require(digest(report)==REPORT and digest(log)==pin,name)
        receipt=json.loads(report.read_bytes())
        require(receipt["status"]=="PASS" and receipt["assertionsPassed"] is True and
                receipt["installedWasmSha256"]==REGISTRY and receipt["artifact"]==data["manifests"]["registry"],name)
        source=scenario["OUT"]
        require(receipt["scenario"]==dict(path=str(source),bytes=source.stat().st_size,sha256=digest(source))
                and receipt["pocketIc"]["sha256"]==data["tools"]["pocket-ic"],name)
        lines=log.read_text().splitlines()
        for key,expected in events.items():
            rows=[json.loads(line[len(key)+1:]) for line in lines if line.startswith(key+" ")]
            require(rows==[expected],key)
    return dict(reports=2,report=REPORT,logs=LOGS,events=events)


if __name__=="__main__":
    print(json.dumps(verify(),indent=2))
