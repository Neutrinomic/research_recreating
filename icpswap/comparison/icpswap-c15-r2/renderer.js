(()=>{
'use strict';
const node=id=>document.getElementById('cmp-'+id);
const {overview:o,detail:d,audit}=JSON.parse(node('data').textContent);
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
const tabs={formal:'Formal evidence',audit:'Score audit',scores:'R1 scores',outcomes:'Journeys',speed:'Performance',cost:'IC costs',gates:'Gates'};
const tile=(key,label,value,note)=>`<button data-panel="${key}" aria-controls="cmp-${key}"><b>${label}</b><strong>${value}</strong><small>${note}</small></button>`;
const idle=m.idle.map(r=>r.total/1e9), percent=(v)=>Math.abs((v[1]/v[0]-1)*100);
node('lead').textContent=`We compared outcomes for ${o.slices.length} of ${d.inventory.length} journeys on one local market. Both pools matched on the tested trades and ${m.outcomes.matched} additional checks. A wallet swap used ${num(percent(money),1)}% fewer pool cycles on C15. Four quiet days cost ${num(percent(idle),1)}% more. ${o.open.length} release checks remain open.`;
node('overview').innerHTML=tile('outcomes','Paired outcome checks',`${m.outcomes.matched} / ${m.outcomes.cases.length}`,'Plus 192 trades per side')+
 tile('speed','Wallet p95 · ms',pair(series('wallet','p95'),2),'Submission to wallet receipt')+
 tile('cost','Wallet cycles · M',pair(money,1),'Per wallet swap')+
 tile('cost','Idle cycles · B',pair(idle,3),'Four simulated days');
const tabbar=root.querySelector('.cmp-switch');
tabbar.innerHTML=Object.entries(tabs).map(([id,label])=>`<button data-panel="${id}" aria-controls="cmp-${id}">${label}</button>`).join('');
let active='formal', selected='C04',diff=false;
function tab(name,focus=false){
 if(!Object.hasOwn(tabs,name))return;
 active=name;
 for(const t of Object.keys(tabs))node(t).hidden=t!==name;
 for(const b of tabbar.children)b.setAttribute('aria-pressed',String(b.dataset.panel===name));
 if(focus){tabbar.querySelector('[aria-pressed=true]').focus({preventScroll:true});tabbar.scrollIntoView({block:'start'});}
}
const show=reviewer=>voices.value==='all'||voices.value===reviewer.toLowerCase();
const scores=r=>voices.value==='all'?r.median:voices.value==='none'?null:(v=>v.a==null||v.b==null?null:[v.a,v.b])(r.reviews.find(v=>show(v.reviewer)));
/*@@ASSURANCE@@*/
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
 return `<button type="button" class="cmp-row" id="cmp-${r.id}" data-case="${r.id}" aria-pressed="${r.id===selected}" aria-controls="cmp-single"><span>${esc(audit.scope.rows[r.id].label)} ${r.flag&&voices.value!=='none'?'<span class="cmp-flag" aria-label="Different scores">◇</span>':''}</span>${buttons}</button>`;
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
 return `<div class="cmp-dossier"><span class="chip">${r.id} &nbsp;·&nbsp; ${esc(r.journeys)}${extra}</span><h3>${esc(r.subject)}</h3><p>${esc(r.basis[0])}</p>
 <div class="cmp-callout"><b>${groups[audit.scope.rows[r.id].group]}</b>
 <p>${esc(audit.scope.rows[r.id].boundary)}</p>
 ${r.id==='C04'?jump('formal','See formal proofs'):''}</div>${checks}${summary}
 ${r.resolution?`<div class="cmp-callout"><b>Source check</b><p>${esc(r.resolution)}</p></div>`:''}
 ${expand('Evidence for this row',`<p>${esc(r.basis[1])}</p><p>${esc(r.basis[2])}</p><code class="cmp-hash">${esc(r.evidence.join(' · '))}</code>${(audit.refs[r.id]||[]).map(path=>'<code class="cmp-hash">'+artifact(path)+'</code>').join('')}`)}</div>`;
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
 const totals=plain?`<div><h3>Evidence by question</h3><p class="cmp-muted">Choose a row to inspect its evidence and limitations.</p></div>`:`<div><div class="cmp-muted">R1 · Historical partial index / 100 · ${all?'Median per category':esc(review.reviewer)+' only'}</div><strong class="flex">${pair(index)} </strong></div>
 <div><b>${o.paired.length} of ${o.rowIds.length} categories · ${fmt(o.coverage)}% of weight</b><p class="cmp-muted">Scale is unknown. Only 6/22 journeys have paired outcomes.</p></div>
 <label><input id="cmp-diff" type="checkbox" ${diff?'checked':''}> Reviewer disagreement (${o.dissent.length})</label>`;
 const axis=plain?'':`<div class="cmp-row"><span>Category</span><div class="cmp-axis">${[0,1,2,3,4,5].map(i=>`<span>${i}</span>`).join('')}</div><b style="color:var(--a)">A</b><b style="color:var(--b)">B</b></div>`;
 node('scores').innerHTML=`<div class="cmp-c04"><b>Original assessment · R1</b>
 The numbers summarize narrow questions. Only C02, C09 and C10 score paired runs directly. ${jump('audit','See the limits')} · ${jump('formal','Formal evidence')}</div><div class="apart cmp-index">${totals}</div>
 <div class="cmp-grid cmp-screen"><div><div class="cmp-legend" style="margin-bottom:10px"><span class="cmp-a">A · ICPSwap</span><span class="cmp-b">B · RangeSwap</span>${plain?'':'<span class="cmp-flag">◇ Reviewers differ</span>'}</div>
 <div id="cmp-list">${axis}${rows.map(rail).join('')}</div>
 <p class="cmp-help">${plain?'Scores and comments are hidden.':'U means unmeasured. A diamond inside a circle marks a tie. Select a row for the checks, scores and sources.'}</p></div>
 <div id="cmp-single" aria-live="polite"></div></div><div class="cmp-screen" id="cmp-notes"></div>
 ${plain?'':expand('How the index works',`<p>Each checklist earns one point per documented check. Two numeric rows use fixed thresholds. For each category, take the three scores on each side and use the median. Multiply by its weight, sum, then divide by the paired weight of ${o.weight} and multiply by 20. Both sides use the same rows. The disagreement filter changes only the list.</p>
 <p class="cmp-help">Each model read both repositories and checked the supplied receipts independently. The reviewers shared local measurements. They did not run three independent benchmarks. Scores express judgments about limited questions. With equal category weights the three-reviewer indices are ${num(o.equalWeight[0],1)} and ${num(o.equalWeight[1],1)}. No winner is declared.</p>`)}
 <div class="cmp-print">${d.rows.map(r=>`<article><h3>${r.id} · ${esc(r.name)}</h3>${dossier(r)}${cards(r.reviews)}</article>`).join('')}</div>`;
 choose(selected);
 if(!plain)node('diff').onchange=e=>{diff=e.target.checked;board();node('diff').focus({preventScroll:true})};
}
function verdicts(){
 let area=node('verdicts');
 area.hidden=voices.value==='none';
 area.innerHTML=area.hidden?'':decision()+expand('Original reviewer verdicts · R1',cards(d.reviews,true));
}
/*@@MEASUREMENTS@@*/
function gates(){
 const rows=d.gates.map(g=>[`<span class="chip ${g.state==='pass'?'ok':'warn'}">${g.id} · ${g.state==='pass'?'Sample passed':'Open'}</span><br><b>${esc(g.name)}</b><br>${esc(g.owners)}`,esc(g.a),esc(g.b),`${esc(g.close)}<br><span class="cmp-muted">Needs ${esc(g.depends[0].toLowerCase()+g.depends.slice(1))}.</span>`]);
 const hashes=[['Original commit',d.original],['Original pool',d.images[0]],['C15 pool',d.images[1]],['Registry V7',d.peers.registry.wasm],['Receiver V5',d.peers.fees.wasm],['Catalog V2',d.peers.catalog.wasm],['PocketIC',d.runtime],['R1 plan',d.planDigest],['R2 evidence plan',audit.planHash],...d.reviews.map(r=>[r.reviewer+' submission',r.sha])];
 const facts=[['Local pool installation','Rebuilt Motoko pool at 5975bb2','Staged C15 pool, separate from the C14 root'],
 ['Payout timing','Automatic LP amount remains usable until worker debit','Payable amount reserved at commit. Dust stays spendable'],
 ['Uncertain outcome','Admin recovery and failed records in source','Single-product lost-reply run kept 22 reserved until block 13 proved payment'],
 ['Model checks','Historical audits cite earlier commits. No reproducible model for this revision was located.','Bounded TLA+ cases and altered copies, including the 50-state delivery model'],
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
 const hash=location.hash.match(/^#cmp-(C\d{2}|formal|audit|scores|outcomes|speed|cost|gates|proof-[PVSDHUR])$/);
 if(!hash)return;
 if(hash[1].startsWith('proof-')){chosenProof=hash[1].slice(-1);evidencePanel();tab('formal')}
 else if(Object.hasOwn(tabs,hash[1]))tab(hash[1]);
 else if(d.rows.some(r=>r.id===hash[1])){selected=hash[1];diff=false;board();tab('scores')}
 tabbar.scrollIntoView({block:'start'});
}
root.addEventListener('click',e=>{
 const proof=e.target.closest('button[data-proof]');
 if(proof){
  chosenProof=proof.dataset.proof;
  for(const button of node('formal').querySelectorAll('[data-proof]'))button.setAttribute('aria-pressed',String(button.dataset.proof===chosenProof));
  node('proofdetail').innerHTML=proofDetail(chosenProof);
  if(location.protocol!=='about:')history.replaceState(null,'','#cmp-proof-'+chosenProof);
  if(matchMedia('(max-width:980px)').matches)node('proofdetail').scrollIntoView({block:'start'});
  return;
 }
 const go=e.target.closest('button[data-jump]');
 if(go){
  const key=go.dataset.jump;
  if(Object.hasOwn(tabs,key))tab(key,true);
  else {selected=key;diff=false;board();tab('scores',true)}
  if(location.protocol!=='about:')history.replaceState(null,'','#cmp-'+key);
  return;
 }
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
voices.addEventListener('change',()=>{board();verdicts();evidencePanel();scoreAudit()});
window.addEventListener('hashchange',deepLink);
if(location.protocol==='file:'&&/\/info\/index\.html$/.test(location.pathname)){
 node('files').innerHTML='<a href="../comparison/icpswap-c15-r1/README.md">R1 evidence</a> · <a href="../comparison/icpswap-c15-r2/README.md">Proof replay</a> · <a href="RSX-COMPARISON.md">R1 method</a> · <a href="RSX-SCORING.md">R2 method</a>';
}
verdicts();board();evidencePanel();scoreAudit();journeys();performancePanel();costs();gates();tab(active);
if(location.hash.startsWith('#cmp-'))window.addEventListener('load',deepLink);
})();
