// Verify shared test inputs before the local client and installed scenarios.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {basename,join,dirname} from 'node:path';
import {readFile,realpath} from 'node:fs/promises';

const pins = {
  "../../registry/test/wallet.mjs": "b38e4593eba1a382688c7927f4a14c87dc547fd5da1f6a2f202988720f8217d3",
  "../../registry/test/rehearse.mjs": "a5556bdbbbb4bb44680dbe6b3af1ae076dbbfc528350a540bd66043ad3241b59",
  "../../../test/chunked.mjs": "f4c4499e7e2b43d51071c29705c47de2a662ff6f357d59ed1b9e4d0b64bcdb22",
  "../../../peers/ledger/idl.mjs": "19f8779c2114820a6f4f0d5d43956115895314bd1272f1c2cccde46216f87d35",
  "../package.json": "33a96344f48c3d164a2a9219489af39695437572cdfa0f4cd978b84b7b95866a",
  "../package-lock.json": "873951f9c41d1934a6661ed25afa94d5e75c24fd8acbe2e3b94cbf3b96c1eab4",
  "../../registry/test/package.json": "af7bca6a2f1f4359f1cbbab0ab4b3b6309f0ef70a1391c3034e69be611523da4",
  "../../registry/test/package-lock.json": "c6579f8510927962bc36beb9c397212ecdab52f87e9150098c002eb8bd3380f1",
  "../../../test/package.json": "1d40d4bd032af058c7d945b60cefba4387061a4fba454cc70d690d1b64253959",
  "../../../test/package-lock.json": "1fbd12cc7c28263bf14c0c7cb14b4864e8e3d3541922af7ae51a4ccccc67e789",
  "../../../target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm": "cfbd117cbf8df4f5df9920288ba699c1c5e4a548bb8318a3c59e03270f0eb49b",
  "../../registry/test/consent.mjs": "448b3e18e6dffcf48a637d27043bc9c117771c5854b902631ad469a70dbc8443",
  "../client.mjs": "c4ad350df60c8fbb97045a1954517ee0d8cbb13b3be511b0c08bde7b1a03f63e",
  "../growth/client.mjs": "5712c5635bbec576a83713da5030f1c45f41a549ebaf73db5ffdc6607cf104cf",
  "../../../test/wallet/prices.mjs": "920b7301930cbf20d4135da500cf792969af2a9997e65e7fe2345a011dc02211",
  "../../../target/reg11-strict/release/build/registry.manifest.json": "32e985a7388ba82cab779049e2f3e8b635502fb025dc12e4eb31adaffde97739",
  "../../../target/reg12-strict/final/build/registry.manifest.json": "d289598c75a2256960970f8fcfee65602f24e4dcca771abd41ab85ec1b4d3669"
};
for (const [file,expected] of Object.entries(pins)) {
  const digest = createHash('sha256').update(await readFile(file)).digest('hex');
  assert.equal(digest,expected,file);
  if (!file.endsWith('.manifest.json')) continue;
  const manifest=JSON.parse(await readFile(file,'utf8'));
  const root=dirname(await realpath(file));
  for (const ext of ['wasm','wire.json','wire.ts','wire.runtime.mjs','wire.codec.mjs']) {
    const path=join(root,basename(file,'.manifest.json')+'.'+ext);
    const entry=manifest.outputs.find(o=>o.path===path);
    assert.ok(entry,path);
    const bytes=await readFile(path);
    assert.equal(bytes.length,entry.bytes,path);
    assert.equal(createHash('sha256').update(bytes).digest('hex'),entry.sha256,path);
  }
}
console.log('Verified',Object.keys(pins).length,'shared files.');
