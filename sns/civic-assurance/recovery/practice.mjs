// A local-only rehearsal using the same functions as the scripted checks.
import assert from 'node:assert/strict';
import {openSync} from 'node:fs';
import {ReadStream} from 'node:tty';
import {createInterface} from 'node:readline';
import {setup, DAY, UNIT} from '../../civic/test/harness.mjs';
import {waitForSettlements, transferBatch, key} from '../../civic/test/launch.mjs';
import {checkClosedHistories} from '../../civic/test/cert/history.mjs';
import {reviewExpired, recoverBatch, replicaNs} from './continue.mjs';
export {args} from '../../civic/test/harness.mjs';

const amount=n=>String(n/UNIT)+'.'+String(n%UNIT).padStart(8,'0');
const help='status   review 1   review 2   recover BUYER LIMIT   launch   review surplus   refund surplus   quit';
async function session(ctx) {
  const env=await setup(ctx,{count:4});
  const {config:c,pic,buyers,sender,outsider,call,transfer,balance,advance}=env;
  const swap=(...args)=>call('swap',outsider,...args);
  const now=async()=>replicaNs(await pic.getTime());
  const escrow=owner=>swap('deposit_subaccount',owner);
  const address=async owner=>balance(c.icp,c.swap,await escrow(owner));
  const jobs=[];
  await swap('open_sale');
  for(const buyer of buyers) {
    await transfer(c.icp,buyer,c.swap,await escrow(buyer),3n*UNIT);
    assert.equal(await call('swap',buyer,'confirm_bid'),3n*UNIT);
  }
  await swap('close_sale');
  // Surplus is never part of the accepted bid or the renewed transfer.
  await transfer(c.icp,buyers[1],c.swap,await escrow(buyers[1]),UNIT/4n);
  for(const [i,canisterId,stage] of [[0,c.token,'Fund'],[1,c.icp,'Collect']]) {
    await pic.stopCanister({canisterId,sender});
    jobs.push(await swap('settle_buyer',buyers[i]));
    await waitForSettlements(pic,swap,[buyers[i]],[jobs[i]],stage);
    await pic.startCanister({canisterId,sender});
  }
  for(const buyer of buyers.slice(2)) jobs.push(await swap('settle_buyer',buyer));
  await waitForSettlements(pic,swap,buyers.slice(2),jobs.slice(2));
  for(let i=0;i<10;i++)
    await transferBatch(pic,Array.from({length:40},(_,j)=>[c.icp,outsider,buyers[2],[],BigInt(1+j),c.icp_fee]));
  await advance(DAY);
  let selected=null;
  async function act(line){
    const text=line.trim();
    const previous=selected;
    selected=null;
    if(text==='status'){
      const sale=await swap('sale');
      console.log(sale.phase+'   '+sale.settled+' of '+sale.buyers+' settled');
      for(const i of [0,1]){
        const buyer=await swap('buyer',buyers[i]);
        const status=(await swap('settlement_status',jobs[i])).some;
        const funds=await address(buyers[i]);
        console.log('Buyer '+(i+1)+'   '+status.stage+'   '+status.status+
          '   '+amount(buyer.accepted)+' ICP accepted   '+amount(funds)+' ICP in escrow');
      }
      return sale;
    }
    const review=/^review ([12])$/.exec(text);
    if(review) {
      const i=Number(review[1])-1;
      const row=await reviewExpired(swap,jobs[i],now);
      assert.equal(row.buyer,key(buyers[i]));
      const funds=await address(buyers[i]);
      console.log('Buyer '+(i+1)+'   '+row.stage+'   Payment '+row.operation+'   Execution '+row.execution);
      console.log(amount(row.accepted)+' ICP accepted   '+amount(funds)+' ICP in escrow');
      console.log('Do not deposit again. If payment is missing, Swap sends '+amount(row.net)+' '+row.asset+' plus '+amount(row.fee)+' '+row.asset+' fee '+
        (row.stage==='Fund'?'to this buyer’s staking account.':'to the governance treasury.'));
      console.log('From '+row.sender+' / '+(row.from||'default')+'\nTo '+row.to+' / '+(row.sub||'default'));
      console.log('Ledger '+row.ledger+'\nMemo '+row.memo);
      console.log('An existing receipt settles the payment. Only a complete check for nonpayment permits a new timestamp.');
      console.log('To proceed, type recover '+(i+1)+' LIMIT. Choose 1 to 256 updates. Any other command clears this review.');
      selected={i,row};
      return row;
    }
    const approval=/^recover ([12]) ([1-9][0-9]{0,2})$/.exec(text);
    if(approval) {
      const i=Number(approval[1])-1;
      if(previous?.i!==i) throw Error('Review this buyer first.');
      const result=await recoverBatch(swap,previous.row,now,Number(approval[2]),({calls,next_end})=>{
        console.log('Batches checked   '+calls+'   Next ledger index below '+next_end);
      });
      if(result.status==='Scanning') console.log('Limit reached. The payment remains held. Review again to continue.');
      else if(result.status==='Held') console.log('The outcome is uncertain. Check the original payment before any further action.');
      else {
        console.log(result.status+'   Block '+result.block+'. Waiting for settlement.');
        await waitForSettlements(pic,swap,[buyers[i]],[jobs[i]]);
      }
      return result;
    }
    if(text==='review surplus'||text==='refund surplus'){
      const owner=buyers[1];
      if((await swap('sale')).phase!=='Live'||!(await swap('buyer',owner)).swept)
        throw Error('Wait for a live sale and a settled buyer.');
      const gross=await address(owner);
      if(gross<=c.icp_fee) throw Error('No surplus above the ledger fee.');
      if(text==='review surplus'){
        console.log('Buyer 2 has '+amount(gross)+' ICP left. Return '+amount(gross-c.icp_fee)+
          ' ICP to buyer 2, paying a '+amount(c.icp_fee)+' ICP fee. Type refund surplus to confirm.');
        selected={gross};
        return gross;
      }
      if(previous?.gross!==gross) throw Error('Review the current surplus first.');
      const id=await call('swap',owner,'refund');
      await pic.tick(60);
      const payment=(await swap('payment_status',id)).some;
      console.log('Buyer 2 refund   '+payment.status+'   Execution '+id);
      return payment;
    }
    if(text==='launch'){
      const sale=await swap('sale');
      if(sale.settled!==sale.buyers) throw Error('Finish both settlements before launch.');
      if(sale.phase!=='Live') await swap('launch');
      return act('status');
    }
    throw Error(help);
  }
  return {act,env,swap,address};
}

export async function seed(ctx) {
  const {act,env,swap,address}=await session(ctx);
  if(process.env.CIVIC_PRACTICE==='1'){
    console.log('Disposable PocketIC sale. All balances are test assets. No wallet is connected.\n'+help);
    await act('status');
    const input=new ReadStream(openSync('/dev/tty','r'));
    const term=createInterface({input,output:process.stdout,terminal:true,prompt:'recovery > '});
    try{
      term.prompt();
      for await(const line of term){
        if(line.trim()==='quit') break;
        try{await act(line)}catch(e){console.log(e.message)}
        term.prompt();
      }
    }finally{term.close();input.destroy()}
    return {local:true};
  }
  assert.equal((await act('status')).settled,2n);
  await assert.rejects(act('launch'),/Finish both/);
  await assert.rejects(act('review surplus'),/live sale/);
  const civ=await act('review 1');
  assert.equal(civ.asset,'CIV');
  assert.equal(civ.gross,env.config.pool/4n);
  await assert.rejects(act('recover 2 4'),/Review/);
  await assert.rejects(act('recover 1 4'),/Review/);
  const icp=await act('review 2');
  assert.equal(icp.asset,'ICP');
  assert.equal(icp.gross,3n*UNIT);
  assert.equal((await act('recover 2 1')).status,'Scanning');
  await assert.rejects(act('recover 2 4'),/Review/);
  assert.equal(await address(env.buyers[1]),13n*UNIT/4n);
  await act('review 1');
  assert.equal((await act('recover 1 1')).status,'Renewed');
  await act('review 2');
  await act('status');
  await assert.rejects(act('recover 2 4'),/Review/);
  await act('review 2');
  assert.equal((await act('recover 2 4')).status,'Renewed');
  assert.equal((await act('launch')).phase,'Live');
  assert.equal(await address(env.buyers[1]),UNIT/4n);
  const rows=await swap('payments',1n,16);
  assert.equal(rows.length,8);
  assert.equal(new Set(rows.map(p=>key(p.ledger)+'/'+p.block.some)).size,8);
  await assert.rejects(act('refund surplus'),/Review/);
  const old=await env.balance(env.config.icp,env.buyers[1]);
  assert.equal(await act('review surplus'),UNIT/4n);
  assert.equal((await act('refund surplus')).status,'Confirmed');
  assert.equal(await address(env.buyers[1]),0n);
  assert.equal(await env.balance(env.config.icp,env.buyers[1]),old+UNIT/4n-env.config.icp_fee);
  await assert.rejects(act('refund surplus'),/No surplus/);
  await checkClosedHistories(env,ctx.baseline,[['swap',3]]);
  console.log('Both reviews matched. Eight settlement receipts, live governance and 0.2499 ICP returned to buyer 2.');
  return {receipts:8,refunded:1};
}
