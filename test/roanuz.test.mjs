import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { gzipSync } from 'node:zlib';
import { Readable } from 'node:stream';
import { matchMap, readRoanuzBody, roanuzFeed } from '../roanuz.mjs';

const fixture = { id: 'espn-45-123', state: 'live', teams: [{ id: '2', code: 'NZ' }, { id: '1', code: 'AUS' }] };
const time = 1790000000000;
const reported = (at, runs) => ({ ts: at / 1000, data: {
  key: 'international_test', teams: { a: { code: 'AUS' }, b: { code: 'NZ' } }, play: {
    innings_order: ['a_1', 'b_1', 'a_2'],
    innings: { a_1: { score: { runs: 200 }, wickets: 10 }, b_1: { score: { runs: 221 }, wickets: 10 } },
    live: { innings: 'a_2', batting_team: 'a', score: { runs, wickets: 2, overs: [22, 4] } }
  }
} });
const delivery = (at, deleted = false) => ({ sport: 'cricket', data_kind: 'match-detail-update', data: {
  matchkey: 'international_test', match_push_kind: 'Ball', ts: at / 1000,
  ball: { ball_key: 524352, is_delete: deleted, ...(deleted ? {} : { detail: {
    overs: [22,4], innings: 'a_2', updated_time: at / 1000, entry_time: time / 1000, ball_play_status: 'played',
    batting_team: 'a', team_score: { runs: 4, extras: 0 }, batsman: { is_four: true }
  } }) }
} });

test('accepts the provider’s compressed request format', async () => {
  const req = Readable.from([gzipSync(JSON.stringify(delivery(time)))]);
  req.headers = { 'content-encoding': 'gzip' };
  assert.deepEqual(await readRoanuzBody(req), delivery(time));
});

test('maps national sides, carries both Test innings, and rejects older snapshots', async () => {
  const db = new DatabaseSync(':memory:');
  const feed = roanuzFeed(db, matchMap('{"international_test":"espn-45-123"}'));
  assert.equal(await feed.ingest(reported(time + 5000, 46), time + 5000), fixture.id);
  assert.equal(await feed.ingest(reported(time, 42), time + 6000), null);
  const match = await feed.overlay(fixture, time + 7000);
  assert.equal(match.scoreSource, 'Roanuz');
  assert.deepEqual(match.teams.map(x => x.score), ['221/10', '200/10 & 46/2 (22.4 ov)']);
  assert.equal(match.battingTeamId, '1');
  assert.equal((await feed.overlay(fixture, time + 96000)).scoreSource, undefined);
  db.close();
});

test('ball corrections and deletions cannot be undone by a duplicate older event', async () => {
  const db = new DatabaseSync(':memory:');
  const feed = roanuzFeed(db, matchMap('{"international_test":"espn-45-123"}'));
  assert.equal(await feed.ingest(delivery(time), time), fixture.id);
  assert.equal(await feed.ingest(delivery(time), time), null);
  assert.equal((await feed.overlay(fixture, time)).recentBalls[0].event, '4');
  assert.equal(await feed.ingest(delivery(time + 3000, true), time + 3000), fixture.id);
  assert.equal(await feed.ingest(delivery(time), time + 5000), null);
  assert.equal((await feed.overlay(fixture, time + 5000)).recentBalls, undefined);
  db.close();
});
