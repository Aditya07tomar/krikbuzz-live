import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { deliveryFromESPN, realFan } from '../real-fan.mjs';

const id = 'espn-123-456';
const team = { id: '1', name: 'India', code: 'IND', score: '7/0 (0.4 ov)' };
function delivery(over, ball, seq, extra = false) {
  return deliveryFromESPN({
    sequence: seq, playType: { description: extra ? 'wide' : 'no run' }, scoreValue: extra ? 1 : 0,
    team: { abbreviation: 'IND' }, bowler: { athlete: { name: 'Bowler' } }, batsman: { athlete: { name: 'Batter' } },
    innings: { number: 1, balls: (over - 1) * 6 + ball, runs: 7, wickets: 0, ballLimit: 120 },
    over: { number: over, actual: String(over - 1) + '.' + ball, complete: ball === 6 && !extra, runs: over === 2 ? 11 : 7 },
    dismissal: { dismissal: false }
  });
}
test('real replay orders provider deliveries, locks on a wide and settles the over by official total', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec("CREATE TABLE users(id INTEGER PRIMARY KEY, name TEXT); INSERT INTO users VALUES (1,'Fan'); INSERT INTO users VALUES (2,'Other')");
  const match = { id, state: 'live', innings: 1, teams: [team], battingTeamId: '1' };
  let records = [delivery(1,4,14), delivery(1,3,13)];
  const crm = realFan(db, { fixture: async () => ({ match }) }, { loadPage: async () => ({ pages: 1, balls: records }) });
  await crm.availability(id);
  assert.deepEqual(crm.recorded(id, { since: 0 }).map(b => b.seq), [13,14]);
  assert.deepEqual(crm.state(match, { id: 1 }).target, { innings: 1, over: 2 });
  crm.predict(match, { id: 1 }, { innings: 1, over: 2, bucket: '11+' });
  assert.throws(() => crm.predict(match, { id: 1 }, { innings: 1, over: 2, bucket: '0-5' }), { status: 409 });
  const clock = t.mock.method(Date, 'now', () => 9900000000000);
  records = [...records, delivery(2,0,21,true)];
  await crm.availability(id);
  assert.throws(() => crm.predict(match, { id: 2 }, { innings: 1, over: 2, bucket: '11+' }), { status: 409 });
  clock.mock.mockImplementation(() => 9900000010000);
  records = [...records, delivery(2,6,28)];
  await crm.availability(id);
  assert.equal(crm.leaderboard(id)[0].points, 10);
  assert.equal(crm.recorded(id, { since: 20 })[0].legal, false);
});
test('real chats are match scoped, moderated and rate limited', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec("CREATE TABLE users(id INTEGER PRIMARY KEY, name TEXT)");
  const room = realFan(db, {});
  const user = { id: 1, name: 'Fan' };
  await assert.rejects(room.say(id, user, 'you idiot'), { status: 422 });
  for (let i=0; i<4; i++) await room.say(id, user, 'Come on India ' + i);
  await assert.rejects(room.say(id, user, 'One more'), { status: 429 });
  assert.equal(room.chat(id).length, 4);
  assert.deepEqual(room.chat('espn-777-888'), []);
});
