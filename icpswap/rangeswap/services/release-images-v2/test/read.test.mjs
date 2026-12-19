import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readImage,activateReviewed,clearReviewed,describe} from '../read.mjs';

const PART=512*1024;
const image=new Uint8Array(PART+7).fill(41);
image.set([0,97,115,109,1,0,0,0]);
const sum=createHash('sha256').update(image).digest();
const registry=Uint8Array.of(17,1);
const pins={registry,session:11n,version:4n,size:image.length,sha256:sum.toString('hex'),role:1,kind:'active'};
const upload={...pins,received:image.length,sealed:true};
const metadata={session:11n,size:image.length,received:image.length,sealed:true,hash:sum};

function peer({corrupt=false,missing=false,drift=false,result=0}={}){
  const writes=[];
  let checks=0;
  async function call(name,...args){
    switch(name){
      case 'release_state':
        checks++;
        return {some:{registry,role:1,version:drift&&checks>1?5n:4n,part_size:PART,active:{some:metadata},staged:{some:metadata}}};
      case 'get_active_wasm':
      case 'get_staging_wasm':
      case 'get_release_wasm':{
        const [id,index]=args;
        assert.equal(id,name==='get_staging_wasm'?11n:4n);
        if(missing && index===1)return null;
        const bytes=image.slice(index*PART,(index+1)*PART);
        if(corrupt && index===1)bytes[0]^=1;
        return {some:bytes};
      }
      case 'release_manifest':return {some:metadata};
      default:
        writes.push([name,...args]);
        if(result==='drop')throw new Error('dropped');
        return result;
    }
  }
  return {call,writes};
}

test('published, staged and retained requests return independent exact copies',async()=>{
  for(const kind of ['staging','active','retained']){
    const {call,writes}=peer();
    const view=await readImage(call,{...pins,kind});
    assert.equal(view.parts.length,2);
    assert.deepEqual(view.bytes,image);
    assert.equal(Object.keys(view).includes('bytes'),false);
    view.bytes[0]=255;
    assert.equal(image[0],0);
    assert.deepEqual(writes,[]);
  }
});

test('reject stale pages, changed bytes and an active version change before displaying bytes',async()=>{
  for(const [args,reason] of [[{missing:true},/Missing/],[{corrupt:true},/Bytes/],[{drift:true},/version changed/]]){
    const {call,writes}=peer(args);
    await assert.rejects(readImage(call,pins),reason);
    assert.deepEqual(writes,[]);
  }
});

test('no signer request on interrupted review, wrong registry or stale cleanup terms',async()=>{
  for(const opts of [{corrupt:true},{missing:true}]){
    const {call,writes}=peer(opts);
    await assert.rejects(activateReviewed(call,pins));
    await assert.rejects(clearReviewed(call,{...upload,sealed:false}));
    await assert.rejects(clearReviewed(call,{...upload,received:PART}));
    await assert.rejects(activateReviewed(call,{...pins,registry:Uint8Array.of(17,2)}));
    await assert.rejects(activateReviewed(call,{...pins,role:2}));
    await assert.rejects(activateReviewed(call,{...pins,sha256:'00'.repeat(32)}));
    assert.deepEqual(writes,[]);
  }
});

test('same-session compare-and-set with no repeat on refusal or unknown result',async()=>{
  for(const [result,state] of [[0,'recorded'],[2,'refused'],['drop','uncertain'],[8,'uncertain']]){
    const approval=peer({result}),cleanup=peer({result});
    assert.equal((await activateReviewed(approval.call,pins)).state,state);
    assert.deepEqual(approval.writes,[['activate_wasm',11n,sum,registry,1,4n]]);
    assert.equal((await clearReviewed(cleanup.call,upload)).state,state);
    assert.deepEqual(cleanup.writes,[['clear_chunks',11n,image.length,true]]);
  }
  assert.match(describe(5),/differs/);
  assert.match(describe(6),/migration/);
  assert.match(describe(255),/Unknown/);
});

test('changing the review object after launch cannot change the approved request',async()=>{
  const {call,writes}=peer();
  const copy={...pins,registry:Uint8Array.from(registry)};
  const result=activateReviewed(call,copy);
  copy.session=20n; copy.registry.fill(0); copy.size=1; copy.version=5n;
  assert.equal((await result).state,'recorded');
  assert.deepEqual(writes,[['activate_wasm',11n,sum,registry,1,4n]]);
});
