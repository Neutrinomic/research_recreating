import {display,atoms} from './amounts.mjs';

const choices=['0.001','0.01','0.1','0.5','1','5','10','50','100','500','1000'];
export function steps(book){
  const best=BigInt(book.asks[0]?.price??book.bids[0]?.price??0);
  return choices.filter(x=>{
    const unit=atoms(x,8);
    return 10n*unit<best&&best<50_000n*unit;
  });
}

// Preserve best-first order. Outward bin edges are indices, never executable
// prices. A row stores the exact best and worst price that contribute size.
export function group(levels,ask,step){
  const rows=[];
  let total=0n,previous;
  for(const entry of levels){
    const price=BigInt(entry.price),amount=BigInt(entry.amount);
    if(price<=0n||amount<=0n||previous!==undefined&&(ask?price<=previous:price>=previous))
      throw Error('Invalid price levels. Refresh the book.');
    const edge=step===0n?price:((ask?price+step-1n:price)/step)*step;
    if(rows.at(-1)?.edge!==edge)rows.push({edge,best:price,size:0n});
    const row=rows.at(-1);
    row.worst=price;
    row.size+=amount;
    row.total=total+=amount;
    previous=price;
  }
  return rows;
}

export function depthControls(copy){
  const $=id=>document.getElementById(id);
  const grouping=$('groupDepth'),cumulative=$('cumulative'),choicesByMarket=new Map();
  let selected;
  function paint(){
    if(!selected)return;
    const {book,asset,guest}=selected;
    const step=grouping.value==='0'?0n:atoms(grouping.value,8);
    const total=cumulative.checked;
    const asks=group(book.asks,true,step),bids=group(book.bids,false,step);
    const quantity=row=>total?row.total:row.size;
    const max=[...asks,...bids].reduce((n,r)=>quantity(r)>n?quantity(r):n,1n);
    const spread=asks.length&&bids.length?
      'Spread · '+display(asks[0].best-bids[0].best,8)+' ckUSDC':'Waiting for both sides';
    $(guest?'guestSpread':'spread').textContent=spread;
    for(const caption of document.querySelectorAll('.base'))
      caption.textContent=(total?'Cumulative ':'Size · ')+asset.symbol;
    for(const [ask,rows] of [[true,asks],[false,bids]]){
      const target=$(guest?(ask?'guestAsks':'guestBids'):(ask?'asks':'bids'));
      target.replaceChildren();
      if(!rows.length){
        const empty=document.createElement('p');
        empty.className='empty';
        empty.textContent=ask?'No sell orders.':'No buy orders.';
        target.append(empty);
      }
      const action=(className,label,description,onClick)=>{
        const b=document.createElement('button');
        b.type='button';
        b.className=className;
        b.textContent=label;
        b.setAttribute('aria-label',description);
        b.onclick=onClick;
        return b;
      };
      for(const row of ask&&!guest?[...rows].reverse():rows){
        const div=document.createElement('div'),best=display(row.best,8),worst=display(row.worst,8);
        const size=display(quantity(row),asset.decimals),side=ask?'Ask':'Bid';
        const through=best===worst?best:best+' – '+worst;
        const percent=Number(10000n*quantity(row)/max)/100;
        div.className='depth '+(ask?'ask':'bid');
        div.style.setProperty('--extent',percent+'%');
        div.append(action('levelPrice',through,
          side+' price '+best+' ckUSDC, size '+display(row.size,asset.decimals)+' '+asset.symbol+
          (best===worst?'':', through '+worst)+' · Copy price only.',
          ()=>copy(guest,best)),
        action('levelSize',size,side+(total?' cumulative':'')+' quantity '+size+' '+asset.symbol+
          ' · Copy quantity and price '+worst+' ckUSDC.',
          ()=>copy(guest,worst,size)));
        target.append(div);
      }
      if(ask&&!guest)target.scrollTop=target.scrollHeight;
    }
  }
  grouping.onchange=()=>{
    if(!selected)return;
    choicesByMarket.set(selected.book.asset,grouping.value);
    paint();
  };
  cumulative.onchange=paint;
  return {
    render(book,asset,guest){
      selected={book,asset,guest};
      const options=steps(book),pref=choicesByMarket.get(book.asset);
      grouping.replaceChildren(new Option('Exact','0'),...options.map(n=>new Option(n+' ckUSDC',n)));
      grouping.value=options.includes(pref)?pref:'0';
      paint();
    },
    clear(){
      selected=undefined;
      for(const id of ['asks','bids','guestAsks','guestBids','spread','guestSpread'])$(id).replaceChildren();
    }
  };
}
