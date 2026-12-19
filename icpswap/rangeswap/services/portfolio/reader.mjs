// Read-only V4 registry scan for one wallet session. Pool observations have
// individual revisions. The enclosing revision covers registry membership.
import {createDiscovery} from '../index/discovery.mjs';

const phases = ['active', 'retiring', 'retired'];
const limit = 128;
function id(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 1 || bytes.length > 29 ||
      (bytes.length === 1 && bytes[0] === 4)) throw Error('Expected a non-anonymous principal');
  return new Uint8Array(bytes);
}

export class PortfolioError extends Error {
  constructor(code,message,options) {
    super(message,options);
    this.name='PortfolioError';
    this.code=code;
  }
}
function changed() {
  throw new PortfolioError('changed','The registry changed. Refresh the portfolio from the first page.');
}

export function createPortfolio(options) {
  const registry = id(options.registry);
  const height = options.registryWire.growth_capacity;
  if (height?.methodName !== 'growth_capacity' || height.mode !== 'query') {
    throw Error('Use the pinned V4 registry query interface.');
  }
  const query = options.query;
  const settings = {...options,registry};
  let active;
  function cancel() {
    active?.abort(new PortfolioError('cancelled','This portfolio scan was cancelled.'));
  }

  async function collect(owner,signal,progress) {
    const read = async (...args) => {
      signal.throwIfAborted();
      const reply = await query(...args);
      signal.throwIfAborted();
      return reply;
    };
    const reader = createDiscovery({...settings,query:read});
    async function revision() {
      const raw = await read(new Uint8Array(registry),'growth_capacity',height.encodeRequest([]));
      const value = height.decodeResponse(raw);
      if (value?.pool_limit !== limit || typeof value.records !== 'bigint' ||
          value.records <= 0n || value.records >= 1n<<64n) {
        throw new PortfolioError('registry','Check the configured registry and its V4 interface.');
      }
      return value.records;
    }
    const records = await revision(), rows = [];
    const creations = new Set(), pools = new Set();
    let examined = 0;
    for (const phase of phases) {
      let cursor = null;
      do {
        const page = await reader.ownerPools(owner,{phase,cursor});
        signal.throwIfAborted();
        examined += page.examined;
        if (examined > limit || (page.next && !page.examined)) changed();
        for (const row of page.rows) {
          const key = row.entry.id.join('.');
          if (creations.has(row.entry.creation) || pools.has(key)) changed();
          creations.add(row.entry.creation);
          pools.add(key);
          rows.push(row);
        }
        // Progress carries counts only. Earlier pages must never be shown
        // as a complete portfolio if the final revision read fails.
        progress?.({phase,examined});
        signal.throwIfAborted();
        cursor = page.next;
      } while (cursor);
    }
    if (await revision() !== records) changed();
    return {owner,registry:new Uint8Array(registry),records,examined,rows};
  }

  async function scan(account,{onProgress}={}) {
    cancel();
    const owner = id(account);
    const task = new AbortController();
    active = task;
    const {signal} = task;
    try {
      const cancelled = new Promise((_,reject) => {
        signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
      });
      const result = await Promise.race([collect(owner,signal,onProgress),cancelled]);
      signal.throwIfAborted();
      return result;
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof PortfolioError) throw error;
      throw new PortfolioError('incomplete','Could not verify every pool. Retry the scan or look up a known pool by its creation number.',{cause:error});
    } finally {
      if (active === task) active = undefined;
    }
  }
  return Object.freeze({scan,cancel});
}
