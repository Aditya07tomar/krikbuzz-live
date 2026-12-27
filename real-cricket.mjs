import { asStore } from './database.mjs';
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

function espnImage(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname === 'a.espncdn.com' && !url.username && !url.password ? url.href : '';
  } catch { return ''; }
}
function teamLogo(team) {
  return espnImage(team?.logo || team?.logos?.[0]?.href)
    || (/^\d+$/.test(team?.id ?? '') ? 'https://a.espncdn.com/i/teamlogos/cricket/500/' + team.id + '.png' : '');
}
function tossFrom(notes, ...summaries) {
  const note = (notes ?? []).find(n => n.type === 'toss')?.text ?? '';
  for (const text of [...summaries, note]) {
    const value = String(text ?? '').trim();
    const split = value.match(/\b(?:won (?:the )?toss|elected to|chose to|opted to)\b/i);
    if (!split || split.index === 0) continue;
    const side = value.slice(0, split.index).trim().replace(/,+$/, '').trim();
    const tail = value.slice(split.index + split[0].length).trim().replace(/^(?:and|&)\s+/i, '').replace(/^(?:elected|chose|opted) to\s+/i, '');
    const decision = tail.match(/^(bat|batted|bowl|bowled|field|fielded)\b/i)?.[1];
    if (!decision) continue;
    const choice = decision.toLowerCase().startsWith('bat') ? 'bat' : 'field';
    return side + ' won the toss and chose to ' + choice;
  }
  return '';
}
function matchFormat(event, league) {
  const content = [event.description, league, ...(event.notes ?? []).filter(n => ['matchnumber', 'matchdays'].includes(n.type)).map(n => n.text)].join(' ');
  if (/\btest\b/i.test(content)) return 'TEST';
  if (/\bodi\b|50-over|one.day|vijay hazare/i.test(content)) return 'ODI';
  if (/\bt10\b|10-over|street premier league/i.test(content)) return 'T10';
  if (/\bt20i?\b|20-over|big bash|premier league|super smash|\bsa20\b/i.test(content)) return 'T20';
  if (/the hundred|100.ball/i.test(content)) return '100';
  if (/\d.day|first.class|sheffield shield/i.test(content)) return 'FC';
  return '';
}
function liveGroup(match) {
  return match.state === 'live' || (match.state === 'upcoming' && Boolean(match.toss));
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
        logo: teamLogo(team), score: typeof team.score === 'string' ? team.score.trim() : '', winner: team.winner === true, national: team.isNational === true
      })).filter(team => team.name);
      if (teams.length !== 2) continue;
      const id = 'espn-' + league.id + '-' + event.id;
      fixtures.set(id, {
        id, title: event.name || teams.map(team => team.name).join(' vs '),
        league: league.name, date: event.date, state, teams, priority: priority(league.name, event, teams), venue: event.location || '',
        scheduledTime: event.timeValid !== false, matchLabel: event.description || '',
        detail, toss: tossFrom(event.notes, detail), format: matchFormat(event, league.name),
        session: event.fullStatus?.session || '',
        battingTeamId: String(event.fullStatus?.battingTeamId ?? ''),
        innings: Number(event.fullStatus?.period ?? event.period) || 0
      });
    }
  }
  const date = fixture => Date.parse(fixture.date);
  const rows = [...fixtures.values()];
  const rank = (a, b) => a.priority - b.priority;
  return {
    live: rows.filter(liveGroup).sort((a, b) => rank(a, b) || Number(b.teams.some(team => team.score)) - Number(a.teams.some(team => team.score)) || date(b) - date(a)),
    upcoming: rows.filter(row => row.state === 'upcoming' && !liveGroup(row)).sort((a, b) => rank(a, b) || date(a) - date(b)),
    results: rows.filter(row => row.state === 'results').sort((a, b) => rank(a, b) || date(b) - date(a))
  };
}

function countBalls(value) {
  const match = String(value ?? '').match(/^(\d+)(?:\.([0-5]))?$/);
  return match ? Number(match[1]) * 6 + Number(match[2] ?? 0) : -1;
}
function scoreBalls(score) {
  const matches = [...String(score ?? '').matchAll(/\(([^()]+) ov\b/g)];
  return countBalls(matches.at(-1)?.[1]?.split('/')[0]);
}

export function normalizeMatchScore(payload) {
  const fixture = payload.header?.competitions?.[0];
  const status = fixture?.status;
  const state = group[status?.type?.state];
  if (!state || !Array.isArray(fixture.competitors)) return null;
  const teams = fixture.competitors.map(team => ({
    id: String(team.id ?? team.team?.id), score: typeof team.score === 'string' ? team.score : '', logo: teamLogo(team.team ?? team)
  }));
  if (teams.length !== 2) return null;
  const battingTeamId = String(status.battingTeamId ?? '');
  const batting = fixture.competitors.find(team => String(team.id) === battingTeamId);
  const lastInnings = batting?.linescores?.at(-1);
  return { teams, state, toss: tossFrom(payload.notes, status.longSummary, status.summary), session: status.session ?? '',
    battingTeamId, innings: Number(status.period) || 0,
    balls: countBalls(lastInnings?.overs), detail: status.longSummary ?? status.summary ?? '' };
}

const partnerPhotos = new Map([
  ['1186658', 'https://www.sundaytimes.lk/250209/uploads/CHamindu-Wickramasinghe_P24-300x200.jpg'],
  ['950405', 'https://media-cdn.cortextech.io/79762980-d976-4931-b914-ada4444c44b4.png'],
  ['1408688', 'https://www.rajasthanroyals.com/static-assets/images/players/114349.png?v=7.97'],
  ...[['1302642', '5823', '103926'], ['1028655', '13203', '66368'], ['784373', '13203', '65034'], ['681681', '13203', '65247'],
    ['1153149', '6122', '69669'], ['1306214', '13203', '94784'], ['955235', '13203', '66158']]
    .map(([id, tournament, player]) => [id, 'https://images.icc-cricket.com/image/upload/t_player-face/prd/assets/players/' + tournament + '/' + player + '.png'])
]);
function player(athlete, entry = {}) {
  const name = athlete?.displayName || athlete?.name;
  if (!name) return null;
  const photo = espnImage(athlete.headshot?.href);
  return { id: String(athlete.id ?? ''), name, role: athlete.position?.name || entry.position?.name || '',
    captain: Boolean(entry.captain || athlete.captain), keeper: Boolean(athlete.keeper || entry.position?.abbreviation === 'WK'),
    photo: photo && !photo.includes('default-player') ? photo : partnerPhotos.get(String(athlete.id)) ?? '' };
}
export function normalizeLineups(payload) {
  const match = normalizeMatchScore(payload);
  const confirmed = Boolean(match?.toss) || match?.state === 'live' || match?.state === 'results';
  const byTeam = new Map();
  function rosterTeam(team) {
    if (!team?.id) return null;
    const id = String(team.id);
    if (!byTeam.has(id)) byTeam.set(id, { id, name: team.displayName || team.name, code: team.abbreviation, logo: teamLogo(team), xi: [], squad: [] });
    return byTeam.get(id);
  }
  for (const squad of payload.squads ?? []) {
    const team = rosterTeam(squad.team);
    if (team) team.squad = (squad.athletes ?? []).map(athlete => player(athlete)).filter(Boolean);
  }
  for (const roster of payload.rosters ?? []) {
    const team = rosterTeam(roster.team);
    if (!team) continue;
    const starters = [];
    for (const row of roster.roster ?? []) {
      const item = player(row.athlete, row);
      if (!item) continue;
      const existing = team.squad.find(p => p.id === item.id);
      if (existing) Object.assign(existing, { photo: item.photo || existing.photo, keeper: item.keeper || existing.keeper, captain: item.captain || existing.captain });
      else team.squad.push(item);
      if (row.starter === true) starters.push(existing ?? item);
    }
    if (confirmed && starters.length === 11) team.xi = starters;
  }
  return [...byTeam.values()];
}
function normalizeMatchExtra(payload) {
  return { lineups: normalizeLineups(payload),
    officials: (payload.gameInfo?.officials ?? []).map(item => ({ name: item.displayName, role: item.position?.displayName })).filter(item => item.name),
    venue: payload.gameInfo?.venue?.fullName || '', capacity: Number(payload.gameInfo?.venue?.capacity) || null };
}

export function applyMatchScore(match, patch) {
  if (!patch || match.scoreSource === 'Roanuz') return match;
  const states = { upcoming: 0, live: 1, results: 2 };
  if (patch.state && states[patch.state] < states[match.state]) return match;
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
    return { ...team, score: update?.score || team.score, logo: team.logo || update?.logo };
  });
  if (patch.teams.some(side => !teams.some(team => team.id === side.id))) return match;
  return { ...match, teams, state: patch.state || match.state, toss: patch.toss || match.toss, session: patch.session || match.session, battingTeamId: patch.battingTeamId || match.battingTeamId,
    innings: patch.innings || match.innings, detail: patch.detail || match.detail };
}

export function applyDirectScore(match, patch) {
  if (!patch || match.scoreSource === 'Roanuz') return match;
  const current = patch.battingTeamId && patch.balls >= 0 || patch.state === 'results' ?
    applyMatchScore(match, patch) : match;
  if (current === match) return !match.toss && patch.toss ? { ...match, toss: patch.toss } : match;
  return {
    ...current,
    teams: current.teams.map(team => patch.winnerId ? { ...team, winner: team.id === patch.winnerId } : team),
    replayPending: current.state === 'results' && match.state !== 'results',
    scoreSource: 'Cricbuzz', scoreAt: patch.scoreAt,
    runRate: patch.runRate, requiredRate: patch.requiredRate
  };
}

export function normalizeCards(payload) {
  if (!Array.isArray(payload.matchcards)) throw new Error('Invalid scorecard feed');
  const innings = (payload.header?.competitions?.[0]?.competitors ?? []).flatMap(team => team.linescores ?? []);
  return payload.matchcards.filter(card => ['Batting', 'Bowling'].includes(card.headline)).map(card => {
    const batting = card.headline === 'Batting';
    const columns = batting ? ['runs', 'ballsFaced', 'fours', 'sixes'] : ['overs', 'maidens', 'conceded', 'wickets', 'economyRate', 'dotBalls'];
    const values = card.playerDetails ?? [];
    const didNotBat = batting ? values.filter(row => row.playerName && row.runs === '' && !row.dismissal).map(row => row.playerName) : [];
    const batInnings = innings.find(row => Number(row.period) === Number(card.inningsNumber) && row.isBatting);
    return {
      innings: Number(card.inningsNumber), heading: card.headline, team: card.teamName,
      runs: batting ? card.runs : undefined, total: batting ? card.total : undefined, extras: batting ? card.extras : undefined,
      didNotBat, falls: batting ? (batInnings?.fallOfWickets ?? []).map(wicket => ({
        number: wicket.wicketNumber, score: wicket.runs, over: wicket.wicketOver, batter: wicket.athlete?.battingName || wicket.athlete?.displayName
      })) : [],
      labels: batting ? ['R', 'B', '4s', '6s', 'SR'] : ['O', 'M', 'R', 'W', 'ECON', '0s'],
      rows: values.filter(row => row.playerName && (columns.some(key => row[key] != null && row[key] !== '') || (!batting && row.runs != null && row.runs !== ''))).map(row => {
        const stats = columns.map(key => key === 'conceded' ? String(row.conceded ?? row.runs ?? '') : String(row[key] ?? ''));
        if (batting) stats.push(row.ballsFaced && Number(row.ballsFaced) > 0 ? (Number(row.runs) * 100 / Number(row.ballsFaced)).toFixed(2) : '');
        return { id: String(row.playerID ?? ''), name: row.playerName, dismissal: batting ? row.dismissal : undefined, stats };
      })
    };
  }).sort((a, b) => a.innings - b.innings || (a.heading === 'Batting' ? -1 : 1));
}

async function loadJSON(url, withCache = false) {
  const response = await fetch(url, {
    headers: { accept: 'application/json' }, signal: AbortSignal.timeout(5000), redirect: 'error'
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

export function realCricket(database, pushFeed, onBoard, shared, direct) {
  const db = asStore(database);
  const ready = db.exec(`
    CREATE TABLE IF NOT EXISTS cricket_cache (id TEXT PRIMARY KEY, value TEXT, at BIGINT);
    CREATE TABLE IF NOT EXISTS fan_balls (match TEXT, seq BIGINT, innings INTEGER, overs INTEGER, data TEXT, PRIMARY KEY(match,seq));
    CREATE TABLE IF NOT EXISTS cricket_fixtures (id TEXT PRIMARY KEY, value TEXT, at BIGINT);
  `);
  const read = db.prepare('SELECT value,at FROM cricket_cache WHERE id=?');
  const write = db.prepare('INSERT INTO cricket_cache VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value,at=excluded.at');
  const readMatch = db.prepare('SELECT value,at FROM cricket_fixtures WHERE id=?');
  const writeMatch = db.prepare('INSERT INTO cricket_fixtures VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value,at=excluded.at');
  const liveBalls = db.prepare('SELECT data FROM fan_balls WHERE match=? ORDER BY seq DESC LIMIT 6');
  const inflight = new Map();
  const cacheMemory = new Map();
  const failures = new Map();
  const watchers = new Set();
  const matches = new Map();
  let timer;
  let polling = false;
  let lastBoard;
  let lastSignature;

  async function cached(id, ttl, fetchValue) {
    await ready;
    let row = cacheMemory.get(id);
    if (!row || Date.now() - row.at >= ttl) {
      const sharedRow = ttl > 0 ? await shared?.get('scores', id) : null;
      row = sharedRow && Date.now() - sharedRow.at < ttl ? sharedRow : row ?? await read.get(id);
      if (row) {
        if (cacheMemory.size >= 256 && !cacheMemory.has(id)) cacheMemory.delete(cacheMemory.keys().next().value);
        cacheMemory.set(id, row);
      }
    }
    const result = (stale = false) => ({ value: JSON.parse(row.value), at: row.at, stale });
    const now = Date.now();
    if (row && now - row.at < ttl) return result();
    if (inflight.has(id)) return inflight.get(id);
    if ((failures.get(id) ?? 0) > now) {
      return row ? Promise.resolve(result(true)) : Promise.reject(new Error('Score feed is temporarily unavailable'));
    }
    const task = Promise.resolve().then(fetchValue).then(async value => {
      const at = Date.now();
      const saved = { value: JSON.stringify(value), at };
      await write.run(id, saved.value, at);
      if (cacheMemory.size >= 256 && !cacheMemory.has(id)) cacheMemory.delete(cacheMemory.keys().next().value);
      cacheMemory.set(id, saved);
      void shared?.set('scores', id, saved, 5);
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

  async function withLiveScores(base, refreshDirect = false) {
    const overlay = async match => {
      const push = pushFeed ? await pushFeed.overlay(match) : match;
      const quick = matches.get(match.id);
      const primary = quick && quick.expires > Date.now() ? applyMatchScore(push, quick.score) : push;
      const patch = primary.scoreSource !== 'Roanuz' ? await direct?.score(primary, refreshDirect) : null;
      const current = applyDirectScore(primary, patch);
      if (current.state !== 'live' || current.recentBalls?.length) return current;
      const cache = (await liveBalls.all(current.id)).reverse().map(row => JSON.parse(row.data));
      const ball = cache.at(-1);
      if (!ball || (current.innings && current.innings !== ball.innings)) return current;
      if (current.scoreSource === 'Cricbuzz' &&
          (ball.legalBalls !== patch.balls || ball.total !== patch.total || ball.wickets !== patch.wickets)) return current;
      return { ...current, recentBalls: cache.map(({ event, position }) => ({ event, position })),
        runRate: ball.rate, requiredRate: ball.target && ball.ballsLeft > 0 && ball.total != null ?
          Math.max(0, ball.target - ball.total) * 6 / ball.ballsLeft : null };
    };
    const fixtures = await Promise.all([...base.live, ...base.upcoming, ...base.results].map(overlay));
    return { ...base, live: fixtures.filter(liveGroup).sort((a, b) => a.priority - b.priority),
      upcoming: fixtures.filter(match => match.state === 'upcoming' && !liveGroup(match)),
      results: fixtures.filter(match => match.state === 'results').sort((a, b) => a.priority - b.priority || Date.parse(b.date) - Date.parse(a.date)) };

  }

  async function board(force = false) {
    const ttl = lastBoard?.live.length === 0 ? 20000 : LIVE_POLL_MS;
    const data = await cached('board:ranked', force ? 0 : ttl, async () => {
      const board = normalizeBoard(await loadJSON(BOARD));
      const at = Date.now();
      await db.transaction(async () => {
        const fixtures = [...board.live, ...board.upcoming, ...board.results];
        if (!fixtures.length) return;
        const values = fixtures.flatMap(item => [item.id, JSON.stringify(item), at]);
        if (db.dialect === 'postgres') {
          const marks = fixtures.map(() => '(?,?,?)').join(',');
          await db.prepare('INSERT INTO cricket_fixtures VALUES ' + marks +
            ' ON CONFLICT(id) DO UPDATE SET value=excluded.value,at=excluded.at').run(...values);
        } else {
          for (const item of fixtures) await writeMatch.run(item.id, JSON.stringify(item), at);
        }
      });
      return board;
    });
    lastBoard = { ...data.value, at: data.at, stale: data.stale, source: 'ESPN' };
    return withLiveScores(lastBoard, true);
  }

  async function fixture(id) {
    const data = await board().catch(() => null);
    if (id === 'featured') {
      const match = data?.live[0] ?? data?.upcoming[0] ?? data?.results[0];
      return match ? { match, at: data.at, stale: data.stale } : null;
    }
    const current = data && [...data.live, ...data.upcoming, ...data.results].find(match => match.id === id);
    if (current) return { match: current, at: data.at, stale: data.stale };
    const stored = await readMatch.get(id);
    if (!stored) return null;
    const match = JSON.parse(stored.value);
    const primary = pushFeed ? await pushFeed.overlay(match) : match;
    return { match: applyDirectScore(primary, await direct?.score(primary)), at: stored.at, stale: true };
  }

  function summaryURI(matchId) {
    const [, league, event] = matchId.split('-');
    return summaries + league + '/summary?contentorigin=espn&event=' + event + '&lang=en&region=in';
  }

  async function pollMatch(matchId, entry) {
    if (matches.get(matchId) !== entry) return;
    const started = Date.now();
    let next = MATCH_POLL_MS;
    const live = [...(lastBoard?.live ?? []), ...(lastBoard?.upcoming ?? [])].find(match => match.id === matchId &&
      (liveGroup(match) || Date.parse(match.date) - Date.now() < 45 * 60000));
    if (live && (await pushFeed?.overlay(live))?.scoreSource !== 'Roanuz') {
      void direct?.score(live).then(pushed).catch(() => {});
      try {
        const { data, cacheMs } = await loadJSON(summaryURI(matchId), true);
        entry.score = normalizeMatchScore(data);
        entry.cards = normalizeCards(data);
        entry.extra = normalizeMatchExtra(data);
        entry.at = Date.now();
        entry.expires = entry.at + Math.max(3000, cacheMs + 3000);
        next = Math.max(MATCH_POLL_MS, cacheMs + entry.at - started);
        if (watchers.size && lastBoard && matches.get(matchId) === entry) emit(await withLiveScores(lastBoard));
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
    if (quick?.cards && quick.expires > Date.now()) return { cards: quick.cards, ...quick.extra, match: applyMatchScore(match, quick.score), cardAt: quick.at, cardStale: false };
    const nearStart = match.state === 'upcoming' && Date.parse(match.date) - Date.now() < 45 * 60000;
    const data = await cached('detail-v2:' + match.id, match.state === 'live' || nearStart ? 12000 : 90000, async () => {
      const payload = await loadJSON(summaryURI(match.id));
      return { cards: normalizeCards(payload), ...normalizeMatchExtra(payload), score: normalizeMatchScore(payload) };
    });
    const { score, ...details } = data.value;
    return { ...details, match: applyMatchScore(match, score), cardAt: data.at, cardStale: data.stale };
  }
  function emit(current) {
    const signature = JSON.stringify([current.stale, current.live, current.upcoming, current.results]);
    const change = signature !== lastSignature;
    lastSignature = signature;
    for (const watcher of watchers) watcher(change ? 'scores' : 'freshness', change ? current : { at: current.at });
  }
  async function pushed() {
    if (lastBoard && watchers.size) emit(await withLiveScores(lastBoard));
  }
  async function poll() {
    if (polling || !watchers.size) return;
    polling = true;
    const started = Date.now();
    let busy = Boolean(lastBoard?.live.length);
    try {
      const current = await board(lastSignature !== undefined);
      busy = current.live.length > 0 || current.upcoming.some(match => Math.abs(Date.parse(match.date) - Date.now()) < 15 * 60_000);
      emit(current);
      onBoard?.(current);
    } catch {
      for (const watcher of watchers) watcher('unavailable', {});
    } finally {
      polling = false;
      const interval = busy ? LIVE_POLL_MS : 20000;
      if (watchers.size) timer = setTimeout(poll, Math.max(0, interval - (Date.now() - started)));
    }
  }
  function watch(send, matchId) {
    watchers.add(send);
    const unfollow = follow(matchId);
    if (lastBoard) void withLiveScores(lastBoard).then(payload => { if (watchers.has(send)) send('scores', payload); }).catch(() => {});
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

  return { ready, board, fixture, scorecard, watch, pushed };
}
