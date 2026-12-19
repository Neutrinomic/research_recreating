import {display} from './amounts.mjs';
import {chartSeries,renderChart} from './chart.mjs';

const day=86_400_000_000_000n;
function requireValue(ok){
  if(!ok)throw Error('Inconsistent public market snapshot');
}
function nat(text,bits=128){
  requireValue(typeof text==='string'&&/^(0|[1-9]\d{0,38})$/.test(text));
  const n=BigInt(text);
  requireValue(n<1n<<BigInt(bits));
  return n;
}

// Global IDs can have gaps. Only the pinned market's oldest ID marks the
// end of a paged tape, including after the exchange compacts active rows.
function checkedRows(source,prior,stamp,first){
  requireValue(Array.isArray(source.trades)&&source.trades.length<=200);
  const seen=new Map();
  for(const entry of source.trades){
    const {id,at_ns,price,amount}=entry;
    const match=seen.get(id);
    if(match){
      requireValue(match.at_ns===at_ns&&match.price===price&&match.amount===amount);
      continue;
    }
    const index=nat(id,64),at=nat(at_ns,64);
    requireValue(index>0n&&index<prior&&at<=stamp&&nat(price)>0n&&nat(amount)>0n);
    seen.set(id,{id,at_ns,price,amount});
    prior=index;
    stamp=at;
  }
  const trades=[...seen.values()];
  const last=BigInt(trades.at(-1)?.id??0);
  requireValue(trades.length<=100);
  if(source.has_more===true){
    requireValue(trades.length===100&&first>0n&&last>first);
  }else{
    requireValue(source.has_more===false||source.has_more===undefined&&first===undefined);
    if(first!==undefined)requireValue(last===first);
  }
  return trades;
}

export function checkedOlder(source,snapshot,previous){
  requireValue(source.asset===snapshot.asset&&source.high_water===snapshot.high_water&&
    source.before===previous.id);
  const trades=checkedRows(source,nat(previous.id,64),nat(previous.at_ns,64),nat(snapshot.first_id,64));
  requireValue(trades.length>0);
  return {trades,has_more:source.has_more};
}

// Reconstruct all fully visible buckets. On a longer tape earlier trades
// can extend the oldest loaded bucket and the rolling 24-hour window.
export function checkedMarket(source,{asset,decimals,seconds}){
  requireValue(source.asset===asset&&source.interval_secs===seconds);
  const window=BigInt(seconds)*1_000_000_000n;
  const now=nat(source.now_ns,64),through=nat(source.high_water,64);
  const first=source.first_id===undefined?undefined:nat(source.first_id,64);
  const trades=checkedRows(source,through+1n,now,first);
  requireValue(BigInt(trades[0]?.id??0)===through&&
    nat(source.last)===BigInt(trades[0]?.price??0));
  const bars=[];
  let volume=0n,opening=0n;
  for(const t of [...trades].reverse()){
    const at=BigInt(t.at_ns),price=BigInt(t.price),amount=BigInt(t.amount);
    const start=at/window*window;
    if(bars.at(-1)?.start!==start)
      bars.push({start,open:price,high:price,low:price,close:price,volume:0n});
    const bar=bars.at(-1);
    bar.high=price>bar.high?price:bar.high;
    bar.low=price<bar.low?price:bar.low;
    bar.close=price;
    bar.volume+=amount;
    if(at>=now-day){
      if(!opening)opening=price;
      volume+=amount*price/(100n*10n**BigInt(decimals));
    }
  }
  const rendered=chartSeries(source.candles,seconds),offset=rendered.length-bars.length;
  requireValue(offset===0||source.has_more&&offset>0);
  for(const [i,bar] of bars.entries()){
    const b=rendered[offset+i];
    if(i===0&&source.has_more&&b.volume>bar.volume){
      requireValue(b.start===bar.start&&b.close===bar.close&&b.high>=bar.high&&b.low<=bar.low);
    }else{
      requireValue(Object.keys(b).every(k=>bar[k]===b[k]));
    }
  }
  const total=nat(source.volume_24h),open=nat(source.open_24h);
  if(source.has_more){
    requireValue(rendered.length===100||offset>0||rendered[0].volume>bars[0].volume);
    if(rendered.length<100&&rendered[0].start>=now-day)requireValue(total>volume);
  }
  if(source.has_more&&BigInt(trades.at(-1).at_ns)>=now-day&&total>volume){
    requireValue(open>0n);
  }else{
    requireValue(total===volume&&open===opening);
  }
  return {...source,trades};
}

export function change(last,open){
  const first=BigInt(open),delta=BigInt(last)-first;
  if(!first)return 'unavailable';
  const bp=((delta<0n?-delta:delta)*10_000n+first/2n)/first;
  const sign=bp===0n?'':delta<0n?'-':'+';
  if(bp===0n&&delta)return delta<0n?'down <0.01%':'up <0.01%';
  return sign+(bp/100n)+'.'+String(bp%100n).padStart(2,'0')+'%';
}

export function marketTools({post,table,date}){
  const $=id=>document.getElementById(id);
  const panel=$('activity'),interval=$('interval'),older=$('olderTrades');
  const summary=$('marketSummary'),chart=$('chart'),tape=$('trades');
  const status=document.createElement('p'),latest=document.createElement('button');
  status.setAttribute('role','status');
  status.className='summary';
  latest.type='button';
  latest.textContent='Back to latest';
  latest.hidden=status.hidden=true;
  older.after(latest,status);
  let generation=0,selection,data,page,count=0,offset=0;
  function reset(){
    generation++;
    page=data=undefined;
    chart.replaceChildren();tape.replaceChildren();
    summary.textContent=status.textContent='';
    older.hidden=latest.hidden=status.hidden=true;
    older.disabled=latest.disabled=false;
    offset=count=0;
  }
  function show(){
    const {symbol,decimals}=selection;
    const rows=page.trades.slice(0,count);
    table('trades',['Time UTC','ckUSDC',symbol],rows.map(t=>[
      date(t.at_ns).replace(' UTC',''),display(t.price,8),display(t.amount,decimals)]),
      'No trades in this market.');
    tape.querySelectorAll('.datarow:not(.head)').forEach((row,i)=>row.dataset.tradeId=rows[i].id);
    older.hidden=rows.length===page.trades.length&&!page.has_more;
    latest.hidden=!offset;
    status.hidden=!data.has_more;
    status.textContent='Trades '+(offset+1)+'–'+(offset+rows.length)+' from newest. '+
      (older.hidden?'End of this snapshot.':'Older trades available.');
  }
  latest.onclick=()=>{
    page=data;
    offset=0;
    count=12;
    show();
    tape.scrollTop=0;
    tape.focus();
  };
  older.onclick=async()=>{
    if(!page||older.disabled)return;
    if(count<page.trades.length){
      const height=tape.scrollHeight;
      count=page.trades.length;
      show();
      tape.scrollTop=Math.max(0,height-30);
      if(older.hidden)tape.focus();
      return;
    }
    if(!page.has_more)return;
    const turn=generation,previous=page.trades.at(-1);
    older.disabled=latest.disabled=true;
    status.textContent='Loading older trades…';
    try{
      const result=await post({type:'older',market:data.asset,before:previous.id,through:data.high_water});
      if(turn!==generation||!panel.open)return;
      const next=checkedOlder(result,data,previous);
      offset+=page.trades.length;
      page=next;
      count=page.trades.length;
      show();
      tape.scrollTop=0;
      tape.focus();
    }catch{
      if(turn===generation&&panel.open)
        status.textContent='Older trades unavailable. Use Show older trades to retry this page.';
    }finally{
      if(turn===generation)older.disabled=latest.disabled=false;
    }
  };
  async function load(){
    reset();
    if(!selection||!panel.open)return;
    const turn=generation,seconds=Number(interval.value);
    const {asset,decimals,symbol}=selection;
    summary.textContent='Loading '+symbol+' trades…';
    try {
      const result=await post({type:'tape',market:asset,seconds});
      if(turn!==generation||!panel.open)return;
      page=data=checkedMarket(result,{asset,decimals,seconds});
      renderChart(chart,data.candles,{symbol,decimals,seconds});
      count=12;
      show();
      tape.scrollTop=0;
      const last=data.trades.length?display(data.last,8)+' ckUSDC':'—';
      summary.textContent=symbol+' · Last '+last+' · 24h volume '+display(data.volume_24h,6)+
        ' ckUSDC · 24h change '+change(data.last,data.open_24h)+' · As of '+date(data.now_ns);
    }catch{
      if(turn!==generation||!panel.open)return;
      reset();
      summary.textContent=symbol+' market data unavailable. Refresh to try again.';
    }
  }
  interval.onchange=load;
  panel.ontoggle=load;
  return {
    render(asset,{decimals,symbol}){
      selection={asset,decimals,symbol};
      $('marketTools').hidden=false;
      $('tradesHeading').textContent=symbol+' / ckUSDC · Chart and recent trades';
      void load();
    },
    clear(){
      selection=undefined;
      reset();
      $('marketTools').hidden=true;
    }
  };
}
