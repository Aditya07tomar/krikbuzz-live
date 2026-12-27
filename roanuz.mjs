import { asStore } from './database.mjs';
import { timingSafeEqual } from 'node:crypto';
import { gunzip, inflate } from 'node:zlib';
import { promisify } from 'node:util';

const unzip = promisify(gunzip);
const decompress = promisify(inflate);
const MAX_BODY = 512 * 1024;
const keyPattern = /^[a-z0-9_-]{1,120}$/i;
const scoreId = /^espn-\d{1,12}-\d{1,12}$/;

export function matchMap(value = '{}') {
  const entries = Object.entries(JSON.parse(value));
  if (entries.some(([key, id]) => !keyPattern.test(key) || typeof id !== 'string' || !scoreId.test(id)) ||
      new Set(entries.map(([, id]) => id)).size !== entries.length) {
    throw new Error('ROANUZ_MATCH_MAP must map unique Roanuz match keys to unique ESPN fixture IDs.');
  }
  return new Map(entries);
}

export function authorizedRoanuz(header, key) {
  if (typeof header !== 'string' || !key) return false;
  const supplied = Buffer.from(header);
  const expected = Buffer.from(key);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

export async function readRoanuzBody(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw Object.assign(new Error('Roanuz message is too large.'), { status: 413 });
    chunks.push(chunk);
  }
  try {
    const bytes = Buffer.concat(chunks);
    const encoding = req.headers['content-encoding'];
    const gzip = encoding === 'gzip' || (bytes[0] === 0x1f && bytes[1] === 0x8b);
    const raw = gzip ? await unzip(bytes, { maxOutputLength: MAX_BODY })
      : encoding === 'deflate' ? await decompress(bytes, { maxOutputLength: MAX_BODY }) : bytes;
    return JSON.parse(raw.toString('utf8'));
  } catch {
    throw Object.assign(new Error('Invalid Roanuz JSON or compressed payload.'), { status: 400 });
  }
}
const clean = (value, length = 300) => typeof value === 'string' ? value.trim().slice(0, length) : '';
const nonNegative = value => Number.isSafeInteger(value) && value >= 0;
function milliseconds(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.round(value < 1e12 ? value * 1000 : value) : null;
}

export function normalizeRoanuz(payload, now = Date.now()) {
  const data = payload?.data;
  if (payload?.sport === 'cricket' && payload.data_kind === 'match-detail-update') {
    if (data?.match_push_kind !== 'Ball' || !keyPattern.test(data.matchkey ?? '')) return null;
    const raw = data.ball;
    const detail = raw?.detail;
    if (raw?.ball_key == null || !/^\d+$/.test(String(raw.ball_key))) return null;
    const version = milliseconds(detail?.updated_time) ?? milliseconds(data.ts) ?? now;
    const providerAt = milliseconds(data.ts) ?? version;
    if (raw.is_delete === true) return { matchKey: data.matchkey, version: Math.max(version, providerAt), providerAt, ball: { key: String(raw.ball_key), deleted: true } };
    if (!detail || (detail.ball_play_status && detail.ball_play_status !== 'played') || !nonNegative(detail.team_score?.runs) ||
        !nonNegative(detail.overs?.[0]) || !nonNegative(detail.overs?.[1])) return null;
    const runs = detail.team_score.runs;
    const extra = nonNegative(detail.team_score.extras) ? detail.team_score.extras : 0;
    const outcome = detail.team_score.is_wicket === true ? 'W'
      : detail.batsman?.is_four === true ? '4' : detail.batsman?.is_six === true ? '6'
        : /wide/i.test(detail.ball_type) ? 'WD' : /no.?ball/i.test(detail.ball_type) ? 'NB' : String(runs);
    return { matchKey: data.matchkey, version, providerAt, ball: {
      key: String(raw.ball_key), innings: clean(detail.innings, 15), batting: detail.batting_team,
      over: detail.overs.join('.'), event: outcome, runs, extra,
      wicket: detail.team_score.is_wicket === true, deliveredAt: milliseconds(detail.entry_time) ?? providerAt
    } };
  }

  const match = data?.match ?? data?.card ?? data ?? payload;
  if (!match || !keyPattern.test(match.key ?? '') || !match.teams?.a || !match.teams?.b || !match.play) return null;
  const play = match.play;
  const bySide = { a: [], b: [] };
  const order = play.innings_order ?? Object.keys(play.innings ?? {});
  for (const index of order) {
    const side = String(index).split('_')[0];
    if (!Object.hasOwn(bySide, side)) continue;
    const innings = play.innings?.[index];
    if (!innings || !nonNegative(innings.score?.runs)) continue;
    const overs = innings.overs;
    const count = innings.score.runs + (nonNegative(innings.wickets) ? '/' + innings.wickets : '');
    bySide[side].push({ index, score: count + (Array.isArray(overs) && overs.length === 2 && overs.every(nonNegative) ? ' (' + overs.join('.') + ' ov)' : '') });
  }
  const live = play.live;
  if (live && Object.hasOwn(bySide, live.batting_team) && nonNegative(live.score?.runs) && nonNegative(live.score?.wickets)) {
    const innings = bySide[live.batting_team];
    const overs = live.score.overs;
    const score = live.score.runs + '/' + live.score.wickets +
      (Array.isArray(overs) && overs.length === 2 && overs.every(nonNegative) ? ' (' + overs.join('.') + ' ov)' : '');
    const index = innings.findIndex(item => item.index === live.innings);
    const row = { index: live.innings, score };
    if (index >= 0) innings[index] = row;
    else innings.push(row);
  }
  if (!bySide.a.length && !bySide.b.length) return null;
  const providerAt = milliseconds(payload.ts ?? data?.ts ?? match.updated_at);
  const detail = clean(play.result?.msg) || clean(live?.required_score?.title) ||
    clean(live?.score?.msg_trail_by) || clean(live?.score?.msg_lead_by);
  return { matchKey: match.key, version: providerAt ?? now, providerAt, snapshot: {
    teams: ['a', 'b'].map(side => ({
      side, code: clean(match.teams[side].code, 20), name: clean(match.teams[side].name, 100),
      score: bySide[side].map(innings => innings.score).join(' & ')
    })),
    batting: live?.batting_team, detail
  } };
}
const identity = value => String(value ?? '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '');

export function roanuzFeed(database, mappings) {
  const db = asStore(database);
  const ready = db.exec(`
    CREATE TABLE IF NOT EXISTS roanuz_scores (id TEXT PRIMARY KEY, version BIGINT, received BIGINT, data TEXT);
    CREATE TABLE IF NOT EXISTS roanuz_balls (
      id TEXT, ball_key TEXT, version BIGINT, received BIGINT, played BIGINT, deleted INTEGER, data TEXT,
      PRIMARY KEY (id,ball_key)
    );
  `);
  const putScore = db.prepare(`INSERT INTO roanuz_scores VALUES (?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET version=excluded.version,received=excluded.received,data=excluded.data
    WHERE excluded.version > roanuz_scores.version OR
      (excluded.version = roanuz_scores.version AND excluded.data != roanuz_scores.data)`);
  const putBall = db.prepare(`INSERT INTO roanuz_balls VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(id,ball_key) DO UPDATE SET version=excluded.version,received=excluded.received,
      played=CASE WHEN excluded.deleted=1 THEN roanuz_balls.played ELSE excluded.played END,
      deleted=excluded.deleted,data=excluded.data
    WHERE excluded.version > roanuz_balls.version OR
      (excluded.version = roanuz_balls.version AND excluded.deleted > roanuz_balls.deleted)`);
  const findScore = db.prepare('SELECT version,received,data FROM roanuz_scores WHERE id=?');
  const findBalls = db.prepare('SELECT data,received FROM roanuz_balls WHERE id=? AND deleted=0 ORDER BY played DESC,ball_key DESC LIMIT 12');
  const allowed = new Set(mappings.values());
  async function ingest(payload, now = Date.now()) {
    await ready;
    const event = normalizeRoanuz(payload, now);
    const id = event && mappings.get(event.matchKey);
    if (!id) return null;
    const stored = await (event.ball
      ? putBall.run(id, event.ball.key, event.version, now, event.ball.deliveredAt ?? 0, Number(Boolean(event.ball.deleted)), JSON.stringify({ ...event.ball, providerAt: event.providerAt }))
      : putScore.run(id, event.version, now, JSON.stringify({ ...event.snapshot, providerAt: event.providerAt })));
    return stored.changes ? id : null;
  }
  async function overlay(match, now = Date.now()) {
    if (!allowed.has(match.id)) return match;
    await ready;
    const [row, balls] = await Promise.all([findScore.get(match.id), findBalls.all(match.id)]);
    if (!row && !balls.length) return match;
    const recentBalls = balls.reverse().map(({ data }) => JSON.parse(data));
    const snapshot = row ? JSON.parse(row.data) : null;
    const sourceSide = team => snapshot?.teams.find(source =>
      (identity(source.code) && identity(source.code) === identity(team.code)) ||
      (identity(source.name) && identity(source.name) === identity(team.name)));
    const sides = match.teams.map(sourceSide);
    const freshScore = match.state === 'live' && row && now - row.received < 90000 && new Set(sides.map(side => side?.side).filter(Boolean)).size === 2;
    return {
      ...match, recentBalls,
      ...(freshScore ? {
        teams: match.teams.map((team, i) => ({ ...team, score: sides[i].score || team.score })),
        battingTeamId: match.teams[sides.findIndex(side => side.side === snapshot.batting)]?.id ?? match.battingTeamId,
        detail: snapshot.detail || match.detail, scoreSource: 'Roanuz', scoreAt: snapshot.providerAt ?? row.received
      } : {})
    };
  }
  return { ready, ingest, overlay };
}
