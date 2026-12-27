import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';

const base = 'http://127.0.0.1:34175';
const allowedOrigin = process.env.TEST_FRONTEND_ORIGIN || base;
const direct = allowedOrigin !== base;
const child = spawn(process.execPath, ['server.mjs'], {
  env: { ...process.env, NODE_ENV: 'development', DB_PATH: ':memory:', PORT: '34175', ENABLE_DEMO: '0',
    RESEND_API_KEY: '', OTP_FROM: '', COOKIE_SECURE: direct ? '1' : '0', COOKIE_CROSS_SITE: direct ? '1' : '', FRONTEND_URL: direct ? allowedOrigin : '', REDIS_URL: '' },
  stdio: ['ignore', 'pipe', 'pipe']
});
let output = '', errors = '';
child.stdout.on('data', chunk => { output += chunk; });
child.stderr.on('data', chunk => { errors += chunk; });
async function poll(test) {
  for (let i = 0; i < 100; i++) {
    if (test()) return;
    await delay(25);
  }
  assert.fail('Server response timed out ' + errors);
}
const jar = response => response.headers.getSetCookie().map(cookie => cookie.split(';',1)[0]).join('; ');
function call(route, input, headers = {}) {
  return fetch(base + route, {
    method: input === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: input === undefined ? undefined : JSON.stringify(input)
  });
}
try {
  await poll(() => output.includes('"event":"listening"'));
  assert.equal((await call('/health')).status, 200);
  assert.equal((await call('/ready')).status, 200);
  const home = await call('/');
  assert.match(home.headers.get('content-security-policy'), /script-src 'self';/);
  assert.equal(home.headers.get('x-frame-options'), 'DENY');
  assert.equal((await call('/inter.woff2')).headers.get('content-type'), 'font/woff2');
  const input = { email: 'integration@example.test', name: 'Match Fan', password: 'BoundaryTest9!' };
  assert.equal((await call('/api/auth/signup', input, { origin: 'https://different.example' })).status, 403);
  assert.equal((await call('/api/auth/signup', { ...input, name: '<b>Match Fan</b>' })).status, 400);
  assert.equal((await call('/api/auth/signup', { ...input, name: 'a'.repeat(110_000) })).status, 413);
  if (direct) {
    const preflight = await fetch(base + '/api/auth/signup', { method: 'OPTIONS', headers: { origin: allowedOrigin } });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), allowedOrigin);
    assert.equal(preflight.headers.get('access-control-allow-credentials'), 'true');
    assert.match(preflight.headers.get('access-control-allow-headers'), /Authorization/i);
  }
  const created = await call('/api/auth/signup', input, { origin: allowedOrigin, ...(direct ? { 'sec-fetch-site': 'cross-site' } : {}) });
  assert.equal(created.status, 202);
  if (direct) assert.match(created.headers.get('set-cookie'), /SameSite=None.*Secure/);
  assert.equal((await call('/api/auth/login', input)).status, 400);
  assert.equal((await call('/api/auth/login', { email: input.email, password: input.password })).status, 401);
  assert.equal((await call('/api/matches/espn-24286-1529240/ask', { question: 'Who is the top scorer?' })).status, 401);
  await poll(() => /Development verification code \d{6}/.test(output));
  const code = output.match(/Development verification code (\d{6})/)[1];
  const verify = { email: input.email, code };
  assert.equal((await call('/api/auth/verify-otp', verify)).status, 401);
  const challenge = jar(created);
  assert.equal((await call('/api/auth/resend-otp', { email: input.email }, { cookie: challenge })).status, 429);
  const approved = await call('/api/auth/verify-otp', verify, { cookie: challenge });
  assert.equal(approved.status, 201);
  const verified = await approved.json();
  assert.equal(verified.user.role, 'fan');
  assert.match(verified.token, /^[\w-]{43}$/);
  const bearer = token => ({ authorization: 'Bearer ' + token });
  assert.equal((await call('/api/auth/session', undefined, bearer(verified.token))).status, 200);
  const cookie = jar(approved);
  assert.equal((await call('/api/auth/session', undefined, { cookie })).status, 200);
  const rotated = await call('/api/auth/refresh', {}, { cookie });
  assert.equal(rotated.status, 200);
  assert.equal((await call('/api/auth/session', undefined, bearer(verified.token))).status, 401);
  assert.equal((await call('/api/auth/refresh', {}, { cookie })).status, 401);
  assert.equal((await call('/api/auth/session', undefined, { cookie: jar(rotated) })).status, 401);
  const login = await call('/api/auth/login', { email: input.email, password: input.password });
  assert.equal(login.status, 200);
  const { token } = await login.json();
  assert.match(token, /^[\w-]{43}$/);
  assert.equal((await call('/api/auth/session', undefined, bearer(token))).status, 200);
  assert.equal((await call('/api/auth/logout', {}, bearer(token))).status, 200);
  assert.equal((await call('/api/auth/session', undefined, { cookie: jar(login) })).status, 401);
  console.log('Auth HTTP contract passed for OTP signup, verification, origin checks, request limits, session rotation, reuse and logout.');
} finally {
  if (child.exitCode === null) {
    child.kill('SIGTERM');
    await once(child, 'exit');
  }
}
