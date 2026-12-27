const BOARD = 'https://site.api.espn.com/apis/personalized/v2/scoreboard/header?sport=cricket&region=in&tz=Asia%2FKolkata';
const summaries = 'https://site.web.api.espn.com/apis/site/v2/sports/cricket/';
const group = { in: 'live', pre: 'upcoming', post: 'results' };
const featuredLeague = /\b(?:indian premier league|women.s premier league|big bash|the hundred|pakistan super league|caribbean premier league|sa20|ilt20|major league cricket)\b/i;
const worldEvent = /\b(?:world cup|world test championship|champions trophy|asia cup)\b/i;
const development = /\b(?:under[- ]?19|u[- ]?19|under[- ]?23|u[- ]?23|emerging|development)\b/i;
const MIN_LIVE_POLL_MS = 3000;
const MATCH_POLL_MS = 1250;
const MATCH_POLL_LIMIT = 4;
const parsedInterval = Number(process.env.CRICKET_POLL_MS || MIN_LIVE_POLL_MS);
export const LIVE_POLL_MS = Number.isFinite(parsedInterval)
  ? Math.min(60000, Math.max(MIN_LIVE_POLL_MS, parsedInterval))
  : MIN_LIVE_POLL_MS;

function priority(league, event, teams) {
  const junior = development.test(league);
  if (!junior && worldEvent.test(league)) return 0;
  const international = teams.every(team => team.national) || event.notes?.some(note =>
    note.type === 'matchnumber' && /\b(?:Test|ODI|T20I) no\./i.test(note.text ?? ''));
  if (!junior && international) return 1;
  return featuredLeague.test(league) ? 2 : 3;
}

export function normalizeBoard(payload) {
  const cricket = payload.sports?.find(sport => sport.slug === 'cricket' || sport.name?.toLowerCase() === 'cricket') ?? payload.sports?.[0];
  if (!Array.isArray(cricket?.leagues)) throw new Error('Invalid cricket feed');
  const fixtures = new Map();
  for (const league of cricket.leagues) {
    if (!/^\d+$/.test(league.id)) continue;
    for (const event of league.events ?? []) {
      const providerState = group[event.fullStatus?.type?.state ?? event.status];
      const detail = event.fullStatus?.longSummary || event.fullStatus?.summary || event.summary || '';
      const finished = /^match (?:over|drawn|abandoned|tied)[.!]?$/i.test(detail) || /\bwon (?:by|the super over)\b/i.test(detail);
      const state = providerState === 'live' && finished ? 'results' : providerState;
      if (!state || !/^\d+$/.test(event.id) || !Number.isFinite(Date.parse(event.date))) continue;
      const teams = (event.competitors ?? []).map(team => ({
        id: String(team.id), name: team.displayName || team.name, code: team.abbreviation || team.name,
        score: typeof team.score === 'string' ? team.score.trim() : '', winner: team.winner === true, national: team.isNational === true
      })).filter(team => team.name);
      if (teams.length !== 2) continue;
      const id = 'espn-' + league.id + '-' + event.id;
      fixtures.set(id, {
        id, title: event.name || teams.map(team => team.name).join(' vs '),
        league: league.name, date: event.date, state, teams, priority: priority(league.name, event, teams), venue: event.location || '',
        scheduledTime: event.timeValid !== false, matchLabel: event.description || '',
        detail,
        battingTeamId: String(event.fullStatus?.battingTeamId ?? ''),
        innings: Number(event.fullStatus?.period ?? event.period) || 0
      });
    }
  }
  const date = fixture => Date.parse(fixture.date);
  const rows = [...fixtures.values()];
  const rank = (a, b) => a.priority - b.priority;
  return {
    live: rows.filter(row => row.state === 'live').sort((a, b) => rank(a, b) || Number(b.teams.some(team => team.score)) - Number(a.teams.some(team => team.score)) || date(b) - date(a)),
    upcoming: rows.filter(row => row.state === 'upcoming').sort((a, b) => rank(a, b) || date(a) - date(b)),
    results: rows.filter(row => row.state === 'results').sort((a, b) => rank(a, b) || date(b) - date(a))
  };
}

function countBalls(value) {
  const match = String(value ?? '').match(/^(\d+)(?:\.([0-5]))?$/);
  return match ? Number(match[1]) * 6 + Number(match[2] ?? 0) : -1;
}
function scoreBalls(score) {
  const matches = [...String(score ?? '').matchAll(/\((\d+(?:\.\d+)?)(?:\/\d+)? ov\b/g)];
  return countBalls(matches.at(-1)?.[1]);
}

export function normalizeMatchScore(payload) {
  const fixture = payload.header?.competitions?.[0];
  const status = fixture?.status;
  if (status?.type?.state !== 'in' || !Array.isArray(fixture.competitors)) return null;
  const teams = fixture.competitors.map(team => ({ id: String(team.id), score: team.score }))
    .filter(team => typeof team.score === 'string');
  if (teams.length !== 2 || !teams.some(team => team.score)) return null;
  const battingTeamId = String(status.battingTeamId ?? '');
  const batting = fixture.competitors.find(team => String(team.id) === battingTeamId);
  const lastInnings = batting?.linescores?.at(-1);
  return { teams, battingTeamId, innings: Number(status.period) || 0,
    balls: countBalls(lastInnings?.overs), detail: status.longSummary ?? status.summary ?? '' };
}

export function applyMatchScore(match, patch) {
  if (!patch || match.state !== 'live' || match.scoreSource === 'Roanuz') return match;
  if (patch.innings && match.innings && patch.innings < match.innings) return match;
  const currentBatting = match.teams.find(team => team.id === patch.battingTeamId);
  const currentBalls = scoreBalls(currentBatting?.score);
  if (patch.innings === match.innings && patch.balls >= 0 && currentBalls > patch.balls) return match;
  if (patch.innings === match.innings && currentBalls >= 0 && patch.balls === currentBalls) {
    const inningsTotal = value => String(value ?? '').split('&').at(-1).trim().match(/^(\d+)\/(\d+)/);
    const before = inningsTotal(currentBatting?.score);
    const after = inningsTotal(patch.teams.find(team => team.id === patch.battingTeamId)?.score);
    if (before && after && (Number(after[1]) < Number(before[1]) || Number(after[2]) < Number(before[2]))) return match;
  }
  const teams = match.teams.map(team => {
    const update = patch.teams.find(side => side.id === team.id);
    return { ...team, score: update?.score || team.score };
  });
  if (patch.teams.some(side => !teams.some(team => team.id === side.id))) return match;
  return { ...match, teams, battingTeamId: patch.battingTeamId || match.battingTeamId,
    innings: patch.innings || match.innings, detail: patch.detail || match.detail };
}

export function normalizeCards(payload) {
  if (!Array.isArray(payload.matchcards)) throw new Error('Invalid scorecard feed');
  return payload.matchcards.filter(card => ['Batting', 'Bowling'].includes(card.headline)).map(card => {
    const batting = card.headline === 'Batting';
    const columns = batting ? ['runs', 'ballsFaced', 'fours', 'sixes'] : ['overs', 'maidens', 'runs', 'wickets'];
    return {
      innings: Number(card.inningsNumber), heading: card.headline, team: card.teamName,
      runs: batting ? card.runs : undefined, total: batting ? card.total : undefined, extras: batting ? card.extras : undefined,
      labels: batting ? ['R', 'B', '4s', '6s'] : ['O', 'M', 'R', 'W'],
      rows: (card.playerDetails ?? []).filter(player => player.playerName && columns.some(key => player[key] != null && player[key] !== '')).map(player => ({
        name: player.playerName, dismissal: batting ? player.dismissal : undefined,
        stats: columns.map(key => player[key] == null ? '' : String(player[key]))
      }))
    };
  }).sort((a, b) => a.innings - b.innings || (a.heading === 'Batting' ? -1 : 1));
}

async function loadJSON(url, withCache = false) {
  const response = await fetch(url, {
    headers: { accept: 'application/json' }, signal: AbortSignal.timeout(6500), redirect: 'error'
  });
  if (!response.ok) {
    const retry = response.headers.get('retry-after');
    const seconds = Number(retry);
    const retryMs = retry && Number.isFinite(seconds) ? seconds * 1000 : Math.max(0, Date.parse(retry) - Date.now()) || 0;
    throw Object.assign(new Error('Score provider returned HTTP ' + response.status), { retryMs });
  }
  const data = await response.json();
  if (!withCache) return data;
  const maxAge = response.headers.get('cache-control')?.match(/(?:^|,\s*)max-age=(\d+)/i)?.[1];
  const age = Number(response.headers.get('age')) || 0;
  return { data, cacheMs: Math.max(0, (Number(maxAge ?? 0) - age) * 1000) };
}

export function realCricket(db, pushFeed) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS cricket_cache (id TEXT PRIMARY KEY, value TEXT, at INTEGER);
    CREATE TABLE IF NOT EXISTS cricket_fixtures (id TEXT PRIMARY KEY, value TEXT, at INTEGER);
  `);
  const read = db.prepare('SELECT value,at FROM cricket_cache WHERE id=?');
  const write = db.prepare('INSERT OR REPLACE INTO cricket_cache VALUES (?,?,?)');
  const readMatch = db.prepare('SELECT value,at FROM cricket_fixtures WHERE id=?');
  const writeMatch = db.prepare('INSERT OR REPLACE INTO cricket_fixtures VALUES (?,?,?)');
  const inflight = new Map();
  const failures = new Map();
  const watchers = new Set();
  const matches = new Map();
  let timer;
  let polling = false;
  let lastBoard;
  let lastSignature;

  function cached(id, ttl, fetchValue) {
    const row = read.get(id);
    const result = (stale = false) => ({ value: JSON.parse(row.value), at: row.at, stale });
    const now = Date.now();
    if (row && now - row.at < ttl) return Promise.resolve(result());
    if (inflight.has(id)) return inflight.get(id);
    if ((failures.get(id) ?? 0) > now) {
      return row ? Promise.resolve(result(true)) : Promise.reject(new Error('Score feed is temporarily unavailable'));
    }
    const task = Promise.resolve().then(fetchValue).then(value => {
      const at = Date.now();
      write.run(id, JSON.stringify(value), at);
      failures.delete(id);
      return { value, at, stale: false };
    }).catch(error => {
      failures.set(id, Date.now() + Math.max(15000, error.retryMs ?? 0));
      if (row) return result(true);
      throw error;
    }).finally(() => inflight.delete(id));
    inflight.set(id, task);
    return task;
  }

  function withLiveScores(base) {
    const overlay = match => {
      const push = pushFeed ? pushFeed.overlay(match) : match;
      const quick = matches.get(match.id);
      return quick && quick.expires > Date.now() ? applyMatchScore(push, quick.score) : push;
    };
    return { ...base, live: base.live.map(overlay), upcoming: base.upcoming.map(overlay), results: base.results.map(overlay) };
  }

  async function board(force = false) {
    const ttl = lastBoard?.live.length === 0 ? 20000 : LIVE_POLL_MS;
    const data = await cached('board:ranked', force ? 0 : ttl, async () => {
      const board = normalizeBoard(await loadJSON(BOARD));
      const at = Date.now();
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const item of [...board.live, ...board.upcoming, ...board.results]) writeMatch.run(item.id, JSON.stringify(item), at);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      return board;
    });
    lastBoard = { ...data.value, at: data.at, stale: data.stale, source: 'ESPN' };
    return withLiveScores(lastBoard);
  }

  async function fixture(id) {
    const data = await board().catch(() => null);
    if (id === 'featured') {
      const match = data?.live[0] ?? data?.upcoming[0] ?? data?.results[0];
      return match ? { match, at: data.at, stale: data.stale } : null;
    }
    const current = data && [...data.live, ...data.upcoming, ...data.results].find(match => match.id === id);
    if (current) return { match: current, at: data.at, stale: data.stale };
    const stored = readMatch.get(id);
    if (!stored) return null;
    const match = JSON.parse(stored.value);
    return { match: pushFeed ? pushFeed.overlay(match) : match, at: stored.at, stale: true };
  }

  function summaryURI(matchId) {
    const [, league, event] = matchId.split('-');
    return summaries + league + '/summary?contentorigin=espn&event=' + event + '&lang=en&region=in';
  }

  async function pollMatch(matchId, entry) {
    if (matches.get(matchId) !== entry) return;
    const started = Date.now();
    let next = MATCH_POLL_MS;
    const live = lastBoard?.live.find(match => match.id === matchId);
    if (live && pushFeed?.overlay(live).scoreSource !== 'Roanuz') {
      try {
        const { data, cacheMs } = await loadJSON(summaryURI(matchId), true);
        entry.score = normalizeMatchScore(data);
        entry.cards = normalizeCards(data);
        entry.at = Date.now();
        entry.expires = entry.at + Math.max(3000, cacheMs + 3000);
        next = Math.max(MATCH_POLL_MS, cacheMs + entry.at - started);
        if (watchers.size && lastBoard && matches.get(matchId) === entry) emit(withLiveScores(lastBoard));
      } catch (error) {
        next = Math.max(15000, error.retryMs ?? 0);
      }
    } else {
      next = LIVE_POLL_MS;
    }
    if (matches.get(matchId) === entry) entry.timer = setTimeout(() => pollMatch(matchId, entry), Math.max(0, next - (Date.now() - started)));
  }

  function follow(matchId) {
    if (!matchId) return () => {};
    let entry = matches.get(matchId);
    if (!entry) {
      if (matches.size >= MATCH_POLL_LIMIT) return () => {};
      entry = { viewers: 0, at: 0 };
      matches.set(matchId, entry);
      pollMatch(matchId, entry);
    }
    entry.viewers++;
    return () => {
      if (--entry.viewers > 0) return;
      clearTimeout(entry.timer);
      matches.delete(matchId);
    };
  }

  async function scorecard(match) {
    const quick = matches.get(match.id);
    if (quick?.cards && quick.expires > Date.now()) return { cards: quick.cards, cardAt: quick.at, cardStale: false };
    const data = await cached(match.id, match.state === 'live' ? 20000 : 90000, async () => normalizeCards(await loadJSON(summaryURI(match.id))));
    return { cards: data.value, cardAt: data.at, cardStale: data.stale };
  }
  function emit(current) {
    const signature = JSON.stringify([current.stale, current.live, current.upcoming, current.results]);
    const change = signature !== lastSignature;
    lastSignature = signature;
    for (const watcher of watchers) watcher(change ? 'scores' : 'freshness', change ? current : { at: current.at });
  }
  function pushed() {
    if (lastBoard && watchers.size) emit(withLiveScores(lastBoard));
  }
  async function poll() {
    if (polling || !watchers.size) return;
    polling = true;
    const started = Date.now();
    try {
      const current = await board(lastSignature !== undefined);
      emit(current);
    } catch {
      for (const watcher of watchers) watcher('unavailable', {});
    } finally {
      polling = false;
      const interval = lastBoard?.live.length === 0 ? 20000 : LIVE_POLL_MS;
      if (watchers.size) timer = setTimeout(poll, Math.max(0, interval - (Date.now() - started)));
    }
  }
  function watch(send, matchId) {
    watchers.add(send);
    const unfollow = follow(matchId);
    if (lastBoard) send('scores', withLiveScores(lastBoard));
    if (!timer && !polling) poll();
    return () => {
      unfollow();
      watchers.delete(send);
      if (!watchers.size) {
        clearTimeout(timer);
        timer = undefined;
      }
    };
  }

  return { board, fixture, scorecard, watch, pushed };
}
