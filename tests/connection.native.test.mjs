import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_ICE, parseRelayConfig, orderedLocalSignals, loadIceServers } from '../src/lib/connection.ts';

test('early local candidates cannot overtake the SDP', () => {
  const sent = [];
  const order = orderedLocalSignals(x => sent.push(x));
  order.candidate('ice-1'); order.candidate('ice-2');
  assert.deepEqual(sent, []);
  order.description('offer'); order.candidate('ice-3');
  assert.deepEqual(sent, ['offer', 'ice-1', 'ice-2', 'ice-3']);
});

test('accept only credentialed TURN URLs from a broker', () => {
  const config = {iceServers: [
    { urls: ['stun:example.test', 'turn:example.test:3478', 'turns:example.test:443?transport=tcp'], username: 'temporary', credential: 'test-only' },
    { urls: 'turn:example.test:3478' },
    { urls: 'https://example.test', username: 'u', credential: 'p' },
    null
  ]};
  assert.deepEqual(parseRelayConfig(config), [{urls:['turn:example.test:3478','turns:example.test:443?transport=tcp'],username:'temporary',credential:'test-only'}]);
  assert.deepEqual(parseRelayConfig(null), []);
  assert.deepEqual(parseRelayConfig({iceServers:{}}), []);
});

test('no configured relay keeps two STUN endpoints and needs no credential', async () => {
  assert.equal(DEFAULT_ICE.length, 2);
  assert.deepEqual(await loadIceServers(undefined), DEFAULT_ICE);
});
