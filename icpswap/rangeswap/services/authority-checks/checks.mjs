// Policy-boundary assertions for disposable, verified canisters. A network
// failure, missing canister, malformed response or access error is not proof
// that the relevant entry point is absent.
import assert from 'node:assert/strict';
import {IDL} from '@icp-sdk/core/candid';

export const versions=Object.freeze({
  v3:'617404e844daf55cb0680e7aecd259a916514f9556aa3805268fdef8e23065fb',
  v4:'c4037ffaa03d4f8f2c2b98463b8111dac4ea6b116e7665dbed2163a6cc3e07d4',
  pool:'b0138e9289f0ba4ea06ed9fb5535a6a2ab43e989a9c665e6336006fa34150711',
  poolManifest:'703069f83c1fe54da78e487a900b8d3fb3de026f1f59b18a3c9a51c4d9cb54e1',
  ledger:'cfbd117cbf8df4f5df9920288ba699c1c5e4a548bb8318a3c59e03270f0eb49b',
});
const principals=IDL.Vec(IDL.Principal), origins=IDL.Vec(IDL.Text);
const sites=['https://review.invalid'];
export const setter='setIcrc28TrustedOrigins';
export const getter='icrc28_trusted_origins';
export const directArg=()=>IDL.encode([origins],[sites]);
export const noArg=()=>IDL.encode([],[]);

// Types.mo 508–520 and SwapFactory.mo 476, 589, 599 at commit 5975bb2.
export function batches(ids,third,governance,registry) {
  assert.equal(ids.length,2);
  assert.equal(new Set([...ids,third,governance,registry].map(p=>p.toText())).size,5);
  const controllers=p=>IDL.encode([principals,principals],[ids,[p]]);
  return [
    ['batchSetPoolIcrc28TrustedOrigins',IDL.encode([principals,origins],[ids,sites])],
    ['batchAddPoolControllers',controllers(third)],
    ['batchRemovePoolControllers',controllers(registry)],
    ['batchRemovePoolControllers',controllers(governance)],
  ];
}
export function absent(error,method,kind) {
  const part=kind==='queryCall'?'query':'update';
  const message=error?.message;
  return typeof message==='string' && message.includes(method) &&
    new RegExp('has no '+part+' method|does not export.*'+part+'|no '+part+' method','i').test(message);
}
export function exactPair(value,expected) {
  assert.deepEqual(value.controllers,[...expected].sort());
  assert.equal(value.wasm,versions.pool);
  assert.equal(value.running,true);
  assert.ok(value.version>0n);
}
export function assertDiscovery(rows) {
  assert.deepEqual(rows.map(x=>x.name),['ICRC-10','ICRC-21']);
  for (const {name,url} of rows) {
    assert.ok(url.startsWith('https://github.com/dfinity/') && url.includes(name));
  }
}
export function assertReserved(b,amount) {
  assert.deepEqual([b.available0,b.reserved0,b.high],[0n,amount,2n]);
}
export function assertDelivered({balances,net,fee,vault,height,prior,receipt},amount) {
  assert.deepEqual([balances.available0,balances.reserved0,balances.high],[0n,0n,2n]);
  assert.deepEqual([vault,net,height],[0n,amount-fee,prior+1n]);
  assert.deepEqual([receipt.settled,receipt.output.state,receipt.output.gross,receipt.output.fee,
    receipt.output.block?.some],[true,4,amount,fee,prior]);
}
