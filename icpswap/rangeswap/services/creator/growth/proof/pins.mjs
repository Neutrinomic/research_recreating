// Verify shared test inputs before the local client and installed scenarios.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {basename,join,dirname} from 'node:path';
import {readFile,realpath} from 'node:fs/promises';

const pins = {
  "../../../target/reg11/qualified1/build/registry.manifest.json": "7a659d288a7f632dd7bdbaffa080078f7873ca0ff3e05944451fadabb286e116",
  "../../../target/registry-growth/integrated/qualified1/build/registry.manifest.json": "48af7361ba63e83739bfe50d72dfec53c4218c8273d8223ff685543be7d2febf",
  "../client.mjs": "c4ad350df60c8fbb97045a1954517ee0d8cbb13b3be511b0c08bde7b1a03f63e",
  "../client.test.mjs": "e10b1370cfa5ea500bdbd845a271cdd25bf7077d8bdbafc6afe78608ed735f2c",
  "../../registry/test/wallet.mjs": "b38e4593eba1a382688c7927f4a14c87dc547fd5da1f6a2f202988720f8217d3",
  "../../registry/test/rehearse.mjs": "a5556bdbbbb4bb44680dbe6b3af1ae076dbbfc528350a540bd66043ad3241b59",
  "../../../test/wallet/prices.mjs": "920b7301930cbf20d4135da500cf792969af2a9997e65e7fe2345a011dc02211",
  "../../../test/chunked.mjs": "f4c4499e7e2b43d51071c29705c47de2a662ff6f357d59ed1b9e4d0b64bcdb22",
  "../../../peers/ledger/idl.mjs": "19f8779c2114820a6f4f0d5d43956115895314bd1272f1c2cccde46216f87d35",
  "../package.json": "33a96344f48c3d164a2a9219489af39695437572cdfa0f4cd978b84b7b95866a",
  "../package-lock.json": "873951f9c41d1934a6661ed25afa94d5e75c24fd8acbe2e3b94cbf3b96c1eab4",
  "../../registry/test/package.json": "af7bca6a2f1f4359f1cbbab0ab4b3b6309f0ef70a1391c3034e69be611523da4",
  "../../registry/test/package-lock.json": "c6579f8510927962bc36beb9c397212ecdab52f87e9150098c002eb8bd3380f1",
  "../../../test/package.json": "1d40d4bd032af058c7d945b60cefba4387061a4fba454cc70d690d1b64253959",
  "../../../test/package-lock.json": "1fbd12cc7c28263bf14c0c7cb14b4864e8e3d3541922af7ae51a4ccccc67e789",
  "../../../target/registry-growth/integrated/legacy/registry.manifest.json": "6424ce8af2412203bf53b4f0ab30942974680c66f5755c928e0ecd2bb4677d39",
  "../../../target/registry-growth/integrated/candidate/registry.manifest.json": "084a9f0e08cea186c37ec44efa406b3a0b9b20c4d5006c27e26155c8797e21dc",
  "../../../target/candidate10/rangeswap.manifest.json": "2657eb511364ade768bc4e0343fe721c449a17633e588a0069ef39eb58a4f9f5",
  "../../../target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm": "cfbd117cbf8df4f5df9920288ba699c1c5e4a548bb8318a3c59e03270f0eb49b"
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
