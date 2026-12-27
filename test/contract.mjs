import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';

const child = spawn(process.execPath, ['server.mjs'], {
  env: { ...process.env, ENABLE_DEMO: '1', DB_PATH: ':memory:', PORT: '34171', SEED_DEMO: '0', ADMIN_EMAIL: 'admin@example.test', ADMIN_PASSWORD: 'test-admin-password', GEMINI_API_KEY: '' },
  stdio: ['ignore', 'pipe', 'pipe']
});
const base = 'http://127.0.0.1:34171';
let stderr = '';
child.stderr.on('data', data => { stderr += data; });
const sockets = [];
async function api(route, options = {}) {
  const res = await fetch(base + '/api/' + route, {
    method: options.method ?? (options.data === undefined ? 'GET' : 'POST'),
    headers: { 'content-type': 'application/json', ...(options.token ? { authorization: 'Bearer ' + options.token } : {}) },
    ...(options.data === undefined ? {} : { body: JSON.stringify(options.data) })
  });
  return { status: res.status, body: await res.json(), cookie: res.headers.get("set-cookie") };
}
const match = (route, options) => api('matches/demo/' + route, options);
async function waitFor(done, timeout = 5000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (done()) return;
    await delay(15);
  }
  assert.fail('Timed out waiting for an expected delivery or server response. ' + stderr);
}
function socket(since) {
  const ws = new WebSocket(base.replace('http', 'ws') + '/ws?matchId=demo&since=' + since);
  sockets.push(ws);
  const events = [];
  ws.addEventListener('message', e => events.push({ ...JSON.parse(e.data), received: Date.now() }));
  return { ws, events, balls: () => events.filter(e => e.type === 'ball') };
}
try {
  await Promise.race([once(child.stdout, 'data'), once(child, 'exit').then(() => { throw new Error(stderr); })]);
  assert.deepEqual((await api('health')).body, { status: 'ok' });
  const fan = await api('auth/signup', { data: { name: 'Ria', email: 'ria@example.test', password: 'test-fan-password', role: 'admin' } });
  assert.equal(fan.status, 201);
  assert.equal(fan.body.user.role, 'fan');
  assert.match(fan.cookie, /HttpOnly; SameSite=Strict/);
  const restored = await fetch(base + '/api/auth/session', { headers: { cookie: fan.cookie.split(';')[0] } });
  assert.equal(restored.status, 200);
  assert.equal((await restored.json()).user.name, 'Ria');
  const admin = (await api('auth/login', { data: { email: 'admin@example.test', password: 'test-admin-password' } })).body.token;
  assert.ok(admin);
  const token = fan.body.token;
  assert.equal((await match('simulate', { data: {} })).status, 401);
  assert.equal((await match('simulate', { data: {}, token })).status, 403);
  assert.equal((await match('predictions', { token, data: { innings: 1, over: 1, bucket: '0-5' } })).status, 201);
  assert.equal((await match('predictions', { token, data: { innings: 1, over: 1, bucket: '6-10' } })).status, 409);
  const clients = Array.from({ length: 50 }, () => socket(0));
  await waitFor(() => clients.every(client => client.events.some(e => e.type === 'ready')));
  const tick = async outcome => {
    const response = await match('simulate', { token: admin, data: { outcome } });
    assert.equal(response.status, 201);
    return response.body.ball;
  };
  const first = await tick('WD');
  assert.equal(first.seq, 1);
  assert.equal(first.score.overs, '0.0');
  assert.equal((await match('predictions', { token, data: { innings: 1, over: 1, bucket: '0-5' } })).status, 409);
  for (let i = 0; i < 6; i++) await tick(0);
  await waitFor(() => clients.every(client => client.balls().length >= 7));
  let max = 0;
  for (const client of clients) {
    assert.deepEqual(client.balls().slice(0,7).map(b => b.seq), [1,2,3,4,5,6,7]);
    for (const ball of client.balls().slice(0,7)) {
      max = Math.max(max, ball.received - ball.at);
      assert.ok(ball.received - ball.at < 1000);
    }
  }
  assert.equal((await match('leaderboard')).body.leaderboard[0].points, 10);
  const reconnect = clients[0];
  reconnect.ws.close();
  const missedA = await tick(4);
  const missedB = await tick(1);
  const replay = socket(7);
  const next = await tick(2);
  await waitFor(() => replay.balls().length >= 3);
  assert.deepEqual(replay.balls().slice(0,3).map(b => b.seq), [missedA.seq, missedB.seq, next.seq]);
  const stored = (await match('balls?since=7&until=' + next.seq)).body.balls;
  assert.deepEqual(stored.map(b => b.seq), [missedA.seq, missedB.seq, next.seq]);
  assert.match((await match('ask', { data: { question: 'Who is the top scorer?' } })).body.answer, /runs from/);
  assert.match((await match('ask', { data: { question: 'Tell me the weather tomorrow' } })).body.answer, /recorded deliveries/);
  assert.equal((await match('chat', { token, data: { text: 'You are an idiot' } })).status, 422);
  for (let i = 0; i < 4; i++) assert.equal((await match('chat', { token, data: { text: 'Come on India ' + i } })).status, 201);
  assert.equal((await match('chat', { token, data: { text: 'One more' } })).status, 429);
  await waitFor(() => replay.events.filter(e => e.type === 'chat').length === 4);
  const latest = (await match('snapshot')).body.seq;
  await waitFor(() => replay.balls().some(b => b.seq > latest), 3500);
  console.log('Contract passed. 50 WebSocket clients; maximum observed delivery latency:', max + ' ms. Replay, auth, scoring, chat and simulator passed.');
} finally {
  for (const ws of sockets) { if (ws.readyState === WebSocket.OPEN) ws.close(); }
  child.kill();
}
