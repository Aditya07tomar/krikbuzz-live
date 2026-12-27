import assert from 'node:assert/strict';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createAuth } from '../auth.mjs';
import { asStore, postgresStore } from '../database.mjs';
import { realCricket } from '../real-cricket.mjs';
import { deliveryFromESPN, realFan } from '../real-fan.mjs';
import { matchMap, roanuzFeed } from '../roanuz.mjs';

const id = 'espn-11-22';
const match = { id, state: 'live', innings: 1, battingTeamId: '1',
  teams: [{ id:'1', name:'India', code:'IND', score:'4/0 (0.1 ov)' }, { id:'2', name:'Sri Lanka', code:'SL' }] };

test('PostgreSQL runs OTP, account/session persistence, match replay and fan writes', async t => {
  let pool;
  const external = process.env.TEST_DATABASE_URL;
  if (!external) {
    const engine = new PGlite();
    await engine.waitReady;
    const query = async (sql, args) => {
      if (!args?.length && !/^\s*(?:SELECT|WITH)/i.test(sql)) return (await engine.exec(sql)).at(-1);
      const result = await engine.query(sql, args);
      return { ...result, rowCount: result.rows.length || result.affectedRows || 0 };
    };
    pool = () => ({ query, connect: async () => ({ query, release() {} }), end: () => engine.close() });
  }
  const db = await postgresStore(external || 'postgres://test:password@localhost/krikbuzz?sslmode=disable', pool);
  t.after(() => db.close());
  assert.equal(asStore(db), db);

  let otp;
  const auth = await createAuth(db, {
    secret: 'local-test-otp', mail: async (_email, code) => { otp = code; }
  });
  const account = { email: 'pg-' + Date.now() + '@example.test', name: 'Cricket fan', password: 'TestCricket42!' };
  const challenge = await auth.requestCode(account, 'test', 'signup');
  const session = await auth.verify({ email: account.email, code: otp }, false, challenge.ticket);
  const request = { headers: { cookie: 'krikbuzz_session=' + session.access + '; krikbuzz_refresh=' + session.refresh } };
  assert.equal((await auth.authenticate(request)).email, account.email);
  const refreshed = await auth.refresh(request);
  await assert.rejects(auth.refresh(request), { status: 401 });
  assert.equal(await auth.authenticate({ headers: { cookie: 'krikbuzz_session=' + refreshed.access } }), undefined);

  const provider = roanuzFeed(db, matchMap('{"test":"espn-11-22"}'));
  await provider.ready;
  const real = realCricket(db, provider);
  await real.ready;
  const sample = deliveryFromESPN({
    id: '111', sequence: 101, over: { number: 1, ball: 1, noBall: 0, runs: 4 },
    innings: { number: 1, balls: 1, ballLimit: 120, runs: 4, wickets: 0, runRate: 24 },
    scoreValue: 4, playType: { description: 'four' }, team: { abbreviation: 'IND' },
    bowler: { athlete: { id:'2', name:'Bowler' }, balls: 1, overs: '0.1', conceded: 4, wickets: 0 },
    batsman: { athlete: { id:'1', name:'Batter' }, totalRuns: 4, runs: 4, faced: 1 }
  });
  const room = realFan(db, { fixture: async () => ({ match }) }, { loadPage: async () => ({ pages: 1, balls: [sample] }) });
  await room.ready;
  await room.availability(id);
  const snapshot = await room.replaySnapshot(id, { since: 0 });
  assert.equal(snapshot.latest, 101);
  assert.equal(snapshot.telemetry.total, 4);
  assert.equal(snapshot.balls[0].key, sample.key);
  await room.predict(match, session.user, { innings: 1, over: 2, bucket: '6-10' });
  await assert.rejects(room.predict(match, session.user, { innings: 1, over: 2, bucket: '6-10' }), { status: 409 });
  assert.equal((await room.say(id, session.user, 'Come on India')).text, 'Come on India');
  assert.deepEqual(await room.react(id, session.user, '🏏'), { '🏏': 1 });
  assert.equal((await room.state(match, session.user)).predictions[0].bucket, '6-10');
  assert.match((await room.ask(match, 'Who is the top scorer?', 'test', session.user.id)).answer, /Batter, 4 runs/);
});
