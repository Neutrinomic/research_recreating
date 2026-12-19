// Reviewed, immutable test inputs that live outside this proof directory.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import pins from './pins.json' with {type:'json'};

export const poolHash = pins['../../../services/protocol-claims/target/exact/fresh/rangeswap.wasm'];
export const registryHash = pins['../../../services/protocol-claims/registry/target/exact/build/registry.wasm'];
export const ledgerHash = pins['../../../target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm'];
for (const digest of [poolHash,registryHash,ledgerHash]) assert.match(digest,/^[0-9a-f]{64}$/);
for (const [file, digest] of Object.entries(pins)) {
  const blob = await readFile(new URL(file,import.meta.url));
  assert.equal(createHash('sha256').update(blob).digest('hex'),digest,file);
}
console.log('Verified',Object.keys(pins).length,'external inputs including the unseeded pool and registry.');
