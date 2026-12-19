// Test legacy pagination across a full run of actions it cannot decode.
// The original wire codec knows neither profile updates nor their hashes.
import assert from 'node:assert/strict';
import * as original from './client-original/civic.wire.ts';
import {DAY,UNIT} from './harness.mjs';
import {launch} from './sns-rewards.mjs';
import {asPatch} from '../examples/metadata.mjs';
import {logo} from './metadata.mjs';
export {args} from './harness.mjs';

export async function seed(ctx){
  const env=await launch(ctx,{count:16,cap:48n*UNIT});
  const {as,read,id,buyers,pic,config,outsider,advance}=env;
  const title='A'.repeat(256);
  const large=asPatch(0n,{name:'x'.repeat(255),description:'d'.repeat(2000),
    url:'https://ab/'+'x'.repeat(501),logo:logo(255984)});
  const current=await read('get_metadata');
  for(let batch=0;batch<16;batch++){
    const ids=[];
    for(const who of buyers){
      const n=batch<8 ? await as(who,'propose_metadata',id(who),title,large)
                      : await as(who,'propose',title,{tag:'Motion',value:null});
      await read('continue_roll',n,0n);
      ids.push(n);
    }
    assert.equal((await read('stats')).open,16n);
    await advance(6n*DAY);
    for(const n of ids){
      const result=await read('finalize',n);
      assert.equal(result,batch<8?'Rejected':'Adopted');
    }
    assert.equal((await read('stats')).open,0n);
  }
  const reply=async(method,args)=>{
    const bytes=await pic.queryCall({canisterId:config.governance,sender:outsider,
      method:method.methodName,arg:method.encodeRequest(args)});
    const rows=method.decodeResponse(bytes);
    assert.equal(rows.length,128);
    assert.ok(bytes.length<65536);
    return {rows,bytes:bytes.length};
  };
  const full=await reply(ctx.baseline.wire.decisions,[0n,128]);
  const old=await reply(original.proposals,[0n,128]);
  const middle=await reply(original.proposals,[63n,128]);
  for(let i=0;i<128;i++){
    assert.equal(full.rows[i].id,BigInt(i+1));
    assert.equal(full.rows[i].action.tag,'ManageSnsMetadata');
    assert.equal(full.rows[i].action.value.digest.length,32);
    assert.equal(old.rows[i].id,129n+BigInt(i));
    assert.equal(old.rows[i].action.tag,'Motion');
  }
  assert.deepEqual(old.rows,middle.rows);
  assert.deepEqual(await read('get_metadata'),current);
  assert.equal((await read('metadata_patch',128n)).some.patch.logo.some,large.logo.some);
  assert.equal((await read('history_capacity',1)).some.reserved,0n);
  const result={first:full.bytes,legacy:old.bytes,mid:middle.bytes,rejected:128,motions:128};
  console.log('Full profile pages',JSON.stringify(result));
  return result;
}
