import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { applyMatchScore, normalizeBoard, normalizeCards, normalizeLineups, normalizeMatchScore, realCricket } from '../real-cricket.mjs';

test('the board separates states and preserves multi-innings scores and unknown start times', () => {
  const fixture = (id, status, year, score = '') => ({
    id, status, date: year + '-12-27T11:00:00Z', timeValid: false, name: 'A v B',
    competitors: [{ id: 2, name: 'A', score }, { id: 3, name: 'B', score: '' }]
  });
  const board = normalizeBoard({ sports: [{ slug: 'cricket', leagues: [{ id: '4', name: 'Tests', events: [
    fixture('10', 'in', 2026, '245 & 106/3 (42 ov)'),
    fixture('11', 'pre', 2027),
    fixture('12', 'post', 2025, '98'),
    fixture('13', 'post', 2026, '106'),
    fixture('14', 'pre', 2026)
  ] }] }] });
  assert.deepEqual(board.live.map(match => match.id), ['espn-4-10']);
  assert.equal(board.live[0].teams[0].score, '245 & 106/3 (42 ov)');
  assert.equal(board.upcoming[0].scheduledTime, false);
  assert.equal(board.upcoming[0].id, 'espn-4-14');
  assert.equal(board.results[0].id, 'espn-4-13');
});

test('scorecards retain zeroes and skip players with no figures', () => {
  const cards = normalizeCards({ matchcards: [
    { headline: 'Bowling', inningsNumber: '1', playerDetails: [{ playerName: 'Bowler', overs: '2.3', maidens: '0', conceded: '7', wickets: '1', economyRate: '2.80', dotBalls: '5' }] },
    { headline: 'Batting', inningsNumber: '1', playerDetails: [{ playerName: 'Batter', runs: '0', ballsFaced: '3' }, { playerName: 'Waiting', runs: '' }] }
  ] });
  assert.deepEqual(cards.map(card => card.heading), ['Batting', 'Bowling']);
  assert.deepEqual(cards[0].rows[0].stats, ['0', '3', '', '', '0.00']);
  assert.equal(cards[0].rows.length, 1);
  assert.deepEqual(cards[1].rows[0].stats, ['2.3', '0', '7', '1', '2.80', '5']);
});

test('major ICC events and senior international fixtures outrank league and youth matches in every tab', () => {
  const fixture = (id, status, isNational) => ({
    id: String(id), status, date: '2026-12-27T11:00:00Z',
    competitors: [{ id: 2, name: 'A', isNational }, { id: 3, name: 'B', isNational }]
  });
  const leagues = [
    { name: 'County Championship', national: false },
    { name: 'ICC Under-19 World Cup', national: true },
    { name: 'Indian Premier League', national: false },
    { name: 'Australia tour of England', national: true },
    { name: 'ICC Women’s T20 World Cup', national: true }
  ].map(({ name, national }, index) => ({
    id: String(index + 1), name,
    events: ['in', 'pre', 'post'].map((state, offset) => fixture(index * 3 + offset + 1, state, national))
  }));
  const matches = normalizeBoard({ sports: [{ slug: 'cricket', leagues }] });
  for (const rows of Object.values(matches)) {
    assert.deepEqual(rows.map(match => match.league).slice(0, 3), [
      'ICC Women’s T20 World Cup', 'Australia tour of England', 'Indian Premier League'
    ]);
  }
});

test('an explicit result moves to Results while a toss stays Live', () => {
  const events = ['Match tied (Rajasthan won the Super Over)', 'Rajasthan won the toss', 'Match tied (Super Over to follow)']
    .map((longSummary, index) => ({ id: String(index + 1), date: '2026-12-27T11:00:00Z',
      fullStatus: { type: { state: 'in' }, longSummary },
      competitors: [{ id: 3, name: 'A' }, { id: 7, name: 'B' }]
    }));
  const board = normalizeBoard({ sports: [{ leagues: [{ id: '49', name: 'Regional Cup', events }] }] });
  assert.deepEqual(board.results.map(match => match.id), ['espn-49-1']);
  assert.deepEqual(board.live.map(match => match.id), ['espn-49-2', 'espn-49-3']);
});

function matchSummary(overs, score) {
  return { header: { competitions: [{
    status: { type: { state: 'in' }, battingTeamId: 2, period: 2 },
    competitors: [{ id: '3', score: '247' }, { id: '2', score, linescores: [{ period: 2, overs }] }]
  }] }, matchcards: [] };
}

test('the slower endpoint cannot overwrite a later ball from the other feed', () => {
  const fixture = { state: 'live', innings: 2, battingTeamId: '2',
    teams: [{ id: '3', score: '247' }, { id: '2', score: '224/7 (51.2 ov)' }] };
  assert.equal(applyMatchScore(fixture, normalizeMatchScore(matchSummary(51.1, '223/7 (51.1 ov)'))), fixture);
  assert.equal(applyMatchScore(fixture, normalizeMatchScore(matchSummary(51.2, '223/7 (51.2 ov)'))), fixture);
  const updated = applyMatchScore(fixture, normalizeMatchScore(matchSummary(51.3, '228/7 (51.3 ov)')));
  assert.equal(updated.teams[1].score, '228/7 (51.3 ov)');
});

test('a watched fixture publishes a fresher score from the match endpoint before the next board poll', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const board = { sports: [{ leagues: [{ id: '45', name: 'Tests', events: [{
    id: '123', date: '2026-12-27T11:00:00Z',
    fullStatus: { type: { state: 'in' }, battingTeamId: 2, period: 2 },
    competitors: [{ id: 3, name: 'A', score: '247' }, { id: 2, name: 'B', score: '224/7 (51.2 ov)' }]
  }] }] }] };
  let summaryRequests = 0;
  t.mock.method(globalThis, 'fetch', async url => {
    if (String(url).includes('/summary?')) {
      summaryRequests++;
      return Response.json(matchSummary(51.3, '228/7 (51.3 ov)'), { headers: { 'cache-control': 'max-age=10' } });
    }
    return Response.json(board);
  });
  const cricket = realCricket(db);
  await cricket.board();
  let stop;
  let timer;
  try {
    await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Expected a focused live score update')), 1000);
      stop = cricket.watch((event, payload) => {
        if (event === 'scores' && payload.live[0].teams[1].score === '228/7 (51.3 ov)') resolve();
      }, 'espn-45-123');
    });
    assert.equal(summaryRequests, 1);
  } finally {
    clearTimeout(timer);
    stop?.();
  }
});

test('a toss promotes a scheduled fixture before the first ball and only published starters form the XI', () => {
  const team = { id: '2', name: 'India', logos: [{ href: 'https://a.espncdn.com/india.png' }] };
  const opponents = { id: '3', name: 'Sri Lanka' };
  const note = { type: 'toss', text: 'India , elected to bat first' };
  const board = normalizeBoard({ sports: [{ leagues: [{ id: '4', name: 'T20I', events: [{
    id: '5', status: 'pre', date: '2026-12-27T11:00:00Z', notes: [note], competitors: [team, opponents]
  }] }] }] });
  assert.equal(board.upcoming.length, 0);
  assert.equal(board.live[0].state, 'upcoming');
  assert.equal(board.live[0].toss, 'India won the toss and chose to bat');
  assert.equal(board.live[0].teams[0].logo, team.logos[0].href);
  const roster = Array.from({ length: 12 }, (_, index) => ({
    starter: index < 11, captain: index === 0, athlete: { id: String(index), name: 'Player ' + index }
  }));
  const details = { header: { competitions: [{ status: { type: { state: 'pre' } }, competitors: [team, opponents] }] },
    rosters: [{ team, roster }] };
  assert.equal(normalizeLineups(details)[0].xi.length, 0);
  const [lineup] = normalizeLineups({ ...details, notes: [note] });
  assert.equal(lineup.xi.length, 11);
  assert.equal(lineup.squad.length, 12);
  assert.equal(lineup.xi[0].captain, true);
});

test('board keeps the last good snapshot when the provider response is malformed', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const sample = { sports: [{ leagues: [{ id: '4', name: 'T20I', events: [{
    id: '5', status: 'in', date: '2026-12-27T11:00:00Z',
    competitors: [{ id: '2', name: 'India' }, { id: '3', name: 'Sri Lanka' }]
  }] }] }] };
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(sample));
  const cricket = realCricket(db);
  const first = await cricket.board();
  fetch.mock.mockImplementation(async () => Response.json({}));
  const saved = await cricket.board(true);
  assert.equal(saved.stale, true);
  assert.deepEqual(saved.live, first.live);
});
