import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';

const directory = await mkdtemp(join(tmpdir(), 'krikbuzz-hubs-'));
const children = [];
let ws;
async function start(port) {
  const child = spawn(process.execPath, ['server.mjs'], {
    env: { ...process.env, ENABLE_DEMO: '1', DB_PATH: join(directory, 'shared.sqlite'), PORT: port, SEED_DEMO: '0', SHARED_HUB: '1', SIMULATOR: '0', GEMINI_API_KEY: '', ADMIN_EMAIL: 'admin@example.test', ADMIN_PASSWORD: 'test-admin-password' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  children.push(child);
  let error = '';
  child.stderr.on('data', data => { error += data; });
  await Promise.race([once(child.stdout, 'data'), once(child, 'exit').then(() => { throw new Error(error); })]);
}
async function until(condition) {
  for (let i = 0; i < 250; i++) {
    if (condition()) return;
    await delay(12);
  }
  assert.fail('The second hub did not receive the event.');
}
try {
  await start('34172');
  await start('34173');
  const events = [];
  ws = new WebSocket('ws://127.0.0.1:34173/ws?matchId=demo&since=0');
  ws.addEventListener('message', event => events.push(JSON.parse(event.data)));
  await until(() => events.some(event => event.type === 'ready'));
  const base = 'http://127.0.0.1:34172/api/';
  const login = await fetch(base + 'auth/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'admin@example.test', password: 'test-admin-password' })
  });
  const { token } = await login.json();
  assert.ok(token);
  const response = await fetch(base + 'matches/demo/simulate', {
    method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({ outcome: 6 })
  });
  assert.equal(response.status, 201);
  await until(() => events.some(event => event.type === 'ball'));
  assert.equal(events.filter(event => event.type === 'ball').length, 1);
  assert.equal(events.find(event => event.type === 'ball').seq, 1);
  console.log('Two local hubs passed durable event delivery' + (process.env.REDIS_URL ? ' with Redis configured.' : ' using the database recovery poll.'));
} finally {
  if (ws?.readyState === WebSocket.OPEN) ws.close();
  await Promise.all(children.map(async child => {
    if (child.exitCode !== null) return;
    const ended = once(child, 'exit');
    child.kill();
    await ended;
  }));
  await rm(directory, { recursive: true, force: true });
}
