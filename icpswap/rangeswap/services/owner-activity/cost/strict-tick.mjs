import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';

// Pic 0.16.1 retries jsonPost after an ambiguous result-poll failure. A tick
// must have one accepted submission: replaying it silently adds replica rounds.
export function installSingleSubmissionTick(pic, observe = () => {}, wait = delay) {
  const client = pic.client;
  const server = client.serverClient;
  assert.equal(typeof server.request, 'function');
  assert.match(client.instancePath, /^\/instances\/\d+$/);
  client.tick = async () => {
    client.assertInstanceNotDeleted();
    const path = `${client.instancePath}/update/tick`;
    observe({kind: 'tick-post', path});
    const response = await server.request({method: 'POST', path,
      headers: {'Content-Type': 'application/json'}, body: new TextEncoder().encode('{}')});
    const body = await response.json();
    observe({kind: 'tick-accepted', status: response.status});
    if (response.status === 200) {
      assert.ok(body === null || (!('message' in body) && !('state_label' in body)));
      return body;
    }
    assert.equal(response.status, 202, 'Unexpected tick response; refusing to resubmit');
    assert.equal(typeof body.state_label, 'string');
    assert.equal(typeof body.op_id, 'string');
    const resultPath = `/read_graph/${body.state_label}/${body.op_id}`;
    const deadline = Date.now() + server.processingTimeoutMs;
    while (Date.now() < deadline) {
      try {
        const result = await server.request({method: 'GET', path: resultPath});
        const value = await result.json();
        if (result.status === 200 && (value === null || (!('message' in value) && !('state_label' in value)))) {
          observe({kind: 'tick-result', status: result.status});
          return value;
        }
        observe({kind: 'tick-pending', status: result.status});
      } catch (error) {
        // Retrying the read of an accepted operation is safe; reposting is not.
        observe({kind: 'tick-result-read-error', error: String(error)});
      }
      await wait(10);
    }
    throw new Error('Accepted tick result timed out; operation was not resubmitted');
  };
}
