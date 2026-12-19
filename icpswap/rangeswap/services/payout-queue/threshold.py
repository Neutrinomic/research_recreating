"""Emit target/threshold.mjs on stdout. Read only the pinned local journey."""
from hashlib import sha256
from pathlib import Path
import sys

SOURCE = Path(__file__).resolve().parent.parent / "journeys14/trader/threshold.mjs"
PIN = "3e8852828847ce16c399fa761b0f295cb26e6f65172a25d7f9a2dd74ba32af22"
V5 = "be4306c828c30fd7aeef59d6646357be0408ce09dd78074e139d04ffc4abe6bf"
V6 = "d90e2bcbb9c16f2ffca3b0e804c12c5b4afe6afeb6794cf965751296f1832cf2"

ENTRY = """import {pocket} from '../../upgrades/pocket.mjs';
import {withdrawalQueue} from '../client.mjs';

export async function seed(ctx) {
  pocket(ctx);
  const input = process.env.QUEUE_DELTA;
  assert.ok(['-1','0','1'].includes(input),'Expected QUEUE_DELTA of -1, 0 or 1');
  const delta = BigInt(input);"""

FEED = """  const feed={owner:trader,pool,registry:ctx.canisterId,creation:created.creation,
    ledgers:[left.id,right.id],wire:image.wire,query:desk};
"""

CHECKS = """  // Two earlier admissions belong to the maker. Both outgoing legs of
  // this trader's swap share slot 3, with independent ledger outcomes.
  const owner=trader.toText(), source=pool.toText();
  const checks=[];
  async function checkQueue(stage,examined,available,state=null) {
    const incoming=stage==='funding'?1:0;
    const returned=state==='feeHold' && refund>0n;
    const expected=state ? [[1,right,2995n,right.fee]] : [];
    if(returned) expected.push([2,left,residual,fee]);
    let calls=0;
    const query=async (...args)=>{
      assert.deepEqual(args,['owner_activity',[],32,true],stage);
      ++calls;
      return desk(...args);
    };
    const q=await withdrawalQueue({...feed,query}).read();
    assert.deepEqual([calls,q.pages,q.examined,q.pendingFunding],[1,1,examined,incoming],stage);
    assert.deepEqual([q.owner,q.pool,q.registry,q.creation,q.records],
      [owner,source,ctx.canisterId.toText(),created.creation,(await desk('metadata')).records],stage);
    assert.deepEqual(q.policy,{mode:0,canExit:true,paused:false,retired:false},stage);
    const reserved=[returned?residual:0n,state?2995n:0n];
    const fees=[returned?fee:0n,state?right.fee:0n];
    const credit=await desk('balances');
    assert.deepEqual([credit.available0,credit.available1,credit.reserved0,credit.reserved1],
      [available,0n,...reserved],stage);
    assert.deepEqual([q.token0TotalAmount,q.token1TotalAmount],reserved,stage);
    assert.deepEqual(q.assets.map(a=>[a.ledger,a.available,a.reserved,a.agreedFees,a.netIfPaid]),
      [left,right].map((t,i)=>[t.id.toText(),i?0n:available,reserved[i],fees[i],reserved[i]-fees[i]]),stage);
    assert.equal(q.items.length,expected.length,stage);
    const receipt=await desk('operation',1n);
    for(const [leg,t,gross,agreed] of expected) {
      const entry=q.items.find(item=>item.leg===leg);
      assert.ok(entry,stage);
      const raw=leg===1?receipt.output:receipt.refund;
      assert.deepEqual([raw.state,raw.gross,raw.fee,raw.block],
        [state==='feeHold'?7:3,gross,agreed,null],stage);
      assert.deepEqual([entry.txIndex,entry.request,entry.lane,entry.token,entry.caller],
        [3,{kind:'ordinary',id:1n},0,t.id.toText(),owner],stage);
      assert.deepEqual([entry.from,entry.to],
        [{owner:source,subaccount:[]},{owner,subaccount:[]}],stage);
      assert.deepEqual([entry.amount,entry.fee,entry.netIfPaid,entry.state,entry.nextActor,entry.label],
        [gross,agreed,gross-agreed,state,'owner','Swap by allowance'],stage);
      assert.deepEqual([entry.guidance.method,entry.guidance.alternative],
        state==='feeHold'?['resume','return_refused']:['reconcile_at',undefined],stage);
    }
    checks.push({stage,examined,items:q.items.length,pendingFunding:q.pendingFunding,
      available:Number(available),reserved:reserved.map(Number)});
  }
"""

INSERTIONS = (
    ("  await waitFor(pic,desk,1n,s=>s.funding.state===3);", "  await checkQueue('funding',1,0n);"),
    ("  assert.deepEqual(before,[[dust,residual-dust],[0n,2995n]]);",
     "  await checkQueue('held',1,dust,'feeHold');"),
    ("  assert.equal(await desk('resume',1n),false);",
     "  await checkQueue('unrestored',1,dust,'feeHold');"),
    ("  assert.deepEqual(await walletBalances(),[refund,2993n]);",
     "  await checkQueue('unknown',1,dust,'unknown');"),
    ("  assert.equal(await desk('reconcile_at',1n,1,outputBlock+1n),false);",
     "  await checkQueue('wrongBlock',1,dust,'unknown');"),
    ("  assert.deepEqual(await balances(),[[10n+dust,0n],[0n,2995n]]);",
     "  await checkQueue('combined',2,10n+dust,'unknown');"),
    ("  assert.deepEqual(await balances(),[[0n,0n],[0n,2995n]]);",
     "  await checkQueue('withdrawn',3,0n,'unknown');"),
    ("  assert.deepEqual(await balances(),[[0n,0n],[0n,0n]]);",
     "  await checkQueue('recovered',3,0n);"),
)


def once(text, anchor, replacement):
    if text.count(anchor) != 1:
        raise ValueError(f"Expected exactly one occurrence of {anchor!r}")
    return text.replace(anchor, replacement)


def module():
    raw = SOURCE.read_bytes()
    if sha256(raw).hexdigest() != PIN:
        raise ValueError("Unexpected trader threshold source")
    text = once(raw.decode("utf-8"), V5, V6)
    text = once(text, "export async function threshold(ctx,delta) {", ENTRY)
    # Move the existing feed definition before the uncertain incoming pull.
    text = once(text, FEED, "")
    start = "  await left.admin.set_fault(2);"
    text = once(text, start, FEED + CHECKS + start)
    for anchor, added in INSERTIONS:
        text = once(text, anchor, anchor + "\n" + added)
    return once(text, "console.log('THRESHOLD14',JSON.stringify({pool:",
                "console.log('QUEUE_THRESHOLD',JSON.stringify({delta:Number(delta),checks,pool:")


if __name__ == "__main__":
    sys.stdout.write(module())
