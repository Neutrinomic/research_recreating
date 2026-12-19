// Read-only PocketIC adapter for test/fixture/index-ng.did. All amounts,
// timestamps and block IDs remain exact. A query never completes a payment.
import {IDL} from '@icp-sdk/core/candid';

const {Nat, Nat64, Opt, Principal, Record, Text, Vec, Variant, Tuple} = IDL;
const blob=Vec(IDL.Nat8), account=Record({owner:Principal,subaccount:Opt(blob)});
const common={amount:Nat, created_at_time:Opt(Nat64)};
const regular={...common, fee:Opt(Nat), memo:Opt(blob)};
const authorized={...common, caller:Opt(Principal), mthd:Opt(Text), reason:Opt(Text)};
const kinds={
  mint:Opt(Record({...regular,to:account})),
  burn:Opt(Record({...regular,from:account,spender:Opt(account)})),
  transfer:Opt(Record({...regular,from:account,to:account,spender:Opt(account)})),
  approve:Opt(Record({...regular,from:account,spender:account,expires_at:Opt(Nat64),expected_allowance:Opt(Nat)})),
  authorized_mint:Opt(Record({...authorized,to:account})),
  authorized_burn:Opt(Record({...authorized,from:account})),
  fee_collector:Opt(Record({caller:Opt(Principal),fee_collector:Opt(account),ts:Opt(Nat64),mthd:Opt(Text)})),
};
const tx=Record({id:Nat,transaction:Record({timestamp:Nat64,kind:Text,...kinds})});
const page=Record({balance:Nat,transactions:Vec(tx),oldest_tx_id:Opt(Nat)});
const value=IDL.Rec();
value.fill(Variant({Blob:blob,Text,Nat,Nat64,Int:IDL.Int,Array:Vec(value),Map:Vec(Tuple(Text,value))}));
const range=Record({start:Nat,length:Nat});
const indexResult=Variant({Ok:Principal,Err:Variant({IndexPrincipalNotSet:IDL.Null,
  GenericError:Record({error_code:Nat,description:Text})})});
const upper=(1n<<64n)-1n;
function bounded(n) {
  if(typeof n!=='bigint'||n<0n||n>upper) throw Error('Use an unsigned 64-bit integer.');
  return n;
}
function sub(bytes) {
  if(bytes==null) return [];
  if(!(bytes instanceof Uint8Array)||bytes.length!==32) throw Error('A subaccount needs 32 bytes.');
  return [bytes];
}
const same=(a,b)=>a?.toText()===b?.toText();
const hex=x=>Buffer.from(x).toString('hex');
const optional=n=>n==null?[]:[bounded(n)];
export function walletIndex(pic,{token,index}) {
  async function read(id,method,result,type,arg) {
    if(!id) throw Error('No pinned CIV index.');
    const reply=await pic.queryCall({canisterId:id,method,arg:type?IDL.encode([type],[arg]):IDL.encode([],[])});
    return IDL.decode([result],new Uint8Array(reply))[0];
  }
  const status=async()=> (await read(index,'status',Record({num_blocks_synced:Nat}))).num_blocks_synced;
  const length=async()=> (await read(token,'icrc3_get_blocks',Record({log_length:Nat}),Vec(range),[])).log_length;
  const balance=(id,owner,bytes)=>read(id,'icrc1_balance_of',Nat,account,{owner,subaccount:sub(bytes)});
  const ledgerId=()=>read(index,'ledger_id',Principal);
  const indexId=async()=> (await read(token,'icrc106_get_index_principal',indexResult)).Ok;
  const bound=async()=>!!index && same(await indexId(),index) && same(await ledgerId(),token);
  async function transactions(owner,{bytes,before,limit=20n}={}) {
    const reply=await read(index,'get_account_transactions',Variant({Ok:page,Err:Record({message:Text})}),
      Record({account,start:Opt(Nat),max_results:Nat}),
      {account:{owner,subaccount:sub(bytes)},start:optional(before),max_results:bounded(limit)});
    if(!reply.Ok) throw Error('Index refused this transaction page.');
    const {balance,oldest_tx_id:[oldest],transactions:rows}=reply.Ok;
    if(BigInt(rows.length)>limit) throw Error('Too many transactions returned.');
    let cursor=before;
    for(const {id,transaction:t} of rows) {
      if((cursor!=null && id>=cursor)||oldest==null||id<oldest) throw Error('Invalid transaction order.');
      const [kind,...excess]=Object.keys(kinds).filter(k=>t[k].length);
      const code={authorized_mint:"122mint",authorized_burn:"122burn",fee_collector:"107feecol"}[kind]??kind;
      if(!kind || excess.length || t.kind!==code) throw Error('Unsupported transaction kind.');
      const op=t[kind][0];
      if(![op.from,op.to,op.fee_collector?.[0]].some(a=>a && same(a.owner,owner) &&
          hex(a.subaccount[0]??Buffer.alloc(32))===hex(bytes??Buffer.alloc(32)))) {
        throw Error('Index returned a different account.');
      }
      cursor=id;
    }
    const next=rows.length && cursor>oldest ? cursor : null;
    if(limit && !rows.length && oldest!=null && (before==null||before>oldest))
      throw Error('Incomplete transaction page.');
    return {balance,oldest,rows,next};
  }
  async function subaccounts(owner,after) {
    const rows=await read(index,'list_subaccounts',Vec(blob),Record({owner:Principal,start:Opt(blob)}),
      {owner,start:sub(after)});
    let cursor=after;
    for(const bytes of rows) {
      if(bytes.length!==32 || (cursor && hex(cursor)>=hex(bytes))) throw Error('Invalid subaccount order.');
      cursor=bytes;
    }
    return rows;
  }
  // Check both bindings around the read. A changed binding discards all
  // index data. A failed lookup can never appear as an empty wallet.
  async function observe(owner,options={}) {
    const {bytes,before,limit,listing=false,after}=options;
    optional(before); optional(limit); sub(bytes); sub(after);
    const live=await balance(token,owner,bytes).catch(()=>null);
    if(!index) return {state:'unindexed',live};
    if(live===null) return {state:'ledger unavailable',live};
    try {
      if(!await bound()) return {state:'binding mismatch',live};
      const start=await length(), synced=await status();
      const items=listing ? {accounts:await subaccounts(owner,after)}
        : await transactions(owner,{bytes,before,limit});
      const indexed=await balance(index,owner,bytes);
      const current=await balance(token,owner,bytes);
      const end=await length(), completed=await status();
      if(!await bound()) return {state:'binding mismatch',live:current};
      const report={live:current,synced:completed,length:end};
      if(start!==end || synced!==completed || live!==current) return {...report,state:'changed during read'};
      if(completed>end || (!listing && (indexed!==items.balance ||
        items.rows.some(row=>row.id>=completed) || items.oldest>=completed))) return {...report,state:'inconsistent'};
      if(completed<end) return {...report,state:'behind',...items};
      if(indexed!==current) return {...report,state:'inconsistent'};
      return {...report,state:'synchronized',...items};
    } catch {
      return {state:'history unavailable',live};
    }
  }
  return {
    observe,transactions,subaccounts,status,length,indexId,ledgerId,bound,
    indexedBalance:(owner,bytes)=>balance(index,owner,bytes),
    archives:from=>read(token,'icrc3_get_archives',Vec(Record({canister_id:Principal,start:Nat,end:Nat})),
      Record({from:Opt(Principal)}),{from:from?[from]:[]}),
    blocks:(start,count)=>read(index,'get_blocks',Record({chain_length:Nat64,blocks:Vec(value)}),
      range,{start:bounded(start),length:bounded(count)}),
    collectors:async()=> (await read(index,'get_fee_collectors_ranges',
      Record({ranges:Vec(Tuple(account,Vec(Tuple(Nat,Nat))))}))).ranges,
  };
}

export const indexHelp=[
  'directory                   Show the configured roles, CIV index and ledger archive ranges',
  'history MEMBER [BEFORE] [SUBACCOUNT]   Wallet transfers, newest first. Use - for the latest.',
  'stake_history ID [BEFORE]   Show a neuron account. Pending maturity is separate.',
  'subaccounts MEMBER [AFTER]  List up to 20 known subaccounts in byte order.',
  'Use the exact last block ID or 64-digit subaccount to resume. Refresh for new activity.',
].join('\n');

export async function showIndex(env,actor,op,args,{who,fmt,uint,subaccount}) {
  const {config:c,pic,call}=env;
  const api=walletIndex(pic,c);
  const read=(...args)=>call('governance',actor,...args);
  const render=p=>p.toText();
  const addr=a=>render(a.owner)+(a.subaccount[0]?' / '+hex(a.subaccount[0]):'');
  const bytes=text=>text===undefined?undefined:Uint8Array.from(subaccount(text).some);
  const list=op==='subaccounts',stake=op==='stake_history';
  const [target,cursor,sub]=args;
  if(op==='directory'?args.length:!target || args.length>(list||stake?2:3))
    throw Error('Check the history command in help. No action taken.');
  const directory=await call('root',actor,'list_sns_canisters');
  for(const name of ['root','swap','governance','ledger','icp']) {
    const expected=c[name==='ledger'?'token':name];
    if(hex(directory[name])!==hex(expected.toUint8Array())) throw Error('Civic service directory mismatch.');
  }
  if((directory.index ? hex(directory.index.some):null)!==(c.index?hex(c.index.toUint8Array()):null))
    throw Error('CIV index directory mismatch.');
  if(op==='directory') {
    for(const name of ['root','swap','governance','token','icp','index'])
      console.log(name+'   '+(c[name]?render(c[name]):'no configured index'));
    for(const app of c.apps) console.log('Registered app   '+render(app));
    const ranges=await api.archives();
    if(!ranges.length) console.log('The CIV ledger currently lists no archives.');
    for(const r of ranges) console.log('CIV archive   '+render(r.canister_id)+'   '+r.start+'–'+r.end);
    return;
  }
  const owner=stake?c.governance:who(target);
  const accountBytes=stake?(await read('neuron_account',uint(target)))?.some:bytes(sub);
  if(stake && !accountBytes) throw Error('No confirmed staking account for that neuron.');
  const options=list?{listing:true,after:bytes(cursor)}:{
    bytes:stake?Uint8Array.from(accountBytes):accountBytes,
    before:cursor===undefined || cursor==='-'?undefined:uint(cursor),
  };
  const page=await api.observe(owner,options);
  console.log((stake?'Neuron '+target:'Member '+target)+'   '+render(owner)+
    (accountBytes?' / '+hex(accountBytes):' / default'));
  console.log('CIV ledger balance   '+(page.live===null?'unavailable':fmt(page.live))+
    '   History '+page.state+(page.length!=null?'   '+page.synced+' of '+page.length+' blocks':''));
  if(page.state!=='synchronized')
    console.log('History may be incomplete. Check the payment ID and ledger receipt before sending again.');
  if(page.accounts) {
    for(const s of page.accounts.slice(0,20)) console.log(hex(s)+(s.every(b=>b===0)?'   default':''));
    if(!page.accounts.length) console.log('No indexed subaccounts on this page.');
    if(page.accounts.length>20) console.log('Continue with subaccounts '+target+' '+hex(page.accounts[19]));
    return;
  }
  if(!page.rows) return;
  if(!page.rows.length) console.log('No indexed transactions on this page.');
  for(const {id,transaction:t} of page.rows) {
    const kind=Object.keys(kinds).find(k=>t[k].length), entry=t[kind][0];
    const fields=['Block '+id,kind.replaceAll('_',' '),'ledger time '+t.timestamp+' ns'];
    if(entry.amount!=null) fields.push((kind==='approve'?'allowance ':'')+fmt(entry.amount)+' CIV');
    if(entry.fee?.length) fields.push('fee '+fmt(entry.fee[0]));
    if(entry.from) fields.push('from '+addr(entry.from));
    if(entry.to) fields.push('to '+addr(entry.to));
    const spender=kind==='approve'?entry.spender:entry.spender?.[0];
    if(spender) fields.push('spender '+addr(spender));
    if(entry.created_at_time?.length) fields.push('requested '+entry.created_at_time[0]+' ns');
    if(entry.memo?.length) fields.push('memo '+hex(entry.memo[0]));
    console.log(fields.join('   '));
  }
  if(page.next!==null) console.log('Continue with '+op+' '+target+' '+page.next+(sub?' '+sub:''));
}
