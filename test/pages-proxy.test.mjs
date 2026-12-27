import assert from 'node:assert/strict';
import test from 'node:test';
import { onRequest } from '../functions/api/[[path]].js';

test('Pages relay preserves cookies, request body and client origin for the fixed API host', async t => {
  const origin = 'https://scores.example.test';
  const request = new Request(origin + '/api/auth/login', {
    method: 'POST',
    headers: { origin, cookie: 'example=session', 'content-type': 'application/json', 'cf-connecting-ip': '192.0.2.20',
      'x-real-ip': '192.0.2.99', 'x-krikbuzz-proxy': 'untrusted-header' },
    body: JSON.stringify({ example: true })
  });
  t.mock.method(globalThis, 'fetch', async upstream => {
    assert.equal(upstream.url, 'https://backend.example.test/api/auth/login');
    assert.equal(upstream.method, 'POST');
    assert.equal(upstream.headers.get('origin'), origin);
    assert.equal(upstream.headers.get('cookie'), 'example=session');
    assert.equal(upstream.headers.get('x-real-ip'), '192.0.2.20');
    assert.equal(upstream.headers.get('x-krikbuzz-proxy'), 'relay-secret-for-test-only');
    assert.deepEqual(await upstream.json(), { example: true });
    return new Response('{}', { headers: { 'content-type': 'application/json', 'set-cookie': 'sample=1; HttpOnly' } });
  });
  const env = { BACKEND_URL: 'https://backend.example.test', PROXY_SHARED_SECRET: 'relay-secret-for-test-only' };
  const response = await onRequest({ request, env });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('set-cookie'), 'sample=1; HttpOnly');
  assert.equal((await onRequest({ request, env: { BACKEND_URL: 'https://backend.example.test/path' } })).status, 503);
  assert.equal((await onRequest({ request: new Request(origin + '/outside'), env })).status, 404);
});
