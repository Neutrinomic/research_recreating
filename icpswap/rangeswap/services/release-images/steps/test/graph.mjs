// Same action labels as proof/Rules.tla. One generated update per step.
// These payloads test transport and hashing only. They are never installed.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Principal} from '@icp-sdk/core/principal';

const PART=512*1024;
const hash=b=>createHash('sha256').update(b).digest();
const bad=Buffer.alloc(32,42);
const bytes=p=>p.toUint8Array();
const named=n=>Principal.selfAuthenticating(Uint8Array.of(n));
const registry=bytes(named(9));
const image=[null,...[1,2,3].map(n=>{
  const data=Buffer.alloc(n===1?PART+1:12,n);
  data.set([0,97,115,109,1,0,0,0]);
  return data;
})];
const matches=(actual,expected)=>assert.equal(Buffer.compare(actual,expected),0);

export function args() {return [null]}
export async function seed(ctx) {
  const {baseline,call,callAs,observeGraph}=ctx;
  const read=(...args)=>call(baseline,...args);
  async function check(method,id,blob){
    const count=Math.ceil(blob.length/PART);
    for(let i=0;i<count;i++){
      const part=(await read(method,id,i)).some;
      matches(part,blob.subarray(i*PART,(i+1)*PART));
    }
    assert.equal(await read(method,id,count),null);
  }
  await observeGraph({
    actions:[
      [0,0,4,0],[0,0,4,0],[1,1,1,1],[2,1,2,1],[4,1,2,1],
      [3,1,1,0],[2,1,1,2],[2,1,1,1],[4,1,1,1],[3,1,1,0],
      [5,1,1,1],[4,1,3,2],[4,1,3,3],[5,1,3,1],
      [1,2,2,1],[5,2,3,1],[3,2,2,0],[4,1,3,3],[5,2,3,1],[5,2,3,1],
      [1,3,1,1],[3,3,1,0],[5,3,3,1],[5,3,3,2],[4,3,3,3],
    ],
    async project(){
      const status=(await read('release_state'))?.some;
      if(!status) return Array(10).fill(0);
      assert.equal(status.role,1);
      matches(status.registry,registry);
      matches(status.approver,bytes(named(3)));
      const {staged,active,high,version,cleared}=status;
      const p=staged?.some,a=active?.some;
      let owner=0,claim=0,count=0,first=0;
      if(p){
        assert.equal(p.session,high);
        const blob=image[Number(high)];
        assert.equal(p.size,blob.length);
        owner=Buffer.compare(p.uploader,bytes(named(1)))===0?1:2;
        matches(p.uploader,bytes(named(owner)));
        claim=Buffer.compare(p.hash,hash(blob))===0?1:2;
        matches(p.hash,claim===1?hash(blob):bad);
        count=Math.ceil(p.received/PART);
        assert.equal(p.received,Math.min(p.size,count*PART));
        if(p.sealed) await check('get_staging_wasm',high,blob);
        else assert.equal(await read('get_staging_wasm',high,0),null);
      }else assert.equal(await read('get_staging_wasm',high,0),null);
      for(let v=1n;v<=version;v++){
        const approved=(await read('release_manifest',v)).some;
        const blob=image[Number(approved.session)];
        assert.equal(approved.sealed,true);
        matches(approved.hash,hash(blob));
        await check('get_release_wasm',v,blob);
        if(v===1n) first=approved.session;
        if(v===version){
          assert.deepEqual(approved,a);
          await check('get_active_wasm',v,blob);
        }
      }
      return [1,high,owner,claim,count,p?.sealed||0,a?.session||0,version,cleared,first].map(Number);
    },
    async step([op,n,actor,param]){
      const session=BigInt(n),blob=image[n];
      const as=(...args)=>callAs(named(actor),baseline,...args);
      let result;
      switch(op){
        case 0:
          result=await read('configure',registry,1,bytes(named(1)),bytes(named(2)),bytes(named(3)));break;
        case 1:case 2:
          result=await as('upload_wasm_chunk',session,param===1?hash(blob):bad,blob.length,op-1,
            op===1?blob.subarray(0,PART):blob.subarray(PART));break;
        case 3:result=await as('combine_wasm_chunks',session);break;
        case 4:result=await as('clear_chunks',session,param===1?PART:blob.length,param===3);break;
        case 5:result=await as('activate_wasm',session,hash(blob),registry,1,BigInt(param));break;
        default:assert.fail('unknown operation');
      }
      return {kind:result===0?'commit':'refusal',reply:[result]};
    },
  });
}
