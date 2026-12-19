"""Adapt the reviewed local factory boundary tests to the newer exact candidates."""
from pathlib import Path
from hashlib import sha256

HERE=Path(__file__).resolve().parent
OLD=HERE.parents[1]/"authority-checks"
OUT=HERE/"target"
V4="c4037ffaa03d4f8f2c2b98463b8111dac4ea6b116e7665dbed2163a6cc3e07d4"
V5="be4306c828c30fd7aeef59d6646357be0408ce09dd78074e139d04ffc4abe6bf"
POOL="ab4d593bed33302774386b249e35f2175e1c48edf7acfa6cee01a4c9c1b81369"


def source(name,pin):
    raw=(OLD/name).read_bytes()
    if sha256(raw).hexdigest()!=pin:
        raise ValueError(name)
    return raw.decode()


def generate():
    checks=source("checks.mjs","6a97234d5d5211b15cec9fc5dfc135e569071714e552d939a112e1fcfcc5024c")
    scenario=source("scenario.mjs","8c2f7208d2c57e3f594c66ae80b8149a4949a7778b2d1c555bd811729bdf4b57")
    checks=checks.replace("v4:'"+V4,"v5:'"+V5).replace(
        "v3:'617404e844daf55cb0680e7aecd259a916514f9556aa3805268fdef8e23065fb","v4:'"+V4).replace(
        "b0138e9289f0ba4ea06ed9fb5535a6a2ab43e989a9c665e6336006fa34150711",POOL).replace(
        "703069f83c1fe54da78e487a900b8d3fb3de026f1f59b18a3c9a51c4d9cb54e1",
        "98658e48c42eea56ec5c16d0f29e88320a20ec5e4d7cca8b115f80f918ed311a")
    # SwapFactory.mo:609 accepts one principal vector. Verify no corresponding
    # authority or consent on the registry. Never contact an installer.
    checks=checks.replace("589, 599 at commit","589, 599, 609 at commit").replace(
        "    ['batchAddPoolControllers',controllers(third)],",
        "    ['batchAddInstallerControllers',IDL.encode([principals],[[third]])],\n"
        "    ['batchAddPoolControllers',controllers(third)],")
    scenario=scenario.replace("versions.v4","versions.v5").replace("versions.v3","versions.v4")
    scenario=scenario.replace("V3 to V4","V4 to V5").replace(
        "'../registry/test/","'../../../registry/test/").replace(
        "'../../target/candidate13/","'../../../../target/candidate14/").replace(
        "unsupportedConsent:6","unsupportedConsent:7").replace(
        "  let attempts=0;","  assert.equal(requests.length,5);\n  let attempts=0;")
    return {"scenario.mjs":scenario.encode(),"checks.mjs":checks.encode()}


if __name__=="__main__":
    OUT.mkdir(exist_ok=True)
    if OUT.resolve()!=OUT:
        raise ValueError(OUT)
    deps=OUT/"node_modules"
    if not deps.exists():
        deps.symlink_to("../../../authority-checks/node_modules",target_is_directory=True)
    if deps.resolve(strict=True)!=(OLD/"node_modules").resolve(strict=True):
        raise ValueError(deps)
    for name,file in generate().items():
        target=OUT/name
        if not target.exists():
            with target.open("xb") as stream:
                stream.write(file)
        if target.resolve()!=target or file!=target.read_bytes():
            raise ValueError(name)
        print(name,sha256(file).hexdigest())
