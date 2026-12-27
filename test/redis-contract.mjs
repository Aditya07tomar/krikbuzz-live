import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createClient } from '@redis/client';
import { sharedCache } from '../edge-cache.mjs';

assert.ok(process.env.REDIS_URL, 'Set REDIS_URL to an isolated integration-test database.');
const client = createClient({ url: process.env.REDIS_URL });
client.on('error', () => {});
await client.connect();
const cache = sharedCache(() => client);
const id = randomUUID();
try {
  assert.equal(await cache.set('test-scores', id, { runs: 4 }, 1), 'OK');
  assert.deepEqual(await cache.get('test-scores', id), { runs: 4 });
  assert.equal(await cache.limit('test-rate', id, 1), 1);
  assert.equal(await cache.limit('test-rate', id, 1), 2);
  await delay(1100);
  assert.equal(await cache.get('test-scores', id), null);
  assert.equal(await cache.limit('test-rate', id, 1), 1);
  assert.equal(await sharedCache(() => null).get('test-scores', id), null);
  console.log('Redis cache expiry, atomic window counter, and disconnected fallback passed.');
} finally { await client.close(); }
