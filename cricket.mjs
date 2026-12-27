export const teams = [
  { code: 'IND', name: 'India', squad: ['Rohit Sharma', 'Shubman Gill', 'Virat Kohli', 'Suryakumar Yadav', 'Rishabh Pant', 'Hardik Pandya', 'Ravindra Jadeja', 'Axar Patel', 'Kuldeep Yadav', 'Jasprit Bumrah', 'Arshdeep Singh'] },
  { code: 'AUS', name: 'Australia', squad: ['Travis Head', 'Mitchell Marsh', 'Glenn Maxwell', 'Marcus Stoinis', 'Tim David', 'Josh Inglis', 'Matthew Wade', 'Pat Cummins', 'Mitchell Starc', 'Adam Zampa', 'Josh Hazlewood'] }
];

export function innings(fixture, index, target = null) {
  return { fixture, index, innings: (fixture - 1) * 2 + index, team: teams[index - 1].code, runs: 0, wickets: 0, legal: 0, extras: 0, target, striker: 0, partner: 1, next: 2, batters: {}, bowlers: {}, overRuns: 0, recent: [] };
}

export const overs = legal => Math.floor(legal / 6) + '.' + legal % 6;
export const bucket = runs => runs < 6 ? '0-5' : runs < 11 ? '6-10' : '11+';
export const buckets = ['0-5', '6-10', '11+'];

export function score(state) {
  const { fixture, index, innings, team, runs, wickets, legal, extras, target, batters, bowlers, recent, striker, partner } = state;
  return { fixture, index, innings, team, runs, wickets, legal, overs: overs(legal), extras, target, batters, bowlers, recent,
    runRate: legal ? Number((runs * 6 / legal).toFixed(2)) : null,
    active: wickets < 10 ? [teams[index - 1].squad[striker], teams[index - 1].squad[partner]] : [],
    needed: target === null ? null : Math.max(0, target - runs), ballsLeft: Math.max(0, 60 - legal) };
}

export function deliver(previous, seq, outcome) {
  const s = structuredClone(previous);
  const over = Math.floor(s.legal / 6) + 1;
  const position = s.legal % 6 + 1;
  const batter = teams[s.index - 1].squad[s.striker];
  const bowler = teams[2 - s.index].squad[10 - (over - 1) % 5];
  const hit = typeof outcome === 'number' ? outcome : 0;
  const extras = outcome === 'WD' || outcome === 'NB' ? 1 : 0;
  const wicket = outcome === 'W' && !s.freeHit;
  const legal = extras === 0;
  const batting = s.batters[batter] ??= { runs: 0, balls: 0, fours: 0, sixes: 0, out: false };
  const bowling = s.bowlers[bowler] ??= { runs: 0, balls: 0, wickets: 0 };
  if (legal) {
    s.legal++;
    batting.balls++;
    bowling.balls++;
  }
  s.freeHit = outcome === 'NB' || (!legal && Boolean(s.freeHit));
  s.runs += hit + extras;
  s.extras += extras;
  s.overRuns += hit + extras;
  batting.runs += hit;
  batting.fours += Number(hit === 4);
  batting.sixes += Number(hit === 6);
  bowling.runs += hit + extras;
  if (wicket) {
    s.wickets++;
    bowling.wickets++;
    batting.out = true;
    if (s.next < 11) s.striker = s.next++;
  }
  if (hit % 2) [s.striker, s.partner] = [s.partner, s.striker];
  const completedOver = legal && s.legal % 6 === 0;
  const overRuns = s.overRuns;
  if (completedOver) {
    [s.striker, s.partner] = [s.partner, s.striker];
    s.overRuns = 0;
  }
  const event = wicket ? 'W' : extras ? outcome : String(hit);
  const chip = { seq, event };
  s.recent = position === 1 && (previous.recent.at(-1)?.over !== over) ? [] : s.recent;
  s.recent.push({ ...chip, over });
  const ended = s.legal === 60 || s.wickets === 10 || (s.target !== null && s.runs >= s.target);
  const ball = { type: 'ball', seq, fixture: s.fixture, innings: s.innings, over, position, batter, bowler, runs: hit + extras, battingRuns: hit, extras, legal, wicket, event, overRuns, completedOver, ended, score: score(s) };
  return { state: s, ball };
}
