// R2 distinguishes independent artifacts, shared runs and qualified code evidence.
const groups={design:'Design & API',artifacts:'Artifact availability',paired:'Paired measurements',unknown:'Unmeasured'};
const methods={P:'Induction',V:'Induction',S:'Bounded',D:'Bounded',H:'Bounded',U:'Partial',R:'Bounded'};
const reviewed=()=>audit.reviews.filter(r=>show(r.name));
const localReport=location.protocol==='file:'&&/\/info\/index\.html$/.test(location.pathname);
const artifact=path=>localReport?`<a href="../${esc(path)}" target="_blank" rel="noopener">${esc(path)} ↗</a>`:esc(path);
const jump=(id,text)=>`<button type="button" class="cmp-link" data-jump="${id}">${esc(text)} →</button>`;
const explain=(heading,text)=>`<div class="cmp-explain"><b>${heading}</b><p>${esc(text)}</p></div>`;
function auditNotes(key){
 return `<div class="cmp-voices">${reviewed().map(v=>`<aside class="opinion ${v.name.toLowerCase()}"><div class="byline">${esc(v.name)}<small>R2 review</small></div>
 <p>${esc(v[key])}</p>${key==='formal'&&v.name==='Astra'?'<p><b>19 Dec 2026 · After review</b> I gave the vault a 3 using the same-owner example. Neon showed that this example never challenged Bo’s balance. For the evidence available at review time, I agree with Neon’s narrower reading.</p>':''}
 ${key==='formal'?expand('Scope of review',esc(v.notes)):''}</aside>`).join('')}</div>`;
}
let faultShown=true;
function vaultTrace(){
 const {guarded,altered}=audit.results.V.spend, sample=faultShown?altered:guarded;
 const change=sample.remaining-sample.held;
 return `<div class="cmp-loss ${change?'':'safe'}"><div>After partial fill<strong>${sample.held} held</strong></div>
 <b>${change?String(change).replace('-','−'):'0'} →</b>
 <div>${change?'Faulty spend':'Spend blocked'}<strong>${sample.remaining} held</strong></div></div>
 <p class="cmp-help">Pool inventory rose by ${sample.inventoryChange}. Total balances reconcile. <b>${change?'Owner entitlement fails.':'Owner entitlement holds.'}</b></p>`;
}
function vaultControl(){
 const x=audit.results.V.spend.guarded;
 return `<p class="cmp-help">Ada funded ${fmt(x.funded)} atoms. A partial fill used ${fmt(x.filled)}. She tries to spend one more atom with ${x.available} available.</p>
 <div class="cmp-screen"><div class="cmp-choice" role="group" aria-label="Compare vault model witnesses">
 <button data-mutation="guarded" aria-pressed="${!faultShown}">Checked model</button>
 <button data-mutation="altered" aria-pressed="${faultShown}">Inject fault</button>
 </div><div class="cmp-trace" aria-live="polite">${vaultTrace()}</div></div>
 <div class="cmp-print">Original guard · ${x.remaining} held. Changed guard · ${audit.results.V.spend.altered.remaining} held.</div>`;
}
node('formal').addEventListener('click',event=>{
 const follow=event.target.closest('button[data-follow]');
 if(follow){
  node('formal').querySelector('.cmp-screen [data-proof="'+follow.dataset.follow+'"]').click();
  const section=node('proofdetail').querySelector('.cmp-follow');
  section.focus({preventScroll:true});
  section.scrollIntoView({block:'start'});
  return;
 }
 const button=event.target.closest('button[data-mutation]');
 if(!button)return;
 faultShown=button.dataset.mutation==='altered';
 for(const item of node('proofdetail').querySelectorAll('[data-mutation]'))item.setAttribute('aria-pressed',String(item===button));
 node('proofdetail').querySelector('.cmp-trace').innerHTML=vaultTrace();
});
let chosenProof='V';
const typeName=['No record','Checked','Bounded','Induction','Trace link','Proof link'];
function postReview(id){
 if(!Object.hasOwn(audit.disputes,id))return '';
 const {guarded,altered,keep}=audit.post;
 const votes=reviewed();
 const reason=voices.value==='none'?'':`<div class="cmp-c04"><b>R2 · ${votes.map(v=>esc(v.name)+' '+(v.votes[id][1]??'U')).join(' · ')}</b>${esc(audit.disputes[id])}</div>`;
 const facts=id==='V'?`<h4>Can Ada’s spend take Bo’s reserve?</h4>
 <p>Ada has no spendable credit. She tries to spend one atom while Bo has seven held. Both versions balance in total.</p>
 ${table(['Z3 trace','Ada held','Bo held','Inventory'],[guarded,altered].map((r,i)=>[i?'Injected fault':'Guarded',r.adaHold.at(-1),r.boHold.slice(-2).join(' → '),'+'+r.inventoryChange]))}
 <p>Z3 proved the original transition preserves the other account. Changing only that transition produced a reachable violation of <code>Frame</code>, the rule protecting the other owner.</p>`:
 `<h4>A payment already held at pool upgrade</h4>
 <div class="cmp-path">7 held → C14 to C15 KEEP → 4 delivered + 3 fee</div>
 <p>TLC checked ${keep.states} states and found ${Object.keys(keep.witnesses).length} reachable examples. It caught all ${Object.keys(keep.controls).length} faults, including a second payment on retry.</p>
 <p>The ledger refused the first attempt for a fee mismatch. The pool had no live call during KEEP. The receiver canister stayed on V5. A lost reply after resume keeps the hold until receipt evidence arrives.</p>
 ${expand('Inspect the new fault traces',table(['Deliberate change','Steps to violation'],Object.entries(keep.controls).map(([k,v])=>[esc(k.slice(5)),esc(v.join(' → '))])))}`;
 const dir='comparison/icpswap-c15-r2/followup/';
 return `${reason}<section class="cmp-follow" tabindex="-1"><div class="kicker">After review · design check only</div>${facts}
 <p class="cmp-help">These new checks leave the original votes unchanged. They do not establish Wasm correspondence.</p>
 ${expand('Reproduce this check',`<p>Run <code>python3 -IB ${dir}recheck.py</code> with the tools in the replay guide.</p><p>${artifact(dir+'results.json')}<br>${artifact(id==='V'?dir+'recheck.py':dir+'proof/HoldAcrossKeep.tla')}</p>`)}</section>`;
}
function proofDetail(id){
 const claim=audit.scope.claims[id], result=audit.results[id], induct=Boolean(result.checks);
 const counts=induct?
   [[Object.keys(result.checks).length,'solver checks'],[Object.values(result.checks).filter(v=>v==='unsat').length,'no violation'],[Object.values(result.checks).filter(v=>v==='sat').length,'reachable cases']]:
   [[result.states,'states'],[Object.keys(result.witnesses).length,'witnesses'],[Object.keys(result.controls).length,'faults caught']];
 const proof=induct?'Z3 · Induction over model steps':'TLC · Bounded TLA+ search';
 const info=induct?table(['Query','Result'],Object.entries(result.checks).map(([k,v])=>[esc(k),esc(v)]))+
   '<p class="cmp-help">For base and preservation, unsat means Z3 found no violating state or step under the assumptions. For examples, sat means a witness exists. The altered model instead returns sat for a preservation violation.</p>':
   table(['Witness requested','One reachable path'],Object.entries(result.witnesses).map(([k,v])=>[esc(k),esc(v.join(' → ')||'Initial state')]))+
   table(['Deliberate fault','Counterexample'],Object.entries(result.controls).map(([k,v])=>[esc(k),esc(v.join(' → ')||'Initial state')]));
 const trace=claim.path||result.controls[result.example].join(' → ');
 let visual=`<div class="cmp-path">${esc(trace)}</div>`;
 if(id==='V')visual=vaultControl();
 if(id==='P')visual=`<div class="cmp-path">gross = held + credit + net + fee</div>`;
 return `<div class="kicker">${proof}</div><h3>${esc(claim.question)}</h3>
 <div class="cmp-counts">${counts.map(([n,s])=>`<div><strong>${fmt(n)}</strong>${s}</div>`).join('')}</div>
 <p>${esc(claim.rule)}</p>${visual}
 ${explain('Deliberate fault · caught',claim.mutation)}
 ${explain('Boundary',claim.limit)}
 ${explain(id==='V'?'Reachability':'Separate observation',claim.observed)}
 ${id==='P'?table(['C15 · fee 3','Available','Held','Refund net'],audit.dust.map(x=>['Residual '+x.residual,x.available,x.reserved,x.refund])):''}
 ${expand('Inspect the proof record',`<p><b>${esc(result.invariant||result.solver)}</b></p>
 <code class="cmp-hash">${artifact('rangeswap/'+result.source)}<br>SHA-256 ${esc(result.sha256)}</code>
 ${id==='V'?'<p>Reachable control path · Partial → Raid</p>':''}
 ${id==='P'?'<p>One success path · '+esc(trace)+'</p>':''}
 ${info}<p class="cmp-help">The local replay can be run with <code>python3 -IB comparison/icpswap-c15-r2/formal.py</code>. See the tool versions in the replay guide.</p>`)}
 ${postReview(id)}`;
}
function proofList(){
 const plain=voices.value==='none';
 const votes=reviewed();
 const rows=audit.plan.claims.map(([id,label])=>{
  const scope= id==='U'?'Upgrade hold':label;
  const levels=plain?[]:votes.length===1?votes[0].votes[id]:audit.levels[id];
  const mark=side=>plain?(side?methods[id]:'No record'):levels[side]===null?
    (votes.length===1?'U · Open':'Disputed'):`<b>${levels[side]}</b> ${typeName[levels[side]]}`;
  const style=plain?methods[id].toLowerCase():levels[1]===3?'induction':levels[1]===2?'bounded':'partial';
  return `<button type="button" data-proof="${id}" aria-pressed="${chosenProof===id}" aria-controls="cmp-proofdetail"><span>${esc(scope)}</span><span>${mark(0)}</span><span class="cmp-method ${style}">${mark(1)}</span></button>`;
 }).join('');
 const key=plain?'':expand('How to read the levels',`<p>These are evidence types, not points to sum or percentages of safety. Induction and exact trace matching answer different questions. A qualified trace can still lack an inductive proof.</p>
 ${table(['Type','Required evidence'],audit.plan.levels.map((v,i)=>[String(i),esc(v)]))}
 <p class="cmp-help">U means that the exact claim is unresolved. Reviewer numbers show individual judgments. A disputed claim has no combined level.</p>`);
 const raw=plain||!votes.length?'':expand('Individual judgments for every claim',table(['Claim',...votes.map(v=>v.name)],audit.plan.claims.map(([id,title])=>[esc(title),...votes.map(v=>v.votes[id].map(n=>n??'U').join(' / '))]))+
 '<p class="cmp-help">ICPSwap / RangeSwap. R2 reports a median type only for complete, undisputed judgments. Select Vault or Upgrade hold to see the differing interpretations and later checks.</p>');
 const count=Object.keys(audit.disputes).length;
 const status=votes.length===3?`${votes.length} reviewers · ${audit.plan.claims.length-count} claims agreed · ${count} disputed`:plain?'Evidence only · review-time models':esc(votes[0].name)+' · original R2 levels';
 return `<p class="cmp-help"><b>${status}</b></p><div class="cmp-proof-list"><div><span>Claim</span><span>ICPSwap</span><span>RangeSwap</span></div>${rows}</div>
 <p class="cmp-help">“No record” means we found no reproducible formal result for the claim at 5975bb2. Two older audits mention formal verification. Delivery and registry mechanisms differ between products. A missing artifact says nothing about a specific defect.</p>
 ${key}${raw}
 ${expand('What the earlier audits cover',`<p>Both Beosin reports describe formal verification using property-based rules on page 12. They cite older commits. The tested ICPSwap revision 5975bb2 is 157 commits beyond 9a8dc8c, with 40 source files changed. The repository has no matching rule set or solver output for these claims at 5975bb2.</p><p>${audit.audits.map(([label,file])=>`<a href="https://github.com/ICPSwap-Labs/icpswap-v3-service/blob/${d.original}/audits/${file}" target="_blank" rel="noopener noreferrer">${label} ↗</a>`).join(' · ')}</p>`)}
 ${expand('Exact claims and their limits',`${table(['Topic','R2 question'],audit.plan.claims.map(([id,n,q])=>[esc(n),esc(q)]))}${Object.values(audit.disputes).map(s=>'<p>'+esc(s)+'</p>').join('')}`)}`;
}
function evidencePanel(){
 const plain=voices.value==='none';
 node('formal').innerHTML=`<div class="apart cmp-formal-head"><div class="kicker">Formal evidence · R2</div><span class="chip warn">Both builds · Wasm link open</span></div>
 <h3>What has a machine-checked proof?</h3>
 <p class="cmp-help">The review covered two inductive proofs about balances and payments and five finite models. Select <b>Vault</b> or <b>Upgrade hold</b> for the checks added after review. Neither current binary has a verified link to these results.</p>
 <div class="cmp-c04">${plain?'The original checklist combined three test artifacts with two formal checks.':`<b>Why the original verification rating was 3/5 vs 4/5</b>`}
 Both projects supplied fixtures. Our harness supplied the local installation and paired state checks for each. RangeSwap added a model with a failing control. The checklist gave no separate credit for induction. Neither supplied exact-build qualification. ${jump('C04','Original checklist')}</div>
 <div class="cmp-grid cmp-proof-grid cmp-screen"><div>${proofList()}
 <div class="cmp-c04 cmp-new"><b>Two checks added after review</b>
 <button class="cmp-link" data-follow="V">Cross-owner spending →</button>
 <p>One altered transfer reduces Bo’s hold from seven to six. Totals still balance. The ownership rule catches the loss.</p>
 <button class="cmp-link" data-follow="U">Payment held during pool upgrade →</button>
 <p>One fee refusal, one upgrade and one retry. TLC detected all four injected faults in this bounded design.</p></div></div>
 <div class="cmp-dossier" id="cmp-proofdetail" aria-live="polite">${proofDetail(chosenProof)}</div></div>
 <div class="cmp-print">${proofList()}${audit.plan.claims.map(([id])=>`<article>${proofDetail(id)}</article>`).join('')}</div>
 <div class="cmp-process">
 <div><b>01 · State the rule</b>Define what must stay true for each owner or payment.</div>
 <div><b>02 · Challenge the model</b>TLC explores bounded states. Z3 checks the initial state and preservation of the rule over arbitrary modeled steps.</div>
 <div><b>03 · Inject a fault</b>Change a rule on purpose. Require a trace that violates the intended property.</div>
 <div><b>04 · Open obligation</b>Map the model to the exact executable. Seven older build 13 trace matches cannot qualify C15.</div></div>
 <p class="cmp-help">Use the claim rows to inspect assumptions and counterexamples. Explore the <a href="#verification">verification layers</a> or ${jump('audit','audit all 12 scores')}.</p>
 ${auditNotes('formal')}`;
}
function scoreAudit(){
 const plain=voices.value==='none';
 const rows=d.rows.map(r=>{
   const v=audit.scope.rows[r.id];
   return [jump(r.id,r.id+' · '+v.label),groups[v.group]+(plain?'':`<br><b>${r.weight}% weight</b>`),esc(v.boundary)];
 });
 const portions=plain?[]:Object.keys(groups).map(group=>{
   const items=d.rows.filter(r=>audit.scope.rows[r.id].group===group);
   const max=items.reduce((s,r)=>s+r.weight,0);
   const totals=group==='unknown'?null:[0,1].map(side=>items.reduce((s,r)=>s+r.weight*scores(r)[side]/5,0));
   return `<div class="cmp-weight"><b>${groups[group]}</b><span>${max} points</span><div><i style="width:${max}%"></i></div>
    <small>${totals?`<span class="cmp-a">${num(totals[0])}</span> · <span class="cmp-b">${num(totals[1])}</span>`:'Both unknown'}</small></div>`;
 });
 node('audit').innerHTML=h('What the original scores actually measured','Six of 22 journeys have matched outcomes. Two more appear during setup. The remaining 14 have no paired sample here.')+
 (plain?'':`<div class="cmp-callout"><b>96% of weight had ratings. Only 22 of 100 points depended directly on paired results.</b><p>The largest share went to six source and API checklists. The two artifact rows also use records from earlier work. Unmeasured scale received no rating.</p></div>
 <div class="cmp-mix">${portions.join('')}</div><p class="cmp-help">Bars give each group’s weight out of 100. Numbers below show the weighted points each product earned before normalization.</p><div class="apart cmp-weight-key">${legend} ${jump('scores','Original scores')}</div>`)+
 `<div class="cmp-chunk">${h('Costs outside the wallet score','C10 counts active wallet swaps on the pool. The four-day quiet period and the memory after wallet swaps both favored ICPSwap. Neither figure estimates fleet cost.')}</div>
 ${chartGroup([bar('Four quiet days · billion cycles',idle,3),bar('Pool memory after swaps · MB',series('wallet','memoryMB'),2)])}
 ${table(['R1 criterion','Evidence basis','What the result leaves open'],rows,'cmp-stack cmp-audit-table')}
 <p class="cmp-help">Select a row to inspect the original checks. G2–G5 remain open. No weighted result can close a <a href="#cmp-gates">release gate</a>.</p>${auditNotes('other')}`;
}
function decision(){
 if(!show('Astra'))return '';
 const latency=series('wallet','p95'), memory=series('wallet','memoryMB');
 const instructions=keys.map(side=>m.instructions.wallet[side].replicated.instructions/1e6);
 const rows=[
  ['Wallet p95 · ms',latency],['Pool cycles per wallet swap · M',money],
  ['Replicated instructions per wallet swap · M',instructions],
  ['Pool cycles per credit swap · M',series('direct','cyclesM')],
  ['Four quiet days · billion cycles',idle],['Pool memory after wallet swaps · MB',memory]
 ];
 const format=v=>num(percent(v),1)+'% '+(v[1]<v[0]?'lower':'higher');
 return `<aside class="opinion astra cmp-decision"><div class="byline">Astra <small>Development choice</small></div>
 <h3>I’d keep developing RangeSwap on RSX</h3>
 <p>The pool reserves a promised payout immediately, so another spend cannot cancel it. The model tests catch an early release. In the matched wallet runs, pool cycle cost was <b>${format(money)}</b> and p95 completion time was <b>${format(latency)}</b>. ICPSwap used less memory and fewer cycles while quiet.</p>
 <p>I’d keep real funds out until we can match the proofs to the current binaries, rehearse recovery and migration, measure sustained load and complete independent review.</p>
 ${expand('How much changed on the local fixtures?',table(['Measurement',...headers,'RangeSwap change'],rows.map(([name,values])=>[name,...values.map(v=>num(v,3)),format(values)]))+
 `<p>Three pairs of 32 trades per route. Instructions use a separate profile. Idle covers one four-day simulation. These figures compare two implementations, compilers and configurations. They cannot isolate the effect of RSX alone.</p>
 <p>The original partial index differed by ${num(o.index[1]-o.index[0],1)} points. That number combines judgments and measurements. It cannot say how much safer either system is.</p>`)}</aside>`;
}
