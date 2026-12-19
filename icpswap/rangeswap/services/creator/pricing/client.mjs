// Preserve the reviewed registry clients and their existing journal formats.
// Each client validates time at review, confirmation and after journal insertion.
// At these boundaries read the pinned pair before sampling the clock so a slow
// metadata query cannot extend a signed deadline.
import {Principal} from '@icp-sdk/core/principal';
import {creatorClient as indexedCreator} from '../growth/client.mjs';

export function creatorClient(options) {
  const {ledger, now} = options;
  const owner = options.owner.toText();
  const pin = t => ({principal:t.ledger.toText(), decimals:t.decimals});
  const base = pin(options.base), quote = pin(options.quote);
  const token = t => ({ledger:Principal.fromText(t.principal), decimals:t.decimals});

  async function check(side, expected) {
    let value;
    try {
      const reader = ledger(Principal.fromText(expected.principal), Principal.fromText(owner));
      value = await reader.icrc1_decimals();
    } catch (cause) {
      throw new Error('Cannot read ' + side + ' decimals for ' + expected.principal +
        '. Retry before signing.', {cause});
    }
    if (!Number.isInteger(value) || value < 0 || value > 255) {
      throw new Error('Invalid ' + side + ' decimals for ' + expected.principal);
    }
    if (value !== expected.decimals) {
      throw new Error('Token decimals changed for ' + side + ' ' + expected.principal +
        ' from ' + expected.decimals + ' to ' + value + '. Reload both tokens and review the initial price.');
    }
  }

  const {registryCall, journal, connected} = options;
  const pinned = {...options, base:token(base), quote:token(quote),
    owner:Principal.fromText(owner), manager:Principal.fromText(options.manager.toText()),
    registry:Principal.fromText(options.registry.toText())};
  const view = indexedCreator(pinned);
  let current;
  function invalidate() {
    current?.client.invalidate();
    current = null;
    return view.invalidate();
  }

  // A new review gets a separate client and a fixed action. Invalidating
  // a prompt cannot switch an unfinished launch to an exit's clock.
  function prompt(action) {
    const launch = ['fund','issue','create'].includes(action);
    let held, attempted = false, declined = false;
    async function release() {
      if (!held) return;
      const {key, plan} = held;
      held = null;
      await journal.discard(key, plan);
    }
    const client = indexedCreator({...pinned,
      async now() {
        if (launch) await Promise.all([check('base', base), check('quote', quote)]);
        return now();
      },
      journal:{
        read:key=>journal.read(key),
        async insert(key, plan) {
          if (!await journal.insert(key, plan)) return false;
          held = {key,plan};
          return true;
        },
        discard:release,
      },
      registryCall(id, actor) {
        const invoke = registryCall(id, actor);
        return async (name,...args)=>{
          if (!['issue','create_pool','move_funds','return_code'].includes(name)) {
            return invoke(name,...args);
          }
          // From this point a transport error is ambiguous. A nonzero
          // error on the pinned registry is an empty Receipt::error.
          attempted = true;
          const result = await invoke(name,...args);
          if (result?.code !== 0) {
            declined = Number.isInteger(result?.code) && result.code >= 1 && result.code <= 8 &&
              result.id === 0n && result.ticket === 0n && result.state === 0 && result.kind === 0;
            if (!declined) throw new Error('Unrecognized registry receipt');
          }
          return result;
        };
      },
    });
    return {client, async cleanup() {
      if (!attempted || declined) await release();
    }};
  }

  function guard(session) {
    if (session !== current || connected()?.toText() !== owner) {
      if (session === current) invalidate();
      throw new Error('Wallet changed or approval expired');
    }
  }
  async function review(request) {
    invalidate();
    const input = structuredClone(request);
    const session = prompt(input.action);
    current = session;
    const plan = await session.client.review(input);
    guard(session);
    if (plan.status === 'review') session.plan = plan;
    return plan;
  }
  async function confirm(plan) {
    const session = current;
    if (!plan || plan !== session?.plan) throw new Error('Use the current, unmodified review');
    session.plan = null;
    guard(session);
    let result;
    try {
      result = await session.client.confirm(plan);
    } finally {
      // A newer prompt may have arrived after validation, or while the
      // refusal was on its way back. Never clear another session's entry.
      await session.cleanup();
    }
    guard(session);
    return result;
  }
  return Object.freeze({...view, review, confirm, invalidate});
}
