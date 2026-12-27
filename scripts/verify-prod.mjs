import assert from 'node:assert/strict';

function origin(value, name) {
  const url = new URL(value);
  assert.equal(url.protocol, 'https:', name + ' must use HTTPS');
  assert.equal(url.href, url.origin + '/', name + ' must be an origin');
  return url.origin;
}
const frontend = origin(process.argv[2] ?? process.env.FRONTEND_URL, 'FRONTEND_URL');
const backend = origin(process.argv[3] ?? process.env.BACKEND_URL, 'BACKEND_URL');

async function get(url, options = {}) {
  const response = await fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(90000) });
  assert.equal(response.status, 200, new URL(url).pathname + ' expected HTTP 200');
  return response;
}
function security(response) {
  assert.match(response.headers.get('content-security-policy') ?? '', /script-src 'self'/i);
  assert.ok(response.headers.get('strict-transport-security'));
  assert.equal(response.headers.get('x-frame-options'), 'DENY');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.has('x-powered-by'), false);
}
const [landing, health, ready, board] = await Promise.all([
  get(frontend + '/'),
  get(backend + '/health'),
  get(backend + '/ready'),
  get(backend + '/api/cricket', { headers: { origin: frontend } })
]);
security(landing);
security(health);
assert.equal((await health.json()).status, 'ok');
const readiness = await ready.json();
assert.equal(readiness.status, 'ok');
assert.equal(readiness.checks?.database, true);
assert.equal(readiness.checks?.redis, true);
assert.equal(board.headers.get('access-control-allow-origin'), frontend);
assert.equal(board.headers.get('access-control-allow-credentials'), 'true');
const matches = await board.json();
assert.ok(Number.isFinite(matches.at));
for (const group of ['live','upcoming','results']) assert.ok(Array.isArray(matches[group]));
const untrusted = await fetch(backend + '/api/auth/refresh', {
  method: 'POST', headers: { origin: 'https://evil.example', 'content-type': 'application/json' },
  body: '{}', redirect: 'error', signal: AbortSignal.timeout(10000)
});
assert.equal(untrusted.status, 403);
assert.equal(untrusted.headers.has('access-control-allow-origin'), false);
const cached = await (await get(backend + '/api/cricket')).json();
assert.ok(cached.at >= matches.at);
const match = [...matches.live,...matches.results,...matches.upcoming][0];
assert.match(match?.id ?? '', /^espn-\d{1,12}-\d{1,12}$/);
const deep = await get(frontend + '/match/' + match.id);
assert.match(await deep.text(), /Krikbuzz Live/);
security(deep);
const socketURL = new URL('/ws?matchId=' + match.id + '&since=0', backend);
socketURL.protocol = 'wss:';
await new Promise((resolve, reject) => {
  const socket = new WebSocket(socketURL);
  const timer = setTimeout(() => { socket.close(); reject(new Error('WebSocket handshake timed out')); }, 15000);
  socket.addEventListener('open', () => { clearTimeout(timer); socket.close(); resolve(); }, { once: true });
  socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error('WebSocket handshake failed')); }, { once: true });
});
console.log('Production smoke checks passed for readiness, security headers, CORS, fixtures, deep-link routing and WSS.');
