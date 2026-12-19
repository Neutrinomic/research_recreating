import {display} from './amounts.mjs';

const SECOND=1_000_000_000n,MAX_PRIMARY=10n**23n,MAX_ANCHOR=((1n<<64n)-1n)*100_000_000n;
const feeds=['Coinbase','OKX','KuCoin','CoinGecko','HTX','Crypto.com','Binance','Kraken'];
const currencies=['USD','USDT','USDT','USD','USDT','USDT','USDT','USDT'];
const reasons=['Collecting','Quorum','All replies','Timeout','Abandoned'];
const outcomes=['No decision','Primary accepted','Anchor fallback accepted','Pending jump',
  'Weak primary · No usable anchor','Stale','Abandoned'];
const sources=['Unavailable','Primary','Anchor fallback'];
const has=(mask,i)=>!!(mask&(1<<i));
const abs=n=>n<0n?-n:n;
function check(ok){
  if(!ok)throw Error('Inconsistent USD reference data');
}
function nat(text,bits=128){
  check(typeof text==='string'&&/^(0|[1-9]\d{0,38})$/.test(text));
  const n=BigInt(text);
  check(n<1n<<BigInt(bits));
  return n;
}
const time=s=>nat(s,64);
const byte=n=>Number.isInteger(n)&&n>=0&&n<=255;
const exactArray=(a,n)=>Array.isArray(a)&&a.length===n;

// Recompute both snapshots from the reported slots. Doubling medians
// keeps even-sized samples exact. Deviations are from that same center.
function median2(values){
  if(!values.length)return 0n;
  values.sort((a,b)=>a===b?0:a<b?-1:1);
  return values[(values.length-1)>>1]+values[values.length>>1];
}
function group(rows){
  if(rows.length>=3){
    const center2=median2(rows.map(r=>r.price));
    const distance=r=>abs(r.price*2n-center2);
    const mad4=median2(rows.map(distance));
    const factor=[,,,1495n,1363n,1206n,1200n,1140n,1129n][rows.length];
    const kept=rows.filter(r=>distance(r)*200n<=center2||distance(r)*10_000_000n<=14_826n*factor*mad4);
    if(kept.length)rows=kept;
  }
  return {rows,median:median2(rows.map(r=>r.price))};
}

function checkStats(stats,values,mask){
  const valid=values.map((price,i)=>({price,i})).filter(r=>r.price>0n&&has(mask,r.i));
  const {rows,median}=group(valid);
  const usd=group(valid.filter(r=>currencies[r.i]==='USD'));
  const usdt=group(valid.filter(r=>currencies[r.i]==='USDT'));
  const gap=usd.median&&usdt.median?abs(usd.median-usdt.median)*10_000n/usd.median:0n;
  check(stats.usd_count===usd.rows.length&&stats.usdt_count===usdt.rows.length&&
    nat(stats.gap_bps,64)===(gap>10n**15n?10n**15n:gap));
  check(nat(stats.price)===median/2n&&stats.survivors===rows.length&&
    stats.survivor_mask===rows.reduce((mask,r)=>mask|(1<<r.i),0));
  // Pairwise differences yield n*(n-1) times sample variance. The
  // displayed dispersion is floored, but the quality gate is exact.
  let pairSum=0n;
  for(let i=0;i<rows.length;i++)for(let j=0;j<i;j++)
    pairSum+=(rows[i].price-rows[j].price)**2n;
  const n=BigInt(rows.length),shown=nat(stats.dispersion_bps);
  const num=pairSum*20_000n**2n,den=n>1n?n*(n-1n)*median**2n:1n;
  check(shown**2n*den<=num&&(shown+1n)**2n*den>num);
  check(stats.quality===(n>=3n&&num<=50n**2n*den));
}

function checkSample(s,m,now){
  check(s?.code===0&&s.asset===m.asset&&s.round===m.latest&&s.epoch===m.epoch&&s.round!=='0');
  check(byte(s.mask)&&byte(s.decision_mask)&&(s.mask&s.decision_mask)===s.decision_mask);
  check(byte(s.reason)&&s.reason<reasons.length&&byte(s.outcome)&&s.outcome<outcomes.length);
  check(exactArray(s.prices,8)&&exactArray(s.arrivals,8));
  const start=time(s.dispatch_ns),end=time(s.closed_ns),observed=time(s.observed_ns);
  const candidate=nat(s.candidate),at=time(s.candidate_ns);
  check(start>0n&&start<=now&&now-start<120n*SECOND&&end<=now&&at<=end);
  const prices=s.prices.map(p=>nat(p));
  let oldest=end;
  for(let i=0;i<8;i++){
    const arrival=time(s.arrivals[i]),price=prices[i];
    check(price<MAX_PRIMARY&&has(s.mask,i)===(arrival>0n));
    if(!arrival)check(!price);
    else{
      check(arrival>=start&&arrival<=now);
      if(has(s.decision_mask,i)){
        check(arrival<=end);
        if(price&&arrival<oldest)oldest=arrival;
      }else check(arrival>=end);
    }
  }
  checkStats(s.current,prices,s.mask);
  checkStats(s.sealed,prices,s.decision_mask);
  check((s.reason===0)===m.active.includes(s.round));
  if(!s.reason){
    check(!end&&!s.decision_mask&&!s.outcome&&!observed&&s.mask!==255);
  }else{
    check(end>=start&&observed===oldest&&s.outcome>0);
    if(s.reason===1)check(s.decision_mask!==255&&s.sealed.quality&&s.sealed.survivors>=5);
    if(s.reason===2)check(s.decision_mask===255);
    if(s.reason===3)check(end-start>=8n*SECOND&&end-start<16n*SECOND);
    if(s.reason===4)check(end-start>=16n*SECOND);
    check((s.reason===4)===(s.outcome===6));
  }
  if([1,2,3].includes(s.outcome)){
    check(candidate>0n&&at>0n);
    if(s.sealed.quality)check(s.outcome!==2&&s.candidate===s.sealed.price&&at===observed);
    else check(s.outcome!==1&&candidate<=MAX_ANCHOR&&end-at<=180n*SECOND);
    if(s.outcome!==3)check(m.published===s.round&&m.price===s.candidate&&m.observed_ns===s.candidate_ns&&
      m.source===s.outcome&&m.dispatch_ns===s.dispatch_ns&&m.applied_ns===s.closed_ns);
  }else check(!candidate&&!at);
  if(s.outcome===4)check(!s.sealed.quality);
}

export function checkedPrices(data,market){
  const {mark:m,sample}=data;
  check(Number.isInteger(market)&&market>=1&&market<=4&&m?.asset===market&&m.code===0);
  const now=time(m.now_ns),epoch=time(m.epoch),latest=time(m.latest),published=time(m.published);
  check(now>0n&&published<=latest&&[0,1,2].includes(m.source));
  const accepted=time(m.accepted),fallbacks=time(m.fallbacks),sequence=time(m.sequence);
  check(accepted<=latest&&fallbacks<=accepted);
  check(Array.isArray(m.active)&&m.active.length<=2);
  let previous=0n;
  for(const id of m.active){
    const n=time(id);
    check(n>previous&&n<=latest&&n!==published);
    previous=n;
  }
  check(exactArray(m.publishers,epoch?9:0)&&new Set(m.publishers).size===m.publishers.length);
  for(const p of m.publishers)check(typeof p==='string'&&p.length>=8&&p.length<=63&&
    /^(?:[a-z2-7]{5}-){1,10}[a-z2-7]{1,5}$/.test(p)&&p!=='aaaaa-aa'&&p!=='2vxsx-fae');
  const price=nat(m.price),dispatch=time(m.dispatch_ns),observed=time(m.observed_ns),applied=time(m.applied_ns);
  if(published){
    check(accepted>0n&&m.source!==0&&price>0n&&dispatch>0n&&observed>0n&&
      dispatch<=applied&&observed<=applied&&applied<=now);
    if(m.source===1)check(price<MAX_PRIMARY&&observed>=dispatch);
    else check(price<=MAX_ANCHOR&&fallbacks>0n&&applied-observed<=180n*SECOND);
  }else check(!price&&!m.source&&!dispatch&&!observed&&!applied&&!accepted);
  const pending=nat(m.pending),first=time(m.first_ns),last=time(m.latest_ns);
  if(pending)check(published>0n&&first>observed&&last>=first&&last<=now&&pending<=MAX_ANCHOR);
  else check(!first&&!last);
  const anchor=nat(m.anchor),anchorAt=time(m.anchor_ns),warning=nat(m.warning_bps),warningAt=time(m.warning_ns);
  if(anchor)check(sequence>0n&&anchor<=MAX_ANCHOR&&anchorAt>0n&&anchorAt<=now);
  else check(!anchorAt);
  if(warning)check(anchor>0n&&warning>300n&&warningAt>0n&&warningAt<=now);
  else check(!warningAt);
  if(!epoch)check(!latest&&!sequence);
  if(sample!==null)checkSample(sample,m,now);
  return data;
}

const price=value=>value==='0'?'—':display(value,8)+' USD';
const age=n=>display(n,9)+' s';
const round=id=>id==='0'?'—':'#'+id;
const hex=value=>'0x'+value.toString(16).padStart(2,'0');
const status=(stats,i,price)=>price==='0'?'Failed':has(stats.survivor_mask,i)?'Included':'Trimmed';

export function priceView(data,market,date){
  const {mark:m,sample:s}=checkedPrices(data,market);
  const stamp=ns=>ns==='0'?'—':date(ns);
  const now=time(m.now_ns),since=ns=>now-time(ns);
  const anchor=m.anchor==='0'?'—':price(m.anchor)+' · '+age(since(m.anchor_ns))+' old'+
    (since(m.anchor_ns)>180n*SECOND?' · Stale for fallback':'');
  const summary=[
    ['Published round',round(m.published)],['Latest round',round(m.latest)],
    ['Observed',stamp(m.observed_ns)],['Dispatched',stamp(m.dispatch_ns)],['Applied',stamp(m.applied_ns)],
    ['Snapshot',stamp(m.now_ns)],['Accepted',m.accepted],['Fallbacks',m.fallbacks],
    ['Anchor',anchor],['Anchor observed',stamp(m.anchor_ns)],['Anchor sequence',m.sequence],
    ['Epoch',m.epoch],['Open rounds',m.active.map(round).join(', ')||'None'],
  ];
  const pending=m.pending==='0'?'':'Pending jump · '+price(m.pending)+' · First seen '+stamp(m.first_ns)+
    ' · Latest observation '+stamp(m.latest_ns)+'. This price has not been published.';
  const warningAge=since(m.warning_ns);
  const warn=m.warning_bps!=='0'&&warningAge<=600n*SECOND;
  const warning=warn?'Anchor warning · '+m.warning_bps+' bps · '+age(warningAge)+' old at snapshot. The warning does not veto a price.':'';
  const decision=[],rows=[];
  if(s){
    const late=feeds.filter((_,i)=>s.reason&&has(s.mask,i)&&!has(s.decision_mask,i)).length;
    decision.push(['Round',round(s.round)],['Closed by',reasons[s.reason]],['Outcome',outcomes[s.outcome]],
      ['Late replies',String(late)],['Round dispatch',stamp(s.dispatch_ns)],['Closed',stamp(s.closed_ns)],
      ['Primary observation',stamp(s.observed_ns)],['Candidate',price(s.candidate)],['Candidate observed',stamp(s.candidate_ns)],
      ['Decision mask',hex(s.decision_mask)],['Reply mask',hex(s.mask)]);
    for(const [label,stats] of [['Decision',s.sealed],['Latest',s.current]]){
      const open=label==='Decision'&&!s.reason;
      const comparable=stats.usd_count>0&&stats.usdt_count>0;
      decision.push([label+' price',price(stats.price)],[label+' survivors',String(stats.survivors)],
        [label+' dispersion',stats.dispersion_bps+' bps'],[label+' quality',open?'Unsealed':stats.quality?'Pass':'Weak'],
        [label+' USD / USDT',stats.usd_count+' / '+stats.usdt_count],
        [label+' gap',comparable?stats.gap_bps+' bps':'Unavailable'],[label+' survivor mask',hex(stats.survivor_mask)]);
      if(comparable&&BigInt(stats.gap_bps)>100n)
        decision.push([label+' divergence','USD and USDT medians differ by more than 100 bps.']);
    }
    for(const [i,name] of feeds.entries()){
      const seen=has(s.mask,i),value=s.prices[i];
      const decisionState=!seen?'Absent':!s.reason?'Collecting':!has(s.decision_mask,i)?'Late':status(s.sealed,i,value);
      rows.push([name,currencies[i],!seen?'Absent':value==='0'?'Failed':display(value,8),
        stamp(s.arrivals[i]),decisionState,seen?status(s.current,i,value):'Absent']);
    }
  }
  let note='';
  if(!s)note=m.latest==='0'?'No round has started.':'Latest round details unavailable or outside the 120 s retention window.';
  else if(!s.reason)note=since(s.dispatch_ns)>=8n*SECOND?'Past the collection deadline. The timer has yet to close this round.':
    'Collecting readings. The latest numbers are provisional.';
  else if(s.reason===4)note='Abandoned round. These readings were not used for publication.';
  else if(s.outcome===5)note='Stale evidence. This round did not update the published price.';
  return {summary,decision,rows,pending,warning,note,
    value:m.price==='0'?'No published price':price(m.price),source:sources[m.source],
    age:m.observed_ns==='0'?'':age(since(m.observed_ns))+' old at snapshot'+(since(m.observed_ns)>60n*SECOND?' · Aging':''),
    warningMs:warn?Number((600n*SECOND-warningAge)/1_000_000n)+1:0,
    publishers:m.publishers.map((p,i)=>[feeds[i]||'Anchor',p])};
}

export function setupMarks({post,date,lines,table,scope}){
  const $=id=>document.getElementById(id);
  const read=$('priceRead'),close=$('priceClose'),panel=$('priceData'),notice=$('priceNotice');
  let turn=0,alarm;
  const text=(id,value)=>{$(id).textContent=value;};
  function message(id,value){
    text(id,value);
    $(id).hidden=!value;
  }
  function clear(){
    ++turn;
    clearTimeout(alarm);
    read.disabled=false;
    close.hidden=panel.hidden=true;
    notice.textContent='';
    for(const id of ['priceSummary','priceDecision','priceSources','pricePublishers','priceValue','priceSource',
      'priceAge','pricePending','priceWarning','priceRoundNote','priceAsset'])$(id).replaceChildren();
    $('priceIdentities').open=false;
  }
  close.onclick=()=>{clear();read.focus();};
  read.onclick=async()=>{
    if(read.disabled)return;
    clear();
    const {market,user}=scope();
    const saved=turn;
    const current=()=>turn===saved&&market===scope().market&&user===scope().user;
    read.disabled=true;
    close.hidden=false;
    notice.textContent='Checking the local USD reference…';
    try{
      const data=await post({type:'prices',market});
      if(!current())return;
      const view=priceView(data,market,date);
      if(data.mark.epoch==='0'){
        notice.textContent='The local price fixture is not configured.';
        return;
      }
      const symbol=['','ckBTC','ckETH','ICP','ckSOL'][market];
      text('priceAsset',symbol+' · Published indication');
      text('priceValue',view.value);
      text('priceSource',view.source);
      text('priceAge',view.age);
      message('pricePending',view.pending);
      message('priceWarning',view.warning);
      // Expire the banner locally without polling or mutating the snapshot.
      if(view.warningMs)alarm=setTimeout(()=>{if(current())message('priceWarning','');},view.warningMs);
      lines('priceSummary',view.summary);
      lines('pricePublishers',view.publishers);
      message('priceRoundNote',view.note);
      $('priceDiagnostics').hidden=!view.rows.length;
      if(view.rows.length){
        lines('priceDecision',view.decision);
        table('priceSources',['Source','Group','Reading','Arrival','Decision','Latest'],view.rows,'');
      }
      panel.hidden=false;
      notice.textContent=symbol+' snapshot · '+date(data.mark.now_ns);
    }catch{
      if(!current())return;
      clear();
      notice.textContent='USD reference unavailable. Check again to request a new snapshot.';
    }finally{
      if(current())read.disabled=false;
    }
  };
  return {clear};
}
