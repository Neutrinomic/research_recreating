import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {idlFactory, init} from '../../../peers/ledger/idl.mjs';
export {args} from '../../../test/chunked.mjs';

export const bytes = p => p.toUint8Array();
const named = name => Principal.selfAuthenticating(new TextEncoder().encode('registry/' + name));
const alice = named('Alice'), bob = named('Bob'), gov = named('governance'), operator = named('operator');
const anonymous = Principal.anonymous();
export const digest = input => createHash('sha256').update(input).digest('hex');
const account = (owner, subaccount) => ({owner, subaccount: subaccount ? [subaccount] : []});

export function client(pic, id, wire, sender) {
  return async (name,...args) => {
    const m = wire[name];
    const request = {sender, canisterId:id, method:m.methodName, arg:m.encodeRequest(args)};
    return m.decodeResponse(await (m.mode === 'query' ? pic.queryCall(request) : pic.updateCall(request)));
  };
}

export async function install({pic,sender}, wasm,arg) {
  const canisterId = await pic.createCanister({sender,controllers:[sender],cycles:100_000_000_000_000n});
  await pic.installCode({sender,canisterId,wasm,arg});
  const response = await pic.updateCall({sender, canisterId:Principal.managementCanister(),
    method:'canister_status',targetSubnetId:await pic.getCanisterSubnetId(canisterId),
    arg: IDL.encode([IDL.Record({canister_id:IDL.Principal})],[{canister_id:canisterId}])});
  const [status] = IDL.decode([IDL.Record({module_hash:IDL.Opt(IDL.Vec(IDL.Nat8))})],response);
  assert.equal(Buffer.from(status.module_hash[0]).toString('hex'),digest(wasm));
  return canisterId;
}

async function ledger(ctx, fee) {
  const wasm=await readFile(new URL('../../../target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm',import.meta.url));
  const id=await install(ctx,wasm,IDL.encode(init({IDL}),[fee]));
  const as=owner=>{
    const actor=ctx.pic.createActor(idlFactory,id);
    actor.setPrincipal(owner);
    return actor;
  };
  const admin = as(ctx.sender);
  assert.equal(await admin.icrc1_fee(),fee);
  const balance = (owner,sub) => admin.icrc1_balance_of(account(owner,sub));
  const mint = (owner,n) => admin.mint(account(owner),n);
  const approve = async (owner,n) => {
    const result = await as(owner).icrc2_approve({spender:account(ctx.canisterId),amount:n,
      expected_allowance:[0n],expires_at:[],from_subaccount:[],memo:[],fee:[fee],created_at_time:[]});
    assert.ok('Ok' in result);
  };
  return {id,fee,admin,as,balance,mint,approve,hash:digest(wasm)};
}

export async function seed(ctx) {
  const {pic,canisterId,baseline,sender}=ctx;
  const as=who=>client(pic,canisterId,baseline.wire,who);
  const controller=as(sender),govern=as(gov),staff=as(operator),a=as(alice),b=as(bob);
  const bank=await ledger(ctx,2n), token=await ledger(ctx,3n);
  const x=bytes(bank.id), y=bytes(token.id);
  const expires=(BigInt(Math.floor(await pic.getTime()))+600000n)*1000000n;
  const config=[x,2n,3n,bytes(gov)];
  await assert.rejects(a('configure',...config),/controller required/);
  assert.equal(await controller('configure',...config),0);
  assert.equal(await controller('configure',...config),1);
  assert.equal((await a('metadata')).enabled,false);
  assert.equal(await a('set_token',x,2n,true),3);
  assert.equal(await govern('set_token',x,2n,true),0);
  assert.equal(await govern('set_token',y,3n,true),0);
  assert.equal(await govern('set_policy',3n,true,true,bytes(operator)),0);
  assert.equal(await staff('set_policy',5n,true,true,bytes(operator)),3);
  assert.equal(await staff('queue_pool',bytes(alice)),3);
  const pull=['move_funds',1n,2,8n,2n,expires];
  assert.equal((await as(anonymous)(...pull)).code,1);
  await bank.mint(alice,12n);
  await bank.approve(alice,10n);
  await bank.admin.set_fault(2);
  const pending=await a(...pull);
  assert.equal(pending.state,1);
  assert.equal((await a('wallet')).available,0n);
  assert.equal(await bank.balance(canisterId),8n);
  assert.equal(await bank.balance(alice),0n);
  assert.deepEqual(await a(...pull),pending);
  assert.equal(await b('reconcile',1n),false);
  assert.equal(await a('reconcile_at',1n,0n),false);
  assert.equal((await b('operation',1n)).code,8);
  assert.equal(await a('reconcile',1n),true);
  assert.equal(await a('reconcile',1n),false);
  assert.equal((await a(...pull)).block.some,1n);
  assert.equal((await a('wallet')).available,8n);
  assert.equal((await a('move_funds',1n,2,9n,2n,expires)).code,2);
  assert.equal((await a('issue',2n,x,x,3000,3n,expires)).code,1);
  assert.equal((await a('issue',2n,x,y,99,3n,expires)).code,1);
  const code=await a('issue',2n,x,y,3000,3n,expires);
  assert.equal(code.state,4);
  assert.deepEqual(await a('issue',2n,y,x,3000,3n,expires),code);
  assert.equal((await a('wallet')).available,5n);
  assert.equal((await b('return_code',1n,code.ticket,expires)).code,8);
  assert.equal(await govern('set_policy',5n,false,false,bytes(operator)),0);
  const give=['return_code',3n,code.ticket,expires];
  const refund=await a(...give);
  assert.equal(refund.state,2);
  assert.deepEqual(await a(...give),refund);
  assert.equal((await a('operation',2n)).state,7);
  assert.equal((await a('wallet')).available,8n);
  assert.equal((await a('return_code',4n,code.ticket,expires)).code,7);
  await bank.admin.set_fault(1);
  assert.equal((await a('move_funds',4n,3,8n,2n,expires)).state,3);
  assert.equal((await a('wallet')).available,8n);
  await bank.admin.set_fault(2);
  const draw=['move_funds',5n,3,8n,2n,expires];
  assert.equal((await a(...draw)).state,1);
  assert.equal((await a('wallet')).available,0n);
  assert.equal(await bank.balance(alice),6n);
  assert.equal((await a('move_funds',6n,3,8n,2n,expires)).code,5);
  assert.equal(await a('reconcile_at',5n,2n),true);
  assert.equal((await a(...draw)).block.some,2n);
  assert.equal(await bank.balance(canisterId),0n);
  assert.deepEqual(await a('operations',0n,3),[1n,2n,3n]);
  assert.deepEqual(await a('operations',3n,32),[4n,5n]);
  const staging=Uint8Array.from((await b('wallet')).subaccount);
  await bank.mint(bob,12n);
  const staged=await bank.as(bob).icrc1_transfer({to:account(canisterId,staging),amount:10n,
    from_subaccount:[],fee:[2n],memo:[],created_at_time:[]});
  assert.ok('Ok' in staged);
  assert.equal((await b('wallet')).available,0n);
  assert.equal((await b('move_funds',1n,1,10n,2n,expires)).state,2);
  assert.equal(await bank.balance(canisterId,staging),0n);
  assert.equal((await b('wallet')).available,8n);
  assert.equal(await bank.balance(canisterId),8n);
  assert.equal(await govern('set_policy',3n,true,true,bytes(operator)),0);
  console.log('Wallet, approvals, independent receipts, staging and original-price return verified.',bank.hash);
  return {controller,govern,staff,a,b,alice,bob,gov,bank,token,x,y,expires};
}
