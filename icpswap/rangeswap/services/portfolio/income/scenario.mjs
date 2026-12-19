// J10, J12. A wallet reads a registered generation, then transfers a
// position and claims on each account. All state changes are fixture calls.
import {Assert} from 'node:assert';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {Principal} from '@icp-sdk/core/principal';
import {deadline,intent,named,waitFor} from '../../../test/rehearse.mjs';
import {active} from '../../registry/test/rehearse.mjs';
import {bytes,client,digest} from '../../registry/test/wallet.mjs';
import {pull} from '../../upgrade14/fixture.mjs';
import {createDiscovery} from '../../index/discovery.mjs';
import {createIncomeReader} from './reader.mjs';
export {args} from '../../../test/chunked.mjs';

const assert = new Assert({strict:true,skipPrototype:true});
const registryHash = 'be4306c828c30fd7aeef59d6646357be0408ce09dd78074e139d04ffc4abe6bf';
const poolHash = 'ab4d593bed33302774386b249e35f2175e1c48edf7acfa6cee01a4c9c1b81369';
const manifestHash = '98658e48c42eea56ec5c16d0f29e88320a20ec5e4d7cca8b115f80f918ed311a';
const ledgerHash = 'cfbd117cbf8df4f5df9920288ba699c1c5e4a548bb8318a3c59e03270f0eb49b';
const beneficiary = named('income/recipient');
const MINT = 1, CLAIM = 3, TRANSFER = 6;
const PAID = 4, DUST = 6, HELD = 7;
const pair = (row,key) => [row[key+'0'],row[key+'1']];
const limbs = words => words.reduceRight((n,w)=>(n<<64n)+w,0n);
const sum = (rows,key) => [0,1].map(i=>rows.reduce((n,r)=>n+r[key+i],0n));
const height = async token => (await token.admin.icrc3_get_blocks([])).log_length;

export async function market(ctx) {
  const {baseline,pic,sender} = ctx;
  assert.equal(baseline.wasmSha256,registryHash);
  assert.equal(digest(await readFile(join(process.env.RANGESWAP_POOL_DIR,'rangeswap.manifest.json'))),manifestHash);
  const f = await active(ctx);
  assert.equal(Buffer.from(f.found.hash).toString('hex'),poolHash);
  assert.deepEqual([f.bank.hash,f.token.hash],[ledgerHash,ledgerHash]);
  const {wire,id,gov,pool} = f;
  assert.equal(await client(pic,id,wire,gov)('set_mode',0),true);
  const tokens = [f.bank,f.token].sort((a,b)=>a.id.toText()<b.id.toText()?-1:1);
  const [left,right] = tokens;
  const terms = {fee0:left.fee,fee1:right.fee,expires:await deadline(pic)};
  const command = (id,op,position,fields={})=>({...terms,id,op,position,lower:0,upper:0,
    desired0:0n,desired1:0n,minimum0:0n,minimum1:0n,liquidity:[],limit:0,order:0n,
    other:bytes(Principal.anonymous()),subaccount:[],...fields});
  // 31 single-sided ranges stay outside both trades. Income belongs to
  // exactly two IDs on opposite sides of the 32-row page boundary.
  await pull(pic,wire,id,sender,left,terms,0,1n,144200n);
  await pull(pic,wire,id,sender,right,terms,1,2n,31200n);
  for (let position=1n; position<=33n; position++) {
    const n = position===1n ? 30000n : position===33n ? 1200n : 0n;
    const cmd = command(position+2n,MINT,0n,n
      ? {lower:-60,upper:60,desired0:n,desired1:n}
      : {lower:60,upper:180,desired0:3000n});
    assert.equal(await pool('liquidity',cmd),0);
    assert.equal((await pool('liquidity_receipt',cmd.id)).position,position);
  }
  for (const [seq,side,amount,fee] of [[36n,true,20000n,60n],[37n,false,18000n,54n]]) {
    const quote = await pool('quote',side,amount);
    assert.deepEqual([quote.used,quote.fee],[amount,fee]);
    assert.ok(quote.tick>-60 && quote.tick<60);
    const trade = intent(seq,0,amount,{...terms,zero_for_one:side,minimum:quote.gross});
    assert.equal(await pool('submit',trade),0);
    const fill = await waitFor(pic,pool,seq);
    assert.deepEqual([fill.used,fill.gross,fill.fee],[amount,quote.gross,fee]);
  }
  return {...f,tokens,command,recipient:client(pic,id,wire,beneficiary)};
}

export function transport(ctx,f,sender) {
  const registry = bytes(ctx.canisterId), registryWire = ctx.baseline.wire, poolWire = f.wire;
  const calls = {}, payload = {sent:0,received:0};
  async function query(raw,method,arg) {
    const canisterId = Principal.fromUint8Array(raw);
    const binding = canisterId.toText()===ctx.canisterId.toText() ? registryWire : poolWire;
    if (binding===poolWire) assert.deepEqual(raw,bytes(f.id));
    assert.equal(binding[method]?.mode,'query');
    calls[method]=(calls[method]??0)+1;
    const response = await ctx.pic.queryCall({canisterId,sender,method,arg});
    payload.sent += arg.byteLength;
    payload.received += response.byteLength;
    return response;
  }
  return {settings:{registry,registryWire,poolWire,query},calls,payload};
}

async function compare(ctx,f) {
  const {creation} = f;
  const owner = bytes(ctx.sender);
  const direct = transport(ctx,f,ctx.sender), overview = transport(ctx,f,ctx.sender);
  const discovery = createDiscovery(direct.settings);
  const market = await f.pool('metadata');
  const records = (await f.govern('growth_capacity')).records;
  const positions = [];
  let cursor = null;
  do {
    const page = await discovery.holdings({creation},owner,{limit:8,cursor});
    assert.equal(page.revision,market.records);
    positions.push(...page.positions);
    cursor = page.next;
  } while (cursor);
  const progress = [];
  const view = await createIncomeReader(overview.settings).scan(owner,creation,{
    onProgress:step=>progress.push(step)
  });
  assert.deepEqual(progress,[{examined:32,total:33},{examined:33,total:33}]);
  assert.deepEqual([view.owner,view.registry,view.pool,view.creation,view.phase,view.records,view.revision],
    [owner,bytes(ctx.canisterId),bytes(f.id),creation,'active',records,market.records]);
  assert.deepEqual([view.rows.length,positions.length],[33,33]);
  assert.deepEqual(view.fees,f.tokens.map(token=>token.fee));
  const [fee0,fee1] = view.fees;
  for (const [i,p] of positions.entries()) {
    const r = view.rows[i];
    assert.deepEqual([r.id,r.lower,r.upper,r.liquidity,r.principal,r.income],
      [p.id,p.lower,p.upper,limbs(p.liquidity),pair(p,'principal'),pair(p,'income')]);
    assert.deepEqual(r.income,i===0 ? [46n,41n] : i===32 ? [2n,2n] : [0n,0n]);
  }
  assert.deepEqual(view.principal,sum(positions,'principal'));
  assert.deepEqual(view.income,sum(positions,'income'));
  assert.deepEqual(view.estimate,[
    {gross:48n,fee:fee0,wallet:46n-fee0,available:2n},
    {gross:43n,fee:fee1,wallet:41n-fee1,available:2n},
  ]);
  assert.deepEqual(await f.pool('metadata'),market);
  assert.equal((await f.govern('growth_capacity')).records,records);
  const count = t=>Object.values(t.calls).reduce((a,b)=>a+b,0);
  assert.equal(direct.calls.position,33);
  assert.equal(overview.calls.position_page,2);
  assert.deepEqual([count(direct),count(overview)],[63,14]);
  return {view,requests:{direct:count(direct),overview:count(overview),
    payloadBytes:{direct:direct.payload,overview:overview.payload},
    byMethod:{direct:direct.calls,overview:overview.calls}}};
}

// Inject the change after a page already holds the income-bearing ID.
// Even a complete prefix must never become a valid portfolio on its own.
async function interrupt(ctx,f) {
  const {creation} = f, owner = bytes(ctx.sender);
  const {settings} = transport(ctx,f,ctx.sender);
  const changed = transport(ctx,f,beneficiary);
  await assert.rejects(createIncomeReader(changed.settings).scan(owner,creation),{code:'changed'});
  // Two empty accounts have the same ID list. The closing owner_activity
  // read still has to identify the selected signer.
  await assert.rejects(createIncomeReader(changed.settings).scan(
    bytes(named('income/other-empty')),creation),{code:'identity'});
  let cancelled = false;
  const reader = createIncomeReader(settings);
  await assert.rejects(reader.scan(owner,creation,{onProgress:({examined})=>{
    if (examined===32) {
      cancelled=true;
      reader.cancel();
    }
  }}),{code:'cancelled'});
  assert.ok(cancelled);
  const empty = await createIncomeReader(changed.settings).scan(bytes(beneficiary),creation);
  assert.deepEqual([empty.rows,empty.principal,empty.income],[[],[0n,0n],[0n,0n]]);
  for (const effect of ['lost','transfer']) {
    let pages = 0, transferred = false;
    const query = async (id,name,arg)=>{
      if (name==='position_page' && ++pages===2) {
        if (effect==='lost') throw Error('Fixture lost the second page');
        const cmd = f.command(38n,TRANSFER,1n,{other:bytes(beneficiary)});
        assert.equal(await f.pool('liquidity',cmd),0);
        transferred=true;
      }
      return settings.query(id,name,arg);
    };
    await assert.rejects(createIncomeReader({...settings,query}).scan(owner,creation),
      {code:effect==='lost' ? 'incomplete' : 'changed'});
    assert.deepEqual([pages,transferred],[2,effect==='transfer']);
  }
  assert.deepEqual((await f.pool('position',1n)).owner,bytes(beneficiary));
}

async function claim(ctx,f,desk,owner,id,row,hold) {
  const {pic} = ctx;
  const [,right] = f.tokens;
  const wallet = ()=>Promise.all(f.tokens.map(t=>t.balance(owner)));
  const heights = ()=>Promise.all(f.tokens.map(height));
  const before = await wallet(), tips = await heights();
  const available = pair(await desk('balances'),'available');
  const cmd = f.command(id,CLAIM,row.id,{minimum0:row.income[0],minimum1:row.income[1]});
  let reserved = 0n;
  if (hold) {
    // A cached fee can be stale. Successful payment on the first ledger
    // must not lead the reader to count a refused second leg as paid.
    await right.admin.set_fee(right.fee+1n);
    try {
      assert.equal(await desk('liquidity',cmd),0);
      const pending = await waitFor(pic,desk,id,r=>r.output.state===PAID && r.refund.state===HELD);
      reserved = (await desk('balances')).reserved1;
      assert.deepEqual([pending.settled,pending.refund.block,reserved],[false,null,row.income[1]]);
      assert.deepEqual(await wallet(),[before[0]+row.estimate[0].wallet,before[1]]);
      assert.deepEqual(await heights(),[tips[0]+1n,tips[1]]);
      const refresh = await createIncomeReader(transport(ctx,f,owner).settings).scan(bytes(owner),f.creation);
      assert.deepEqual(refresh.income,[0n,0n]);
      assert.deepEqual(refresh.balances,{available,reserved:[0n,41n],pendingFunding:0});
    } finally {
      await right.admin.set_fee(right.fee);
    }
    assert.equal(await desk('resume',id),true);
  } else {
    assert.equal(await desk('liquidity',cmd),0);
  }
  const op = await waitFor(pic,desk,id);
  const legs = [op.output,op.refund];
  for (const [i,leg] of legs.entries()) {
    const {gross,fee,wallet,available} = row.estimate[i];
    assert.equal(gross,row.income[i]);
    assert.deepEqual([leg.gross,leg.state,leg.block],[gross,hold ? PAID : DUST,hold ? {some:tips[i]} : null]);
    assert.deepEqual([fee,wallet,available],hold
      ? [f.tokens[i].fee,gross-f.tokens[i].fee,0n] : [0n,0n,gross]);
    if (hold) assert.equal(leg.fee,f.tokens[i].fee);
  }
  const expectWallet = before.map((n,i)=>n+row.estimate[i].wallet);
  const expectAvailable = available.map((n,i)=>n+row.estimate[i].available);
  const expectTips = tips.map(n=>n+(hold ? 1n : 0n));
  const verify = async ()=>{
    const balances = await desk('balances');
    assert.deepEqual(await heights(),expectTips);
    assert.deepEqual(await wallet(),expectWallet);
    assert.deepEqual(pair(balances,'available'),expectAvailable);
    assert.deepEqual(pair(balances,'reserved'),[0n,0n]);
    const p = await desk('position',row.id);
    assert.deepEqual([limbs(p.liquidity),pair(p,'principal'),pair(p,'income')],
      [row.liquidity,row.principal,[0n,0n]]);
  };
  await verify();
  // Same request and a fresh zero-income claim must both leave balances
  // unchanged. The original receipt and its ledger blocks remain visible.
  assert.equal(await desk('liquidity',cmd),0);
  assert.deepEqual(await desk('operation',id),op);
  assert.equal(await desk('liquidity',f.command(id+1n,CLAIM,row.id)),0);
  const again = await waitFor(pic,desk,id+1n);
  assert.deepEqual([again.output.gross,again.refund.gross],[0n,0n]);
  await pic.tick(8);
  await verify();
  return {position:row.id,reserved,blocks:legs.map(l=>l.block?.some??null),
    wallet:expectWallet.map((n,i)=>n-before[i]),available:expectAvailable.map((n,i)=>n-available[i])};
}

export async function seed(ctx) {
  const f = await market(ctx);
  const {creation} = f;
  const {view,requests} = await compare(ctx,f);
  await interrupt(ctx,f);
  const scan = owner=>createIncomeReader(transport(ctx,f,owner).settings).scan(bytes(owner),creation);
  const old = await scan(ctx.sender), next = await scan(beneficiary);
  assert.deepEqual([old.revision===next.revision,old.revision>view.revision],[true,true]);
  assert.deepEqual(old.rows,view.rows.slice(1));
  assert.deepEqual(next.rows,[view.rows[0]]);
  assert.deepEqual([old.income,next.income],[[2n,2n],[46n,41n]]);
  const paid = await claim(ctx,f,f.recipient,beneficiary,1n,next.rows[0],true);
  assert.equal(await f.govern('retire',creation),true);
  const retired = await scan(ctx.sender);
  assert.equal(retired.phase,'retired');
  assert.deepEqual(retired.rows,old.rows);
  const dust = await claim(ctx,f,f.pool,ctx.sender,39n,retired.rows.at(-1),false);
  const end = await scan(ctx.sender);
  assert.deepEqual([end.phase,end.rows.length,end.principal,end.income],
    ['retired',32,old.principal,[0n,0n]]);
  const fresh = await scan(beneficiary);
  assert.deepEqual([fresh.income,fresh.balances.reserved],[[0n,0n],[0n,0n]]);
  assert.deepEqual(end.balances.available,retired.balances.available.map(n=>n+2n));
  assert.deepEqual(end.balances.reserved,[0n,0n]);
  console.log('INCOME_EVIDENCE '+JSON.stringify({
    registryHash,poolHash,ledgerHash,creation,positions:view.rows.length,requests,
    principal:view.principal,income:view.income,fees:view.fees,estimate:view.estimate,
    rejected:['wrong-signer','cancelled','lost-page','transfer'],
    afterTransfer:[old.rows.length,next.rows.length],paid,dust,retired:end.phase,
    replay:true,secondClaim:true,
  },(_,v)=>typeof v==='bigint'?String(v):v));
}
