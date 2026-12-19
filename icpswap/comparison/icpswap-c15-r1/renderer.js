(()=>{
'use strict';
const node=id=>document.getElementById('cmp-'+id);
const {overview:o,detail:d}=JSON.parse(node('data').textContent);
const m=d.metrics, root=document.getElementById('comparison'), voices=document.getElementById('voices');
const esc=x=>String(x).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const num=(n,p=2)=>n==null?'U':n.toLocaleString('en-US',{maximumFractionDigits:p,minimumFractionDigits:p});
const fmt=n=>num(n,0), series=(t,k)=>m[t].map(x=>x[k].value), money=series('wallet','cyclesM');
const sides=['ICPSwap','RangeSwap'], keys=['icpswap','rangeswap'];
const pair=(v,p=1)=>`<span style="color:var(--a)">${num(v[0],p)}</span><em>→</em><span style="color:var(--b)">${num(v[1],p)}</span>`;
const headers=['ICPSwap','RSX C15'];
const legend=`<div class="cmp-legend"><span class="cmp-a">ICPSwap</span><span class="cmp-b">RangeSwap</span></div>`;
const table=(cols,rows,cls='cmp-stack')=>`<table class="${cls}"><thead><tr>${cols.map(c=>`<th scope="col">${esc(c)}</th>`).join('')}</tr></thead><tbody>${rows.map(r=>`<tr>${r.map((v,i)=>`<td data-caption="${esc(cols[i])}">${v}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
const expand=(title,text,open=false)=>`<details ${open?'open':''}><summary>${esc(title)}</summary>${text}</details>`;
const h=(title,body)=>`<h3>${esc(title)}</h3><p class="cmp-help">${body}</p>`;
const bar=(title,v,p=2,note='',scale=Math.max(1,...v))=>`<div><h4>${esc(title)}</h4><div class="cmp-bars">${v.map((n,i)=>`<div><span class="cmp-${i?'b':'a'}">${sides[i]}</span><div><i style="width:${100*n/scale}%"></i></div><b>${num(n,p)}</b></div>`).join('')}</div>${note?`<p class="cmp-muted">${esc(note)}</p>`:''}</div>`;
const chartGroup=cards=>`<div class="cmp-grid cmp-charts">${cards.join('')}</div>`;
const tabs={scores:'Scorecard',outcomes:'User journeys',speed:'Performance',cost:'IC costs',gates:'Gates & evidence'};
const tile=(key,label,value,note)=>`<button data-panel="${key}" aria-controls="cmp-${key}"><b>${label}</b><strong>${value}</strong><small>${note}</small></button>`;
const idle=m.idle.map(r=>r.total/1e9), percent=(v)=>Math.abs((v[1]/v[0]-1)*100);
node('lead').textContent=`We compared outcomes for ${o.slices.length} of ${d.inventory.length} journeys on one local market. Both pools matched on the tested trades and ${m.outcomes.matched} additional checks. A wallet swap used ${num(percent(money),1)}% fewer pool cycles on C15. Four quiet days cost ${num(percent(idle),1)}% more. ${o.open.length} release checks remain open.`;
node('overview').innerHTML=tile('outcomes','Paired outcome checks',`${m.outcomes.matched} / ${m.outcomes.cases.length}`,'Plus 192 trades per side')+
 tile('speed','Wallet p95 · ms',pair(series('wallet','p95'),2),'Submission to wallet receipt')+
 tile('cost','Wallet cycles · M',pair(money,1),'Per wallet swap')+
 tile('cost','Idle cycles · B',pair(idle,3),'Four simulated days');
const tabbar=root.querySelector('.cmp-switch');
tabbar.innerHTML=Object.entries(tabs).map(([id,label])=>`<button data-panel="${id}" aria-controls="cmp-${id}">${label}</button>`).join('');
let active='scores', selected='C01',diff=false;
function tab(name,focus=false){
 if(!Object.hasOwn(tabs,name))return;
 active=name;
 for(const t of Object.keys(tabs))node(t).hidden=t!==name;
 for(const b of tabbar.children)b.setAttribute('aria-pressed',String(b.dataset.panel===name));
 if(focus){tabbar.querySelector('[aria-pressed=true]').focus({preventScroll:true});tabbar.scrollIntoView({block:'start'});}
}
const show=reviewer=>voices.value==='all'||voices.value===reviewer.toLowerCase();
const scores=r=>voices.value==='all'?r.median:voices.value==='none'?null:(v=>v.a==null||v.b==null?null:[v.a,v.b])(r.reviews.find(v=>show(v.reviewer)));
function cards(rows,summary=false){
 return '<div class="cmp-voices">'+rows.filter(v=>show(v.reviewer)).map(v=>{
  const by=`<div class="byline">${esc(v.reviewer)}<small>${summary?'Verdict':`ICPSwap ${v.a??'U'} · C15 ${v.b??'U'}`}</small></div>`;
  const text=summary?expand('How I checked',`<p>${esc(v.verification)}</p>`):
    expand('Reasons and sources',`<p><b>ICPSwap</b> &nbsp;${esc(v.reasonA)}</p>${v.clarification?`<p><b>Source check</b> &nbsp;${esc(v.clarification)}</p>`:''}<code>${esc(v.sourceA)}</code>
    <p><b>RangeSwap</b> &nbsp;${esc(v.reasonB)}</p><code>${esc(v.sourceB)}</code><p><b>Next check</b> &nbsp;${esc(v.next)}</p>`);
  return `<aside class="opinion ${v.reviewer.toLowerCase()}">${by}<p>${esc(summary?v.verdict:v.comment)}</p>${text}</aside>`;
 }).join('')+'</div>';
}
function rail(r){
 const s=scores(r),marks=s?`<i style="left:${Math.min(...s)*20}%;width:${Math.abs(s[1]-s[0])*20}%"></i><u class="${s[0]===s[1]?'cmp-tie':''}" style="left:${20*s[0]}%"></u><s style="left:${20*s[1]}%"></s>`:'';
 let buttons=voices.value==='none'?`<span></span><b style="grid-column:span 2;color:var(--sub)">${r.id}</b>`:`<span class="cmp-rail" aria-hidden="true">${marks}</span><b style="color:var(--a)">${s?.[0]??'U'}</b><b style="color:var(--b)">${s?.[1]??'U'}</b>`;
 return `<button type="button" class="cmp-row" id="cmp-${r.id}" data-case="${r.id}" aria-pressed="${r.id===selected}" aria-controls="cmp-single"><span>${esc(r.name)} ${r.flag&&voices.value!=='none'?'<span class="cmp-flag" aria-label="Different scores">◇</span>':''}</span>${buttons}</button>`;
}
function dossier(r){
 const plain=voices.value==='none', votes=r.reviews.filter(v=>show(v.reviewer));
 const score=scores(r);
 const extra=plain?'':` · ${r.weight}% weight`;
 let checks='';
 if(r.thresholds){
  const k=r.id==='C09'?'p95':'cyclesM';
  checks=bar(k==='p95'?'Wallet p95 · ms':'Wallet swap · million cycles',series('wallet',k),3);
  if(!plain)checks+=`<p class="cmp-help">One point for each upper bound met, up to five. Bounds are ${r.thresholds.join(', ')}. These local bands were set after the pilot. They are separate from production targets.</p>`;
 }else if(r.id==='C11'){
  checks=`<div class="cmp-callout">384 completed credit swaps per side. Sustained pressure and safe rollover remain unmeasured.</div>`;
 }else if(plain){
  checks='<ul style="padding-left:17px;margin-top:12px">'+r.checks.map(q=>`<li>${esc(q)}</li>`).join('')+'</ul>';
 }else{
  const bit=(which,i)=>votes.length===1?({'1':'Yes','0':'No','?':'U'})[votes[0][which][i]]:votes.map(v=>v[which][i]).join(' · ');
  checks=table(['Check',...headers],r.checks.map((q,i)=>[esc(q),bit('maskA',i),bit('maskB',i)]),'cmp-votes');
  if(votes.length===3)checks+='<p class="cmp-help">Astra · Fable · Neon in each cell. 1 earns a point, 0 earns none.</p>';
 }
 const range=side=>{const v=votes.map(x=>x[side]);return v.some(i=>i==null)?'U':Math.min(...v)===Math.max(...v)?String(v[0]):Math.min(...v)+'–'+Math.max(...v)};
 const summary=score&&votes.length===3?`<p class="cmp-help"><b>Median change &nbsp;${r.delta>0?'+':''}${r.delta} / 5</b> &nbsp;·&nbsp; ICPSwap range ${range('a')} &nbsp;·&nbsp; C15 range ${range('b')}</p>`:'';
 return `<div class="cmp-dossier"><span class="chip">${r.id} &nbsp;·&nbsp; ${esc(r.journeys)}${extra}</span><h3>${esc(r.subject)}</h3><p>${esc(r.basis[0])}</p>${checks}${summary}
 ${r.resolution?`<div class="cmp-callout"><b>Source check</b><p>${esc(r.resolution)}</p></div>`:''}
 ${expand('Evidence for this row',`<p>${esc(r.basis[1])}</p><p>${esc(r.basis[2])}</p><code class="cmp-hash">${esc(r.evidence.join(' · '))}</code>`)}</div>`;
}
function choose(id){
 const r=d.rows.find(x=>x.id===id);
 if(!r)return;
 selected=id;
 for(const b of node('list').querySelectorAll('button'))b.setAttribute('aria-pressed',String(b.dataset.case===id));
 node('single').innerHTML=dossier(r)+'<button class="cmp-back">↑ All categories</button>';
 node('notes').innerHTML=cards(r.reviews);
}
function board(){
 const plain=voices.value==='none', all=voices.value==='all';
 const rows=d.rows.filter(r=>!diff||plain||r.flag);
 if(!rows.some(r=>r.id===selected))selected=rows[0].id;
 const review=d.reviews.find(r=>show(r.reviewer));
 const index=plain?null:all?o.index:[0,1].map(i=>20*d.rows.filter(r=>o.paired.includes(r.id)).reduce((n,r)=>n+scores(r)[i]*r.weight,0)/o.weight);
 const totals=plain?`<div><h3>Evidence by question</h3><p class="cmp-muted">Choose a row to inspect its evidence and limitations.</p></div>`:`<div><div class="cmp-muted">Partial index out of 100 · ${all?'Median per category':esc(review.reviewer)+' only'}</div><strong class="flex">${pair(index)} </strong></div>
 <div><b>${o.paired.length} of ${o.rowIds.length} categories · ${fmt(o.coverage)}% of weight</b><p class="cmp-muted">Scale is unknown. Scores do not measure release readiness.</p></div>
 <label><input id="cmp-diff" type="checkbox" ${diff?'checked':''}> Different scores (${o.dissent.length})</label>`;
 const axis=plain?'':`<div class="cmp-row"><span>Category</span><div class="cmp-axis">${[0,1,2,3,4,5].map(i=>`<span>${i}</span>`).join('')}</div><b style="color:var(--a)">A</b><b style="color:var(--b)">B</b></div>`;
 node('scores').innerHTML=`<div class="apart cmp-index">${totals}</div>
 <div class="cmp-grid cmp-screen"><div><div class="cmp-legend" style="margin-bottom:10px"><span class="cmp-a">A · ICPSwap</span><span class="cmp-b">B · RangeSwap</span>${plain?'':'<span class="cmp-flag">◇ Reviewers differ</span>'}</div>
 <div id="cmp-list">${axis}${rows.map(rail).join('')}</div>
 <p class="cmp-help">${plain?'Scores and comments are hidden.':'U means unmeasured. A diamond inside a circle marks a tie. Select a row for the checks, scores and sources.'}</p></div>
 <div id="cmp-single" aria-live="polite"></div></div><div class="cmp-screen" id="cmp-notes"></div>
 ${plain?'':expand('How the index works',`<p>Each checklist earns one point per documented check. Two numeric rows use fixed thresholds. For each category, take the three scores on each side and use the median. Multiply by its weight, sum, then divide by the paired weight of ${o.weight} and multiply by 20. Both sides use the same rows. The difference filter changes only the list.</p>
 <p class="cmp-help">Each model read both repositories and checked the supplied receipts independently. The reviewers shared local measurements. They did not run three independent benchmarks. Scores express judgments about limited questions. With equal category weights the three-reviewer indices are ${num(o.equalWeight[0],1)} and ${num(o.equalWeight[1],1)}. No winner is declared.</p>`)}
 <div class="cmp-print">${d.rows.map(r=>`<article><h3>${r.id} · ${esc(r.name)}</h3>${dossier(r)}${cards(r.reviews)}</article>`).join('')}</div>`;
 choose(selected);
 if(!plain)node('diff').onchange=e=>{diff=e.target.checked;board();node('diff').focus({preventScroll:true})};
}
function verdicts(){
 let area=node('verdicts');
 area.hidden=voices.value==='none';
 area.innerHTML=area.hidden?'':expand('Reviewer verdicts',cards(d.reviews,true));
}
function journeys(){
 const out=m.outcomes, x=out.oracle;
 const cases=[
 ['J6 · Quote',`${fmt(out.inputOffer)} offered, ${fmt(x.gross)} quoted`,'Unchanged'],
 ['J7 · Minimum',`Minimum ${fmt(out.failedMinimum)} exceeds the quote`,'Refused, unchanged'],
 ['J4 · Fee',`Fee ${out.failedFee} supplied, 2 required`,'Refused, unchanged'],
 ['J7 · Partial swap',`${fmt(x.used)} used, including ${x.fee} fee. ${fmt(out.remainder)} unspent`,`+${fmt(x.gross)} credit`],
 ...out.payouts.map((v,i)=>[['J4 · Subaccount','J10 · LP claim','J11 · LP close'][i],`${fmt(v.gross)} gross − ${v.chargedFee} ledger fee`,`+${fmt(v.net)} token${v.asset}`])];
 const steps=[['partial','Partial swap'],['withdrawal','Withdrawal'],['claim','Claim income'],['close','Close position']];
 const matrix=d.inventory.map(r=>[`<b>${r.id} · ${esc(r.name)}</b><br>${esc(r.role)}`,expand(r.methods+' methods',esc(r.original.join(', '))),esc(r.cases.join(', ')),r.pair?`<b>${r.scope==='setup'?'Setup':'Both matched'}</b><br>${esc(r.pair)}`:'Unpaired']);
 node('outcomes').innerHTML=h('Seven checks on the same position','One owner supplied 3,000 atoms of each asset at a price of one. Liquidity was 1,001,550 between ticks −60 and 60. Two fresh runs reversed the order of the pools. Each outcome is counted once.')+
 table(['Check','Terms in atoms',...headers],cases.map(([a,b,c])=>[a,b,c,c]))+
 `<div class="cmp-chunk"><h3>Follow the balances</h3><div class="cmp-steps">${steps.map(([k,label],i)=>`<button data-step="${i}" aria-pressed="${i===0}"><b>0${i+1}</b>${label}</button>`).join('')}</div>
 <div id="cmp-stage" aria-live="polite"></div><div class="cmp-print" id="cmp-steps-print"></div>
 <p class="cmp-help">Rows show observed balances after the workers finished. The original LP exit goes through available credit first. C15 reserves the payout immediately. These checkpoints cannot show an intervening spend.</p></div>
 ${expand('How the amounts were checked','<p>Integer arithmetic at both range boundaries gives 2,999 output on 3,020 input including the trading fee. Fee growth rounds to nine before the protocol share. Eight remain for the LP. Checks include wallet balances, allowances, physical vaults, subaccount receipts and ledger lengths. The 192 alternating trades used a separate initial state and ended with matching prices and balances.</p>')}
 <div class="cmp-chunk">${h('How much of the service was paired?',`${o.slices.length} of ${d.inventory.length} journeys have paired outcome samples. ${o.setup.length} others appear during setup. The remaining ${d.inventory.length-o.slices.length-o.setup.length} rely on source or earlier RangeSwap exercises. No side-by-side browser or wallet-signing study was run.`)}</div>
 <div class="cmp-callout"><b>Where the workflows differ</b><p>C15 requires explicit partial-fill consent. The client can look up an operation by request ID and see its payment legs. Requests from one owner must stay ordered. An excluded concurrency probe saw a lower ID refused after a higher one was accepted.</p></div>
 ${expand('All 22 journeys and original method names',`<p>Method counts use the earlier build 13 mapping. It records 112 local exercises, 128 partial, 19 changed and 4 open out of 263 original declarations. The RangeSwap column lists separate C15 campaign cases. J21’s populated upgrade was a separate run. A method listing alone does not establish parity.</p>${table(['Journey','ICPSwap methods','C15 campaign','Paired outcome'],matrix,'cmp-table-journey cmp-stack')}`)}
 <p class="cmp-help">See <a href="#journeys">RangeSwap journeys</a> for single-product coverage, including cases with official ledger builds.</p>`;
 function state(i){
  const before=i?steps[i-1][0]:'initial',after=steps[i][0];
  const fields=[['Unused token0',r=>r.credit.balance0],['Unused token1',r=>r.credit.balance1],['Pool vault 0',r=>r.values[1]],['Pool vault 1',r=>r.values[4]],['Owner wallet 0',r=>r.values[0]],['Owner subaccount 1',r=>r.sub1],['Positions owned',r=>r.positions]];
  return table(['Balance',...headers],fields.map(([label,read])=>[label,...['A','B'].map(k=>{const s=out.checkpoints[k],a=fmt(+read(s[before])),b=fmt(+read(s[after]));return a===b?a:`${a} → <b>${b}</b>`})]),'cmp-state');
 }
 function step(i){
  root.querySelectorAll('[data-step]').forEach((el,j)=>el.setAttribute('aria-pressed',String(i===j)));
  node('stage').innerHTML=state(i);
 }
 node('outcomes').querySelector('.cmp-steps').onclick=e=>{const b=e.target.closest('button');if(b)step(+b.dataset.step)};
 node('steps-print').innerHTML=steps.map(([_,k],i)=>`<h4>${k}</h4>${state(i)}`).join('');
 node('stage').className='cmp-screen';
 step(0);
}
function performancePanel(){
 const rows=[];
 for(const [t,label] of [['direct','Credit'],['wallet','Wallet']])for(const [k,q] of [['quoteP50','quote p50'],['p50','p50'],['p95','p95']]){
  rows.push([label+' '+q,...m[t].map(v=>`<b>${num(v[k].value,3)}</b> <br><span class="cmp-muted">${v[k].runs.map(n=>num(n,3)).join(' · ')}</span>`)]);
 }
 const scale=m.scale;
 const points=(key,title,max)=>`<div><h4>${title}</h4>${scale.map(r=>bar(`${r.width} staged · ${r.history} prior trades`,[r.A[key],r.B[key]],2,'',max)).join('')}</div>`;
 const detail=scale.flatMap(r=>['A','B'].map((s,i)=>[`${r.width} / ${r.history} · ${sides[i]}`,...['rate','p50','p95','memoryAfter'].map(k=>{const v=r[s],div=k==='memoryAfter'?1e6:1;return `<b>${num(v[k]/div,3)}</b><br>${v[k+'Range'].map(n=>num(n/div,3)).join('–')}`})]));
 node('speed').innerHTML=h('Time to finish a swap','Each pair ran 32 credit swaps followed by 32 wallet swaps, alternating the direction of a 100-atom trade. We report the median of three fresh pairs. The p95 is observation 31 of 32 after sorting each run.')+
 chartGroup([bar('Credit response · p95 ms',series('direct','p95')),bar('Wallet receipt · p95 ms',series('wallet','p95'))])+
 `<p class="cmp-muted">Credit ends at the update response. Wallet ends at the expected wallet balance, with a paid receipt also checked on C15. Approvals and quotes are outside the timer. Simulator scheduling and client polling are inside it. The p95 varied by more than 10% across wallet runs on both sides.</p>
 ${expand('Run-by-run latency in milliseconds',table(['Route · median then runs',...headers],rows,'cmp-timing cmp-stack'))}
 <div class="cmp-chunk">${h('How one pool handled four traders','Each group staged one or four credit swaps and waited for replies before sending the next group. Six fresh paired installations produced 384 timed completions per side. No timed request was refused or left awaiting a reply.')}</div>
 ${chartGroup([points('rate','Completed swaps per second · higher is faster',220),points('p95','Response p95 in ms · lower is faster',210)])}
 <div class="cmp-callout"><b>Scale remains unmeasured beyond these windows</b><p>These are rates on a shared local host. The next batch waited for the previous one, so this test cannot reveal a sustained arrival limit or queue growth under overload. Price and prior trade count changed together.</p></div>
 ${expand('Rate, p50, p95 and memory ranges',table(['Width / prior','Swaps/s','p50 ms','p95 ms','Total MB'],detail)+'<p class="cmp-help">Each cell gives the median and minimum–maximum over three windows of 32 trades. Total memory uses decimal MB after the window. This test excludes funding, quoting, payload preparation and withdrawal.</p>')}
 ${expand('Excluded probes and the tick boundary','<p>The original probe with unordered IDs from one owner hit a C15 refusal. Another probe stopped when a single-step calculation predicted 98 and the original returned 96. A separate replay confirmed that both pools returned 96 after two rounding steps at tick zero. The timed schedule used four distinct owners and stayed below that boundary after warm-up. Neither aborted probe contributed to the rates.</p>')}`;
}
function costs(){
 const amount=(t,k,unit='instructions')=>keys.map(n=>m.instructions[t][n][k][unit]);
 const cumulative=m.idle.map(r=>r.daily.reduce((a,n)=>a.concat(a.at(-1)+n/1e9),[0]));
 const point=(v,i)=>[36+i*98,185-v*20];
 const ink=i=>i?'var(--b)':'var(--a)';
 const graph=`<svg role="img" aria-label="Cumulative quiet pool cycles in billions. The cost order reverses between the third and fourth daily readings." class="cmp-chart" viewBox="0 0 464 220" font-size="12" fill="var(--sub)">
 ${[0,2,4,6,8].map(x=>`<path d="M36 ${185-x*20}h392" stroke="var(--rule)"/><text x="12" y="${189-x*20}">${x}</text>`).join('')}
 ${[0,1,2,3,4].map(i=>`<text text-anchor="middle" x="${36+i*98}" y="209">${i?'Day '+i:'Start'}</text>`).join('')}
 ${cumulative.map((v,j)=>`<polyline fill="none" stroke="${ink(j)}" stroke-width="2.6" points="${v.map((y,i)=>point(y,i).join(',')).join(' ')}"/>
 ${v.map((y,i)=>{const [cx,cy]=point(y,i);return j?`<path fill="${ink(j)}" d="M${cx} ${cy-5}l5 5-5 5-5-5Z"/>`:`<circle cx="${cx}" cy="${cy}" r="4" fill="${ink(j)}"/>`}).join('')}`).join('')}</svg>`;
 const instructionRows=['direct','wallet'].flatMap(t=>Object.entries({replicated:'Replicated total',submit:'Submission',helpers:'Helper calls',timers:'Global timers',callbacks:'Callbacks',query:'Queries total',quote:'Quote',polls:'Operation polls',inspect:'Inspection'}).map(([k,label])=>[`${t==='direct'?'Credit':'Wallet'} · ${label}`,...amount(t,k).map((v,i)=>`${num(v,v%1?1:0)} · ${amount(t,k,'count')[i]}`)]));
 node('cost').innerHTML=h('Cost per completed action','The pool spent fewer cycles per active trade on C15. The measurements exclude peer canisters and ledger charges. The bars in each pair start at zero and use a common scale for that pair.')+
 chartGroup([bar('Credit swap · M cycles',series('direct','cyclesM'),3),bar('Wallet swap · M cycles',money,3),bar('Mint · M cycles',series('wallet','mintM'),3),bar('After wallet trades · MB',series('wallet','memoryMB'),3)])+
 `<p class="cmp-muted">Active costs use median pool balance changes across three runs. Each route includes 32 trades, a five-second simulated drain, 16 ticks and one status probe. Memory includes the Wasm and IC overhead. Stable memory reported zero on both pools.</p>
 ${expand('Batch debits and cost growth',table(['Route','ICPSwap cycles','C15 cycles'],['direct','wallet'].map(t=>[t==='direct'?'Credit':'Wallet',...m[t].map(x=>x.cyclesM.runs.map(n=>fmt(n*32e6)).join(' · '))]))+`<p class="cmp-help">Separate four-owner load test. Between 8 and 104 prior trades the median per-trade cycle changes were ${m.growth.map(([w,s,n])=>`${s} at width ${w} +${num(n,3)}%`).join(', ')}. Changes below 1% fell within the comparison margin. This test deducted the status probe.</p>`)}
 <div class="cmp-chunk">${h('What the instruction counters captured',`${m.profileRuns} fresh pairs recorded ${m.windows} complete windows and 402 pool executions. Each pair repeated both directions for each route. Component counts and financial outcomes repeated exactly. These shorter captures are separate from the 32-trade cycle batches.`)}</div>
 ${chartGroup(['direct','wallet'].map(t=>bar((t==='direct'?'Credit':'Wallet')+' · M replicated instructions',amount(t,'replicated').map(n=>n/1e6),3)))}
 <p class="cmp-muted">C15 used more instructions on global timers. On the wallet route they accounted for ${num(amount('wallet','timers')[1]/1e6,3)}M instructions versus ${num(amount('wallet','timers')[0]/1e6,3)}M on ICPSwap. Replicated totals include helpers, timers and callbacks.</p>
 ${expand('Instructions and executions per swap',table(['Mean instructions · executions',...headers],instructionRows)+'<p class="cmp-help">Queries include quotes and three C15 operation polls on the wallet route. Inspection is separate. Instruction counts include page charges. The pilot with a truncated trace was excluded.</p>')}
 <div class="cmp-grid cmp-chunk"><div><h3>Quiet pools · billion cycles</h3><p class="cmp-help">Cumulative cost from four daily readings. ICPSwap spent more on day one. C15 had the higher total by day four.</p>${graph}${legend}</div>
 <div class="cmp-dossier cmp-calculator"><span class="chip">Illustrative estimate</span><h3>Four days with trades</h3><label>Credit swaps &nbsp;<output id="cmp-ncredit" for="cmp-credit"></output><input type="range" id="cmp-credit" min="0" max="64" value="0"></label>
 <label>Wallet swaps &nbsp;<output id="cmp-nwallet" for="cmp-wallet"></output><input type="range" id="cmp-wallet" min="0" max="64" value="0"></label>
 <div id="cmp-estimate" aria-live="polite"></div><p class="cmp-muted">Adds measured unit costs to the quiet baseline. Trades can restart timers. Fleet, ledger, upgrade and maintenance costs are excluded.</p></div></div>
 ${expand('Daily readings and calibration',table(['Day','ICPSwap daily','C15 daily','ICPSwap cumulative','C15 cumulative'],[1,2,3,4].map(i=>[i,...m.idle.map(r=>num(r.daily[i-1]/1e9,4)),...cumulative.map(v=>num(v[i],4))]))+'<p class="cmp-help">All values are billions of pool cycles. One matched observation advanced four simulated days at 12 ticks per minute. Each daily difference deducts 1,566,000 cycles for its status read. Both closing checks passed after approval expiry. A whole-fleet comparison remains open.</p>')}`;
 function estimate(){
  const a=+node('credit').value,b=+node('wallet').value;
  node('ncredit').value=a;node('nwallet').value=b;
  const total=idle.map((x,i)=>x+(a*series('direct','cyclesM')[i]+b*money[i])/1000);
  node('estimate').innerHTML=bar('Estimated total · B cycles',total,3);
 }
 node('credit').oninput=node('wallet').oninput=estimate;estimate();
}
function gates(){
 const rows=d.gates.map(g=>[`<span class="chip ${g.state==='pass'?'ok':'warn'}">${g.id} · ${g.state==='pass'?'Sample passed':'Open'}</span><br><b>${esc(g.name)}</b><br>${esc(g.owners)}`,esc(g.a),esc(g.b),`${esc(g.close)}<br><span class="cmp-muted">Needs ${esc(g.depends[0].toLowerCase()+g.depends.slice(1))}.</span>`]);
 const hashes=[['Original commit',d.original],['Original pool',d.images[0]],['C15 pool',d.images[1]],['Registry V7',d.peers.registry.wasm],['Receiver V5',d.peers.fees.wasm],['Catalog V2',d.peers.catalog.wasm],['PocketIC',d.runtime],['Comparison plan',d.planDigest],...d.reviews.map(r=>[r.reviewer+' submission',r.sha])];
 const facts=[['Local pool installation','Rebuilt Motoko pool at 5975bb2','Staged C15 pool, separate from the C14 root'],
 ['Payout timing','Automatic LP amount remains usable until worker debit','Payable amount reserved at commit. Dust stays spendable'],
 ['Uncertain outcome','Admin recovery and failed records in source','Single-product lost-reply run kept 22 reserved until block 13 proved payment'],
 ['Model checks','No paired application model supplied','Bounded TLA+ cases and altered copies, including the 50-state delivery model'],
 ['Arithmetic','Matched narrow-range values','Same fixture plus separate payout and vault induction with assumptions'],
 ['Model correspondence','Unestablished','Reports still say unresolved. No end-to-end Wasm proof']];
 node('gates').innerHTML=h('Four open release checks','Only the matched sample passed its gate. Every open item requires its own evidence. An improved cost or score cannot clear it.')+
 table(['Gate and affected users',...headers,'What would close it'],rows)+
 `<p class="cmp-help">The original serves as a local reference. No judgment about its live deployment is implied. See the <a href="#roadmap">full release map</a> for RangeSwap dependencies.</p>
 <div class="cmp-chunk">${h('How the evidence differs','This comparison covers a DEX, treasury and privileged governance actions. It excludes voting, quorum, browser UX and live network behavior.')}</div>
 ${table(['Question',...headers],facts)}
 ${expand('Evolution across seven lanes',table(['Concern',...headers],d.lanes.map(row=>row.map(esc)))+'<p class="cmp-help">These are implementation differences. No populated migration from ICPSwap to C15 was attempted. A registered C14 to C15 KEEP preserved a fee hold. A separate rejected downgrade retained its predecessor. Older claim prefixes can be incomplete. See <a href="#evolution">evolution evidence</a>.</p>')}
 ${expand('Build identities and review provenance',`<p>December 19, 2026 · Motoko 0.14.14 and RSX 0.1.5 on local PocketIC 16.1. The matched runs used fixture ledgers. The other services here identify single-product evidence only. Astra, Fable 5.2 and Neon independently inspected both sides against the same frozen checks. None of the three reviews constitutes an independent audit.</p>${table(['Identity','Commit or SHA-256'],hashes.map(([k,v])=>[esc(k),`<code class="cmp-hash">${esc(v)}</code>`]))}`)}
 ${expand('Evidence index',`<p>Relative paths refer to the comparison directory in the project archive. The report works offline without these raw files.</p>${table(['Artifact','SHA-256'],Object.entries(d.evidence).map(([k,v])=>[esc(k),`<code class="cmp-hash">${esc(v)}</code>`]))}`)}
 <p class="cmp-help">Reproduction package &nbsp;<code>comparison/icpswap-c15-r1/README.md</code> · Protocol &nbsp;<code>info/RSX-COMPARISON.md</code></p>`;
}
function deepLink(){
 const hash=location.hash.match(/^#cmp-(C\d{2}|scores|outcomes|speed|cost|gates)$/);
 if(!hash)return;
 if(Object.hasOwn(tabs,hash[1]))tab(hash[1]);
 else if(d.rows.some(r=>r.id===hash[1])){selected=hash[1];diff=false;board();tab('scores')}
 tabbar.scrollIntoView({block:'start'});
}
root.addEventListener('click',e=>{
 if(e.target.closest('.cmp-back')){node('list').scrollIntoView({block:'start'});node(selected).focus({preventScroll:true});return;}
 const panel=e.target.closest('button[data-panel]');
 if(panel){
  tab(panel.dataset.panel,!tabbar.contains(panel));
  if(location.protocol!=='about:')history.replaceState(null,'','#cmp-'+panel.dataset.panel);
 }
 const row=e.target.closest('button[data-case]');
 if(row){
  choose(row.dataset.case);
  if(location.protocol!=='about:')history.replaceState(null,'','#cmp-'+selected);
  if(matchMedia('(max-width:980px)').matches)node('single').scrollIntoView({block:'start'});
 }
});
voices.addEventListener('change',()=>{board();verdicts()});
window.addEventListener('hashchange',deepLink);
if(location.protocol==='file:'&&/\/info\/index\.html$/.test(location.pathname)){
 node('files').innerHTML='<a href="../comparison/icpswap-c15-r1/README.md">Local evidence</a> · <a href="RSX-COMPARISON.md">Method</a>';
}
verdicts();board();journeys();performancePanel();costs();gates();tab(active);
if(location.hash.startsWith('#cmp-'))window.addEventListener('load',deepLink);
})();
