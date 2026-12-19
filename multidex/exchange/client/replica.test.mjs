import test from 'node:test';
import assert from 'node:assert/strict';
import {queueReplicaOperations} from '../test/replica.mjs';

test('one PocketIC operation at a time, no repeat of an uncertain tick', async () => {
  let unlock;
  const release = new Promise(resolve => { unlock = resolve; });
  const failure = new Error('tick interrupted');
  const log = [];
  const client = {
    async tick() { log.push('tick'); await release; throw failure; },
    async post(path, body) { assert.equal(this,client); log.push(path); return body; },
    async get(path) { log.push(path); return 42; },
  };
  queueReplicaOperations({client});
  queueReplicaOperations({client});
  const observed = assert.rejects(client.tick(), error => error === failure);
  const ingress = client.post('ingress',7);
  const time = client.get('time');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(log,['tick']);
  unlock();
  await observed;
  assert.deepEqual(await Promise.all([ingress,time]),[7,42]);
  assert.deepEqual(log,['tick','ingress','time']);
});

test('stock PocketIC tick enters the queue through post only once', {timeout:1000}, async () => {
  const log = [];
  class Client {
    tick() { return this.post('tick'); }
    async post(path) { log.push(path); }
    async get(path) { log.push(path); }
  }
  const client = new Client();
  queueReplicaOperations({client});
  await Promise.all([client.tick(),client.get('time')]);
  assert.deepEqual(log,['tick','time']);
});
