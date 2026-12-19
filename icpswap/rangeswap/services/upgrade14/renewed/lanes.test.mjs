import assert from 'node:assert/strict';
import test from 'node:test';
import {indexTransactions,key,ownerRenewals,protectedAttempts} from './lanes.mjs';

const owner=Uint8Array.of(7,1), other=Uint8Array.of(8,1);
const identity={ledger0:Uint8Array.of(10,1),ledger1:Uint8Array.of(11,1)};
const metadata={fee0:2n,fee1:3n};
const cooldown=900_000_000_000n;
const matches=(actual,expected,name)=>{
  for(const [k,v] of Object.entries(expected)) assert.deepEqual(actual[k],v,name+'.'+k);
};
const empty={state:0,gross:0n,fee:0n,block:null,execution:null};
const leg=({execution,...status})=>status;

function record(transaction,id,zero_for_one,paid) {
  const asset=zero_for_one ? 0 : 1, fee=metadata['fee'+asset];
  const created=200n+(id-1n)*cooldown;
  const output={state:paid?4:5,gross:100n,fee,execution:{some:99n},block:paid?{some:0n}:null};
  const status={id,zero_for_one,requested:100n,partial:false,minimum:0n,settled:true,decision:6,
    used:0n,gross:0n,fee:0n,tick:20,route:7,subaccount:[],expires:created+1n,
    funding:{...empty},output,refund:{...empty}};
  const {settled,...terms}=status;
  const memo=paid?[...Buffer.from('rsxswap1'),0,0,0,0,0,0,0,Number(id),
    0,transaction-1,1,7,0,0,0,0]:[];
  const row={...terms,owner,created,...metadata,liquidity:null,residual:0n,
    funding:leg(empty),refund:leg(empty),output:{...leg(output),asset,fee_refusals:0,sent_at:created,
      net:paid?100n-fee:0n,kept:paid?0n:100n,memo}};
  return {transaction,record:row,status};
}

function sample() {
  const entries=[record(4,1n,true,false),record(5,1n,false,true),record(6,2n,true,true)];
  const ordinary=[true,false].map((zero_for_one,i)=>({transaction:i+2,
    operation:{created:99n,status:{id:BigInt(i+2),route:5,zero_for_one,settled:true,
      output:{gross:100n,state:5}}}}));
  const capacities=[2,1].map((n,i)=>({reason:'below_fee',next:BigInt(n+1),protected_remaining:8-n,
    shared_remaining:65536,retry_at:200n+BigInt(n)*cooldown,available:0n,reserved:0n,pending:0,
    positions:0,ledger:identity['ledger'+i],...metadata,epoch:18n,attempts:0}));
  const context={identity,metadata,health:{admissions:7,epoch:18n}};
  const balances={available0:0n,available1:0n,reserved0:0n,reserved1:0n};
  const open=[{cursor:7,owner:other,id:1n}];
  async function check() {
    // Deliberately settle out of order. Both ledgers have a valid block zero.
    const rows=[...entries].reverse().concat([1,2,3].map(transaction=>
      ({transaction,record:{id:BigInt(transaction),route:transaction===1?4:5,owner}})));
    const {indexed,shared}=indexTransactions({rows,open},context.health.admissions);
    assert.equal(indexed.get(key(owner,1n)).transaction,1);
    assert.equal(indexed.get(key(other,1n)).settled,false);
    const read=async(name,zero,id)=>{
      if(name==='renewal_capacity') return capacities[zero?0:1];
      assert.equal(name,'renewal_status');
      return entries.find(e=>e.record.zero_for_one===zero && e.record.id===id).status;
    };
    const result=await ownerRenewals(read,context,owner,balances,0,ordinary,indexed,shared,matches);
    assert.equal(indexed.size,4,'missing request owner');
    return result;
  }
  return {entries,ordinary,capacities,context,balances,open,check};
}

test('overlapping IDs, reverse settlement, retained Takt executions and two ledger block zeros',async ()=>{
  const {check,entries,capacities}=sample();
  const result=await check();
  assert.deepEqual(result.renewals.map(r=>r.transaction),[4,5,6]);
  assert.deepEqual(result.renewals.map(r=>r.operation.status),entries.map(r=>r.status));
  assert.deepEqual(result.capacities,capacities.map(({epoch,reason,...fields})=>fields));
});

for(const [name,change,error] of [
  ['slot alias',s=>s.open[0].cursor=5,/duplicate or invalid slot/],
  ['lane alias',s=>s.entries[1].record.zero_for_one=true,/duplicate owner request/],
  ['incomplete coverage',s=>s.context.health.admissions++,/incomplete slot cover/],
  ['premature send',s=>s.entries[0].record.output.sent_at--,/dispatch time/],
  ['wrong direction',s=>s.entries[1].status.zero_for_one=true,/renewal terms.zero_for_one/],
  ['missing renewal status',s=>s.entries[1].status.id=0n,/renewal terms.id/],
  ['request gap',s=>s.entries[2].record.id=3n,/missing completed renewal/],
  ['hidden last withdrawal',s=>Object.assign(s.capacities[0],
    {next:2n,protected_remaining:7,retry_at:200n+cooldown,available:100n}),/renewal capacity.available/],
  ['unset release',s=>s.ordinary[0].operation.status.output.state=4,/needs released/],
  ['time skipped',s=>s.entries[2].record.created--,/renewal time/],
  ['pending',s=>s.entries[1].status.settled=false,/unfinished renewal/],
  ['unresolved',s=>s.entries[1].status.output.state=s.entries[1].record.output.state=3,/disposition/],
  ['different archived block',s=>s.entries[1].record.output.block={some:1n},/renewal output.block/],
  ['partial',s=>s.entries[2].status.partial=true,/renewal terms.partial/],
  ['wrong memo type',s=>s.entries[1].record.output.memo=Uint8Array.from(s.entries[1].record.output.memo),/memo/],
  ['wrong slot in memo',s=>s.entries[1].record.output.memo[17]++,/memo/],
  ['wrong leg in memo',s=>s.entries[1].record.output.memo[18]++,/memo/],
  ['missing retained credit',s=>s.entries[0].record.output.kept--,/payout.kept/],
  ['incorrect paid amount',s=>s.entries[1].record.output.net--,/payout.net/],
  ['fee mismatch',s=>s.entries[1].record.fee1++,/payout.fee/],
  ['wrong ledger',s=>s.capacities[1].ledger=identity.ledger0,/capacity.ledger/],
  ['incorrect protected capacity',s=>s.capacities[0].protected_remaining--,/capacity.protected_remaining/],
  ['incorrect shared capacity',s=>s.capacities[1].shared_remaining--,/capacity.shared_remaining/],
  ['attempt restored',s=>s.capacities[1].attempts++,/unused protected attempts/],
  ['epoch changed',s=>s.capacities[1].epoch--,/renewal epoch/],
  ['wrong cooldown',s=>s.capacities[1].retry_at--,/renewal cooldown/],
  ['paid but still credited',s=>s.balances.available0=s.capacities[0].available=100n,/final balance/],
]) test('reject '+name,async ()=>{
  const s=sample();
  change(s);
  await assert.rejects(s.check(),error);
});

test('only renewals after the eighth in each lane draw from shared capacity',()=>{
  const rows=[];
  for(const zero_for_one of [true,false]) {
    for(let id=1n;id<=10n;id++) rows.push({transaction:rows.length+1,record:{id,owner,route:7,zero_for_one}});
  }
  rows.push({transaction:21,record:{owner,id:(1n<<64n)-1n,route:5}});
  assert.equal(indexTransactions({rows,open:[]},21).shared,65532);
});

test('spent protected attempts need enough post-prefix withdrawals per asset',()=>{
  const row=(transaction,route=5,zero_for_one=true)=>({transaction,operation:{status:{route,zero_for_one}}});
  const rows=[row(32768),row(32769,4),row(32770,5,false)];
  const caps=[{attempts:0},{attempts:7}];
  for(let i=1;i<=8;i++) {
    assert.throws(()=>protectedAttempts(rows,caps),/protected withdrawal/);
    rows.push(row(32770+i));
  }
  assert.deepEqual(protectedAttempts(rows,caps),[0,7]);
  assert.throws(()=>protectedAttempts(rows,caps.reverse()),/protected withdrawal/);
});
