// Read the protected local journal afresh. A missing lock cannot prove that
// the worker is idle. Eligibility describes this reading only. The coordinator
// still owns all authorization, live observations and dispatch decisions.
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {journal, overview, terminal} from './journal.mjs';

const guidance = {
  Admitted:'Recheck the approval, membership, installed version and inventory before fencing or skipping.',
  Fencing:'Verify mode 2 and the original dispatch state. Do not repeat the mode change.',
  Pausing:'Verify dispatch is paused. Wait for Takt, Reactor and ledger calls to drain and compare custody.',
  Stopping:'Confirm the pool has stopped. Recheck the pair, any foreign ledger, connected services and the empty snapshot list.',
  TakingSnapshot:'Inspect the stopped pool. A retry cannot reconstruct a missing snapshot receipt. Do not adopt or replace a snapshot.',
  Ready:'Verify the stopped source image, both pool ledgers, any foreign ledger, the receiver and catalog if connected, and the original snapshot before KEEP.',
  Installing:'Inspect the stopped pool for the approved successor. The old image is inconclusive. Do not resend KEEP.',
  Starting:'Verify the running successor is in mode 2 and check whether dispatch needs pausing.',
  Verifying:'Check the drained pool with both Wire clients and compare the frozen state, snapshot and original pin.',
  Confirming:'Check both registry lookups and the active profile against the approved creation, successor and expected revision. Do not resend registration.',
  Opening:'Recheck the confirmed pin, both frozen inventories and the snapshot before resuming dispatch.',
  Unpausing:'Verify dispatch resumed under mode 2. Compare the inventory and registry before restoring the original mode.',
  Restoring:'Check current mode, access, history, custody and registration. Do not repeat the restore or delete the snapshot.',
  Cleanup:'Recheck the live pool, registration, custody and exact recorded snapshot before cleanup.',
  Removing:'Verify snapshot removal and recheck live custody and registration. Do not repeat deletion.',
  Done:'Verification and cleanup finished. Check current pool and ledger state separately.',
  Skipped:'The approved version check required no upgrade.',
};

function category(task) {
  if (task.stage === 'Done') return 'completed';
  if (task.stage === 'Skipped') return 'skipped';
  if (task.failed) return 'failed';
  return task.attempts === 0 ? 'pending' : 'activeOrInterrupted';
}

function describe(batch, writerLockPresent) {
  const {tasks, ...header} = overview(batch);
  const counts = {pending:0, activeOrInterrupted:0, failed:0, completed:0, skipped:0};
  for (const task of batch.tasks) counts[category(task)]++;
  const held = batch.tasks.find(t => t.id === header.waitingFor);
  return {...header, counts, writerLockPresent,
    unresolvedRevision:held ? held.sentAt + 1 : null,
    possibleOpen:tasks.filter(t => t.possibleOpen).map(t => t.id),
    retryAllEligible:!writerLockPresent && counts.failed > 0 && !counts.pending && !counts.activeOrInterrupted,
    tasks};
}

function detail(summary, task, row) {
  const {waitingFor, unresolvedRevision, writerLockPresent} = summary;
  const {snapshot, action, ...info} = row;
  const status = category(task);
  const blockedBy = !terminal(task) && waitingFor !== task.id ? waitingFor : null;
  const warnings = [];
  const messages = [];
  if (task.failed && ['Stopping','Ready'].includes(task.stage)) {
    warnings.push('Keep the pool stopped. Resolve any change to the approved evidence before retrying.');
    messages.push('Maintenance needs review. Keep your original request number and check its status when the pool is available. Do not send funds a second time.');
  }
  if (info.possibleOpen) {
    warnings.push('The pool may already be open. Verify live custody and permissions before further action.');
    messages.push('This pool may already be open. Check its current status and your last receipt before submitting another request.');
  }
  if (blockedBy) {
    warnings.push('Resolve '+blockedBy+' before continuing this task.');
    messages.push('Maintenance must wait for another pool’s registration at registry revision '+unresolvedRevision+'.');
  } else if (task.stage === 'Confirming') {
    warnings.push('Registration at revision '+unresolvedRevision+' is unconfirmed. Keep the pool fenced.');
    messages.push('Maintenance is waiting for the registry to confirm this pool’s upgrade.');
  }
  if (writerLockPresent) warnings.push('The journal is locked. Check for an active writer or interrupted run.');
  const defaults = {
    pending:'Maintenance is queued.',
    activeOrInterrupted:'Maintenance started. The operator must check its current progress.',
    failed:'Maintenance needs operator review. Check the latest pool status before submitting a request.',
    completed:'Maintenance checks passed at completion. Check current availability before trading.',
    skipped:'The installed release already met the approved version. This run made no change.',
  };
  return {...info, status, blockedBy, warnings, recordedSnapshotId:snapshot,
    retryEligible:task.failed && !terminal(task) && !writerLockPresent && !blockedBy,
    action:blockedBy ? 'waitForRegistration' : action,
    guidance:guidance[task.stage] ?? 'Inspect the journal before proceeding.',
    ownerMessage:messages.length ? messages.join(' ') : defaults[status]};
}

export function operator(directory) {
  function read() {
    const all = journal(directory).read();
    const locked = existsSync(join(directory, 'writer.lock'));
    return all.map(batch => ({batch, summary:describe(batch, locked)}));
  }
  const find = id => read().find(row => row.summary.batch === id);
  return Object.freeze({
    list:() => read().map(({summary:{tasks, ...header}}) => header),
    batch(id) {
      const found = find(id);
      if (!found) return null;
      const {summary, batch} = found;
      return {...summary, tasks:summary.tasks.map((row,i) => detail(summary, batch.tasks[i], row))};
    },
    task(id, taskId) {
      const found = find(id);
      if (!found) return null;
      const {summary, batch} = found;
      const index = batch.tasks.findIndex(t => t.id === taskId);
      if (index < 0) return null;
      const task = batch.tasks[index];
      return {...detail(summary, task, summary.tasks[index]), events:task.events};
    },
  });
}
