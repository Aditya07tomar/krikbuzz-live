import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createAuth, normalizeEmail, verificationMailer } from '../auth.mjs';

async function setup(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT UNIQUE, name TEXT, password TEXT, role TEXT)');
  const delivered = new Map();
  let clock = 1_800_000_000_000;
  const auth = await createAuth(db, {
    secret: 'test-only-otp-signing-material',
    mail: async (email, code) => delivered.set(email, code),
    now: () => clock
  });
  const email = 'fan@example.test';
  const input = { email, name: 'Test Fan', password: 'CricketTest9!Rail' };
  const send = (mode = 'signup') => auth.requestCode(input, 'test-client', mode);
  const req = result => ({ headers: { cookie: 'krikbuzz_session=' + result.access + '; krikbuzz_refresh=' + result.refresh } });
  const verify = ({ ticket }, code = delivered.get(email)) => auth.verify({ email, code }, false, ticket);
  return { db, auth, email, input, delivered, send, verify, req, advance: seconds => { clock += seconds * 1000; } };
}

test('verification stores only a MAC and requires the requesting browser, then issues rotating secure cookies', async t => {
  const { db, auth, email, input, delivered, send, verify, req } = await setup(t);
  const pending = await send();
  const code = delivered.get(email);
  assert.match(code, /^\d{6}$/);
  const stored = db.prepare('SELECT mac,password FROM signup_challenges').get();
  assert.equal(stored.mac.length, 64);
  assert.notEqual(stored.mac, code);
  assert.match(stored.password, /^argon2id:/);
  await assert.rejects(auth.login(input), { status: 401 });
  await assert.rejects(auth.verify({ email, code }), { status: 401 });
  const session = await verify(pending);
  await assert.rejects(verify(pending), { status: 401 });
  assert.equal((await auth.authenticate(req(session))).id, session.user.id);
  auth.cookies({ setHeader(name, values) {
    assert.equal(name, 'set-cookie');
    assert.equal(values.length, 2);
    for (const value of values) assert.match(value, /HttpOnly; SameSite=Lax; Secure/);
  } }, session);
  const next = await auth.refresh(req(session));
  assert.equal(await auth.authenticate(req(session)), undefined);
  assert.equal((await auth.authenticate(req(next))).id, session.user.id);
  await assert.rejects(() => auth.refresh(req(session)), { status: 401 });
  assert.equal(await auth.authenticate(req(next)), undefined);
  await assert.rejects(() => auth.refresh(req(next)), { status: 401 });
  const login = await auth.login(input);
  await auth.logout(req(login));
  assert.equal(await auth.authenticate(req(login)), undefined);
});

test('verification expires, locks after five incorrect attempts, and applies resend limits', async t => {
  const { auth, email, delivered, send, verify, advance } = await setup(t);
  const first = await send();
  const wrong = delivered.get(email) === '100000' ? '100001' : '100000';
  await assert.rejects(send('resend-otp'), { status: 429 });
  for (let i = 0; i < 5; i++) await assert.rejects(verify(first, wrong), { status: 401 });
  await assert.rejects(verify(first), { status: 401 });
  advance(61);
  const second = await send('resend-otp');
  advance(301);
  await assert.rejects(verify(second), { status: 401 });
  await send('resend-otp');
  advance(61);
  await assert.rejects(send('resend-otp'), { status: 429 });
  for (let i = 0; i < 10; i++) await auth.requestCode({ email: 'member' + i + '@example.test' }, 'separate-client', 'reset');
  await assert.rejects(auth.requestCode({ email: 'extra@example.test' }, 'separate-client', 'reset'), { status: 429 });
  assert.equal(normalizeEmail('  FaN@example.TEST '), email);
  assert.equal(normalizeEmail('invalid..address@example.test'), '');
});

test('password reset is generic and invalidates existing login sessions', async t => {
  const { auth, email, input, delivered, send, verify, req, advance } = await setup(t);
  const login = await verify(await send());
  advance(61);
  const pending = await send('reset');
  const absent = await auth.requestCode({ email: 'unknown@example.test' }, 'test-client', 'reset');
  assert.equal(pending.message, absent.message);
  const password = 'NewCricketRail8!';
  const code = delivered.get(email);
  assert.deepEqual(await auth.verify({ email, code, password }, true, pending.ticket), { ok: true });
  assert.equal(await auth.authenticate(req(login)), undefined);
  await assert.rejects(auth.login(input), { status: 401 });
  assert.equal((await auth.login({ email, password })).user.email, email);
});


test('configured OTP mail reports transport failure and can use the configured Brevo fallback', async t => {
  const requests = [];
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push({ url, options });
    return url.includes('resend') ? new Response(null, { status: 503 }) : new Response(null, { status: 201 });
  });
  const transport = verificationMailer({ OTP_FROM: 'Example <verify@example.test>', RESEND_API_KEY: 'test-resend', BREVO_API_KEY: 'test-brevo' });
  await transport('fan@example.test', '123456');
  assert.equal(requests.length, 2);
  const body = JSON.parse(requests[1].options.body);
  assert.equal(body.sender.email, 'verify@example.test');
  assert.match(body.textContent, /123456/);
  fetch.mock.mockImplementation(async () => new Response(null, { status: 503 }));
  await assert.rejects(transport('fan@example.test', '123456'), /All configured verification providers failed/);
  assert.equal(verificationMailer({ NODE_ENV: 'production' }), null);
});
