// Local V4 -> V3 KEEP rejection. Only the payout ledger is contacted.
// Manual route identities occupy V4's full table without provisioning 128 pools.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {idlFactory,init} from '../../../peers/ledger/idl.mjs';
import {bytes,install,digest} from '../../../services/registry/test/wallet.mjs';
export {args} from '../../../test/chunked.mjs';

const capacity=128, last=capacity-1;
const identity=(kind,index=0)=>Principal.selfAuthenticating(Uint8Array.of(kind,index));
const beneficiary=identity(1);
const account=owner=>({owner,subaccount:[]});
const receiver=ctx=>(name,...args)=>ctx.call(ctx.baseline,name,...args);

async function snapshot(read,ledger) {
  const audit=[];
  for (;;) {
    const page=await read('debug_log',audit[0]?.seq??0n,32);
    if (!page.length) break;
    assert.ok(!audit.length || page.at(-1).seq+1n===audit[0].seq);
    audit.unshift(...page);
  }
  assert.equal(audit[0].seq,1n);
  const {paused,earliest_log}=await read('info');
  return {
    paused,earliest_log,audit,
    config:await read('init_args'),status:await read('status'),
    capacity:await read('route_capacity'),cursor:await read('route_cursor'),
    routes:await read('routes'),tokens:await read('tokens'),
    receipts:await read('logs',0n,32),ledger:await ledger(),
  };
}

export async function seed(ctx) {
  assert.ok(ctx.expectedRejection,'Run with --expect-rejection');
  const read=receiver(ctx);
  const wasm=await readFile(new URL('../../../target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm',import.meta.url));
  const id=await install(ctx,wasm,IDL.encode(init({IDL}),[2n]));
  const actor=ctx.pic.createActor(idlFactory,id);
  actor.setPrincipal(ctx.sender);
  const ledger=async()=>[
    await actor.icrc1_balance_of(account(ctx.canisterId)),
    await actor.icrc1_balance_of(account(beneficiary)),
    (await actor.icrc3_get_blocks([{start:0n,length:3n}])).log_length,
  ];
  assert.equal(await read('configure',bytes(identity(2)),bytes(id),bytes(beneficiary)),true);
  assert.equal((await read('route_capacity')).limit,capacity);
  for(let i=0;i<capacity;i++){
    assert.equal(await read('register',bytes(identity(3,i)),bytes(identity(4,i)),bytes(id),3000,false,false,true),true);
  }
  // Two identical net payments to the same account on different routes.
  // Block zero belongs to command 1 and cannot prove command 2.
  await actor.mint(account(ctx.canisterId),51n);
  for(const [nonce,index] of [[1n,0],[2n,last]]){
    if(nonce===2n) await actor.set_fault(2);
    assert.equal(await read('request',nonce,4,index,1,17n,0,0n,bytes(beneficiary)),true);
    assert.equal(await read('advance'),true);
  }
  const pause=await read('set_dispatch_paused',true);
  assert.deepEqual([pause.paused,pause.pending_call_callbacks,pause.pending_timer_callbacks],[true,0n,0]);
  const saved=await snapshot(read,ledger);
  assert.equal(saved.paused,true);
  assert.deepEqual([saved.routes.length,saved.tokens.length,saved.capacity.remaining],[capacity,capacity+1,0]);
  const {active,completed}=saved.status;
  assert.deepEqual([completed,active.id,active.route,active.side,active.stage,active.wallet_ok],[1n,2n,last,1,2,false]);
  assert.equal(saved.receipts.length,1);
  const [first]=saved.receipts;
  assert.deepEqual([first.id,first.paid,first.wallet_ok,first.wallet_block],[1n,15n,true,0n]);
  assert.equal(saved.audit.at(-1).event,13);
  assert.deepEqual(saved.ledger,[17n,30n,2n]);
  console.log('REJECT_FEES_LEDGER',digest(wasm));
  return {saved,ledger};
}

export async function rollback(ctx) {
  const {saved,ledger}=ctx.state;
  const read=receiver(ctx);
  assert.equal(ctx.current.wasmSha256,ctx.baseline.wasmSha256);
  assert.equal(ctx.candidate.wire.route_cursor,undefined);
  assert.deepEqual(await snapshot(read,ledger),saved);
  assert.equal(await read('confirm_transfer',2n,1n),false);
  assert.equal(await read('advance'),false);
  assert.deepEqual(await snapshot(read,ledger),saved);
  assert.equal((await read('set_dispatch_paused',false)).paused,false);
  assert.equal(await read('confirm_transfer',2n,0n),false);
  assert.equal(await read('confirm_transfer',2n,1n),true);
  assert.equal(await read('confirm_transfer',2n,1n),false);
  assert.equal(await read('transfer_all',2n,last,1,bytes(beneficiary)),false);
  assert.deepEqual(await ledger(),saved.ledger);
  assert.equal(await read('transfer_all',3n,last,1,bytes(beneficiary)),true);
  assert.equal(await read('advance'),true);
  assert.equal(await read('advance'),false);
  assert.deepEqual(await ledger(),[0n,45n,3n]);
  const rows=await read('logs',0n,32);
  assert.deepEqual(rows[0],saved.receipts[0]);
  assert.deepEqual(rows.map(r=>[r.id,r.route,r.wallet_ok,r.wallet_block,r.paid,r.code]),[
    [1n,0,true,0n,15n,0],[2n,last,true,1n,15n,0],[3n,last,true,2n,15n,0],
  ]);
  assert.deepEqual(await read('events',3,0n,32),rows);
  return 'Rejected V3 preserved 128 routes, paused V4 command, receipts and audit. Only the exact block settled command 2. A fresh payment succeeded once.';
}
