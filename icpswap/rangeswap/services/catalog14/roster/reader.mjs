// Compare a trusted V5 registry and the catalog by pool principal. The only
// transport is query. No principal returned by a page becomes a call target.
const CAP = 128, PAGE = 32;
const tiers = new Map([[500, 10], [3000, 60], [10000, 200]]);
const messages = {
  setup: 'Check the pinned services, reviewed entries, timeout and generated query bindings.',
  changed: 'Registry records changed. Discard this scan and start again.',
  invalid: 'A registry or catalog reply is inconsistent. Check the deployment before rescanning.',
  identity: 'The catalog and registry disagree on an enrolled source. Review that deployment.',
  offline: 'A query failed. Start a new scan when the service is available.',
  timeout: 'A roster query timed out. Start a new scan when ready.',
  cancelled: 'Roster scan cancelled.',
};

export class CatalogRosterError extends Error {
  constructor(code) {
    super(messages[code]);
    this.name = 'CatalogRosterError';
    this.code = code;
  }
}

function requireValue(ok, code = 'invalid') {
  if (!ok) throw new CatalogRosterError(code);
}
const bytes = p => new Uint8Array(p);
const matches = (a, b) => a instanceof Uint8Array && a.length === b.length && a.every((v, i) => v === b[i]);
const u64 = n => typeof n === 'bigint' && n >= 0n && n < 1n << 64n;

function principal(p, code) {
  requireValue(p instanceof Uint8Array && p.length >= 1 && p.length <= 29 &&
    !(p.length === 1 && p[0] === 4), code);
  return bytes(p);
}

function binding(wire, name) {
  const b = wire?.[name];
  requireValue(b?.methodName === name && b.mode === 'query' &&
    typeof b.encodeRequest === 'function' && typeof b.decodeResponse === 'function', 'setup');
  return {name, encode:b.encodeRequest.bind(b), decode:b.decodeResponse.bind(b)};
}

// Copy every field used across awaits. The generated registry record uses
// byte principals and a list of u8 for hash. Phase may change on retirement.
function entry(raw, registry, catalog, phase) {
  const code = phase === undefined ? 'setup' : 'invalid';
  const id = principal(raw?.id, code), creator = principal(raw.creator, code);
  const a = principal(raw.ledger0, code), b = principal(raw.ledger1, code);
  const {creation, tier, spacing} = raw;
  requireValue(!matches(id, registry) && !matches(id, catalog) && !matches(a, b) &&
    !matches(id, a) && !matches(id, b) && u64(creation) && creation > 0n &&
    Number.isInteger(tier) && tier > 0 && tier < 1_000_000 &&
    Number.isInteger(spacing) && spacing > 0 && spacing <= 0x7fffffff, code);
  requireValue((Array.isArray(raw.hash) || raw.hash instanceof Uint8Array) && raw.hash.length === 32, code);
  const hash = Array.from(raw.hash);
  requireValue(hash.every(n => Number.isInteger(n) && n >= 0 && n <= 255), code);
  if (phase !== undefined) {
    requireValue(raw.phase === phase && tiers.get(tier) === spacing && hash.some(n => n !== 0));
  }
  const row = {id, creation, phase, hash, creator, ledger0:a, ledger1:b, tier, spacing};
  return Object.getPrototypeOf(raw) === null ? Object.setPrototypeOf(row, null) : row;
}

function reviewed(pin, row, registry) {
  return pin && matches(pin.registry, registry) && pin.creation === row.creation &&
    matches(pin.id, row.id) && matches(pin.creator, row.creator) &&
    matches(pin.ledger0, row.ledger0) && matches(pin.ledger1, row.ledger1) &&
    pin.tier === row.tier && pin.spacing === row.spacing &&
    pin.hash.every((n, i) => n === row.hash[i]);
}

function enrolled(reply, row, registry) {
  if (reply === null) return false;
  requireValue(reply && Object.hasOwn(reply, 'some'));
  const d = reply.some;
  // Retirement, market data and published revisions can legitimately lag.
  requireValue(d && matches(d.pool, row.id) && matches(d.registry, registry) &&
    d.creation === row.creation && matches(d.creator, row.creator) &&
    matches(d.token0?.id, row.ledger0) && matches(d.token1?.id, row.ledger1) &&
    d.fee_ppm === row.tier && d.spacing === row.spacing, 'identity');
  return true;
}

export function createCatalogRoster({registry, catalog, registryWire, catalogWire, query, approved,
  timeoutMs = 5000} = {}) {
  registry = principal(registry, 'setup');
  catalog = principal(catalog, 'setup');
  requireValue(!matches(registry, catalog) && Array.isArray(approved) && approved.length <= CAP &&
    typeof query === 'function' && Number.isInteger(timeoutMs) && timeoutMs >= 1 && timeoutMs <= 30000, 'setup');
  const growth = binding(registryWire, 'growth_capacity');
  const pools = binding(registryWire, 'pools');
  const metadata = binding(catalogWire, 'metadata');
  const pins = new Map(), generations = new Set();
  for (const raw of approved) {
    const pin = entry(raw, registry, catalog);
    // V5 Entry has no registry field. Bind the review to this registry.
    // A caller can additionally retain the origin with its approval.
    pin.registry = Object.hasOwn(raw, 'registry') ? principal(raw.registry, 'setup') : registry;
    const key = String(pin.id);
    requireValue(!pins.has(key) && !generations.has(pin.creation), 'setup');
    pins.set(key, pin);
    generations.add(pin.creation);
  }

  async function scan({signal} = {}) {
    requireValue(signal === undefined || (typeof signal?.aborted === 'boolean' &&
      typeof signal.addEventListener === 'function' && typeof signal.removeEventListener === 'function'), 'setup');
    const active = () => requireValue(!signal?.aborted, 'cancelled');

    async function read(target, method, args) {
      active();
      let encoded;
      try { encoded = method.encode(args); }
      catch { throw new CatalogRosterError('setup'); }
      const cancelled = () => new CatalogRosterError('cancelled');
      let timer, cancel;
      try {
        const deadline = new Promise((_, reject) => {
          cancel = () => reject(cancelled());
          signal?.addEventListener('abort', cancel, {once:true});
          timer = setTimeout(() => reject(new CatalogRosterError('timeout')), timeoutMs);
        });
        const send = async () => {
          try { return await query(bytes(target), method.name, encoded); }
          catch { throw new CatalogRosterError('offline'); }
        };
        const raw = await Promise.race([send(), deadline]);
        active();
        try { return method.decode(raw); }
        catch { throw new CatalogRosterError('invalid'); }
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
      }
    }

    async function revision() {
      const capacity = await read(registry, growth, []);
      requireValue(capacity?.pool_limit === CAP && u64(capacity.records));
      return capacity.records;
    }

    const records = await revision(), rows = [], ids = new Set(), creations = new Set();
    for (const phase of [3, 4, 5]) {
      let after = 0n;
      while (true) {
        const page = await read(registry, pools, [phase, after, PAGE]);
        requireValue(Array.isArray(page) && page.length <= PAGE && rows.length + page.length <= CAP);
        for (const raw of page) {
          const row = entry(raw, registry, catalog, phase);
          const key = String(row.id);
          requireValue(row.creation > after && !ids.has(key) && !creations.has(row.creation));
          ids.add(key);
          creations.add(row.creation);
          rows.push(row);
          after = row.creation;
        }
        // Even at CAP the next query must prove an exact page has ended.
        if (page.length < PAGE) break;
      }
    }

    const entries = [], review = [], recovery = [], unapproved = [];
    for (const row of rows) {
      const display = await read(catalog, metadata, [bytes(row.id)]);
      const present = enrolled(display, row, registry);
      const allowed = reviewed(pins.get(String(row.id)), row, registry);
      if (!allowed) unapproved.push(row);
      if (!present) (row.phase === 3 ? review : recovery).push(row);
      else if (allowed) entries.push(row);
    }
    const latest = await revision();
    active();
    requireValue(latest === records, 'changed');
    return {records, examined:rows.length, entries, review, recovery, unapproved};
  }

  return Object.freeze({scan});
}
