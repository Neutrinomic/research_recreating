// The in-memory browser bridge and independent test assertions share one
// PocketIC instance. It accepts only one replica operation at a time. Queue
// individual operations, leaving user requests and their replies concurrent.
const queued = new WeakSet();

export function queueReplicaOperations(pic) {
  const {client} = pic;
  if (queued.has(client)) return;
  let tail = Promise.resolve();
  // The pinned RSX runner installs its own single-submission tick, which
  // uses server.request directly. Stock PIC tick calls post, so in that
  // case queue only post to avoid waiting on the same operation twice.
  const operations = ['post', 'get'];
  if (Object.hasOwn(client, 'tick')) operations.push('tick');
  for (const name of operations) {
    const operation = client[name].bind(client);
    client[name] = (...args) => {
      const result = tail.then(() => operation(...args));
      // Preserve the caller's error. Never resubmit an ambiguous operation.
      tail = result.then(() => {}, () => {});
      return result;
    };
  }
  queued.add(client);
}
