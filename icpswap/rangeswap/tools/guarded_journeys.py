"""Prepare the two frozen client scenarios for the reviewed registry update.

Only the test inputs and expected mode authority change. The original reports,
scenarios and dependency pins remain available at their historical paths.
"""
import hashlib
import json
from pathlib import Path

APP = Path(__file__).resolve().parents[1]
CREATOR = APP / "services/creator"
EMERGENCY = APP / "services/operations/emergency"
OLD = "367b1b6557ff2bcec5f625540317693f1bb1559b5412d6b298781f7810d410bc"
NEW = "37c2d3a57c664f5db6dd144c2b972f6c868a8ada105dee55fb2c22012d6d1c5e"


def checked(path, expected):
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != expected:
        raise ValueError(f"unreviewed input {path}")
    return data


def write_once(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists():
        if text != path.read_text():
            raise ValueError(f"existing output differs at {path}")
    else:
        path.write_text(text)
    print(hashlib.sha256(text.encode()).hexdigest(), path.relative_to(APP))


def creator():
    directory = CREATOR / "candidate9"
    original = checked(directory / "scenario.mjs",
                       "1da4c383aa46b6752b0ff4c3f1c16236fa4feb90f8479d5ef1331a6f82c1cbf7").decode()
    pins = json.loads(checked(directory / "pins.json",
                             "acb0e486227f029cdd566e6f5bdc1d3c2d27c9e2ac6d0f183b517be5e8d75ceb"))
    overrides = {
        "../../registry/test/rehearse.mjs": "a5556bdbbbb4bb44680dbe6b3af1ae076dbbfc528350a540bd66043ad3241b59",
        "../../../target/registry/main9/build/registry.manifest.json":
            "b8c5300b6083b7312f68e99fe0b1cca25978ad9a8eae751f47f6ea7c560b0b50",
        "../../../target/registry/main9/build/registry.wasm": NEW,
    }
    for path, digest in pins.items():
        checked(directory / path.replace("/main9/", "/guarded9-main/"), overrides.get(path, digest))
    constants = (
        f"const poolHash='{pins['../../../target/candidate9/rangeswap.wasm']}';\n"
        f"const registryHash='{NEW}';\n"
        f"const ledgerHash='{pins['../../../target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm']}';"
    )
    text = original.replace("import {poolHash, registryHash, ledgerHash} from './verify.mjs';", constants)
    write_once(CREATOR / "target/guarded.mjs", text.replace("and main9 validated", "and guarded9-main validated"))


def emergency():
    checked(EMERGENCY / "pause.mjs", "e56eee04d62e9d28b8dcd494e5a28ac2ab2bc36dc0340385f669e6f9d2f7b889")
    text = checked(EMERGENCY / "scenario.mjs",
                   "0bedf632662e10538384f7427cc8798d80c009e6f66adca754f0219a70f16c38").decode()
    text = text.replace(OLD, NEW).replace("/main9/", "/guarded9-main/")
    text = text.replace("'../", "'../../").replace("'./pause.mjs'", "'../pause.mjs'")
    text = text.replace("await delegated('execute_batch',...batch(profile.version,revision,1)),0",
                        """await delegated('execute_batch',...batch(profile.version,revision,1)),3);
  assert.equal(await delegated('execute_batch',...batch(profile.version,revision,0)),3);
  assert.equal(await govern('batch_status',1n),null);
  assert.equal((await operator.inspect()).mode,2);
  assert.equal(await govern('execute_batch',...batch(profile.version,revision,1)),0""")
    text = text.replace("A delegated registry administrator later selected exit mode.",
                        "Delegation could not release the pause. Governance selected exit mode.")
    write_once(EMERGENCY / "target/guarded.mjs", text)


if __name__ == "__main__":
    creator()
    emergency()
