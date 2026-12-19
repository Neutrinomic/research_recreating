// Observe the unmodified lag scenario immediately before and after each
// custody transition. Only that scenario can submit financial commands.
import assert from 'node:assert/strict';
import {Principal} from '@icp-sdk/core/principal';
import {seed as bridge} from '../lag/scenario.mjs';
import {inspectConversion} from './inspect.mjs';
export {args} from '../lag/scenario.mjs';

const mode = process.env.RANGESWAP_LAG_MODE;
const order = {
  fresh:['staged','submitted','credited','swapping','paying','paid'],
  expired:['unfunded'],
  deposited:['staged','submitted','credited','deposited','claimed'],
};
const expected = {
  // view, historical deposit and net paid, live input wallet, staging and pool credit
  staged:    ['pending',   0n, 0n,  0n,98n, 0n],
  // A submitted operation may change balances before the receiver reads
  // its receipt. Custody movement cannot establish the historical result.
  submitted: ['unknown',   0n, 0n,  0n, 2n,94n],
  swapping:  ['unknown',  94n, 0n,  0n, 2n, 0n],
  paying:    ['unknown',  94n, 0n,  0n, 2n, 0n],
  credited:  ['pending',  94n, 0n,  0n, 2n,94n],
  paid:      ['paid',     94n,89n,  0n, 2n, 0n],
  unfunded:  ['unfunded',  0n, 0n,100n, 0n, 0n],
  deposited: ['deposited',94n, 0n,  0n, 2n,94n],
  claimed:   ['deposited',94n, 0n, 92n, 2n, 0n],
};

export async function seed(ctx) {
  const {baseline,canisterId:self} = ctx;
  const invoke = (name,...args)=>ctx.call(baseline,name,...args);
  const checks = [];
  let pinned;
  const observe = async at=>{
    assert.equal(at,order[mode][checks.length]);
    const before = await invoke('status');
    const history = await invoke('logs',0n,8);
    const calls = [];
    const read = (name,...args)=>{
      calls.push(name);
      if(name==='balances') assert.deepEqual(args,[0,0]);
      else assert.equal(baseline.wire[name]?.mode,'query','unexpected update '+name);
      return invoke(name,...args);
    };
    const view = await inspectConversion({
      fees:{canisterId:self,call:read},receiver:self,...pinned,route:0,side:0,id:3n,
    });
    const {state,id,deposited,paid,wallet,staged,credit,fee,guidance} = view;
    assert.deepEqual([state,deposited,paid,wallet,staged,credit],expected[at],at);
    assert.deepEqual([id,fee],[3n,2n]);
    assert.equal(typeof guidance,'string');
    assert.ok(guidance.trim().length>0);
    assert.equal(calls.filter(name=>name==='balances').length,1);
    assert.deepEqual((await invoke('balances',0,0)).some,[wallet,staged,credit,fee]);
    assert.deepEqual(await invoke('status'),before);
    assert.deepEqual(await invoke('logs',0n,8),history);
    checks.push({at,state,id,deposited,paid,wallet,staged,credit,fee});
  };

  const call = async (target,name,...args)=>{
    const value = await ctx.call(target,name,...args);
    if(target!==baseline) return value;
    if(name==='register' && value===true) {
      // Pin the original registration arguments independently of later reads.
      const [pool,token,outputToken] = args.slice(0,3).map(p=>Principal.fromUint8Array(p));
      pinned = {pool,token,outputToken};
    }
    if(name==='status' && value.active.id===3n) {
      const row = value.active;
      if(row.stage===3 && row.expires===0n) await observe('staged');
      if(row.stage===3 && row.expires>0n) await observe('submitted');
      if(row.stage===4 && row.expires===0n) await observe('credited');
      if(row.stage===4 && row.expires>0n) await observe('swapping');
      if(row.stage===5 && row.expires>0n) await observe('paying');
    }
    if(name==='events' && args[0]===2) {
      const [trade] = value;
      assert.equal(trade.id,3n);
      if(mode==='deposited') {
        const {completed} = await invoke('status');
        await observe(completed===3n?'deposited':'claimed');
      } else {
        await observe(mode==='expired'?'unfunded':'paid');
      }
    }
    return value;
  };
  await bridge({...ctx,call});
  assert.deepEqual(checks.map(row=>row.at),order[mode]);
  console.log('J19_OPERATOR',JSON.stringify({mode,hash:baseline.wasmSha256,checks},
    (_,v)=>typeof v==='bigint'?String(v):v));
}
