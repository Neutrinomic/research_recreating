// An installed registry retirement separates two real queries in one scan.
// Delay the second page request on the local transport. Never modify a reply.
import assert from 'node:assert/strict';
import {createPortfolio} from '../reader.mjs';
import {runHoldings} from './holdings.mjs';
export {args} from '../../../test/chunked.mjs';

export async function seed(ctx) {
  let wallet, first, interrupted, pause=false, heights=0;
  const blocked=Promise.withResolvers(), proceed=Promise.withResolvers();
  let pages=0;
  const observed=(r,targets,retired)=>{
    assert.equal(r.examined,128);
    assert.deepEqual(r.rows.map(x=>[x.entry.creation,x.entry.id,x.first,x.recovery]),
      targets.map((t,i)=>[t.creation,t.id,1n,retired && i===3]));
  };
  const tracked=[];
  const result=await runHoldings(ctx,{
    async beforeRetirement({settings,owner,targets}) {
      wallet=createPortfolio({...settings,async query(peer,name,request) {
        if(name==='growth_capacity') heights++;
        if(pause && name==='pools' && ++pages===3) {
          blocked.resolve();
          await proceed.promise;
        }
        return settings.query(peer,name,request);
      }});
      first=await wallet.scan(owner);
      observed(first,targets,false);
      assert.equal(heights,2);
      pause=true;
      interrupted=wallet.scan(owner,{onProgress:p=>tracked.push(p)});
      await Promise.race([blocked.promise,interrupted.then(()=>assert.fail('Expected another page'))]);
      assert.equal(heights,3);
      assert.deepEqual(tracked,[{phase:'active',examined:4}]);
    },
    async afterRetirement({owner,targets,other}) {
      pause=false;
      proceed.resolve();
      await assert.rejects(interrupted,{code:'changed'});
      assert.equal(heights,4);
      assert.deepEqual(tracked.at(-1),{phase:'retired',examined:128});
      const next=await wallet.scan(owner);
      observed(next,targets,true);
      assert.ok(next.records>first.records);
      assert.equal(next.rows.at(-1).phase,'retired');
      const separate=await wallet.scan(other);
      assert.deepEqual([separate.examined,separate.rows,separate.records],[128,[],next.records]);
      assert.equal(heights,8);
      console.log('J12_PORTFOLIO',JSON.stringify({before:String(first.records),after:String(next.records),
        held:next.rows.length,recoverable:next.rows.filter(r=>r.recovery).length,
        ownerPages:tracked.length,other:separate.rows.length,changed:true}));
    },
  });
  assert.equal(result.replayPaid,false);
}
