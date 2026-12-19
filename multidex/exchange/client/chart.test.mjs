import test from 'node:test';
import assert from 'node:assert/strict';
import {chartFrame,chartSeries} from './chart.mjs';

const minute=60_000_000_000n;
const bar=(i,fields={})=>({start_ns:String(BigInt(i)*minute),open:'100',high:'101',low:'99',
  close:'100',volume:'1000000000000000000',...fields});

test('plot real intervals at elapsed time without inserting empty bars',()=>{
  const series=chartSeries([bar(0),bar(1),bar(4)],60);
  const {points}=chartFrame(series,60);
  assert.equal(points.length,3);
  const [a,b,c]=points.map(p=>p.x);
  assert.ok(Math.abs((c-b)-3*(b-a))<0.00001);
  const sparse=chartFrame(chartSeries([bar(0),bar(300_000_000)],60),60);
  assert.equal(sparse.points.length,2);
  assert.ok(sparse.points[0].x<sparse.points[1].x);
});

test('scale the last E8 atom and 18-decimal base quantities before converting to pixels',()=>{
  const quote=10n**35n;
  const first=bar(0,{open:quote,close:quote+1n,high:quote+1n,low:quote,volume:1n});
  const second=bar(1,{...first,start_ns:minute,volume:10n**28n+1n});
  const {points,peak}=chartFrame(chartSeries([first,second],60),60);
  assert.equal(peak,10n**28n+1n);
  assert.ok(points[0].open>points[0].close);
  assert.ok(points[0].height>0&&points[0].height<points[1].height);
  const flat=chartFrame(chartSeries([bar(0,{low:'100',high:'100'})],60),60);
  assert.ok(Number.isFinite(flat.points[0].open));
  assert.equal(flat.points[0].open,flat.points[0].close);
  assert.equal(flat.points[0].x,50);
});

test('only ordered nonempty trades on supported aligned intervals become candles',()=>{
  for(const seconds of [60,300,900,3600,14400,86400,604800]){
    const gap=seconds/60;
    assert.equal(chartSeries([bar(gap),bar(gap*2)],seconds).length,2);
  }
  assert.deepEqual(chartSeries([],60),[]);
  assert.equal(chartSeries(Array.from({length:100},(_,i)=>bar(i)),60).length,100);
  for(const rows of [[bar(0),bar(0)],[bar(1),bar(0)],Array.from({length:101},(_,i)=>bar(i))])
    assert.throws(()=>chartSeries(rows,60));
  for(const fields of [{start_ns:'1'},{start_ns:-1n},{volume:'0'},{open:'102'},{close:'98'},
    {volume:1n<<128n},{low:'0'},{high:'1e2'},{high:NaN},{high:2**65}])
    assert.throws(()=>chartSeries([bar(0,fields)],60));
  assert.throws(()=>chartSeries([bar(0)],61));
});
