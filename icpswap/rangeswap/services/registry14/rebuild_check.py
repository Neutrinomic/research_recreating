"""Read the two independent V5 builds without touching source or compiler paths."""
from pathlib import Path
from hashlib import sha256
import json

ROOT=Path(__file__).resolve().parents[2]/"target/reg14-strict"
PINS={"final":"4ee6ae6f3489ed7d532a1c770793e7f019ad2774dfc541b6c992f72a0f6e3df1",
      "rebuilt":"076cbdc2b7c824f443a054fc3261b401d44cfbfa0c7a0ea37378f2c8314e6ff0"}


def require(ok,label):
    if not ok:
        raise ValueError(f"mismatch or missing evidence for {label}")


def digest(p):
    result=sha256()
    with p.open("rb") as f:
        for chunk in iter(lambda:f.read(1048576),b""):
            result.update(chunk)
    return result.hexdigest()


def evidence(name,pin):
    directory=ROOT/name/"build"
    manifest=directory/"registry.manifest.json"
    require(digest(manifest)==pin,name)
    data=json.loads(manifest.read_bytes())
    require(data["sourceUnchangedDuringBuild"] and len(data["sources"])==788 and len(data["outputs"])==19,name)
    outputs={}
    for entry in data["outputs"]:
        path=Path(entry["path"])
        require(path.resolve()==path and path.parent==directory and path.name not in outputs,path)
        require(digest(path)==entry["sha256"] and path.stat().st_size==entry["bytes"],path)
        outputs[path.name]=entry["sha256"]
    require(outputs["registry.wasm"]==data["wasmSha256"]=="be4306c828c30fd7aeef59d6646357be0408ce09dd78074e139d04ffc4abe6bf",name)
    outputs.pop("registry.build.json")
    recipe=json.loads((directory/"registry.build.json").read_bytes())
    require(recipe==data["canonicalBuild"],name)
    require(recipe.pop("generated_directories")==[str(directory)] and recipe.pop("build_seconds")>0,name)
    preflight=json.loads((ROOT/name/"preflight.log").read_bytes())
    require(preflight["status"]=="compiler-policy-match" and preflight["candidate"]["wasm_sha256"]==data["wasmSha256"]
            and preflight["candidate"]["manifest"]==str(manifest),name)
    return data["sources"],outputs,recipe


if __name__=="__main__":
    first,second=[evidence(*pair) for pair in PINS.items()]
    require(first==second,"matching inputs, outputs and normalized recipe")
    print(json.dumps(dict(manifests=PINS,sources=len(first[0]),matchingOutputs=first[1],
                          buildRecordDifferences=["generated_directories","build_seconds"]),indent=2))
