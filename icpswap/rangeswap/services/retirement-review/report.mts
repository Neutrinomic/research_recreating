import type {Review} from './review.mts';

const actions = {
  'invalid-plan':'Check unique creation IDs, principals, bounds and integer units.',
  'governance':'Reconnect as the governance principal configured on the original registry.',
  'registry-changed':'Refresh the registry version and policy revision, then review the entire list again.',
  'batch-mismatch':'Inspect the original retirement command, caller, order and all per-target results.',
  'unknown-creation':'Look up the original creation receipt. Keep the missing target in the investigation.',
  'not-retired':'Confirm the retained entry has reached retired phase 5.',
  'wrong-creation':'Recover the original canister, creator, ledger pair, tier and code digest.',
  'wrong-client':'Verify the network root, endpoint and generated client release.',
  'pool-changed':'Refresh the original canister version and book revision and repeat every read.',
  'expired':'Obtain a fresh snapshot with a trusted clock and bounded read times.',
  'controllers':'Inspect the pool controller list with governance and the original registry.',
  'unavailable':'Check the original pool, caller permissions and query transport before retrying.'
};

const utc = (ms:number) => ms<=8640000000000000 ? new Date(ms).toISOString() : ms+' ms';

export function markdown(report:Review):string {
  const lines = ['# Retirement review', '', '**Clearance denied. Keep every original canister and registry entry reachable.**', ''];
  if (report.membership === 'denied') {
    const where = report.targetIndex === null ? 'Batch' : 'Target '+(report.targetIndex+1);
    return [...lines, where+' rejected ('+report.reason+'). '+actions[report.reason], ''].join('\n');
  }
  const {plan:p} = report;
  lines.push('Registry '+p.registry+', version '+p.registryVersion+', policy '+p.revision+'.',
    (p.batchId === undefined ? 'Selected retired creations' : 'Retirement batch '+p.batchId)+
    ' verified for governance '+p.governance+'.',
    'Observed '+utc(report.observedFrom)+' to '+utc(report.observedUntil)+'. Diagnostics '+
    (report.complete?'complete':'incomplete')+'.', '',
    '| Creation | Original pool | Book revision | Backup | Exit reserve | Pending book requests | Open returns |',
    '|---|---|---|---|---|---|---|');
  for (const r of report.rows) {
    lines.push('| '+[r.creation,r.pool,r.records,r.backup.state,r.resources?.state??'unknown',
      r.inventory?.pending??'unknown',r.returns?.open??'unknown'].join(' | ')+' |');
  }
  for (const r of report.rows) {
    const {work:w,inventory:i,resources:c,returns:j} = r;
    lines.push('', '## Creation '+r.creation+', canister version '+r.version,'',
      'Amounts in atoms, ordered by '+r.ledgers.join(' and ')+'. Tier '+r.tier+' ppm.',
      '', '- '+(w.mode===1?'Withdrawals only':'Frozen')+'. Takt has '+w.workflows+' pending, '+w.logical+
      ' logical calls and '+w.physical+' physical calls. Reactor has '+w.outgoing+
      ' outgoing and a forwarding backlog of '+w.backlog+'.');
    if (r.backup.capturedAt) lines.push('- History copy at revision '+r.backup.revision+' captured '+utc(r.backup.capturedAt)+'.');
    if (w.paused || w.mode === 2) lines.push('- Inspect the dispatch pause or full freeze before scheduling owner exits.');
    if (r.backup.state !== 'current') lines.push('- Obtain and verify a fresh sealed history copy for this creation.');
    if (c) {
      lines.push('- Liquid cycles '+c.liquid+', exit reserve '+c.reserve+', gap '+c.reserveGap+'.');
      if (c.reserveGap) lines.push('- Escalate the reserve shortfall to governance to protect owner exits.');
      if (c.warnings.length) lines.push('- Review capacity warnings for '+c.warnings.join(', ')+'.');
    } else lines.push('- Cycle evidence unavailable. Check management status and limits.');
    if (i) {
      lines.push('- Accounts '+i.accounts+', operations '+i.operations+', positions '+i.positions+', orders '+i.orders+'.',
        '- Book inventory '+i.inventory.join('/')+' includes protocol '+i.protocol.join('/')+'.',
        '- Available '+i.available.join('/')+' includes dust '+i.dust.join('/')+'. Reserved '+i.reserved.join('/')+'.',
        '- Accounts without exit access '+i.blocked+', fee holds '+i.feeHolds+', disputed legs '+i.disputed+'.');
      if (i.pending) lines.push('- Reconcile reserved payment legs with the original ledger. Never retry an unknown effect.');
      if (i.accounts || i.positions || i.pending)
        lines.push('- Use the private owner refund workflow. Preserve reservations and require fresh approval for each exit.');
      if (i.protocol.some(n=>n>0n)) lines.push('- Reconcile protocol claims with the bound fee receiver.');
    } else lines.push('- Inventory unavailable. Repeat the full scan and reconcile pending operations.');
    if (j) {
      lines.push('- Open returns '+j.open+' across '+j.pages+' pages, including '+j.foreign+' foreign and '+j.disputed+
        ' disputed. Pending pair staging gross '+j.staged.join('/')+'.');
      if (j.open) lines.push('- Verify each unresolved original return against its ledger before any new request.');
    } else lines.push('- The separate return journal is incomplete. Read through the last physical slot.');
  }
  lines.push('', 'An empty book and a current history copy cannot prove settlement. Staging balances, late transfers, '+
    'external receipts and any acknowledged migration still require independent reconciliation.', '');
  return lines.join('\n');
}
