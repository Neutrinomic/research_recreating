// Fixed-supply, fresh local installations only, with the local PocketIC harness.
// Each prompt runs one command. Never share an agent with an external network.
import assert from 'node:assert/strict';
import {openSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {ReadStream} from 'node:tty';
import {createInterface} from 'node:readline';
import {IDL} from '@icp-sdk/core/candid';
import {Principal} from '@icp-sdk/core/principal';
import {launchArgs,setup,DAY,UNIT} from './harness.mjs';
import {key,subaccount} from './launch.mjs';
export {args} from './harness.mjs';

const fmt=n=>(n/UNIT)+'.'+(n%UNIT).toString().padStart(8,'0').replace(/0{0,7}$/,'');
const parse=s=>{
  if(!/^(0|[1-9]\d?)(\.\d{1,8})?$/.test(s)) throw Error('Use decimal ICP with up to eight places.');
  const [whole,fraction='']=s.split('.');
  return BigInt(whole)*UNIT+BigInt(fraction.padEnd(8,'0'));
};
function plain(value) {
  if(ArrayBuffer.isView(value)) return Array.from(value);
  if(Array.isArray(value)) return value.map(plain);
  if(value===null||typeof value!=='object') return value;
  return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,plain(v)]));
}

const fixed=Principal.selfAuthenticating(new TextEncoder().encode('civic-local-unused-mint'));
const account=IDL.Record({owner:IDL.Principal,subaccount:IDL.Opt(IDL.Vec(IDL.Nat8))});
async function checkIssuer(pic,canisterId) {
  const blob=await pic.queryCall({canisterId,method:'icrc1_minting_account',arg:IDL.encode([],[])});
  const [[mint]]=IDL.decode([IDL.Opt(account)],blob);
  if(!mint||key(mint.owner)!==key(fixed)||mint.subaccount.length) throw Error('Unexpected test ledger issuer.');
}
async function checkLaunch(env,image) {
  const {pic,call,outsider,config:c}=env;
  const [launch]=launchArgs(image,c);
  if(!launch.origins?.length || image.wire.seed_neurons) throw Error('Choose a fresh ordinary custody build.');
  const rates={round_duration_seconds:DAY,reward_rate_transition_duration_seconds:0n,
    initial_reward_rate_basis_points:0n,final_reward_rate_basis_points:0n};
  for(const name of ['governance','swap','root']) {
    assert.equal(await call(name,outsider,'role'),name,'Unexpected Civic role');
    assert.deepEqual(plain(await call(name,outsider,'config')),plain(launch.config),'Unexpected sale terms');
    assert.deepEqual(plain(await call(name,outsider,'reward_parameters')),rates,'Unexpected reward policy');
    assert.deepEqual(plain(await call(name,outsider,'custody_origins')),plain({some:launch.origins}),'Mixed app origins');
  }
  for(const ledger of [c.icp,c.token]) await checkIssuer(pic,ledger);
  assert.equal(c.apps.length,1);
  assert.equal((await call('root',outsider,'app_custody',env.app))?.some?.status,'Secured','Check app custody');
  assert.deepEqual((await pic.getControllers(env.app)).map(key),[key(c.root)],'Check controllers');
  assert.equal(key(await env.status()),createHash('sha256').update(env.wasm).digest('hex'),'Check app image');
}

const help=tickets=>[
  'open        Verify the three roles, app, issuers and terms. Open the local sale.',
  'use 1       Choose buyer 1 to 4. Each has a separate wallet and escrow.',
  'show        Read wallet, deposit, accepted bid, refund and stake.',
  ...(tickets?[
    'ticket 1    Request a minimum increase of 1 ICP. No sale capacity is reserved.',
    'confirm 0   Count an increase using the ticket number shown by show.',
    'cancel 0    Remove ticket 0. Escrow remains in place. A pending confirmation may still complete.',
  ]:[]),
  'deposit 1   Send 1 test ICP to your escrow plus a 0.0001 ICP transfer fee.',
  'confirm     Count your deposit. A transfer alone does not count.',
  'deadline    Advance to the sale deadline. This ends bidding for all buyers.',
  'wake        Advance one minute and let outstanding work continue.',
  'refund      Request a return to your wallet after close. The fee comes out of escrow.',
  'quit        Discard this PocketIC session.',
  'The sale needs 3 buyers and 3 ICP. Each can bid 0.2 to 3 ICP. The cap is 12 ICP.',
].join('\n');
async function session(ctx) {
  const env=await setup(ctx,{count:4});
  const {buyers,pic,config:c,call,balance,transfer,advance}=env;
  const tickets=Boolean(ctx.baseline.wire.new_sale_ticket);
  const number=arg=>{
    if(!/^(0|[1-9]\d{0,19})$/.test(arg)||BigInt(arg)>2n**64n-1n)throw Error('Use the exact ticket number.');
    return BigInt(arg);
  };
  let who=buyers[0];
  const swap=(...args)=>call('swap',who,...args);
  const now=async()=>BigInt(Math.floor(await pic.getTime()/1000));
  const read=async()=>{
    const sub=await swap('deposit_subaccount',who);
    assert.equal(key(sub),key(subaccount('swap',who)),'Unexpected deposit address');
    const buyer=await swap('buyer',who);
    assert.equal(key(buyer.owner),key(who));
    const sale=await swap('sale');
    const wallet=await balance(c.icp,who);
    const escrow=await balance(c.icp,c.swap,sub);
    const id=(await swap('refund_execution',who))?.some;
    const refund=id===undefined?undefined:(await swap('payment_status',id)).some;
    const execution=buyer.execution?.some;
    const settlement=execution===undefined?undefined:(await swap('settlement_status',execution)).some;
    const quote=tickets && sale.phase==='Open' && await now()<c.closes ? await swap('bid_quote') : null;
    if(quote) {
      assert.equal(key(quote.owner),key(who));
      assert.equal(quote.escrow,escrow);
      assert.equal(quote.accepted,buyer.accepted);
    }
    return {buyer,sale,wallet,escrow,sub,refund,id,settlement,quote};
  };
  // A cancelled or expired ticket can leave escrow below the sale minimum.
  // Only accept the exact remaining amount from a fresh owner quote.
  function firstBidGap({sale:s,buyer:b,escrow,quote:q,wallet}) {
    if(!q||q.ticket||s.phase!=='Open'||b.accepted!==0n||escrow<=0n||escrow>=c.min_bid)return null;
    const gap=c.min_bid-escrow;
    if(q.available!==escrow||q.possible_increase!==0n||q.shortfall!==gap||
        q.remaining_cap<c.min_bid||wallet<gap+c.icp_fee)return null;
    return gap;
  }
  async function show() {
    const row=await read();
    const {buyer:b,sale:s,wallet,escrow,refund,id,settlement}=row;
    console.log(s.phase+'   '+s.buyers+' accepted buyers   '+fmt(s.raised)+' / 12 ICP confirmed   '+s.settled+' settled');
    console.log('Buyer '+(buyers.indexOf(who)+1)+'   Wallet '+fmt(wallet)+' ICP   Escrow '+fmt(escrow)+' ICP   Accepted '+fmt(b.accepted)+' ICP');
    const t=row.quote?.ticket?.some;
    if(t) {
      const q=row.quote;
      console.log('Ticket '+t.ticket_id+'   Minimum increase '+fmt(t.amount_icp_e8s)+' ICP   Still needed '+fmt(q.shortfall)+' ICP');
      console.log('No capacity reserved. Confirmation counts all available ICP up to the buyer and sale limits.');
      if(q.possible_increase>0n) console.log('Use confirm '+t.ticket_id+' to count up to '+fmt(q.possible_increase)+' ICP. Do not deposit again.');
      else if(t.amount_icp_e8s>q.remaining_cap)console.log('Less room remains than the ticket amount. Use cancel '+t.ticket_id+' to remove this minimum and review escrow before sending funds.');
      else if(q.shortfall>0n) console.log('Fund the difference or use cancel '+t.ticket_id+' to remove this minimum. Escrow stays in place.');
    } else if(s.phase==='Open' && escrow>b.accepted) {
      const gap=firstBidGap(row);
      if(gap)console.log('Below the sale minimum. Use deposit '+fmt(gap)+' to reach '+fmt(c.min_bid)+' ICP, then confirm. Capacity can change.');
      else if(await now()>=c.closes || (row.quote && row.quote.possible_increase===0n))console.log('Nothing more can count now. Check your refund after close.');
      else console.log('Use confirm to count the deposit. Do not send it again.');
    }
    if(settlement) console.log('Settlement '+settlement.id+'   '+settlement.stage+'   '+settlement.status);
    if(b.stake) console.log('Stake '+fmt(b.stake)+' CIV');
    if(refund) console.log('Refund '+id+'   '+refund.status+(refund.block?'   ICP ledger block '+refund.block.some:''));
    if(escrow>c.icp_fee && !b.refund_pending &&
       (s.phase==='Aborted' || (['Committed','Live'].includes(s.phase)&&(!b.accepted||b.swept))))
      console.log('Refund available. Use refund to receive '+fmt(escrow-c.icp_fee)+' ICP after fees.');
    return row;
  }
  const wake=async seconds=>{await advance(seconds);await pic.tick(100)};
  async function act(line) {
    const words=line.trim().split(/\s+/);
    const [op,arg]=words;
    const known=['help','use','show','open','deposit','confirm','deadline','wake','refund'];
    if(tickets)known.push('ticket','cancel');
    const size=['use','deposit','ticket','cancel'].includes(op)?2:1;
    if(!known.includes(op)||(words.length!==size && !(tickets && op==='confirm' && words.length===2)))
      throw Error('Check the command and number of arguments. Type help.');
    if(op==='help') {console.log(help(tickets));return}
    if(op==='use') {
      if(!/^[1-4]$/.test(arg)) throw Error('Choose buyer 1 through 4.');
      who=buyers[Number(arg)-1];
    }
    if(['open','deposit','confirm','ticket'].includes(op)) await checkLaunch(env,ctx.baseline);
    if(op==='open') await swap('open_sale');
    if(op==='ticket') await swap('new_sale_ticket',parse(arg),null);
    if(op==='cancel') {
      const result=await swap('notify_payment_failure',number(arg));
      if(!result)throw Error('No current ticket. Use show to review escrow.');
      console.log('Cancelled ticket '+arg+'. This did not withdraw ICP or stop an earlier confirmation.');
    }
    if(op==='deposit') {
      const amount=parse(arg);
      const row=await read();
      const {buyer:b,sale:s,wallet,escrow,sub,quote}=row;
      if(s.phase!=='Open'||await now()>=c.closes) throw Error('Bidding is closed.');
      const ticket=quote?.ticket?.some;
      if(ticket) {
        if(amount<=0n||amount>quote.shortfall||quote.available+amount<=c.icp_fee)
          throw Error('Review the ticket shortfall and refund fee with show before sending ICP.');
        if(ticket.amount_icp_e8s>quote.remaining_cap)throw Error('Sale capacity has changed. Check the ticket and escrow first.');
      }else if(escrow!==b.accepted){
        const gap=firstBidGap(row);
        if(!gap)throw Error(quote?.possible_increase===0n ? 'Check the sale minimum, wallet and remaining capacity.' :
          'Check the existing deposit and use confirm first.');
        if(amount!==gap)throw Error('Use deposit '+fmt(gap)+' for exactly the remaining amount.');
      }else{
        if(amount<=0n||(!b.accepted&&amount<c.min_bid)||amount+b.accepted>c.max_bid||amount+s.raised>c.cap)
          throw Error('Check the minimum, remaining buyer limit and sale cap.');
      }
      if(amount+c.icp_fee>wallet) throw Error('Insufficient test ICP including the fee.');
      const block=await transfer(c.icp,who,c.swap,sub,amount);
      console.log('Deposit at ICP ledger block '+block+'. Only this buyer can confirm it.');
    }
    if(op==='confirm') {
      if(arg!==undefined)await swap('confirm_ticket',number(arg));
      else {
        if(tickets && (await read()).quote?.ticket)throw Error('Check the ticket with show and include its number.');
        await swap('confirm_bid');
      }
    }
    if(op==='deadline') {
      const phase=(await swap('sale')).phase;
      if(phase!=='Open') throw Error('Open the sale first, or use wake after closing.');
      const remaining=c.closes-await now();
      await wake((remaining>0n?remaining:0n)+61n);
    }
    if(op==='wake') await wake(61n);
    if(op==='refund') {
      const id=await swap('refund');
      console.log('Following refund execution '+id);
      await pic.tick(60);
    }
    return show();
  }
  return {act,env,read};
}

async function exercise(ctx,committed) {
  const {act,env,read}=await session(ctx);
  const {pic,config:c,buyers,call,outsider,balance}=env;
  const before=await read();
  assert.equal(before.sale.phase,'Pending');
  const reject=async (line,message)=>{
    const start=await read();
    await assert.rejects(act(line),message);
    assert.deepEqual(await read(),start);
  };
  await reject('deposit 1',/closed/);
  const mixed={...env,call:(name,actor,method,...args)=>name==='swap'&&method==='custody_origins'
      ? null:call(name,actor,method,...args)};
  await assert.rejects(checkLaunch(mixed,ctx.baseline),/Mixed app origins/);
  await assert.rejects(checkLaunch({...env,pic:{queryCall:pic.queryCall.bind(pic),getControllers:async()=>[c.root,outsider]}},ctx.baseline),/Check controllers/);
  const changed=IDL.encode([IDL.Opt(account)],[[{owner:outsider,subaccount:[]}]]);
  await assert.rejects(checkLaunch({...env,pic:{queryCall:async()=>changed}},ctx.baseline),/Unexpected test ledger issuer/);
  assert.deepEqual(await read(),before);
  await act('open');
  await reject('use 2 extra',/arguments/);
  await reject('deposit 1 1',/arguments/);
  await reject('deposit 0.1',/minimum/);
  await reject('deposit 3.00000001',/limit/);
  await reject('deposit 1e-1',/decimal/);
  const first=await act('deposit 0.5');
  assert.equal(first.wallet,before.wallet-UNIT/2n-c.icp_fee);
  assert.equal(first.escrow,UNIT/2n);
  assert.equal(first.buyer.accepted,0n);
  await reject('deposit 0.5',/confirm first/);
  await reject('refund',/pending/);
  await act('use 4');
  await assert.rejects(act('confirm'));
  assert.equal((await read()).sale.raised,0n);
  await act('use 1');
  assert.equal((await act('confirm')).buyer.accepted,UNIT/2n);
  await act('deposit 0.5');
  const one=await act('confirm');
  assert.equal(one.buyer.accepted,UNIT);
  assert.deepEqual(await act('confirm'),one);
  await act('use 4');
  const pending=await act('deposit 1');
  assert.equal(pending.buyer.accepted,0n);
  if(committed) {
    for(const choice of ['2','3']) {
      await act('use '+choice);
      await act('deposit 1');
      await act('confirm');
    }
    await act('use 1');
    await act('deposit 0.25'); // Surplus remains after only the first ICP is swept.
  }
  await act('deadline');
  for(let i=0;i<3;i++) await act('wake');
  const result=await act('use 1');
  assert.equal(result.sale.phase,committed?'Live':'Aborted');
  assert.equal(result.sale.raised,committed?3n*UNIT:UNIT);
  assert.equal((await call('governance',outsider,'stats')).live,committed);
  if(committed) {
    assert.equal(result.sale.settled,3n);
    assert.equal(result.buyer.stake,c.pool/3n-c.token_fee);
    assert.equal(result.escrow,UNIT/4n);
    assert.equal(await balance(c.icp,c.governance),3n*(UNIT-c.icp_fee));
    const paid=await act('refund');
    assert.equal(paid.escrow,0n);
    assert.equal(paid.refund.status,'Confirmed');
    assert.equal(paid.wallet,before.wallet-UNIT-4n*c.icp_fee);
    assert.deepEqual((await pic.getControllers(env.app)).map(key),[key(c.root)]);
  } else {
    assert.equal(result.escrow,0n);
    assert.equal(result.refund.status,'Confirmed');
    assert.equal(result.wallet,before.wallet-3n*c.icp_fee);
    assert.equal(await balance(c.icp,c.governance),0n);
    assert.deepEqual((await pic.getControllers(env.app)).map(key),[key(env.sender)]);
  }
  await reject('refund',/above fee|empty/);
  const fourth=await act('use 4');
  assert.equal(fourth.escrow,UNIT);
  assert.equal(fourth.buyer.accepted,0n);
  const returned=await act('refund');
  assert.equal(returned.escrow,0n);
  assert.equal(returned.refund.status,'Confirmed');
  assert.equal(returned.wallet,pending.wallet+UNIT-c.icp_fee);
  assert.equal((await call('governance',outsider,'member',buyers[3])),null);
  await reject('refund',/above fee|empty/);
  await reject('deposit 1',/closed|custody/);
}

async function partial(ctx) {
  const {act,env,read}=await session(ctx);
  const c=env.config;
  const refused=async(cmd,reason)=>{
    const start=await read();
    await assert.rejects(act(cmd),reason);
    assert.deepEqual(await read(),start);
  };
  const initial=await act('open');
  await act('ticket 1');
  await refused('ticket 1',/ticket exists/);
  await refused('cancel 00',/exact ticket/);
  await refused('cancel 18446744073709551616',/exact ticket/);
  await refused('deposit 0.0001',/shortfall/);
  await act('deposit 0.1');
  await refused('deposit 1',/shortfall/);
  await refused('confirm',/include its number/);
  await refused('confirm 0',/below the current ticket/);
  await act('cancel 0');
  await refused('confirm',/below minimum/);
  await refused('deposit 0.09999999',/exactly/);
  await refused('deposit 0.10000001',/exactly/);
  const filled=await act('deposit 0.1');
  assert.equal(filled.escrow,c.min_bid);
  assert.equal(filled.buyer.accepted,0n);
  await refused('deposit 0.1',/confirm first/);
  const confirmed=await act('confirm');
  assert.equal(confirmed.buyer.accepted,c.min_bid);
  await act('ticket 1');
  await refused('cancel 0',/ticket changed/);
  await refused('confirm 0',/ticket changed/);
  await act('cancel 1');
  await act('deadline');
  await act('wake');
  const end=await act('show');
  assert.equal(end.sale.phase,'Aborted');
  assert.equal(end.refund.status,'Confirmed');
  assert.equal(end.escrow,0n);
  assert.equal(end.wallet,initial.wallet-3n*c.icp_fee);
  console.log('Cancelled deposit completed at the exact minimum and refunded once.');
}

export async function seed(ctx) {
  if(process.env.CIVIC_SALE_TERMINAL!=='1') {
    if(ctx.baseline.wire.new_sale_ticket)await partial(ctx);
    await exercise(ctx,false);
    await exercise(ctx,true);
    console.log('Both sale outcomes, refreshed bids, surplus and unconfirmed refunds verified.');
    return {runs:ctx.baseline.wire.new_sale_ticket ? 3 : 2};
  }
  const {act}=await session(ctx);
  console.log('Civic on disposable PocketIC. Test assets only.\n'+help(Boolean(ctx.baseline.wire.new_sale_ticket)));
  const input=new ReadStream(openSync('/dev/tty','r'));
  const term=createInterface({input,output:process.stdout,terminal:true,prompt:'sale > '});
  try {
    term.prompt();
    for await(const line of term) {
      if(line.trim()==='quit') break;
      try{await act(line)}catch(error){console.log(error.message)}
      term.prompt();
    }
  } finally {term.close();input.destroy()}
  return {local:true};
}
