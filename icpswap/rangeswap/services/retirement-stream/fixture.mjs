// DTO generator for scale and fault injection. No rows are saved between
// requests, no ledger is called and there is no claim of reachable workload.
import {Principal} from '@icp-sdk/core/principal';

const bytes=n=>Uint8Array.of(n>>8,n&255,1);
const name=p=>Principal.fromUint8Array(p).toText();
const pair=[bytes(5011),bytes(5012)].sort((a,b)=>name(a)<name(b)?-1:1);
const [ledger0,ledger1]=pair;
const [pool,registry,creator,controller,receiver]=[5100,5101,5102,5103,5104].map(bytes);
const absent=asset=>({asset,state:0,gross:0n,fee:0n,block:null});
const payment=(state,gross,block=null)=>({asset:0,state,gross,fee:2n,block});

export function generated({owners=4,operations=21,positions=3,pending=1}={}) {
  const who=i=>bytes(1+i%owners);
  const number=i=>BigInt(Math.floor(i/owners)+1);
  const revision=BigInt(3*operations+100),version=revision+100n,creation=1n;
  const scope={pool:name(pool),registry:name(registry),creation,creator:name(creator),ledgers:pair.map(name),
    controller:name(controller),controllers:[name(controller)],version,revision,
    tier:3000,spacing:60,network:'c'.repeat(64),wasm:'d'.repeat(64)};
  const total=owners+operations+positions;
  const inventory=BigInt(owners*14-pending*8);
  const assets={ledger0,ledger1,fee0:2n,fee1:3n,inventory0:inventory,inventory1:0n};
  const policy={registry,creation,protocol0:1n,protocol1:0n,receiver};
  const header={pool,...policy,...assets,revision,owner_count:BigInt(owners),operation_count:BigInt(operations),
    position_count:BigInt(positions),can_clear:false};
  const health={retired:true,version,epoch:1n,mode:1,records:revision,users:owners,user_slots:4096,
    admissions:operations,pending_operations:pending,totals:pending?[{
      asset:0,funding:false,state:2,count:pending,gross:BigInt(8*pending)}]:[]};
  const limits={version,mode:1,positions,max_positions:10_000,foreign_limit:128,foreign_used:0,
    staged_limit_per_asset:65536,staged0_used:0,staged1_used:1};
  const terms={...policy,creator,epoch:1n,retired:true,orders:false,can_deposit:false,fee_ppm:3000,spacing:60};
  const meta={...assets,records:revision,mode:1};
  const stats={pages:0,lastStart:null,lastSize:null,lastPosition:null,terminal:0};
  function user(i) {
    const owner=who(i);
    const latest=operations-1-((operations-1-i)%owners);
    return {owner,staging:[owner.length,...owner,...Array(28).fill(0)],high:number(latest),
      available0:2n,available1:0n,reserved0:latest>=operations-pending?8n:0n,reserved1:0n,
      pending_funding:0,can_exit:true};
  }
  function operation(i) {
    const common={id:number(i),owner:who(i),position:0n,order:0n};
    if (i<owners) return {...common,route:4,decision:5,settled:true,
      funding:payment(4,18n,{some:BigInt(i)}),output:absent(1),refund:absent(0)};
    if (i>=operations-pending) return {...common,route:5,decision:6,settled:false,
      funding:absent(0),output:payment(2,8n),refund:absent(0)};
    return {...common,position:1n,route:6,decision:7,settled:true,
      funding:absent(1),output:absent(0),refund:absent(1)};
  }
  function position(i) {
    const key=BigInt(i+1);
    stats.lastPosition=key;
    return {owner:who(i),id:key,liquidity:[1000n,0n],order:i%2?0n:key,state:i%2?0:7,owed0:1n,owed1:0n};
  }
  function inventoryPage(c,rev,cursor,limit) {
    if (c!==creation || rev!==revision || limit!==16) throw new Error('Unpinned page');
    const start=Number(cursor),end=Math.min(start+limit,total);
    if(start>total) throw new Error('Bad cursor');
    const p={...header,owners:[],operations:[],positions:[],next:end===total?null:{some:BigInt(end)}};
    for(let i=start;i<end;i++) {
      if(i<owners) p.owners.push(user(i));
      else if(i<owners+operations) p.operations.push(operation(i-owners));
      else p.positions.push(position(i-owners-operations));
    }
    if(start===total) ++stats.terminal;
    else {
      ++stats.pages;
      stats.lastStart=start;
      stats.lastSize=end-start;
    }
    return {some:p};
  }
  function openRows(cursor,limit) {
    const start=Math.max(operations-pending,cursor),rows=[];
    for (let i=start;i<Math.min(start+limit,operations);i++) {
      const row=operation(i);
      row.output.state=3;
      rows.push({...row,cursor:i+1});
    }
    return rows;
  }
  function recovery(offset) {
    if (offset<128) return {version,next:{some:offset+32},open:[]};
    return {version,next:null,open:[{owner:who(0),ledger:ledger1,paired:true,
      status:{state:2,code:0,id:1n,gross:77n,fee:3n,block:null}}]};
  }
  const sources={operator_health:()=>health,operator_limits:()=>limits,metadata:()=>meta,pool_terms:()=>terms,
    retirement_inventory:inventoryPage,open_obligations:openRows,recovery_obligations:recovery};
  const client={network:scope.network,wasm:scope.wasm,principal:scope.controller,canisterId:scope.pool,
    status:async()=>({pool:scope.pool,running:true,version,wasm:scope.wasm,controllers:[scope.controller]}),
    async query(method,...args){return {pool:scope.pool,value:sources[method](...args)};}};
  return {scope,client,stats,header,sources,health,meta,terms,limits};
}
