const origin = 'https://www.cricbuzz.com';
const active = /^(?:in progress|live|innings break|stumps|lunch|tea|drinks|rain|bad light|delayed|break|interruption)\b/i;
const finished = /^(?:complete|abandoned|cancelled|drawn|tied|no result)$/i;
const identity = name => String(name ?? '').normalize('NFKD').replace(/[^a-z0-9]/gi, '').toLowerCase();
const integer = value => Number.isSafeInteger(value) && value >= 0;
const indexTTL = 30_000;

function teamsFor(match, sides, codeField, nameField) {
  const mapped = match.teams.map(team => {
    const name = identity(team.name);
    const code = identity(team.code);
    return sides.find(side => name && identity(side?.[nameField]) === name) ??
      sides.find(side => code && identity(side?.[codeField]) === code);
  });
  return mapped.every(Boolean) && new Set(mapped).size === 2 ? mapped : null;
}

function sameStart(date, timestamp) {
  return Math.abs(Date.parse(date) - Number(timestamp)) <= 15 * 60_000;
}

export function indexMatch(match, rows) {
  const candidates = rows.filter(row => integer(row.matchId) && row.matchId > 0 &&
    sameStart(match.date, row.startDate) && (!match.format || row.matchFormat === match.format) &&
    teamsFor(match, [row.team1, row.team2], 'teamSName', 'teamName'));
  return candidates.length === 1 ? candidates[0].matchId : null;
}

export function directScore(match, payload, externalId) {
  const header = payload?.matchHeader;
  if (header?.matchId !== externalId || header.isMatchNotCovered || !sameStart(match.date, header.matchStartTimestamp)) return null;
  const mapped = teamsFor(match, [header.team1, header.team2], 'shortName', 'name');
  if (!mapped) return null;
  const tossWinner = mapped.findIndex(team => team.id === header.tossResults?.tossWinnerId);
  const decision = String(header.tossResults?.decision ?? '').toLowerCase();
  const choice = /^bat/.test(decision) ? 'bat' : /^(?:bowl|field)/.test(decision) ? 'field' : null;
  const toss = tossWinner >= 0 && choice ? match.teams[tossWinner].name + ' won the toss and chose to ' + choice : '';
  const mini = payload.miniscore;
  const inningsScores = mini?.matchScoreDetails?.inningsScoreList;
  const entries = (Array.isArray(inningsScores) ? inningsScores : []).filter(entry =>
    integer(entry.inningsId) && entry.inningsId > 0 && integer(entry.score) && integer(entry.wickets) && integer(entry.ballNbr));
  const teams = match.teams.map((team, i) => ({
    id: team.id,
    score: entries.filter(entry => entry.batTeamId === mapped[i].id).sort((a, b) => a.inningsId - b.inningsId)
      .map(entry => entry.score + '/' + entry.wickets + ' (' + Math.floor(entry.ballNbr / 6) + '.' + entry.ballNbr % 6 + ' ov)').join(' & ')
  }));
  const battingTeamId = match.teams[mapped.findIndex(team => team.id === mini?.batTeam?.teamId)]?.id ?? '';
  const progress = entries.find(entry => entry.inningsId === mini?.inningsId);
  if (!entries.length && !toss) return null;
  const state = header.complete === true || finished.test(header.state) ? 'results' :
    entries.length && active.test(header.state) ? 'live' : undefined;
  const winnerIndex = mapped.findIndex(team => team.id === header.result?.winningteamId);
  return {
    teams, toss, state, battingTeamId, detail: state ? String(header.status ?? '').trim().slice(0, 240) : '',
    winnerId: state === 'results' ? match.teams[winnerIndex]?.id : undefined,
    innings: progress?.inningsId ?? 0, balls: progress?.ballNbr ?? -1,
    total: progress?.score, wickets: progress?.wickets,
    runRate: Number.isFinite(mini?.currentRunRate) && mini.currentRunRate > 0 ? mini.currentRunRate : null,
    requiredRate: Number.isFinite(mini?.requiredRunRate) && mini.requiredRunRate > 0 ? mini.requiredRunRate : null,
    scoreAt: Number.isSafeInteger(mini?.timestamp) && mini.timestamp > 0 ? mini.timestamp : null
  };
}

async function fetchJSON(path) {
  const response = await fetch(origin + path, { redirect: 'error', signal: AbortSignal.timeout(2000), headers: { accept: 'application/json' } });
  if (!response.ok) throw new Error('Direct cricket feed returned HTTP ' + response.status);
  const maxAge = Number(response.headers.get('cache-control')?.match(/\bmax-age=(\d+)/i)?.[1] ?? 0);
  return { payload: await response.json(), ttl: Math.max(1250, maxAge * 1000) };
}

export function cricbuzzFeed({ load = fetchJSON, now = Date.now } = {}) {
  let index;
  let indexExpires = 0;
  let refreshing;
  const scores = new Map();
  async function candidates() {
    if (refreshing) return refreshing;
    if (indexExpires > now()) return index ?? [];
    refreshing = (async () => {
      try {
        const { payload } = await load('/api/home');
        if (!Array.isArray(payload?.matches)) throw new Error('Invalid direct cricket index');
        index = payload.matches.map(item => item.match?.matchInfo).filter(Boolean);
      } catch { /* The public index can be unavailable on some networks. */ }
      finally {
        indexExpires = now() + indexTTL;
        refreshing = null;
      }
      return index ?? [];
    })();
    return refreshing;
  }
  async function score(match, refresh = true) {
    const externalId = indexMatch(match, refresh ? await candidates() : index ?? []);
    if (!externalId) return null;
    let row = scores.get(externalId);
    if (!refresh) return row?.validUntil > now() ? directScore(match, row.payload, externalId) : null;
    if (row?.pending) return directScore(match, await row.pending, externalId);
    if (row && row.expires > now()) return row.validUntil > now() ? directScore(match, row.payload, externalId) : null;
    if (!row) {
      if (scores.size >= 32) scores.delete(scores.keys().next().value);
      row = { payload: null, expires: 0 };
      scores.set(externalId, row);
    }
    row.pending = load('/api/mcenter/comm/' + externalId).then(({ payload, ttl }) => {
      row.payload = payload;
      row.expires = now() + (payload?.matchHeader?.complete === true ? Math.max(ttl, 60_000) : ttl);
      row.validUntil = row.expires + 30_000;
      return payload;
    }).catch(() => {
      row.expires = now() + 15_000;
      return row.validUntil > now() ? row.payload : null;
    }).finally(() => { row.pending = null; });
    return directScore(match, await row.pending, externalId);
  }
  return { score };
}
