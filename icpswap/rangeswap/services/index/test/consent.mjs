// Current Candid device variants and actual catalog transaction bytes.
import assert from 'node:assert/strict';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {alice,bob,install} from '../../../test/rehearse.mjs';
import {active} from '../../registry/test/rehearse.mjs';
import {image} from './rehearse.mjs';
export {args} from '../../../test/chunked.mjs';
const bytes=p=>p.toUint8Array();
const principal=v=>Principal.fromUint8Array(v).toText();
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

// The pinned upstream ICRCTypes.mo uses LineDisplay in place of FieldsDisplay.
const legacyDevice=IDL.Variant({GenericDisplay:IDL.Null,LineDisplay:IDL.Record({
  characters_per_line:IDL.Nat16,lines_per_page:IDL.Nat16,
})});
const legacyRequest=IDL.Record({method:IDL.Text,arg:IDL.Vec(IDL.Nat8),
  user_preferences:IDL.Record({metadata,device_spec:IDL.Opt(legacyDevice)})});
const legacyDisplay=IDL.Variant({
  GenericDisplayMessage:IDL.Text,
  LineDisplayMessage:IDL.Record({pages:IDL.Vec(IDL.Record({lines:IDL.Vec(IDL.Text)}))}),
});
const legacyResponse=IDL.Variant({Ok:IDL.Record({metadata,consent_message:legacyDisplay}),
  Err:IDL.Variant({UnsupportedCanisterCall:error,ConsentMessageUnavailable:error,
    InsufficientPayment:error,GenericError:IDL.Record({error_code:IDL.Nat,description:IDL.Text})})});
async function legacy(ctx,sender,tx,device) {
  const arg=IDL.encode([legacyRequest],[{method:tx[0],arg:adapter(ctx).encode(tx),
    user_preferences:{metadata:{language:'en',utc_offset_minutes:[]},device_spec:[device]}}]);
  return IDL.decode([legacyResponse],await ctx.pic.updateCall({
    canisterId:ctx.canisterId,sender,method:'icrc21_canister_call_consent_message',arg,
  }))[0];
}

export async function seed(ctx) {
  const {pic,canisterId,baseline}=ctx;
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
  await assert.rejects(pic.queryCall({canisterId,sender:alice,method:'icrc10_supported_standards',
    arg:IDL.encode([IDL.Bool],[true])}),/expected no Candid arguments/);
  const registry=await image('registry',process.env.RANGESWAP_REGISTRY_DIR,'index/lookup-peer/build');
  const registryId=await install(ctx,registry.wasm,registry.constructor.encode([null]));
  const f=await active({...ctx,baseline:registry,canisterId:registryId});
  console.log('CONSENT_POOL_SHA256',Buffer.from(f.found.hash).toString('hex'));
  const pool=bytes(f.id);
  const read=(name,...args)=>ctx.call(baseline,name,...args);
  const as=(p,...tx)=>ctx.callAs(p,baseline,...tx);
  const pin=['follow',pool,true], hide=['follow',pool,false], remove=['remove_if_empty',pool];
  refused(await call(alice,pin));
  assert.equal(await read('register',pool,bytes(registryId)),true);
  assert.equal(await read('refresh',pool,8),true);
  assert.equal(await as(alice,...pin),true);
  assert.equal(await as(bob,...hide),true);
  const snapshot=async()=>[await read('metadata',pool),await read('totals',pool),await read('admin_changes',0n,8),
    await read('get_user_pools',bytes(alice)),await read('get_user_pools',bytes(bob)),
    await f.pool('metadata'),await f.pool('activity_status'),await f.govern('metadata'),
    await f.bank.balance(f.id),await f.token.balance(f.id),await f.bank.balance(alice),
    await f.token.balance(alice),await f.bank.admin.icrc2_allowance({account:{owner:alice,subaccount:[]},
      spender:{owner:canisterId,subaccount:[]}})];
  const before=await snapshot();
  const shown=await fields(bob,pin);
  assert.equal(shown.Catalog,canisterId.toText());
  assert.equal(shown.Method,'follow');
  assert.equal(shown.Show,'true');
  assert.equal(shown.Pool,f.id.toText());
  assert.equal(shown.Account,bob.toText());
  assert.equal(shown.Registry,registryId.toText());
  assert.equal(shown['Creation number'],String(f.creation));
  assert.equal(shown['Token 0 ledger'],principal(f.found.ledger0));
  assert.equal(shown['Token 1 ledger'],principal(f.found.ledger1));
  assert.equal(shown['Pool swap fee'],'3000 ppm');
  assert.equal(shown['Currently listed'],'No');
  assert.match(shown.Effect,/even without positions/);
  const hidden=await fields(alice,hide);
  assert.equal(hidden.Account,alice.toText());
  assert.equal(hidden['Currently listed'],'Yes');
  assert.equal(hidden.Show,'false');
  assert.match(hidden.Effect,/publicly readable/);
  assert.match(hidden.Assets,/No position changes/);
  assert.match(hidden.Preview,/grants no authority/);
  const cold=await fields(anonymous,hide);
  assert.match(cold.Account,/anonymous preview/);
  assert.ok(!('Currently listed' in cold));
  assert.ok(!JSON.stringify(cold).includes(alice.toText()));
  assert.match(refused(await call(anonymous,remove)),/Sign in/);
  refused(await call(bob,remove));
  const checked=await fields(alice,remove);
  assert.equal(checked.Method,'remove_if_empty');
  assert.match(checked.Effect,/confirmed empty/);
  assert.match(checked['Check limit'],/per minute/);
  const message=await text(alice,remove);
  for(const value of Object.values(checked))assert.ok(message.includes(value));
  assert.equal((await call(alice,remove)).Ok.consent_message.GenericDisplayMessage,message);
  assert.equal((await legacy(ctx,alice,remove,{GenericDisplay:null})).Ok.consent_message.GenericDisplayMessage,message);
  for(const [w,h] of [[17,3],[1,1],[65535,65535]]) {
    const reply=await legacy(ctx,alice,remove,{LineDisplay:{characters_per_line:w,lines_per_page:h}});
    const {pages}=reply.Ok.consent_message.LineDisplayMessage;
    assert.ok(pages.length && pages.every(p=>p.lines.length>0 && p.lines.length<=h));
    const lines=pages.flatMap(p=>p.lines);
    assert.ok(lines.every(l=>l.length>0 && l.length<=w));
    const plain=lines.join('');
    for(const [key,value] of Object.entries(checked))assert.ok(plain.includes(key+': '+value));
  }
  for(const [w,h] of [[0,2],[5,0]]) {
    refused(await legacy(ctx,alice,remove,{LineDisplay:{characters_per_line:w,lines_per_page:h}}),'UnsupportedCanisterCall');
  }
  const payload=encode(hide);
  for(const bad of [
    await raw(Uint8Array.of(0xff),anonymous),await preview(alice,'follow',payload.slice(0,-1)),
    await preview(alice,'follow',Uint8Array.from([...payload,1])),await preview(alice,'follow',encode(remove)),
    await preview(alice,'follow',new Uint8Array(1025)),
    await preview(alice,'remove_if_empty',payload),await preview(alice,'follow',IDL.encode([IDL.Principal,IDL.Bool],[f.id,true])),
    await call(alice,['follow',bytes(anonymous),true]),await call(bob,['remove_if_empty',bytes(Principal.managementCanister())]),
    await preview(ctx.sender,'set_admins',encode(['set_admins',0n,[bytes(bob)]])),
    await preview(ctx.sender,'acknowledge',encode(['acknowledge',pool,1n])),
    await preview(ctx.sender,'refresh',encode(['refresh',pool,8])),
    await preview(bob,'swap',payload),await preview(bob,'icrc28_trusted_origins',payload),
  ])refused(bad,'UnsupportedCanisterCall');
  assert.deepEqual(await snapshot(),before);

  // The actual signed update alone can consume the check. A new pin
  // immediately afterwards exposes the real cooldown, including in previews.
  assert.equal(await as(alice,...remove),true);
  assert.deepEqual(await read('get_user_pools',bytes(alice)),[]);
  assert.equal(await as(alice,...pin),true);
  refused(await call(alice,remove));
  assert.equal(await as(alice,...remove),false);
  assert.equal(await as(bob,...pin),true);
  assert.equal((await fields(bob,remove)).Account,bob.toText());
  await pic.advanceTime(61_000);
  await pic.tick(1);
  assert.equal((await fields(alice,remove)).Account,alice.toText());
  assert.equal(await as(alice,...hide),true);
  refused(await call(alice,remove));
  assert.deepEqual(await read('get_user_pools',bytes(bob)),[pool]);
  console.log('ICRC-10 and ICRC-21 checked for two callers, anonymous previews, both preference methods, all three displays and unchanged catalog, pool, registry and ledger snapshots.');
}
