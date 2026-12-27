import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { cricbuzzFeed, directScore, indexMatch } from '../cricbuzz.mjs';
import { applyDirectScore, realCricket } from '../real-cricket.mjs';

const start = Date.parse('2026-12-27T13:30:00Z');
const fixture = {
  id: 'espn-24286-1529240', date: new Date(start).toISOString(), format: 'T20', state: 'live',
  innings: 1, battingTeamId: '22', teams: [
    { id: '22', code: 'IND', name: 'India', score: '30/1 (3.2 ov)', logo: 'https://a.espncdn.com/india.png' },
    { id: '8', code: 'SL', name: 'Sri Lanka', score: '' }
  ]
};
const index = {
  matchId: 151668, startDate: String(start), matchFormat: 'T20',
  team1: { teamSName: 'SL', teamName: 'Sri Lanka' }, team2: { teamSName: 'IND', teamName: 'India' }
};
function payload(ballNbr = 21, score = 34, state = 'In Progress') {
  return {
    matchHeader: {
      matchId: index.matchId, matchStartTimestamp: start, state,
      tossResults: { tossWinnerId: 2, decision: 'Batting' },
      status: state === 'Complete' ? 'India won by 17 runs' : 'Sri Lanka elected to field',
      result: state === 'Complete' ? { winningteamId: 2 } : undefined,
      team1: { id: 5, shortName: 'SL', name: 'Sri Lanka' }, team2: { id: 2, shortName: 'IND', name: 'India' }
    },
    miniscore: {
      inningsId: 1, batTeam: { teamId: 2 }, currentRunRate: 9.71,
      matchScoreDetails: { inningsScoreList: [{ inningsId: 1, batTeamId: 2, score, wickets: 1, ballNbr }] }
    }
  };
}

test('Cricbuzz fixtures match both teams, format and start time and exclude ambiguous candidates', () => {
  assert.equal(indexMatch(fixture, [index]), 151668);
  assert.equal(indexMatch(fixture, [{ ...index, matchFormat: 'ODI' }]), null);
  assert.equal(indexMatch(fixture, [{ ...index, startDate: start + 3600000 }]), null);
  assert.equal(indexMatch(fixture, [{ ...index, team1: { teamName: 'England', teamSName: 'ENG' } }]), null);
  assert.equal(indexMatch(fixture, [index, { ...index, matchId: 151669 }]), null);
  assert.equal(directScore(fixture, payload(), 1), null);
});

test('direct snapshots use legal-ball counts and preserve the existing score when they lag', () => {
  const newer = applyDirectScore(fixture, directScore(fixture, payload(), index.matchId));
  assert.equal(newer.teams[0].score, '34/1 (3.3 ov)');
  assert.equal(newer.teams[0].logo, fixture.teams[0].logo);
  assert.equal(newer.scoreSource, 'Cricbuzz');
  assert.equal(newer.toss, 'India won the toss and chose to bat');
  assert.equal(applyDirectScore(newer, directScore(fixture, payload(20, 30), index.matchId)), newer);
  assert.equal(applyDirectScore(newer, directScore(fixture, payload(21, 33), index.matchId)), newer);
  const complete = applyDirectScore(fixture, directScore(fixture, payload(120, 158, 'Complete'), index.matchId));
  assert.equal(complete.teams[0].score, '158/1 (20.0 ov)');
  assert.equal(complete.teams[0].winner, true);
  assert.equal(complete.state, 'results');
  assert.equal(complete.replayPending, true);
  const roanuz = { ...fixture, scoreSource: 'Roanuz' };
  assert.equal(applyDirectScore(roanuz, directScore(fixture, payload(), index.matchId)), roanuz);
});

test('a toss-only patch reaches the live tab and shared direct fetches respect cache age', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    sports: [{ leagues: [{ id: '24286', name: 'T20I', events: [{
      id: '1529240', date: fixture.date, status: 'pre', competitors: fixture.teams.map(team => ({ ...team, score: '' }))
    }] }] }]
  }));
  let now = 500000;
  let calls = [];
  const feed = cricbuzzFeed({ now: () => now, load: async path => {
    calls.push(path);
    return { ttl: 5000, payload: path === '/api/home' ? { matches: [{ match: { matchInfo: index } }] } :
      { matchHeader: { ...payload().matchHeader, state: 'Toss' } } };
  } });
  const cricket = realCricket(db, null, null, null, feed);
  const [board] = await Promise.all([cricket.board(), cricket.board()]);
  assert.equal(board.live[0].toss, 'India won the toss and chose to bat');
  assert.equal(board.live[0].state, 'upcoming');
  assert.equal(board.upcoming.length, 0);
  assert.deepEqual(calls, ['/api/home', '/api/mcenter/comm/151668']);
  now += 4999;
  await cricket.board();
  assert.equal(calls.length, 2);
  now++;
  await cricket.board();
  assert.equal(calls.length, 3);
});
