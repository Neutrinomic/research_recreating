"""Add three query-only observations to a copy of the managed ledger test."""
from pathlib import Path
from hashlib import sha256

HERE=Path(__file__).resolve().parent
BASE=HERE.parents[2]/"target/registered14v5"
SOURCE=BASE/"final-managed/history.mjs"
OUT=BASE/"owner/history.mjs"
PIN="facb04d4dc806ad7c99217364406b9e9af2a4b94d615dd2af80a23547c457041"


def generate():
    data=SOURCE.read_bytes()
    if sha256(data).hexdigest()!=PIN:
        raise ValueError("unexpected source scenario")
    result=data.decode()
    def insert(text, before, extra):
        if text.count(before)!=1:
            raise ValueError(before)
        return text.replace(before,extra+"\n"+before)
    result=result.replace("from './official.mjs'","from '../final-managed/official.mjs'")
    result=insert(result,"import assert from 'node:assert/strict';",
                  "import {inspectOwner} from '../../../services/registry14/owner/check.mjs';")
    result=insert(result,"  const resumed = {...funding, reader: {",
                  "  const view=await inspectOwner({alice,bob,ctx,registry:parent.canisterId,a,b});")
    result=insert(result,"  const page = await read();","  await view('recovered');")
    result=insert(result,"  console.log('ICRC_EXPORT', JSON.stringify({pool:baseline.wasmSha256, sequence:last.sequence,",
                  "  await view('acknowledged');")
    return result.encode()


if __name__=="__main__":
    data=generate()
    OUT.parent.mkdir(exist_ok=True)
    if OUT.resolve()!=OUT:
        raise ValueError(OUT)
    if not OUT.exists():
        with OUT.open("xb") as stream:
            stream.write(data)
    if OUT.read_bytes()!=data:
        raise ValueError("existing file differs")
    print(sha256(data).hexdigest(),OUT)
