// Controller-side advisory. Read health before and after the management
// observation. No maintenance, funding or admission command is issued.
function nat(value, field, min = 0n) {
  if (typeof value !== 'bigint' || value < min) throw new RangeError(field);
  return value;
}

function balance(words) {
  if (!Array.isArray(words) || words.length !== 2 ||
      words.some(n => typeof n !== 'bigint' || n < 0n || n >= (1n << 64n))) {
    throw new RangeError('Invalid balance limbs');
  }
  return (words[1] << 64n) + words[0];
}

function count(n) {
  if (!Number.isSafeInteger(n) || n < 0) throw new RangeError('Invalid count');
  return BigInt(n);
}

// Bind the observations to a specific pool and installed image. A sample is
// informative only at its observation time, never an authorization.
export function budget({pool, wasm, before, status, after, limits}, policy) {
  const unknown = reason => ({state: 'unknown', reason});
  if (!pool || typeof pool !== 'string' || typeof wasm !== 'string' || !/^[a-f0-9]{64}$/.test(wasm)) {
    throw new Error('Expected pool identity and verified image digest');
  }
  if (!before || !status || !after || status.pool !== pool || status.wasm !== wasm ||
      before.pool !== pool || after.pool !== pool) return unknown('identity');
  if (['version','records','epoch','mode','retired','dispatch_paused','pending_operations',
       'ordinary_remaining','workflow_pending','logical_calls','physical_calls','reactor_outgoing']
        .some(field => before[field] === undefined || before[field] !== after[field])) {
    return unknown('changed');
  }
  nat(after.version, 'version');
  nat(after.records, 'records');
  nat(after.epoch, 'epoch');
  if (![0,1,2].includes(after.mode) || typeof after.retired !== 'boolean'
      || typeof after.dispatch_paused !== 'boolean') return unknown('policy');
  // Older releases lack the companion limits query. Callers planning
  // maintenance or running a current release can require this evidence.
  if (!limits && policy.requireLimits) return unknown('missingLimits');
  const warnings = [];
  if (limits) {
    if (limits.pool !== pool || limits.version !== after.version || limits.mode !== after.mode
        || limits.fee_changes !== after.fee_changes || typeof limits.can_restore_mode !== 'boolean'
        || after.worker_remaining !== before.worker_remaining || before.fee_changes !== after.fee_changes)
      return unknown('limitsChanged');
    if (!limits.can_restore_mode) warnings.push('cannotRestoreMode');
    for (const [used, ceiling] of [['modes','max_modes'], ['fee_changes','max_fee_changes'],
      ['policy_changes','policy_change_limit'], ['positions','max_positions'], ['ticks','max_ticks'],
      ['foreign_used','foreign_limit'], ['staged0_used','staged_limit_per_asset'],
      ['staged1_used','staged_limit_per_asset']]) {
      const room = count(limits[ceiling]) - count(limits[used]);
      // Policy removals and disabling orders consume additional protected
      // transitions after the ordinary change allowance is exhausted.
      if (room < 0n && used !== 'policy_changes') return unknown('invalidLimits');
      if (room <= nat(policy.minimumRemaining?.[used] ?? 0n,used)) warnings.push(used);
    }
    if (count(after.worker_remaining) <= nat(policy.minimumRemaining?.worker ?? 0n,'worker')) warnings.push('worker');
  }
  const liquid = balance(after.liquid_cycles);
  // The management read can itself span charged rounds. Use the later
  // balance only when the total moved down in lockstep with liquid cycles.
  const prior = balance(before.liquid_cycles);
  const a = balance(before.cycles), b = balance(after.cycles), observed = nat(status.cycles,'cycles');
  if (prior > a || liquid > b || a < observed || observed < b
      || a - prior !== b - liquid) return unknown('balance');
  const idle = nat(status.idleCyclesPerDay,'idle cycles') * nat(policy.days,'days',1n);
  const pending = count(after.pending_operations);
  const reserve = idle + nat(policy.exitReserve,'exit reserve',1n)
    + pending * nat(policy.perPending,'pending reserve',1n);
  const free = liquid > reserve ? liquid - reserve : 0n;
  const planned = nat(policy.trades,'trades',1n) * nat(policy.perTrade,'trade cost',1n);
  const gap = reserve + planned > liquid ? reserve + planned - liquid : 0n;
  const limited = after.retired || after.dispatch_paused || after.mode !== 0 || !after.epoch
    || count(after.ordinary_remaining) < policy.trades || warnings.length > 0;
  const state = liquid < reserve ? 'reserveShortfall'
    : limited || free < planned ? 'limitNewWork' : 'covered';
  return Object.freeze({state, pool, wasm, version:after.version, records:after.records, liquid,
    pending, idle, reserve, planned, free, gap, limited, limitsChecked:Boolean(limits), warnings:Object.freeze(warnings)});
}
