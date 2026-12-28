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
  assert.deepEqual((await crm.recorded(id, { since: 0 })).map(b => b.seq), [13,14]);
  assert.deepEqual((await crm.state(match, { id: 1 })).target, { innings: 1, over: 2 });
  await crm.predict(match, { id: 1 }, { innings: 1, over: 2, bucket: '11+' });
  await assert.rejects(() => crm.predict(match, { id: 1 }, { innings: 1, over: 2, bucket: '0-5' }), { status: 409 });
  const clock = t.mock.method(Date, 'now', () => 9900000000000);
  records = [...records, delivery(2,0,21,true)];
  await crm.availability(id);
  await assert.rejects(() => crm.predict(match, { id: 2 }, { innings: 1, over: 2, bucket: '11+' }), { status: 409 });
  clock.mock.mockImplementation(() => 9900000010000);
  match.state = 'results';
  match.replayPending = true;
  await crm.availability(id);
  assert.equal(Number((await crm.state(match, { id: 1 })).predictions[0].void), 0);
  clock.mock.mockImplementation(() => 9900000020000);
  match.replayPending = false;
  records = [...records, delivery(2,6,28)];
  await crm.availability(id);
  assert.equal((await crm.leaderboard(id))[0].points, 10);
  assert.equal((await crm.recorded(id, { since: 20 }))[0].legal, false);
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
  assert.equal((await room.chat(id)).length, 4);
  assert.deepEqual(await room.chat('espn-777-888'), []);
});

test('marked no-ball boundaries retain their bat runs, stable identities, and legal-ball positions', async () => {
  const { deliveryFromESPN } = await import('../real-fan.mjs');
  const batter = { athlete: { id: 'b1', displayName: 'Batter' }, runs: 6, totalRuns: 18, faced: 8 };
  const bowler = { athlete: { id: 'w1', displayName: 'Bowler' } };
  const common = { sequence: 100103, innings: { number: 1, balls: 7, runs: 21 }, batsman: batter, bowler };
  const illegal = deliveryFromESPN({ ...common, id: '11030', playType: { description: 'six' }, scoreValue: 7,
    over: { number: 2, ball: 3, actual: 1.2, overs: 1.1, noBall: 1 } });
  const legal = deliveryFromESPN({ ...common, sequence: 100104, id: '11040', playType: { description: 'six' }, scoreValue: 6,
    innings: { ...common.innings, balls: 8, runs: 27 }, over: { number: 2, ball: 4, actual: 1.2, overs: 1.2, noBall: 0 } });
  assert.equal(illegal.event, 'NB');
  assert.equal(illegal.boundary, 6);
  assert.equal(illegal.legal, false);
  assert.equal(illegal.position, '1.1 nb');
  assert.equal(illegal.key, '1-2-3-11030');
  assert.match(illegal.commentary, /6 runs off the bat/);
  assert.equal(legal.position, '1.2');
  assert.equal(legal.legal, true);
  assert.notEqual(illegal.key, legal.key);
});

test('one snapshot drives the score, replay strip and fallback batting card even when a page repeats a delivery', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE users(id INTEGER PRIMARY KEY, name TEXT)');
  const match = { id, state: 'live', innings: 1, teams: [team], battingTeamId: team.id };
  const source = (sequence, balls, batRuns, noBall = 0) => deliveryFromESPN({
    id: String(sequence), sequence, playType: { description: batRuns ? 'four' : 'no run' },
    scoreValue: batRuns + noBall, team: { abbreviation: 'IND' },
    batsman: { athlete: { id: '1', name: 'Batter' }, totalRuns: balls > 1 ? 8 : 4, runs: batRuns, faced: sequence },
    bowler: { athlete: { id: '2', name: 'Bowler' }, balls, overs: '0.' + balls, conceded: balls > 1 ? 9 : 5 },
    innings: { number: 1, balls, runs: balls > 1 ? 9 : sequence === 1 ? 0 : 5, wickets: 0, ballLimit: 120 },
    over: { number: 1, ball: sequence, noBall, runs: 9 }
  });
  const first = source(1, 1, 0);
  first.batters[0].runs = 0;
  const noBall = source(2, 1, 4, 1);
  const third = source(3, 2, 4);
  const crm = realFan(db, { fixture: async () => ({ match }) }, {
    loadPage: async (_match, page) => ({ pages: 2, balls: page === 1 ? [first, noBall] : [noBall, third] })
  });
  await crm.availability(id);
  const snap = await crm.state(match);
  assert.equal(snap.latest, 3);
  assert.equal(snap.telemetry.seq, snap.scores.at(-1).seq);
  assert.equal(snap.telemetry.seq, snap.recent.at(-1).seq);
  assert.deepEqual(snap.balls.map(ball => ball.seq), [1, 2, 3]);
  assert.equal(snap.telemetry.batters[0].faced, 2);
  assert.equal(snap.telemetry.overRuns, 9);
  const cards = await crm.scorecards(match, [], []);
  assert.deepEqual(cards.map(card => card.heading), ['Batting', 'Bowling']);
  assert.deepEqual(cards[0].rows[0].stats.slice(0, 2), ['8', '2']);
  assert.equal(cards[0].extras, '1');
});

test('match analysis selects recorded facts and keeps common intents working when the model times out', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE users(id INTEGER PRIMARY KEY, name TEXT)');
  const match = { id, state: 'live', innings: 1, teams: [team], battingTeamId: '1', format: 'T20',
    venue: 'Test Ground', toss: 'India chose to bat' };
  const first = { ...delivery(1,1,1), total: 4, battingRuns: 4, rate: 24, ballsLeft: 119, boundary: 4 };
  let received;
  let modelAvailable = false;
  const room = realFan(db, { fixture: async () => ({ match }) }, {
    loadPage: async () => ({ pages: 1, balls: [first] }), modelEnabled: true,
    selectFacts: async (_question, context, facts) => {
      received = { context, facts };
      if (modelAvailable) return ['top'];
      throw new Error('Model timeout');
    }
  });
  await room.availability(id);
  const fallback = await room.ask(match, 'Who is the top scorer?', 'client', 1);
  assert.equal(fallback.engine, 'local');
  assert.match(fallback.answer, /Batter, 4 runs/);
  assert.match((await room.ask(match, 'What was the projected score?', 'client', 1)).answer, /480 runs/);
  assert.match((await room.ask(match, 'What are the win factors?', 'client', 1)).answer, /10 wickets in hand/);
  assert.deepEqual(received.context.teams, ['India']);
  assert.equal(received.context.recent.length, 1);
  assert.match(received.facts.score, /IND 4\/0/);
  modelAvailable = true;
  const selected = await room.ask(match, 'Who is the top scorer?', 'client', 1);
  assert.equal(selected.engine, 'gemini');
  assert.equal(selected.answer, fallback.answer);
  await assert.rejects(room.ask(match, ' ', 'client', 1), { status: 400 });
  await assert.rejects(room.ask(match, 'a'.repeat(251), 'client', 1), { status: 400 });
});
