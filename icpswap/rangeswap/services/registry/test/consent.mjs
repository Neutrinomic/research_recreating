// Wallet requests use the official ICRC-21 Candid shapes, while the
// transaction arguments are bytes from the installed RSX Wire client.
import assert from 'node:assert/strict';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {loadPool} from './rehearse.mjs';
import {seed as wallet, bytes, client, install} from './wallet.mjs';
export {args} from './wallet.mjs';

const metadata = IDL.Record({language: IDL.Text, utc_offset_minutes: IDL.Opt(IDL.Int16)});
const device = IDL.Variant({GenericDisplay: IDL.Null, FieldsDisplay: IDL.Null});
const request = IDL.Record({
  method: IDL.Text,
  arg: IDL.Vec(IDL.Nat8),
  user_preferences: IDL.Record({metadata, device_spec: IDL.Opt(device)}),
});
const value = IDL.Variant({
  Text: IDL.Record({content: IDL.Text}),
  TokenAmount: IDL.Record({decimals: IDL.Nat8, amount: IDL.Nat64, symbol: IDL.Text}),
  TimestampSeconds: IDL.Record({amount: IDL.Nat64}),
  DurationSeconds: IDL.Record({amount: IDL.Nat64}),
});
const display = IDL.Variant({
  GenericDisplayMessage: IDL.Text,
  FieldsDisplayMessage: IDL.Record({intent: IDL.Text, fields: IDL.Vec(IDL.Tuple(IDL.Text, value))}),
});
const error = IDL.Record({description: IDL.Text});
const response = IDL.Variant({
  Ok: IDL.Record({metadata, consent_message: display}),
  Err: IDL.Variant({
    UnsupportedCanisterCall: error, ConsentMessageUnavailable: error, InsufficientPayment: error,
    GenericError: IDL.Record({error_code: IDL.Nat, description: IDL.Text}),
  }),
});
const discovery = IDL.Vec(IDL.Record({name: IDL.Text, url: IDL.Text}));
const anonymous = Principal.anonymous();

export function adapter(ctx) {
  const {pic,canisterId,baseline:{wire}}=ctx;
  const raw=async (arg,sender)=>IDL.decode([response],await pic.updateCall({
    canisterId,sender,method:'icrc21_canister_call_consent_message',arg,
  }))[0];
  const preview=(sender,method,arg,device_spec=[])=>raw(IDL.encode([request],[{
    method,arg,user_preferences:{metadata:{language:'de',utc_offset_minutes:[120]},device_spec},
  }]),sender);
  const encode=([name,...args])=>wire[name].encodeRequest(args);
  const call=(sender,tx,device=[])=>preview(sender,tx[0],encode(tx),device);
  const text=async(sender,tx)=>{
    const result=await call(sender,tx,[{GenericDisplay:null}]);
    assert.ok(result.Ok,JSON.stringify(result.Err));
    assert.deepEqual({...result.Ok.metadata},{language:'en',utc_offset_minutes:[]});
    return result.Ok.consent_message.GenericDisplayMessage;
  };
  const fields=async(sender,tx)=>{
    const result=await call(sender,tx,[{FieldsDisplay:null}]);
    assert.ok(result.Ok,JSON.stringify(result.Err));
    const {fields}=result.Ok.consent_message.FieldsDisplayMessage;
    return Object.fromEntries(fields.map(([k,v])=>[k,v.Text.content]));
  };
  return {raw,preview,encode,call,text,fields};
}

function refused(reply,kind='ConsentMessageUnavailable') {
  const message=reply.Err?.[kind]?.description;
  assert.ok(message,'Expected '+kind);
  return message;
}

export async function seed(ctx) {
  const {pic,canisterId}=ctx;
  const {raw,preview,encode,call,text,fields}=adapter(ctx);
  const arg=IDL.encode([],[]);
  const [discovered]=IDL.decode([discovery],await pic.queryCall({
    canisterId,sender:anonymous,method:'icrc10_supported_standards',arg,
  }));
  assert.deepEqual(discovered.map(x=>x.name),['ICRC-10','ICRC-21']);
  for(const s of discovered)assert.ok(s.url.startsWith('https://github.com/dfinity/') && s.url.includes(s.name));
  for (const kind of ['queryCall','updateCall']) {
    await assert.rejects(pic[kind]({canisterId,sender:ctx.sender,method:'icrc28_trusted_origins',arg}),
      /no (update|query) method|not found|has no .*method|does not export/i);
  }
  assert.match(refused(await call(anonymous,['move_funds',1n,2,8n,2n,9n])),/not configured/);
  const {a,b,alice,bob,govern,gov,bank,token,x,y,expires}=await wallet(ctx);
  const owner=bytes(bob);
  const allowance=async()=>bank.admin.icrc2_allowance({account:{owner:bob,subaccount:[]},
    spender:{owner:canisterId,subaccount:[]}});
  const snapshot=async()=>[await govern('metadata'),await govern('balances'),await b('wallet'),
    await b('operations',0n,32),await a('operations',0n,32),await bank.balance(canisterId),
    await bank.balance(bob),await allowance(),await govern('passcodes',owner,0n,32)];
  const before=await snapshot();
  const move=(route,amount=8n,fee=2n)=>['move_funds',2n,route,amount,fee,expires];
  const stage=await text(bob,move(1));
  assert.ok(stage.includes('0x'+Buffer.from((await b('wallet')).subaccount).toString('hex')));
  const cold=await text(anonymous,move(1));
  assert.ok(cold.includes('anonymous preview') && !cold.includes(bob.toText()) && !cold.includes('0x'));
  const pull=await fields(bob,move(2));
  assert.equal(pull['ICRC-2 spender'],canisterId.toText());
  assert.equal(pull['Wallet debit including fee'],'10 atoms');
  assert.equal(pull['Credit to your creation wallet if funded'],'8 atoms');
  assert.equal(pull['Signed ledger fee'],'2 atoms');
  assert.equal(pull['Creation wallet ledger'],bank.id.toText());
  assert.equal(pull.Account,bob.toText());
  assert.equal(pull['Expires at (Unix nanoseconds)'],String(expires));
  assert.match(pull.Allowance,/does not grant/);
  const withdraw=await fields(bob,move(3));
  assert.equal(withdraw['Net receipt if delivered'],'6 atoms');
  assert.equal(withdraw['Creation wallet debit including fee'],'8 atoms');
  assert.match(withdraw.Recipient,/default account/);
  assert.match(withdraw.Reservation,/refusal/);
  const issue=['issue',2n,y,x,500,3n,expires];
  const buy=await fields(bob,issue);
  assert.equal(buy['Signed passcode price'],'3 atoms');
  assert.equal(buy['Debit from your creation wallet'],'3 atoms');
  assert.equal(buy.Method,'issue');
  const tokens=[bank.id.toText(),token.id.toText()].sort();
  assert.deepEqual([buy['Token 0 ledger'],buy['Token 1 ledger']],tokens);
  for(const [i,t] of tokens.entries())assert.equal(buy['Token '+i+' transfer fee'],t===bank.id.toText()?'2 atoms':'3 atoms');
  assert.equal(buy['Pool swap fee'],'500 ppm');
  assert.equal(buy['Tick spacing'],'10');
  assert.match(await text(anonymous,issue),/anonymous preview/);
  const payload=encode(issue);
  for(const bad of [
    await preview(bob,'set_policy',payload),await preview(bob,'transfer_surplus',payload),
    await preview(bob,'issue',payload.slice(0,-1)),
    await preview(bob,'issue',Uint8Array.from([...payload,1])),
    await preview(bob,'move_funds',payload),await raw(Uint8Array.of(0xff),anonymous),
    await call(bob,move(4)),await call(bob,['issue',2n,x,x,500,3n,expires]),
    await call(bob,['issue',2n,x,y,77,3n,expires]),
    await call(bob,['issue',2n,x,bytes(anonymous),500,3n,expires]),
    await call(bob,['create_pool',3n,1n,[0n,0n],expires]),
  ])refused(bad,'UnsupportedCanisterCall');
  for(const bad of [
    move(1,2n),move(2,0n),move(2,1_000_000_000_001n),move(3,9n),move(2,8n,3n),
    ['issue',2n,x,y,500,4n,expires],['issue',1n,x,y,500,3n,expires],
    ['issue',0n,x,y,500,3n,expires],['issue',2n,x,y,500,3n,0n],
    ['issue',2n,x,y,500,3n,expires+3_600_000_000_000n],
  ])refused(await call(bob,bad));
  assert.deepEqual(await snapshot(),before);

  const grant=await b(...issue);
  assert.equal(grant.state,4);
  const op=(await govern('metadata')).operator;
  assert.equal(await govern('set_policy',5n,true,true,op),0);
  const sqrt=[0n,3n<<31n,0n];
  const create=['create_pool',3n,grant.ticket,sqrt,expires];
  const give=['return_code',3n,grant.ticket,expires];
  const beforePrivate=await snapshot();
  for(const tx of [create,give]) {
    const missing=[...tx]; missing[2]=88888n;
    assert.equal(refused(await call(alice,tx)),refused(await call(alice,missing)));
    assert.match(refused(await call(anonymous,tx)),/Sign in/);
    const f=await fields(bob,tx);
    assert.equal(f['Original passcode price'],'3 atoms');
    assert.equal(f['Passcode ticket'],String(grant.ticket));
    assert.deepEqual([f['Token 0 ledger'],f['Token 1 ledger']],tokens);
  }
  const made=await fields(bob,create);
  assert.equal(made['Signed initial square root price (Q96)'],String(3n<<95n));
  assert.equal(made['Initial price (token 1 atoms per token 0 atom)'],'2.25');
  assert.match(made['Token fees'],/not signed/);
  assert.match(made['Pool selection'],/not signed/);
  assert.match(made.Passcode,/permanently/);
  for(const q of [[0n,0n,0n],[4295128738n,0n,0n],[0n,0n,1n<<32n]]) {
    refused(await call(bob,['create_pool',3n,grant.ticket,q,expires]));
  }
  assert.deepEqual(await snapshot(),beforePrivate);
  assert.equal(await govern('set_policy',5n,false,false,op),0);
  refused(await call(bob,create));
  assert.equal((await fields(bob,give))['Credit to your creation wallet'],'3 atoms');
  assert.equal((await b(...give)).state,2);
  assert.equal((await b('wallet')).available,8n);
  refused(await call(bob,give));
  assert.equal(await govern('set_policy',5n,true,true,op),0);

  const {wire,wasm,arg:init,hash}=await loadPool();
  const id=await install(ctx,wasm,init);
  const pool=client(pic,id,wire,ctx.sender);
  assert.equal(await pool('authorize_registry',bytes(canisterId)),true);
  await pic.updateCanisterSettings({canisterId:id,sender:ctx.sender,controllers:[gov,canisterId]});
  assert.equal(await govern('approve_hash',hash),0);
  assert.equal(await govern('queue_pool',bytes(id)),0);
  const next=['issue',4n,x,y,500,5n,expires];
  assert.equal((await fields(bob,next))['Signed passcode price'],'5 atoms');
  const ticket=await b(...next);
  assert.equal(ticket.state,4);
  const launch=['create_pool',5n,ticket.ticket,sqrt,expires];
  assert.equal((await fields(bob,launch))['Original passcode price'],'5 atoms');
  assert.equal((await b(...launch)).state,2);
  assert.equal((await b('operation',4n)).state,6);
  assert.deepEqual([...(await pool('metadata')).sqrt],sqrt);
  assert.equal((await b('wallet')).available,3n);
  refused(await call(bob,launch));

  await bank.mint(alice,12n);
  await bank.approve(alice,10n);
  await bank.admin.set_fault(2);
  const pending=await a('move_funds',6n,2,8n,2n,expires);
  assert.equal(pending.state,1);
  await bank.admin.set_fee(3n);
  assert.equal(await govern('refresh_manager_fee'),0);
  const held=await snapshot();
  for(const tx of [['reconcile',6n],['reconcile_at',6n,0n]]){
    const verification=await fields(alice,tx);
    assert.equal(verification.Method,tx[0]);
    assert.equal(verification['Original signed ledger fee'],'2 atoms');
    assert.match(verification.Effect,/No new/);
    if(tx.length===3)assert.equal(verification['Ledger block to verify'],'0');
    refused(await call(bob,tx));
    refused(await call(anonymous,tx));
  }
  assert.deepEqual(await a('operation',6n),pending);
  assert.deepEqual(await snapshot(),held);
  assert.equal(await a('reconcile',6n),true);
  assert.equal((await a('wallet')).available,8n);
  refused(await call(alice,['reconcile',6n]));
  console.log('ICRC-10, both ICRC-21 displays and all six creator methods verified. Activation used the exact signed Q96 price. No preview changed funds, approvals or tickets.');
}
