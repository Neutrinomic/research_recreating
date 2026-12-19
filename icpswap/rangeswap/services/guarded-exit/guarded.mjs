// Local PocketIC. Race a legitimate second user or a completed reconciliation
// between the wallet's final read and its guarded, owner-signed admission.
import assert from 'node:assert/strict';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {alice,bob,intent,waitFor} from '../../test/rehearse.mjs';
import {capacityExit,guardedRequest} from './client.mjs';
import {withPool} from '../exit-capacity/scenario.mjs';
export {args} from '../../test/chunked.mjs';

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

export async function seed(ctx) {
  await withPool(ctx,async({pic,pool,wallet,terms,req,left,right,wire})=>{
    const a=wallet(alice),b=wallet(bob),desk=a.desk;
    const capacity=()=>desk('admission_capacity');
    const tiny=(await capacity()).max_ordinary===5;
    const account=owner=>({owner,subaccount:[]});
    const registry=Principal.fromUint8Array((await desk('pool_terms')).registry);
    const method='withdraw_guarded';
    const encode=g=>wire[method].encodeRequest([g]);
    async function preview(arg,sender=alice,device_spec=[]) {
      const consent=IDL.encode([request],[{method,arg,user_preferences:{
        metadata:{language:'en',utc_offset_minutes:[]},device_spec}}]);
      const raw=await pic.updateCall({sender,canisterId:pool,
        method:'icrc21_canister_call_consent_message',arg:consent});
      return IDL.decode([response],raw)[0];
    }
    for (const [owner,w] of [[alice,a],[bob,b]]) {
      await left.admin.mint(account(owner),1000n+2n*left.fee);
      const grant=await left.actor(owner).icrc2_approve({spender:account(pool),amount:1000n+left.fee,
        expected_allowance:[0n],expires_at:[terms.expires],fee:[left.fee],from_subaccount:[],memo:[],created_at_time:[]});
      assert.equal(grant.Err,undefined);
      assert.equal(await w.desk('submit',intent(1,4,1000,terms)),0);
      assert.equal((await waitFor(pic,w.desk,1n)).decision,5);
    }
    const block=await left.length();
    const first=await a.withdraw(2n,100n,2,3);
    assert.equal(first.guarded,undefined); // prior client still works on this build
    await a.balances(900n,100n);

    let intervene,expected,sends=0;
    const flow=capacityExit({owner:alice,pool,registry,creation:1n,input:left.id,wire,
      now:async()=>BigInt(Math.floor(await pic.getTime()))*1_000_000n,
      ledger:id=>{assert.equal(id.toText(),left.id.toText());return left.actor(alice);},
      async call(name,...args) {
        if(wire[name].mode==='update') {
          assert.equal(name,method);
          assert.deepEqual(args,[expected]);
          ++sends;
          if(intervene) await intervene();
        }
        return desk(name,...args);
      }});
    async function race(mode,step) {
      const p=await flow.review(req(3n,900n));
      expected=guardedRequest(p);
      assert.equal(expected.storage_mode,mode);
      intervene=step;
      const before=sends;
      const rejected=await flow.confirm(p);
      intervene=null;
      assert.deepEqual([rejected.code,rejected.reason,rejected.next,rejected.high],
        [4,'stale_exit_terms','review',2n]);
      assert.equal(sends,before+1);
      assert.equal((await capacity()).exit_attempts0,8);
      assert.equal((await flow.lookup(3n)).state,'missing');
      assert.equal(await left.balance(alice),100n-left.fee);
    }
    if(tiny) {
      await race(0,()=>b.withdraw(2n,100n)); // prefix -> continued
      await race(1,()=>b.withdraw(3n,100n)); // continued -> protected
      assert.equal((await capacity()).exit_only,true);
    }
    await race(tiny?2:0,async()=>{
      assert.equal(await desk('reconcile_at',2n,1,block),true);
      await waitFor(pic,desk,2n);
    });
    await a.balances(900n,0n);
    const ready=await flow.review(req(3n,900n));
    const g=guardedRequest(ready);
    expected=g;
    const before=await capacity();
    for (const change of [{attempts:7},{storage_mode:1},{available:901n},{reserved:1n},{pending:1},
        {epoch:g.epoch+1n},{id:4n},{ledger:right.id.toUint8Array()}]) {
      const stale=await desk(method,{...g,...change});
      assert.deepEqual([stale.code,stale.reason],[4,'stale_exit_terms']);
    }
    for (const change of [{fee0:g.fee0+1n},{fee1:g.fee1+1n},{expires:1n}]) {
      assert.equal((await desk(method,{...g,...change})).code,1);
    }
    if(tiny) assert.equal((await desk(method,{...g,amount:899n})).code,4);
    assert.deepEqual(await capacity(),before);
    await a.balances(900n,0n);

    const bytes=encode(g);
    const rendered=(await preview(bytes)).Ok.consent_message.GenericDisplayMessage;
    for(const word of [alice.toText(),left.id.toText(),'default account','900 atoms',
        String(900n-left.fee)+' atoms','Policy epoch','Separate reserved balance',
        tiny?'even if the transfer is refused':'Uses no protected attempt']) {
      assert.ok(rendered.includes(word),word);
    }
    const fields=(await preview(bytes,Principal.anonymous(),[{FieldsDisplay:null}])).Ok.consent_message.FieldsDisplayMessage;
    assert.ok(fields.fields.some(([k,v])=>k==='Account'&&v.Text.content.includes('anonymous preview')));
    assert.ok((await preview(bytes.slice(0,-1))).Err);
    assert.ok((await preview(Uint8Array.from([...bytes,1]))).Err);
    assert.ok((await preview(encode({...g,ledger:right.id.toUint8Array()}))).Err);
    assert.deepEqual(await capacity(),before);
    assert.equal((await flow.confirm(ready)).code,0);
    await waitFor(pic,desk,3n);
    const leg=(await flow.lookup(3n)).entry.legs[0];
    assert.deepEqual([leg.confirmedNet,leg.destination.owner,leg.destination.subaccount],
      [900n-left.fee,alice.toText(),[]]);
    await a.balances(0n,0n);
    const completed=await capacity();
    assert.equal(completed.exit_attempts0,tiny?7:8);
    assert.equal(completed.admissions,before.admissions+1);
    const count=await left.length();
    await left.admin.set_fee(left.fee+1n);
    assert.equal(await desk('request_asset_fee_refresh',0),true);
    await pic.advanceTime(601_000);
    await pic.tick(2);
    assert.equal((await desk(method,g)).code,0);
    assert.equal(await desk('submit',intent(3,5,900,terms)),0);
    assert.equal((await desk(method,{...g,amount:800n})).code,2);
    assert.equal(await desk('submit',intent(3,5,900,{...terms,subaccount:Array(32).fill(5)})),2);
    assert.ok((await preview(bytes)).Ok.consent_message.GenericDisplayMessage.includes('Exact replay'));
    const after=await capacity();
    assert.deepEqual([after.admissions,after.exit_attempts0],[completed.admissions,completed.exit_attempts0]);
    assert.equal(await left.length(),count);
    assert.equal(await left.balance(alice),1000n-2n*left.fee);
    console.log('Guarded admission passed',tiny?'prefix/continued/protected':'prefix',
      'stale changes, ICRC-21 and exact replay after expiry and fee change');
  });
}
