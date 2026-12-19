import {display} from './amounts.mjs';

const widthNs=seconds=>BigInt(seconds)*1_000_000_000n;
const utc=ns=>new Date(Number(ns/1_000_000n)).toISOString().slice(0,16).replace('T',' ');
const clamp=(x,low,high)=>Math.min(high,Math.max(low,x));

function natural(value,bits) {
  if(typeof value!=='bigint'&&(typeof value!=='string'||!/^(0|[1-9]\d{0,38})$/.test(value)))
    throw Error('Invalid candle amount.');
  const n=BigInt(value);
  if(n<0n||n>=1n<<BigInt(bits))throw Error('Candle amount out of range.');
  return n;
}

// The local market reports only occupied, epoch-aligned buckets. Reject
// inconsistent data instead of sorting it or inventing a missing close.
export function chartSeries(bars,seconds) {
  if(![60,300,900,3600,14400,86400,604800].includes(seconds)||!Array.isArray(bars)||bars.length>100)
    throw Error('Unsupported candle window.');
  let prior=-1n;
  return bars.map(raw=>{
    const start=natural(raw.start_ns,64);
    const [open,high,low,close,volume]=['open','high','low','close','volume'].map(k=>natural(raw[k],128));
    if(start<=prior||start%widthNs(seconds)||!volume||!low||
        low>open||low>close||high<open||high<close)throw Error('Invalid candle range.');
    prior=start;
    return {start,open,high,low,close,volume};
  });
}

// Convert only bounded ratios to screen coordinates. In particular a one-atom
// change next to a very large price survives subtraction before scaling.
const fraction=(n,d)=>Number(n*1_000_000_000n/d)/1_000_000_000;
export function chartFrame(series,seconds) {
  const tick=widthNs(seconds),from=series[0].start,span=series.at(-1).start-from+tick;
  let low=series[0].low,high=series[0].high,peak=series[0].volume;
  for(const bar of series) {
    if(bar.high>high)high=bar.high;
    if(bar.low<low)low=bar.low;
    if(bar.volume>peak)peak=bar.volume;
  }
  const y=value=>high===low?96:28+136*fraction(high-value,high-low);
  // Keep the actual time scale even for very sparse markets. At most 100
  // candles are projected, regardless of how many empty intervals elapsed.
  return {low,high,peak,width:clamp(64*fraction(tick,span),0.35,8),
    points:series.map(bar=>({
      x:2+96*fraction(2n*(bar.start-from)+tick,2n*span),
      open:y(bar.open),high:y(bar.high),low:y(bar.low),close:y(bar.close),
      height:Math.max(1,48*fraction(bar.volume,peak)),
    }))};
}

function element(parent,tag,text='',style={}) {
  const node=document.createElement(tag);
  node.textContent=text;
  Object.assign(node.style,style);
  parent.append(node);
  return node;
}
function vector(parent,tag,attributes) {
  const node=document.createElementNS('http://www.w3.org/2000/svg',tag);
  for(const [name,value] of Object.entries(attributes))node.setAttribute(name,value);
  parent.append(node);
  return node;
}

const direction=bar=>bar.close===bar.open?'Flat':bar.close>bar.open?'Up':'Down';
const color=bar=>bar.close===bar.open?'var(--ink)':bar.close>bar.open?'var(--green)':'var(--red)';
function candle(svg,bar,point,width) {
  const ink=color(bar),x=point.x+'%',left=(point.x-width/2)+'%';
  const group=vector(svg,'g',{'data-candle':bar.start,'data-volume':bar.volume,
    stroke:ink,'stroke-width':1.3});
  vector(group,'line',{x1:x,x2:x,y1:point.high,y2:point.low});
  if(bar.open===bar.close){
    vector(group,'line',{x1:left,x2:(point.x+width/2)+'%',y1:point.open,y2:point.open,'stroke-width':2.5});
  }else{
    vector(group,'rect',{x:left,y:Math.min(point.open,point.close),width:width+'%',
      height:Math.max(1,Math.abs(point.open-point.close)),fill:bar.close>bar.open?'Canvas':ink});
  }
  vector(group,'rect',{x:left,y:248-point.height,width:width+'%',height:point.height,
    fill:ink,stroke:'none',opacity:.8});
}

export function renderChart(container,bars,{symbol,decimals,seconds}) {
  container.replaceChildren();
  const series=chartSeries(bars,seconds);
  if(!series.length){
    element(container,'p','No settled trades for this market.').className='empty';
    return;
  }
  const n=series.length;
  let index=n-1,start=0,size=n,points,guide,marker;
  const root=element(container,'div','',{fontSize:'14px'});
  root.dataset.chart=symbol;
  const legend=element(root,'div');
  legend.dataset.ohlcv='';
  const stamp=element(legend,'strong');
  const fields=element(legend,'div','',{display:'grid',gap:'8px',
    gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,108px),1fr))',marginTop:'8px'});
  const values=[];
  for(const label of ['Open','High','Low','Close','Volume']){
    const cell=element(fields,'div');
    element(cell,'span',label==='Volume'?'Volume · '+symbol:label,
      {display:'block',fontSize:'13px',color:'var(--sub)'});
    const value=element(cell,'strong');
    value.dataset.value=label.toLowerCase();
    values.push(value);
  }
  const frame=element(root,'div','',{display:'grid',gridTemplateColumns:'1fr fit-content(40%)',
    columnGap:'8px',margin:'8px 0',alignItems:'center'});
  const svg=vector(frame,'svg',{role:'slider',tabindex:0,width:'100%',height:256,
    'aria-label':'Inspect '+symbol+' candles in ckUSDC','aria-valuemin':1,'aria-valuemax':n});
  svg.style.touchAction='pan-y';
  svg.style.cursor='crosshair';
  const axis=element(frame,'div','',{color:'var(--sub)',fontSize:'12px',lineHeight:'1.15',display:'grid',
    gridTemplateRows:'56px 80px 56px 64px',alignItems:'center',textAlign:'right'});
  axis.setAttribute('aria-hidden','true');
  const dates=element(frame,'div','',{gridColumn:'1/-1',display:'flex',gap:'10px',
    fontSize:'12px',color:'var(--sub)'});
  const controls=element(root,'div','',{display:'flex',gap:'5px',flexWrap:'wrap',alignItems:'center'});
  function button(label,text,fn){
    const b=element(controls,'button',text);
    b.type='button';
    b.title=label;
    b.setAttribute('aria-label',label);
    b.onclick=fn;
    return b;
  }
  const prev=button('Previous candle','‹',()=>select(index-1));
  const next=button('Next candle','›',()=>select(index+1));
  const more=button('Zoom in','+',()=>zoom(Math.ceil(size/2)));
  const less=button('Zoom out','−',()=>zoom(size*2));
  const fit=button('Fit all','Fit all',()=>{index=n-1;zoom(n);});
  const position=element(controls,'span','',{marginLeft:'auto',color:'var(--sub)'});
  element(root,'p','Use arrow keys or touch to inspect a candle. Gaps show intervals without trades.',
    {color:'var(--sub)',fontSize:'13px',margin:'6px 0'});

  function draw(){
    const visible=series.slice(start,start+size);
    const layout=chartFrame(visible,seconds);
    points=layout.points;
    svg.replaceChildren();
    axis.replaceChildren();
    dates.replaceChildren();
    const {low,high,peak}=layout;
    const middle=(low+high)/2n;
    const labels=[high===low?'':display(high,8),high===low||2n*middle===low+high?display(middle,8):'',
      high===low?'':display(low,8),'Max '+display(peak,decimals)+' '+symbol];
    for(const text of labels)element(axis,'span',text);
    for(const y of [28,96,164,193,248])
      vector(svg,'line',{x1:0,x2:'100%',y1:y,y2:y,stroke:'var(--rule)'});
    guide=vector(svg,'line',{y1:8,y2:248,stroke:'var(--sub)','stroke-dasharray':'4 3'});
    visible.forEach((bar,i)=>candle(svg,bar,points[i],layout.width));
    marker=vector(svg,'circle',{r:3.5,stroke:'Canvas','stroke-width':1.5,fill:'var(--ink)'});
    const endpoints=size===1?[visible[0]]:[visible[0],visible.at(-1)];
    dates.style.justifyContent=size===1?'center':'space-between';
    for(const [i,bar] of endpoints.entries()){
      element(dates,'span',utc(bar.start)+' UTC',{textAlign:i?'right':'left'});
    }
  }
  function inspect(){
    const bar=series[index],point=points[index-start];
    const text=utc(bar.start)+' UTC · '+direction(bar)+' · ckUSDC';
    stamp.textContent=text;
    stamp.style.color=color(bar);
    const spoken=[text];
    for(const node of values){
      const field=node.dataset.value,volume=field==='volume';
      node.textContent=display(bar[field],volume?decimals:8);
      spoken.push(field+' '+node.textContent+(volume?' '+symbol:''));
    }
    position.textContent=(index+1)+' of '+n;
    svg.setAttribute('aria-valuenow',index+1);
    svg.setAttribute('aria-valuetext',position.textContent+', '+spoken.join(', '));
    for(const attr of ['x1','x2'])guide.setAttribute(attr,point.x+'%');
    marker.setAttribute('cx',point.x+'%');
    marker.setAttribute('cy',point.close);
    prev.disabled=index===0;
    next.disabled=index===n-1;
    more.disabled=size===1;
    less.disabled=size===n;
    fit.disabled=size===n&&index===n-1;
  }
  function select(target){
    target=clamp(target,0,n-1);
    if(target===index)return;
    index=target;
    if(index<start||index>=start+size){
      start=clamp(start,index-size+1,index);
      draw();
    }
    inspect();
  }
  function zoom(count){
    size=clamp(count,1,n);
    start=clamp(index-Math.floor(size/2),0,n-size);
    draw();
    inspect();
  }
  svg.onkeydown=event=>{
    if(event.ctrlKey||event.metaKey||event.altKey)return;
    const targets={Home:0,End:n-1,ArrowLeft:index-1,ArrowRight:index+1,
      ArrowDown:index-1,ArrowUp:index+1,PageUp:index+size,PageDown:index-size};
    if(!Object.hasOwn(targets,event.key))return;
    event.preventDefault();
    select(targets[event.key]);
  };
  svg.onpointerdown=svg.onpointermove=event=>{
    const rect=svg.getBoundingClientRect();
    const x=(event.clientX-rect.left)*100/rect.width;
    let nearest=0;
    for(let i=1;i<points.length;i++){
      if(Math.abs(points[i].x-x)<Math.abs(points[nearest].x-x))nearest=i;
    }
    select(start+nearest);
  };
  draw();
  inspect();
}
