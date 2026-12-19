import test from 'node:test';
import assert from 'node:assert/strict';
import {guardReview,guardRead,guardStatus,boundGuard} from './price-guard.mjs';

const item={type:'replace',user:'Alice',token:1,side:0,price:'1001'};
const ns=s=>String(1_900_000_000_000_000_000n+BigInt(s)*1_000_000_000n);
const quote={code:0,rule:2,conversion:1,asset:1,side:0,price:item.price,epoch:'1',round:'9007199254740993',
  mark:'1001',touch:'0',observed_ns:ns(0),applied_ns:ns(1),now_ns:ns(2),source:1};
const inactive={...quote,rule:0,conversion:0,source:0,epoch:'0',round:'0',mark:'0',observed_ns:'0',applied_ns:'0'};

test('both sides use inclusive integer boundaries and apply the wide rejection first',()=>{
  for(const side of [0,1]){
    for(const [p,code,meets] of [[10,25,false],[11,0,false],[100100,0,false],[100101,24,false],
      [950,26,true],[951,0,true],[1051,0,true],[1052,26,true],[100101,24,true],[10,25,true]]){
      const price=String(p),touch=meets?price:'0';
      const review=guardReview({...item,side,price},{...quote,code,price,touch,side});
      assert.equal(review.refusal,code!==0);
      assert.equal(review.item.touch,touch);
      assert.equal(review.item.round,quote.round);
      assert.equal(review.expires,178_000);
      const rows=Object.fromEntries(review.pairs);
      assert.match(rows['Allowed range'],meets?/0.00000951 ckUSDC to 0.00001051/:/0.00000011 ckUSDC to 0.001001/);
      assert.match(rows['Best opposite'],meets?/ · Crosses$/:/None/);
    }
  }
});

test('one-tick book change and a full-width price cannot be rounded away',()=>{
  const request={...item,price:'1052'};
  assert.equal(guardReview(request,{...quote,price:'1052',touch:'1053'}).refusal,false);
  assert.throws(()=>guardReview(request,{...quote,price:'1052',touch:'1052'}),/unavailable/);
  const max=String((1n<<128n)-1n);
  assert.equal(guardReview({...item,price:max},{...quote,code:24,price:max,touch:max}).refusal,true);
  const review=guardReview(item,{...quote,source:2,now_ns:ns(180)});
  assert.equal(review.expires,0);
  assert.match(Object.fromEntries(review.pairs).Publication,/Anchor fallback.*180 s/);
  assert.throws(()=>guardReview(item,{...quote,now_ns:String(BigInt(ns(180))+1n)}),/Fresh price/);
});

test('stale or malformed publications cannot grant old-profile authority',async()=>{
  for(const change of [{source:0},{epoch:'0'},{round:'01'},{round:4},{mark:1},{conversion:2},
    {touch:'-1'},{code:26},{observed_ns:ns(2)},{applied_ns:ns(3)},{price:'1002'},{side:1},
    {asset:2},{rule:0},{extra:true},{observed_ns:'0'},{now_ns:String(1n<<64n)}])
    assert.throws(()=>guardReview(item,{...quote,...change}));
  for(const q of [null,undefined,inactive])await assert.rejects(guardRead(async()=>q,item,{guard:quote}));
  const read=await guardRead(async request=>{
    assert.deepEqual(request,{type:'priceGuard',user:'Alice',asset:1,side:0,price:item.price});
    return inactive;
  },item,{guard:inactive});
  assert.equal(guardReview(item,read).item,item);
  const fresh=guardReview(item,quote).item;
  assert.ok(boundGuard(fresh));
  for(const k of ['rule','conversion','epoch','round','mark','touch']){
    const copy={...fresh};
    delete copy[k];
    assert.equal(boundGuard(copy),false);
    assert.equal(boundGuard({...item,[k]:fresh[k]}),false);
  }
});

test('snapshot status distinguishes inactive, unavailable, stale and active local prices',()=>{
  assert.match(guardStatus({...inactive,price:'1'},1),/off/);
  assert.match(guardStatus(null,1),/status unavailable/);
  assert.match(guardStatus({...quote,price:'1',code:22},1),/Fresh price unavailable/);
  assert.match(guardStatus({...quote,price:'1',code:25},1),/1 USD = 1 ckUSDC/);
  assert.match(guardStatus({...quote,price:'1',code:25},2),/status unavailable/);
});
