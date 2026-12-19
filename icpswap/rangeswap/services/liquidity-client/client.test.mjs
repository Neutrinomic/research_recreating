import test from 'node:test';
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {liquidityClient} from './client.mjs';

const id = n => Principal.fromUint8Array(Uint8Array.of(n,1));
const [a,b] = [id(1),id(2)].sort((x,y) => x.toText() < y.toText() ? -1 : 1);
const owner=id(3), registry=id(4), pool=id(5);
const terms = {
  base:{ledger:b,decimals:8,desired:4000n},quote:{ledger:a,decimals:8,desired:3000n,via:'pull'},
  low:'0.995',high:'1.005',feePpm:3000,expires:1000n,
};

function fixture(capabilities={}) {
  const saved = new Map(), writes=[];
  const row = {ledger0:a.toUint8Array(),ledger1:b.toUint8Array()};
  const entry = {...row,phase:3,tier:3000,spacing:60,id:pool.toUint8Array(),creation:1n};
  const policy = {registry:registry.toUint8Array(),creation:1n,epoch:1n,active:[1n,0n],
    can_deposit:true,can_exit:true,remaining:3n,fee_ppm:3000,spacing:60};
  const pos={id:1n,owner:owner.toUint8Array(),approved:Principal.anonymous().toUint8Array(),approval_version:4n,
    lower:-60,upper:60,liquidity:[1001550n,0n],principal0:2999n,principal1:2999n,income0:3n,income1:2n,
    order:0n,state:0,limit:0,upper_order:false,placed:0n};
  const control = {pos,who:owner,now:1n,allowance:20n,staged:0n,decimals:8,badSub:false};
  const journal = {
    read:async key=>structuredClone(saved.get(key) ?? null),
    async insert(key,value){
      if (saved.has(key)) return false;
      saved.set(key,structuredClone(value));
      if (value.action) await control.duringClaim?.();
      return true;
    },
  };
  const lp=liquidityClient({
    ...capabilities,owner,registry,journal,decodeLedgerError:e=>control.decode?.(e),connected:()=>control.who,now:()=>control.now,
    registryCall: async (...args)=>{
      if (args[0]==='pool_by_creation') {
        control.selected=args[1];
        return args[1]===1n ? {some:entry}:null;
      }
      assert.deepEqual(args,['get_pool',row.ledger0,row.ledger1,3000]);
      return {some:control.latest??entry};
    },
    poolCall:poolId=>async (method,...args)=>{
      control.target=poolId.toText();
      switch(method) {
        case 'pool_terms': return policy;
        case 'metadata': return {...row,tick:0,sqrt:control.sqrt??[0n,1n<<32n,0n],fee0:2n,fee1:2n,mode:0};
        case 'balances': return {available0:0n,available1:0n,high:0n};
        case 'staging_subaccount': return [2,control.badSub?6:3,1,...Array(29).fill(0)];
        case 'operation': return control.operation??{id:0n};
        case 'position': return pos;
        case 'liquidity_receipt': return control.receipt;
        case 'liquidity':
        case 'liquidity_detailed':
          writes.push([method,...args]);
          if (control.interrupt) throw Error('lost response');
          return method==='liquidity'?7:{code:7,reason:'slippage',fee0:2n,fee1:2n,high:0n,now:2n};
        default: throw Error('Unexpected '+method);
      }
    },
    ledger:()=>({
      icrc1_name:()=> 'Coin',icrc1_symbol:()=> 'SAME',icrc1_fee:()=>2n,icrc1_decimals:()=>control.decimals,
      icrc1_balance_of:account=>account.subaccount.length ? control.staged : 10000n,
      icrc1_supported_standards:()=>[{name:'ICRC-2'}],
      icrc2_allowance:()=>({allowance:control.allowance,expires_at:[500n]}),
      icrc2_approve:async req=>{writes.push(req);return control.reply ? control.reply() : {Ok:0n};},
    }),
  });
  return {lp,entry,control,saved,writes,policy};
}

test('recheck active creation, owner subaccount, decimals and admission capacity',async ()=>{
  for (const [effect,why] of [
    [x=>x.entry.phase=4,/unavailable/], [x=>x.policy.creation=3n,/Registry/],
    [x=>x.control.badSub=true,/Wallet mismatch/], [x=>x.control.decimals=7,/decimals/],
    [x=>x.policy.remaining=2n,/capacity/], [x=>x.control.now=terms.expires,/expiry/],
  ]) {
    const x=fixture();
    effect(x);
    await assert.rejects(x.lp.start('x',terms),why);
    assert.equal(x.saved.size+x.writes.length,0);
  }
});

test('one-use consent is invalid if the approval or stored bounds change',async ()=>{
  const {lp,saved,control,writes} = fixture();
  await lp.start('x',terms);
  await assert.rejects(lp.start('x',terms),/Already planned/);
  const old = await lp.review('x');
  ++control.allowance;
  await assert.rejects(lp.confirm(old),/Stale preview/);
  --control.allowance;
  const fresh = await lp.review('x');
  [...saved.values()][0].minimum=1n;
  await assert.rejects(lp.confirm(fresh),/Stale preview/);
  assert.deepEqual(writes,[]);
});

test('a late change during the durable write cannot sign as the next owner',async ()=>{
  const {lp,control,writes}=fixture();
  await lp.start('x',terms);
  const approval=await lp.review('x');
  control.duringClaim=()=>{ control.who=id(8); };
  await assert.rejects(lp.confirm(approval),/Owner changed/);
  control.who=owner;
  assert.equal((await lp.review('x')).action,'inspectWallet');
  assert.deepEqual(writes,[]);
});

test('a grant covers the approved net plus one transfer fee with an exact compare-and-set',async ()=>{
  const {lp,writes}=fixture();
  await lp.start('x',terms);
  const approval=await lp.review('x');
  assert.equal(approval.action,'approve');
  assert.equal(approval.plan.legs[0].budget.walletCost,3004n);
  assert.deepEqual(await lp.confirm(approval),{Ok:0n});
  await assert.rejects(lp.confirm(approval),/Review this step/);
  assert.equal(writes.length,1);
  assert.deepEqual(writes[0],{spender:{owner:pool,subaccount:[]},from_subaccount:[],amount:3002n,
    fee:[2n],expected_allowance:[20n],expires_at:[1000n],created_at_time:[1n],memo:[new TextEncoder().encode('rsx-lp-1')]});
});

test('an explicit staged sweep cannot imply an extra wallet debit',async ()=>{
  const {lp,control,writes}=fixture();
  const sweep = sweepGross=>({...terms,quote:{...terms.quote,via:'stage',sweepGross}});
  await assert.rejects(lp.start('x',sweep(3001n)),/does not cover/);
  await assert.rejects(lp.start('x',sweep(3002n)),/Insufficient staged/);
  control.staged=4000n;
  const plan=await lp.start('x',sweep(3502n));
  assert.equal(plan.legs[0].untouched,500n);
  assert.equal(plan.legs[0].budget.walletCost,0n);
  assert.equal((await lp.review('x')).action,'deposit');
  assert.deepEqual(writes,[]);
});

test('a genuine ICRC refusal permits one explicit retry after another review',async ()=>{
  for (const thrown of [false,true]) {
    const {lp,writes,control}=fixture();
    const response={Err:{TemporarilyUnavailable:null}};
    const agentError=new Error('typed ledger result');
    control.decode=e=>e===agentError ? response : undefined;
    control.reply=()=>{ if (thrown) throw agentError; return response; };
    await lp.start('x',terms);
    assert.deepEqual(await lp.confirm(await lp.review('x')),response);
    let status=await lp.review('x');
    assert.equal(status.action,'walletRefused');
    assert.equal(status.retryAllowed,true);
    assert.deepEqual(status.refusal,response.Err);
    await assert.rejects(lp.confirm(status),/explicit retry/);
    status=await lp.review('x');
    assert.deepEqual(await lp.retry(status),response);
    assert.notDeepEqual(writes[0].memo,writes[1].memo);
    const final=await lp.review('x');
    assert.equal(final.retryAllowed,false);
    await assert.rejects(lp.retry(final),/retry/);
    assert.equal(writes.length,2);
  }
});

test('transport errors, duplicate blocks and malformed refusals cannot authorize retry',async ()=>{
  for (const reply of [()=>{throw Error('InsufficientFunds');},()=>({Err:{Duplicate:{duplicate_of:0n}}}),
    ()=>({Err:{BadFee:{}}}),()=>({Err:{InsufficientFunds:{balance:0n}},Ok:0n}),()=>({Err:{Invented:null}})]) {
    const {lp,writes,control}=fixture();
    control.reply=reply;
    await lp.start('x',terms);
    const approval=await lp.review('x');
    await lp.confirm(approval).catch(()=>{});
    const step=await lp.review('x');
    assert.equal(step.action,'inspectWallet');
    await assert.rejects(lp.retry(step),/retry/);
    assert.equal(writes.length,1);
  }
});

test('opt-in tolerance recomputes an exact cost and refuses a price or liquidity beyond the floor',async ()=>{
  const {lp,writes,control}=fixture();
  await lp.start('strict',terms);
  const plan=await lp.start('x',{...terms,mintToleranceBps:100n});
  assert.equal(plan.minimum,991535n);
  await assert.rejects(lp.start('unbounded',{...terms,mintToleranceBps:10000n}),/bounds/);
  control.sqrt=[0n,(1n<<32n)+10000n,0n];
  assert.equal((await lp.review('strict')).action,'stale');
  const current=await lp.review('x');
  assert.equal(current.action,'approve');
  assert.ok(current.quote.changed && current.quote.liquidity>=plan.minimum);
  assert.notDeepEqual(current.quote.debit,plan.debit);
  control.sqrt=[0n,(1n<<32n)+10000000n,0n];
  await assert.rejects(lp.confirm(current),/Stale preview/);
  assert.equal((await lp.review('x')).action,'stale');
  assert.equal(writes.length,0);
});

const exit={base:terms.base,quote:terms.quote,feePpm:3000,expires:1000n,position:1n};
test('claim, partial burn and cancel include the entire income and independently rounded principal',async ()=>{
  const {lp,control}=fixture();
  const claim=await lp.position('claim',{...exit,action:'claim'});
  assert.deepEqual(claim.minimum,[3n,2n]);
  assert.equal(claim.payouts[1].available,2n);
  const reduce=await lp.position('reduce',{...exit,action:'reduce',amount:500775n});
  assert.deepEqual(reduce.principal,[1499n,1499n]);
  assert.deepEqual(reduce.minimum,[1502n,1501n]);
  await assert.rejects(lp.position('bad',{...exit,action:'reduce',amount:1n,minimum:[4n,2n]}),/minimum/);
  await assert.rejects(lp.position('bad',{...exit,action:'claim',subaccount:[1,2]}),/subaccount/);
  control.pos.order=9n;
  control.pos.state=1;
  const cancel=await lp.position('cancel',{...exit,action:'cancel'});
  assert.deepEqual(cancel.minimum,[3002n,3001n]);
  assert.equal(cancel.order,9n);
  await assert.rejects(lp.position('locked',{...exit,action:'reduce',amount:1n}),/locked/);
  control.pos.state=2;
  assert.equal((await lp.review('cancel')).action,'stale');
});

test('owner, order and approval version are pinned to position consent',async ()=>{
  const {lp,control}=fixture();
  await assert.rejects(lp.position('self',{...exit,action:'transfer',other:owner}),/recipient/);
  await assert.rejects(lp.position('inRange',{...exit,action:'place',limit:60}),/range/);
  const transfer=await lp.position('x',{...exit,action:'transfer',other:id(9)});
  assert.equal(transfer.order,4n);
  const approved=await lp.review('x');
  ++control.pos.approval_version;
  await assert.rejects(lp.confirm(approved),/Stale preview/);
  control.pos.owner=id(9).toUint8Array();
  await assert.rejects(lp.position('gone',{...exit,action:'claim'}),/owner/);
  await assert.rejects(lp.reviewFeeReturn('x',1),/fee refusal/);
});

test('pinned exits survive key reuse while retiring pools reject new funding',async ()=>{
  const {lp,control,entry,policy}=fixture();
  await lp.start('before',terms);
  const old=await lp.position('old',{...exit,action:'claim'});
  entry.phase=4;
  assert.equal((await lp.review('before')).action,'stale');
  assert.equal((await lp.review('old')).action,'position');
  await assert.rejects(lp.position('add',{...exit,action:'increase',creation:1n,desired:[1n,1n]}),/unavailable|blocks/);
  entry.phase=5;
  policy.retired=true;
  policy.can_deposit=false;
  control.latest={...entry,id:id(12).toUint8Array(),creation:2n,phase:3};
  assert.equal((await lp.review('old')).plan.pool,old.pool);
  const saved=await lp.position('close',{...exit,action:'reduce',amount:1001550n,creation:1n});
  assert.equal(saved.pool,old.pool);
  assert.equal(control.selected,1n);
  assert.equal(control.target,old.pool);
  await assert.rejects(lp.position('missing',{...exit,action:'claim',creation:7n}),/unavailable|creation/);
  await assert.rejects(lp.position('zero',{...exit,action:'claim',creation:0n}),/creation/);
  entry.id=id(12).toUint8Array();
  await assert.rejects(lp.review('old'),/Pool changed/);
  entry.id=pool.toUint8Array();
  entry.ledger1=id(7).toUint8Array();
  await assert.rejects(lp.review('old'),/mismatch/);
});

test('legacy registry without by-creation lookup cannot redirect a saved job',async ()=>{
  const {lp,entry,control}=fixture({registryWire:{}});
  await lp.position('old',{...exit,action:'claim'});
  assert.equal((await lp.review('old')).action,'position');
  control.latest={...entry,id:id(11).toUint8Array(),creation:2n};
  await assert.rejects(lp.review('old'),/Pool changed|creation/);
});

test('a worker consuming the next planned ID never supplies a wallet receipt',async ()=>{
  const {lp,control,writes}=fixture();
  await lp.position('old',{...exit,action:'claim'});
  await lp.start('fund',terms);
  control.operation={id:1n,route:6,expires:1000n,decision:7};
  for (const name of ['old','fund']) {
    const s=await lp.review(name);
    assert.equal(s.action,'stale');
    assert.equal(s.takenId,1n);
    assert.equal(s.next,'readHistory');
    assert.equal(s.receipt,undefined);
    await assert.rejects(lp.confirm(s),/no automatic action/);
  }
  assert.equal(writes.length,0);
});

test('detailed refusals persist and no failure triggers a second admission call',async ()=>{
  for (const enabled of [false,true]) {
    const {lp,writes,control}=fixture({poolWire:enabled?{liquidity_detailed:{}}:{}});
    await lp.position('show',{...exit,action:'claim'});
    const result=await lp.confirmDetailed(await lp.review('show'));
    assert.equal(result.code,7);
    assert.equal(result.reason,enabled?'slippage':undefined);
    assert.equal((await lp.review('show')).admission.code,7);
    assert.equal(writes[0][0],enabled?'liquidity_detailed':'liquidity');
    control.interrupt=true;
    await lp.position('lost',{...exit,action:'claim'});
    await assert.rejects(lp.confirm(await lp.review('lost')),/lost response/);
    assert.equal(writes.length,2);
  }
});
