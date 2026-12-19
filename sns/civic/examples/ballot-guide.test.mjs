import test from 'node:test';
import assert from 'node:assert/strict';
import {ballotNote, thresholds, timeline} from './ballot-guide.mjs';

const day=86_400n;
const poll={id:1n,action:{tag:'Grant'},status:'Open',total:100n,yes:20n,no:0n,supporters:2n,deadline:5n*day};
const flags=props=>thresholds({...poll,...props}).map(row=>row[0]);
test('strict majority and inclusive quorum use exact integers',()=>{
  assert.deepEqual(flags({yes:67n,no:33n}),[false,true,true]);
  assert.deepEqual(flags({yes:68n,no:32n}),[true,true,true]);
  assert.deepEqual(flags({yes:19n}),[true,false,true]);
  assert.deepEqual(flags({}),[true,true,true]);
  assert.deepEqual(flags({supporters:1n}),[true,true,false]);
  assert.deepEqual(flags({action:{tag:'Motion'},yes:3n,no:3n}),[false,true]);
  assert.deepEqual(flags({action:{tag:'Motion'},yes:3n,no:2n}),[true,true]);
  assert.deepEqual(flags({action:{tag:'Motion'},yes:2n,no:0n}),[true,false]);
  const unit=10n**17n;
  assert.deepEqual(flags({yes:67n*unit+1n,no:33n*unit-1n,total:100n*unit}),[true,true,true]);
});
test('timeline handles exact deadline, timelock and expiry seconds',()=>{
  assert.match(timeline(poll,poll.deadline-1n),/Voting until/);
  assert.match(timeline(poll,poll.deadline),/Voting ended/);
  const a={...poll,status:'Adopted',decided:poll.deadline};
  assert.match(timeline(a,a.decided+day-1n),/Execution opens/);
  assert.match(timeline(a,a.decided+day),/window open/);
  assert.match(timeline(a,a.decided+8n*day),/window closed/);
  assert.equal(timeline({...a,action:{tag:'Motion'}},a.decided+day),'');
});
test('show why a member cannot vote again',()=>{
  assert.match(ballotNote(poll,undefined),/No eligible/);
  assert.match(ballotNote(poll,{vote:2,copied:false}),/No recorded/);
  const motion={...poll,action:{tag:'Motion'}};
  assert.match(ballotNote(motion,{vote:1,copied:true,follow:5n}),/Yes copied from neuron 5/);
  assert.match(ballotNote(motion,{vote:0,follow:3n}),/direct vote by neuron 3/);
});

test('late quorum and reward-only voting are distinct from an open decision',()=>{
  assert.match(timeline(poll,1n),/whether the proposal passes/);
  const closed={...poll,status:'Adopted',action:{tag:'Motion'}};
  const cell={vote:0,follow:5n};
  assert.match(ballotNote(closed,cell,1n,2n),/earn rewards/);
  assert.match(ballotNote(closed,cell,2n,2n),/voting closed/);
  assert.match(ballotNote(poll,cell,poll.deadline),/voting closed/);
});
