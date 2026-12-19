import test from 'node:test';
import assert from 'node:assert/strict';
import * as catalogWire from '../../../target/index/catalog-growth-v2/build/catalog.wire.ts';
import {createCatalogReader} from './reader.mjs';

test('generated V2 Wire crosses a hidden length boundary and decodes all 128 principals',async()=>{
  const keys=[
    ...Array.from({length:64},(_,i)=>Uint8Array.of(192+i)),
    ...Array.from({length:64},(_,i)=>Uint8Array.of(0,i)),
  ];
  const owner=Uint8Array.of(1,2,3),catalog=Uint8Array.of(5,1);
  for(const first of [0,64]) {
    let count=0;
    const listed=keys.slice(first);
    const reader=createCatalogReader({catalog,catalogWire,async query(id,method,bytes){
      assert.deepEqual(id,catalog);
      const binding=catalogWire[method];
      const [o,after,limit]=binding.decodeRequest(bytes);
      assert.deepEqual(o,owner);
      count++;
      if(count===3) {
        assert.equal(method,'get_user_pools');
        return binding.encodeResponse(listed);
      }
      assert.equal(method,'owner_pools_page');
      assert.equal(limit,64);
      const pools=count===1?keys.slice(first,64):keys.slice(64);
      if(count===1) assert.equal(after,null);
      else assert.deepEqual(after.some,keys[63]);
      return binding.encodeResponse({some:{owner,pools,examined:64,next:count===1?{some:keys[63]}:null}});
    }});
    const result=await reader.ownerPools(owner);
    assert.deepEqual(result.pools,listed);
    assert.equal(count,3);
  }
});

test('the generated single-query binding sends only the owner and returns a full list without counts',async()=>{
  const owner=Uint8Array.of(7,1),catalog=Uint8Array.of(6,1);
  const keys=Array.from({length:128},(_,i)=>Uint8Array.of(1,i));
  const calls=[];
  const reader=createCatalogReader({catalog,catalogWire,async query(id,method,bytes){
    calls.push(method);
    assert.deepEqual(id,catalog);
    assert.deepEqual(catalogWire.get_user_pools.decodeRequest(bytes),[owner]);
    return catalogWire.get_user_pools.encodeResponse(keys);
  }});
  const result=await reader.listing(owner);
  assert.deepEqual(calls,['get_user_pools']);
  assert.deepEqual(result.pools,keys);
  assert.equal('examined' in result || 'pages' in result,false);
});
