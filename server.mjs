import { sharedCache } from './edge-cache.mjs';
import { asStore, jsonField, postgresStore } from './database.mjs';
import http from 'node:http';
import { isIP } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, randomInt, createHash, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, createReadStream } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { innings, score, deliver, bucket, buckets, teams, overs } from './cricket.mjs';
import { aiEnabled, choose, intent, lines, moderate } from './ai.mjs';
import { registerActivity, publishActivity, registerRealActivity, updateRealActivities } from './activity.mjs';
import { authorizedRoanuz, matchMap, readRoanuzBody, roanuzFeed } from './roanuz.mjs';
import { realFan } from './real-fan.mjs';
import { realCricket } from './real-cricket.mjs';
import { cricbuzzFeed } from './cricbuzz.mjs';
import { matchId as matchIdSchema, productionSettings, realWebSocket, validFields } from './protocol.mts';
import { checkPasswordBreach, createAuth, verificationMailer } from './auth.mjs';
import { publicPushKey, pushWicket, validateSubscription } from './push.mjs';

const demoEnabled = process.env.ENABLE_DEMO === '1';
const production = process.env.NODE_ENV === 'production';
const legacyDemo = demoEnabled && !production;
const frontend = process.env.FRONTEND_URL || process.env.RENDER_EXTERNAL_URL;
const webOrigins = new Set([frontend, process.env.RENDER_EXTERNAL_URL].filter(Boolean));
const allowedOrigin = (origin, host) => webOrigins.size ? webOrigins.has(origin) :
  origin === (secureCookies ? 'https://' : 'http://') + host;
function validateFields(input, action) {
  if (!validFields(action, input)) fail(400, 'Missing, invalid or unexpected request field.');
}
const secureCookies = production || process.env.COOKIE_SECURE === '1';
const cookieDomain = process.env.COOKIE_DOMAIN;
const sameSite = process.env.COOKIE_CROSS_SITE === '1' && !cookieDomain ? 'None' : 'Lax';
if (cookieDomain && !/^\.?[a-z0-9.-]+$/i.test(cookieDomain)) throw new Error('COOKIE_DOMAIN is invalid.');
if (sameSite === 'None' && !secureCookies) throw new Error('Cross-site cookies require HTTPS.');
const proxySecret = process.env.PROXY_SHARED_SECRET;
if (proxySecret && proxySecret.length < 32) throw new Error('PROXY_SHARED_SECRET must be at least 32 characters.');
if (production) {
  if (process.env.REQUIRE_POSTGRES === '1' && !process.env.DATABASE_URL) throw new Error('DATABASE_URL is required on this host.');
  if (!process.env.DATABASE_URL && process.env.DB_PATH?.startsWith('/tmp/') && process.env.ALLOW_EPHEMERAL_SQLITE !== '1') {
    throw new Error('Use a persistent DB_PATH or explicitly allow disposable SQLite for a preview.');
  }
  const settings = productionSettings.safeParse({ ...process.env, FRONTEND_URL: frontend });
  if (!settings.success) throw new Error('Invalid production settings: ' + settings.error.issues.map(issue => issue.path.join('.')).join(', '));
}
const websocketSources = [...webOrigins].flatMap(value => {
  try {
    const url = new URL(value);
    return url.origin === value && url.protocol === 'https:' ? [' wss://' + url.host] : [];
  } catch { return []; }
}).join('');
let redisPublisher, redisSubscriber;
const cache = sharedCache(() => redisPublisher);
const root = dirname(fileURLToPath(import.meta.url));
if (demoEnabled && process.env.DATABASE_URL) throw new Error('The local demo uses SQLite.');
const postgres = process.env.DATABASE_URL ? await postgresStore(process.env.DATABASE_URL) : null;
const path = postgres ? ':memory:' : process.env.DB_PATH || join(root, 'data/krikbuzz.sqlite');
if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
const db = new DatabaseSync(path);
db.exec(`
  PRAGMA journal_mode=WAL;
  PRAGMA busy_timeout=3000;
  CREATE TABLE IF NOT EXISTS match (id INTEGER PRIMARY KEY CHECK (id=1), seq INTEGER, state TEXT, prior TEXT, result TEXT);
  CREATE TABLE IF NOT EXISTS balls (seq INTEGER PRIMARY KEY, innings INTEGER, fixture INTEGER, data TEXT);
  CREATE INDEX IF NOT EXISTS balls_fixture ON balls(fixture,seq);
  CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, email TEXT UNIQUE, name TEXT, password TEXT, role TEXT);
  CREATE TABLE IF NOT EXISTS sessions (digest TEXT PRIMARY KEY, user INTEGER REFERENCES users, expires INTEGER);
  CREATE TABLE IF NOT EXISTS predictions (user INTEGER REFERENCES users, innings INTEGER, over INTEGER, fixture INTEGER, bucket TEXT, points INTEGER, void INTEGER DEFAULT 0, PRIMARY KEY(user,innings,over));
  CREATE TABLE IF NOT EXISTS chat (id INTEGER PRIMARY KEY, user INTEGER, name TEXT, text TEXT, at INTEGER);
  CREATE TABLE IF NOT EXISTS chat_attempts (user INTEGER, at INTEGER);
  CREATE INDEX IF NOT EXISTS attempts_time ON chat_attempts(at);
  CREATE TABLE IF NOT EXISTS summaries (innings INTEGER PRIMARY KEY, data TEXT);
  CREATE TABLE IF NOT EXISTS match_events (id INTEGER PRIMARY KEY, data TEXT);
  CREATE TABLE IF NOT EXISTS ai_jobs (seq INTEGER PRIMARY KEY REFERENCES balls, attempts INTEGER DEFAULT 0, due INTEGER);
  CREATE TABLE IF NOT EXISTS push_subscriptions (endpoint TEXT PRIMARY KEY, user INTEGER REFERENCES users, data TEXT);
  CREATE TABLE IF NOT EXISTS real_activities (token TEXT PRIMARY KEY, match_id TEXT, registered INTEGER, last TEXT);
  CREATE TABLE IF NOT EXISTS activities (token TEXT PRIMARY KEY, fixture INTEGER);
`);
const storage = postgres ?? asStore(db);
if (postgres) await storage.exec(`
  CREATE TABLE IF NOT EXISTS push_subscriptions (endpoint TEXT PRIMARY KEY, "user" BIGINT, data TEXT);
  CREATE TABLE IF NOT EXISTS real_activities (token TEXT PRIMARY KEY, match_id TEXT, registered BIGINT, last TEXT);
`);
const statement = sql => db.prepare(sql);
const parse = value => value === null ? null : JSON.parse(value);
const transaction = callback => {
  db.exec('BEGIN IMMEDIATE');
  try { const result = callback(); db.exec('COMMIT'); return result; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
};
statement('INSERT OR IGNORE INTO match VALUES (1,0,?,NULL,NULL)').run(JSON.stringify(innings(1, 1)));
const current = () => {
  const row = statement('SELECT seq,state,prior,result FROM match WHERE id=1').get();
  return { seq: row.seq, state: parse(row.state), prior: parse(row.prior), result: parse(row.result) };
};
const round = id => Math.ceil(id / 2);
const recent = (seq, limit) => statement('SELECT data FROM balls WHERE seq <= ? ORDER BY seq DESC LIMIT ?').all(seq, limit).map(row => parse(row.data));
const board = fixture => statement(`
  SELECT users.name,users.id AS userId,SUM(p.points) AS points,COUNT(*) AS picks
  FROM predictions p JOIN users ON p.user=users.id
  WHERE p.fixture=? AND p.points IS NOT NULL AND p.void=0
  GROUP BY p.user ORDER BY points DESC,users.name,users.id
`).all(fixture).map((entry, index) => ({ ...entry, rank: index + 1 }));

function targets(s) {
  const currentOver = Math.floor(s.legal / 6) + 1;
  const open = [];
  if (s.legal % 6 === 0 && !s.recent.some(ball => ball.over === currentOver)) open.push({ innings: s.innings, over: currentOver, fixture: s.fixture });
  if (currentOver < 10) open.push({ innings: s.innings, over: currentOver + 1, fixture: s.fixture });
  open.push({ innings: s.innings + 1, over: 1, fixture: round(s.innings + 1) });
  return open;
}

function highlights(s) {
  const lines = [s.team + ' finished on ' + s.runs + '/' + s.wickets + ' from ' + s.overs + ' overs.', s.extras + ' extras in the innings.'];
  const top = Object.entries(s.batters).sort((a, b) => b[1].runs - a[1].runs)[0];
  const bowler = Object.entries(s.bowlers).sort((a, b) => b[1].wickets - a[1].wickets || a[1].runs - b[1].runs)[0];
  if (top) lines.push(top[0] + ' led the batting with ' + top[1].runs + ' from ' + top[1].balls + ' balls.');
  if (bowler) lines.push(bowler[0] + ' took ' + bowler[1].wickets + ' wickets for ' + bowler[1].runs + ' runs.');
  return lines;
}

const outcomes = [0,0,0,0,0,0,1,1,1,1,1,2,2,3,4,4,4,6,6,'W','WD','NB'];

function tick(forced, seed = false) {
  const committed = transaction(() => {
    const match = current();
    const { state, ball } = deliver(match.state, match.seq + 1, forced ?? outcomes[randomInt(outcomes.length)]);
    let next = state;
    let { prior, result } = match;
    ball.at = Date.now();
    ball.commentary = lines(ball)[0];
    if (ball.completedOver) {
      const correct = buckets.indexOf(bucket(ball.overRuns));
      statement(`UPDATE predictions SET points=CASE WHEN bucket=? THEN 10 WHEN bucket IN (?,?) THEN 3 ELSE 0 END WHERE innings=? AND over=? AND points IS NULL`)
        .run(buckets[correct], buckets[correct - 1] ?? '', buckets[correct + 1] ?? '', state.innings, ball.over);
    }
    let summary;
    if (ball.ended) {
      statement('UPDATE predictions SET void=1 WHERE innings=? AND points IS NULL').run(state.innings);
      const candidates = highlights(ball.score);
      summary = { innings: state.innings, highlights: candidates.filter((_, i) => i !== 1).slice(0, 3) };
      statement('INSERT INTO summaries VALUES (?,?)').run(state.innings, JSON.stringify(summary));
      if (state.index === 1) {
        prior = ball.score;
        next = innings(state.fixture, 2, state.runs + 1);
      } else {
        const first = prior.runs;
        const text = state.runs > first ? 'Australia won by ' + (10 - state.wickets) + ' wickets' :
          state.runs === first ? 'Match tied' : 'India won by ' + (first - state.runs) + ' runs';
        result = { fixture: state.fixture, text };
        ball.result = result;
        prior = null;
        next = innings(state.fixture + 1, 1);
      }
    }
    ball.nextScore = score(next);
    ball.prior = prior;
    ball.targets = targets(next);
    statement('UPDATE match SET seq=?,state=?,prior=?,result=? WHERE id=1')
      .run(ball.seq, JSON.stringify(next), JSON.stringify(prior), JSON.stringify(result));
    statement('INSERT INTO balls VALUES (?,?,?,?)').run(ball.seq, ball.innings, ball.fixture, JSON.stringify(ball));
    if (!seed) {
      storeEvent(ball);
      if (ball.completedOver || ball.ended) storeEvent({ type: 'leaderboard', leaderboard: board(ball.nextScore.fixture) });
      if (summary) storeEvent({ type: 'summary', summary });
    }
    if (aiEnabled) statement('INSERT INTO ai_jobs (seq,due) VALUES (?,?)').run(ball.seq, Date.now());
    return { ball, summary };
  });
  if (!seed) {
    const { ball } = committed;
    eventCommitted();
    publishActivity(db, ball).catch(error => console.error('ActivityKit:', error.message));
    pushWicket(db, ball).catch(error => console.error('Web Push:', error.message));
  }
  return committed.ball;
}

if (demoEnabled && !current().seq && process.env.SEED_DEMO !== '0') {
  const pattern = [1,0,4,1,2,0,6,1,0,'W',2,1,4,'WD',1,0,4,1,2,0,6,'NB',1,1,0,4];
  for (let i = 0; i < 46; i++) tick(pattern[i % pattern.length], true);
}

let processing = false;
async function commentaryWorker() {
  if (!aiEnabled || processing) return;
  const jobs = statement('SELECT seq,attempts FROM ai_jobs WHERE due<=? ORDER BY seq LIMIT 3').all(Date.now());
  if (!jobs.length) return;
  processing = true;
  await Promise.all(jobs.map(async job => {
    try {
      const ball = parse(statement('SELECT data FROM balls WHERE seq=?').get(job.seq).data);
      const fact = { event: ball.event, batter: ball.batter, bowler: ball.bowler, runs: ball.runs };
      const [commentary] = await choose('ball commentary', fact, lines(ball));
      let summary;
      if (ball.ended) summary = { innings: ball.innings, highlights: await choose('innings highlights', ball.score, highlights(ball.score), 3) };
      transaction(() => {
        statement('UPDATE balls SET data=? WHERE seq=?').run(JSON.stringify({ ...ball, commentary }), ball.seq);
        if (summary) statement('UPDATE summaries SET data=? WHERE innings=?').run(JSON.stringify(summary), ball.innings);
        statement('DELETE FROM ai_jobs WHERE seq=?').run(ball.seq);
        storeEvent({ type: 'commentary', ballSeq: ball.seq, commentary });
        if (summary) storeEvent({ type: 'summary', summary });
      });
      eventCommitted();
    } catch (error) {
      statement('UPDATE ai_jobs SET attempts=attempts+1,due=? WHERE seq=?').run(Date.now() + Math.min(600000, 2000 * 2 ** Math.min(job.attempts, 9)), job.seq);
      if (!job.attempts) console.error('Commentary:', error.message);
    }
  }));
  processing = false;
}

const roanuzKey = process.env.ROANUZ_API_KEY;
const provider = roanuzKey ? roanuzFeed(storage, matchMap(process.env.ROANUZ_MATCH_MAP)) : null;
const direct = !demoEnabled && process.env.CRICBUZZ_DIRECT !== '0' ? cricbuzzFeed() : null;
let nextBoardWarm = 0;
if (provider) await provider.ready;
const real = realCricket(storage, provider, current => {
  if (nextBoardWarm > Date.now()) return;
  nextBoardWarm = Date.now() + 7500;
  void Promise.allSettled(current.live.filter(match => match.state === 'live' && match.scoreSource !== 'Roanuz').slice(0, 3)
    .map(match => fan.availability(match.id)));
}, cache, direct);
await real.ready;
const fan = realFan(storage, real, { cache, onWicket: (match, ball) => {
  pushWicket(storage, { match, seq: ball.seq, wicket: true, commentary: ball.dismissed + ' is out.',
    score: { team: ball.team, runs: ball.total ?? '–', wickets: ball.wickets ?? '–' } }).catch(console.error);
} });
await fan.ready;
if (publicPushKey) setInterval(async () => {
  try {
    const ids = await storage.prepare('SELECT DISTINCT ' + jsonField(storage,'data','$.match') + ' AS id FROM push_subscriptions LIMIT 20').all();
    await Promise.allSettled(ids.filter(row => /^espn-\d+-\d+$/.test(row.id ?? '')).map(row => fan.availability(row.id)));
  } catch (error) { console.error(error); }
}, 9500).unref();

const mail = verificationMailer(process.env);
const accounts = await createAuth(storage, { secret: process.env.OTP_SECRET || randomBytes(32), mail, cache, secure: secureCookies, sameSite, cookieDomain, legacyDemo, screenPassword: production ? checkPasswordBreach : undefined });
if (process.argv.includes('--migrate-only')) {
  if (postgres) await postgres.close();
  db.close();
  console.log(JSON.stringify({ level: 'info', event: 'migrations_complete' }));
  process.exit(0);
}
const credentials = value => typeof value === 'string' && value.length >= 8 && value.length <= 160;
const digest = token => createHash('sha256').update(token).digest('hex');
function publicUser(user) {
  return { id: user.id, email: user.email, name: user.name, role: user.role };
}
function session(user) {
  const token = randomBytes(32).toString('base64url');
  const now = Date.now();
  statement('DELETE FROM sessions WHERE expires<=?').run(now);
  statement('INSERT INTO sessions VALUES (?,?,?)').run(digest(token), user.id, now + 7 * 86400000);
  return { token, user: publicUser(user) };
}
function tokenFor(req) {
  if (req.headers.authorization) return req.headers.authorization.match(/^Bearer ([A-Za-z0-9_-]{43})$/i)?.[1];
  const origin = req.headers.origin;
  if (req.method !== 'GET' && origin) {
    try { if (new URL(origin).host !== req.headers.host) return undefined; }
    catch { return undefined; }
  }
  return req.headers.cookie?.match(/(?:^|;\s*)krikbuzz_session=([A-Za-z0-9_-]{43})(?:;|$)/)?.[1];
}
function cookie(res, token) {
  const secure = process.env.COOKIE_SECURE === '1' ? '; Secure' : '';
  res.setHeader('set-cookie', 'krikbuzz_session=' + token + '; HttpOnly; SameSite=Strict; Path=/api; Max-Age=' + (token ? 604800 : 0) + secure);
}
function sendSession(res, user, status) {
  const result = session(user);
  cookie(res, result.token);
  return json(res, result, status);
}
async function auth(req) {
  if (!legacyDemo) return accounts.authenticate(req);
  const token = tokenFor(req);
  return token && statement('SELECT users.* FROM users JOIN sessions ON sessions.user=users.id WHERE digest=? AND expires>?').get(digest(token), Date.now());
}
if (process.env.ADMIN_EMAIL && credentials(process.env.ADMIN_PASSWORD)) {
  await storage.prepare('INSERT INTO users(email,name,password,role,verified) VALUES (?,?,?,?,1) ON CONFLICT(email) DO NOTHING')
    .run(process.env.ADMIN_EMAIL.trim().toLowerCase(), 'Match admin', await accounts.hashPassword(process.env.ADMIN_PASSWORD), 'admin');
}

function fail(status, message) { throw Object.assign(new Error(message), { status }); }
function json(res, value, status = 200) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(value));
}
async function body(req) {
  if (Number(req.headers['content-length'] ?? 0) > 8192) fail(413, 'Request is too large.');
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 8192) fail(413, 'Request is too large.');
    chunks.push(chunk);
  }
  try {
    const raw = Buffer.concat(chunks).toString('utf8');
    const value = JSON.parse(raw || '{}');
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  } catch { fail(400, 'Send a JSON object.'); }
}
function cursor(value) {
  if (value === null) return 0;
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) fail(400, 'Invalid sequence.');
  return Number(value);
}

function snapshot() {
  const { state, seq, prior, result } = current();
  return { id: 'demo', title: 'India vs Australia', format: 'T10', teams: teams.map(({ code, name }) => ({ code, name })),
    seq, score: score(state), prior, result, targets: targets(state), balls: recent(seq, 35),
    leaderboard: board(state.fixture), summaries: statement('SELECT data FROM summaries WHERE innings>=? ORDER BY innings').all((state.fixture - 1) * 2 - 1).map(row => parse(row.data)) };
}

async function ask(question) {
  const q = question.toLowerCase();
  const playerMatches = teams.flatMap(t => t.squad).filter(name => {
    const lower = name.toLowerCase();
    return q.includes(lower) || new RegExp('\\b' + lower.split(' ').at(-1) + '\\b').test(q);
  });
  let query;
  try { query = playerMatches.length ? 'player' : await intent(question); }
  catch { fail(503, 'Ask is temporarily unavailable. Please try again.'); }
  const s = snapshot();
  const states = [s.prior, s.score].filter(Boolean);
  const specifiedTeam = /\b(?:india|ind)\b/.test(q) ? 'IND' : /\b(?:australia|aus)\b/.test(q) ? 'AUS' : null;
  const scope = specifiedTeam ? states.filter(item => item.team === specifiedTeam) : states;
  const scoreLine = v => v.team + ' are ' + v.runs + '/' + v.wickets + ' after ' + v.overs + ' overs.';
  const topLine = (values, field, describe) => {
    if (!values.length) return 'There are no figures for that yet.';
    const max = Math.max(...values.map(([, item]) => item[field]));
    return values.filter(([, item]) => item[field] === max).map(describe).join(' ');
  };
  const latest = predicate => statement('SELECT data FROM balls WHERE fixture=? ORDER BY seq DESC').all(s.score.fixture).map(row => parse(row.data)).find(predicate);
  let answer;
  switch (query) {
    case 'score': answer = scope.length ? scoreLine(scope.at(-1)) : 'That team has not batted in this fixture.'; break;
    case 'top': answer = topLine(scope.flatMap(v => Object.entries(v.batters)), 'runs', ([name,v]) => name + ' has ' + v.runs + ' runs from ' + v.balls + ' balls.'); break;
    case 'bowler': answer = topLine(scope.flatMap(v => Object.entries(v.bowlers)), 'wickets', ([name,v]) => name + ' has ' + v.wickets + ' wickets for ' + v.runs + ' runs.'); break;
    case 'rate': { const v = scope.at(-1); answer = v?.runRate != null ? v.team + ' are scoring at ' + v.runRate.toFixed(2) + ' runs per over.' : 'Run rate is available after the first legal delivery.'; break; }
    case 'chase': answer = s.score.target === null ? 'The chase has not started yet.' : s.score.team + ' need ' + s.score.needed + ' runs from ' + s.score.ballsLeft + ' balls.'; break;
    case 'lastWicket': answer = latest(ball => ball.wicket)?.commentary ?? 'No wicket has fallen in this fixture.'; break;
    case 'boundary': {
      const hit = /last six/.test(q) ? [6] : /last four/.test(q) ? [4] : [4,6];
      answer = latest(ball => hit.includes(ball.battingRuns))?.commentary ?? 'There is no matching boundary in this fixture.';
      break;
    }
    case 'over': {
      const complete = statement('SELECT data FROM balls WHERE fixture=? ORDER BY seq').all(s.score.fixture).map(row => parse(row.data))
        .filter(ball => ball.completedOver && (!specifiedTeam || ball.score.team === specifiedTeam));
      const best = Math.max(...complete.map(ball => ball.overRuns));
      answer = complete.length ? complete.filter(ball => ball.overRuns === best).map(ball => ball.score.team + ' scored ' + best + ' runs in over ' + ball.over + '.').join(' ') : 'There are no completed overs to compare yet.';
      break;
    }
    case 'player': {
      const name = playerMatches[0];
      const batting = states.find(v => v.batters[name])?.batters[name];
      const bowling = states.find(v => v.bowlers[name])?.bowlers[name];
      answer = playerMatches.length > 1 ? 'Which player would you like figures for?' : [
        batting && name + ' scored ' + batting.runs + ' off ' + batting.balls + ' balls.',
        bowling && name + ' took ' + bowling.wickets + ' for ' + bowling.runs + ' from ' + overs(bowling.balls) + ' overs.'
      ].filter(Boolean).join(' ') || 'There are no figures for ' + name + ' in this fixture yet.';
      break;
    }
    default: answer = 'I can only answer from this match’s recorded deliveries. Try asking for the top scorer, the last wicket, or the chase equation.';
  }
  return { answer, seq: s.seq };
}

const authAttempts = new Map();
const askAttempts = new Map();
function clientIP(req) {
  const peer = req.socket.remoteAddress ?? 'unknown';
  const forwarded = req.headers['x-real-ip'];
  const relay = req.headers['x-krikbuzz-proxy'];
  const match = typeof relay === 'string' && proxySecret && timingSafeEqual(
    createHash('sha256').update(relay).digest(), createHash('sha256').update(proxySecret).digest());
  if ((process.env.TRUSTED_PROXY_IP === peer || match) && typeof forwarded === 'string' && isIP(forwarded)) return forwarded;
  // Render appends the connecting client at the end of this chain.
  if (production && process.env.RENDER_SERVICE_ID) {
    const chain = req.headers['x-forwarded-for'];
    const client = typeof chain === 'string' ? chain.slice(chain.lastIndexOf(',') + 1).trim() : '';
    if (isIP(client)) return client;
  }
  return peer;
}
async function rateByIp(req, attempts, limit, span) {
  const ip = clientIP(req);
  const count = await cache.limit(attempts === authAttempts ? 'auth-rate' : 'demo-ask-rate', ip, Math.ceil(span / 1000));
  if (count != null) {
    if (count > limit) fail(429, 'Too many requests. Try again shortly.');
    return;
  }
  const now = Date.now();
  if (attempts.size > 10000) for (const [key, entry] of attempts) if (entry.until <= now) attempts.delete(key);
  const old = attempts.get(ip);
  const entry = old?.until > now ? old : { count: 0, until: now + span };
  attempts.set(ip, entry);
  if (++entry.count > limit) fail(429, 'Too many requests. Try again shortly.');
}
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const assets = new Set(['/inter.woff2', '/broadcast.js', '/icons.js', '/live-sound.js', '/match-links.js', '/share.js', '/network.js', '/deployment.js', '/fan.js', '/matches.js', '/matches.css', '/app.js', '/style.css', '/sw.js', '/manifest.json', '/icon.svg']);
const activeStreams = new Set();
const server = http.createServer(async (req, res) => {
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('referrer-policy', 'strict-origin-when-cross-origin');
  res.setHeader('x-frame-options', 'DENY');
  res.setHeader('permissions-policy', 'camera=(), microphone=(self), geolocation=()');
  res.setHeader('content-security-policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https://a.espncdn.com https://images.icc-cricket.com https://www.rajasthanroyals.com https://media-cdn.cortextech.io https://www.sundaytimes.lk; font-src 'self'; connect-src 'self'" + websocketSources + "; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'");
  if (secureCookies) res.setHeader('strict-transport-security', 'max-age=31536000');

  let url;
  try { url = new URL(req.url, 'http://localhost'); }
  catch { return json(res, { error: 'Invalid request URL.' }, 400); }
  const route = url.pathname;
  const is = (method, target) => req.method === method && route === target;
  try {
    if (is('GET', '/api/health')) return json(res, { status: 'ok' });
    const origin = req.headers.origin;
    const isWrite = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
    let sentFrom = origin;
    if (!sentFrom && req.headers.referer) {
      try { sentFrom = new URL(req.headers.referer).origin; }
      catch { fail(403, 'Origin not allowed.'); }
    }
    if (isWrite && (sentFrom ? !allowedOrigin(sentFrom, req.headers.host) : req.headers['sec-fetch-site'] === 'cross-site')) fail(403, 'Origin not allowed.');
    if (origin && webOrigins.has(origin)) {
      res.setHeader('access-control-allow-origin', origin);
      res.setHeader('access-control-allow-credentials', 'true');
      res.setHeader('vary', 'Origin');
      if (req.method === 'OPTIONS') {
        res.writeHead(204, { 'access-control-allow-methods': 'GET, POST, DELETE', 'access-control-allow-headers': 'Content-Type, Authorization' });
        return res.end();
      }
    }
    if (is('GET', '/health')) return json(res, { status: 'ok' });
    if (is('GET', '/ready')) {
      const available = await storage.prepare('SELECT 1 AS ok').get().then(() => true, () => false);
      const redis = process.env.REDIS_URL ? Boolean(redisPublisher?.isReady) : null;
      const ready = available && redis !== false;
      return json(res, { status: ready ? 'ok' : 'unavailable', checks: { database: available, redis } }, ready ? 200 : 503);
    }
    if (req.method === 'POST' && route.startsWith('/api/auth/')) {
      const action = route.slice('/api/auth/'.length);
      await rateByIp(req, authAttempts, 25, 60000);
      const input = await body(req);
      if (!legacyDemo) validateFields(input, action);
      if (action === 'signup' && legacyDemo) {
        const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
        const name = typeof input.name === 'string' ? input.name.trim() : '';
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 || !credentials(input.password) ||
            !name || name.length > 40 || /[<>\p{Cc}]/u.test(name)) fail(400, 'Use a valid email, name and password.');
        const encoded = await accounts.hashPassword(input.password);
        const saved = statement("INSERT OR IGNORE INTO users(email,name,password,role,verified) VALUES (?,?,?,'fan',1)").run(email, name, encoded);
        if (!saved.changes) fail(409, 'Unable to create account.');
        return sendSession(res, { id: Number(saved.lastInsertRowid), email, name, role: 'fan' }, 201);
      }
      if (action === 'login') {
        const result = await accounts.login(input);
        if (legacyDemo) return sendSession(res, result.user, 200);
        accounts.cookies(res, result);
        return json(res, { token: result.access, user: result.user });
      }
      const challengeCookie = 'krikbuzz_challenge';
      if (['signup', 'resend-otp', 'password-reset'].includes(action)) {
        const mode = action === 'password-reset' ? 'reset' : action;
        const existing = action === 'resend-otp' ? accounts.readCookie(req, challengeCookie) : null;
        const { ticket, ...result } = await accounts.requestCode(input, clientIP(req), mode, existing ?? undefined);
        res.setHeader('set-cookie', challengeCookie + '=' + ticket + '; Path=/api/auth; HttpOnly; SameSite=' + sameSite + '; Max-Age=900' + (secureCookies ? '; Secure' : '') + (cookieDomain ? '; Domain=' + cookieDomain : ''));
        return json(res, result, 202);
      }
      if (action === 'verify-otp' || action === 'reset-password') {
        const result = await accounts.verify(input, action === 'reset-password', accounts.readCookie(req, challengeCookie));
        if (result.ok) return json(res, result);
        accounts.cookies(res, result);
        return json(res, { token: result.access, user: result.user }, 201);
      }
      if (action === 'refresh' && !legacyDemo) {
        const result = await accounts.refresh(req);
        accounts.cookies(res, result);
        return json(res, { token: result.access, user: result.user });
      }
      if (action === 'logout') {
        if (legacyDemo) {
          if (await auth(req)) statement('DELETE FROM sessions WHERE digest=?').run(digest(tokenFor(req)));
          cookie(res, '');
        } else {
          await accounts.logout(req);
          accounts.cookies(res, null);
        }
        return json(res, { ok: true });
      }
      fail(404, 'Not found.');
    }
    if (is('GET', '/api/auth/session')) {
      const user = await auth(req);
      if (!user) fail(401, 'Sign in to continue.');
      return json(res, { user: publicUser(user) });
    }
    if (is('GET', '/api/push/key')) return json(res, { key: publicPushKey });
    if (is('POST', '/api/push/subscription') || is('DELETE', '/api/push/subscription')) {
      const user = await auth(req);
      if (!user) fail(401, 'Sign in to continue.');
      const subscription = await body(req);
      if (req.method === 'DELETE') {
        if (typeof subscription.endpoint !== 'string') fail(400, 'Missing subscription endpoint.');
        await storage.prepare('DELETE FROM push_subscriptions WHERE endpoint=? AND "user"=?').run(subscription.endpoint, user.id);
      } else {
        if (!publicPushKey) fail(503, 'Server push is unavailable.');
        if (!validateSubscription(subscription)) fail(400, 'Unsupported browser push subscription.');
        if (!demoEnabled || subscription.match) {
          if (typeof subscription.match !== 'string' || !/^espn-\d{1,12}-\d{1,12}$/.test(subscription.match)) fail(400, 'Select a real match.');
          if (!(await real.fixture(subscription.match))) fail(404, 'Match not found.');
        }
        await storage.prepare(`INSERT INTO push_subscriptions VALUES (?,?,?) ON CONFLICT(endpoint)
          DO UPDATE SET "user"=excluded."user",data=excluded.data WHERE push_subscriptions."user"=excluded."user"`).run(subscription.endpoint, user.id, JSON.stringify(subscription));
      }
      return json(res, { ok: true });
    }
    if (is('POST', '/api/providers/roanuz/push')) {
      if (!provider) fail(404, 'Provider push is disabled.');
      if (!authorizedRoanuz(req.headers['rs-api-key'], roanuzKey)) fail(401, 'Invalid provider key.');
      const receivedAt = Date.now();
      const updated = await provider.ingest(await readRoanuzBody(req), receivedAt);
      if (updated) await real.pushed();
      return json(res, { status: true });
    }
    if (is('GET', '/api/cricket/stream')) {
      res.writeHead(200, {
        'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform',
        'x-accel-buffering': 'no', connection: 'keep-alive'
      });
      res.write('retry: 4000\n\n');
      activeStreams.add(res);
      res.once('close', () => activeStreams.delete(res));
      const requested = url.searchParams.get('match');
      const matchId = /^espn-\d{1,12}-\d{1,12}$/.test(requested ?? '') ? requested : null;
      const unsubscribe = real.watch((event, data) => {
        if (res.destroyed) return;
        if (res.writableLength > 512 * 1024) return res.destroy();
        res.write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n');
      }, matchId);
      res.on('close', unsubscribe);
      return;
    }
    if (is('GET', '/api/cricket')) {
      try { return json(res, await real.board()); }
      catch { fail(503, 'The live cricket feed is temporarily unavailable.'); }
    }
    if (is('POST', '/api/cricket/activity')) {
      const input = await body(req);
      validateFields(input, 'activity');
      const { matchId, token } = input;
      const fixture = await real.fixture(matchId);
      if (!fixture) fail(404, 'Match data is unavailable.');
      return json(res, await registerRealActivity(storage, token, fixture.match), 202);
    }
    const realRoute = route.match(/^\/api\/cricket\/(featured|espn-\d{1,12}-\d{1,12})(\/scorecard)?$/);
    if (req.method === 'GET' && realRoute) {
      const fixture = await real.fixture(realRoute[1]);
      if (!fixture) fail(realRoute[1] === 'featured' ? 503 : 404, 'Match data is unavailable.');
      if (!realRoute[2]) return json(res, fixture);
      try {
        const detail = await real.scorecard(fixture.match);
        const cards = await fan.scorecards(detail.match, detail.lineups ?? [], detail.cards);
        return json(res, { ...fixture, ...detail, cards });
      } catch {
        const cards = await fan.scorecards(fixture.match, [], []);
        if (cards.length) return json(res, { ...fixture, cards, cardStale: true });
        fail(503, 'The scorecard is temporarily unavailable.');
      }
    }
    if (is('GET', '/api/matches')) {
      const live = await real.board().catch(() => null);
      return json(res, { matches: [...(demoEnabled ? [snapshot()] : []), ...(live ? [...live.live, ...live.upcoming, ...live.results] : [])] });
    }
    const routeMatch = route.match(/^\/api\/matches\/([^/]+)\/([^/]+)$/);
    if (routeMatch) {
      const [, matchId, action] = routeMatch;
      if (matchIdSchema.safeParse(matchId).success) {
        const user = await auth(req);
        if (req.method === 'GET' && action === 'stream') {
          const match = await real.fixture(matchId);
          if (!match) fail(404, 'Match not found.');
          const since = url.searchParams.has('since') ? cursor(url.searchParams.get('since')) : null;
          const send = (event, data) => {
            if (res.destroyed) return;
            if (res.writableLength > 512 * 1024) return res.destroy();
            res.write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n');
          };
          const duringReplay = [];
          let replaying = true;
          const unsubscribe = fan.watch(matchId, (event, data) => {
            if (!replaying) send(event, data);
            else if (duringReplay.length < 1024) duringReplay.push([event, data]);
            else res.destroy();
          });
          if (!unsubscribe) fail(503, 'Live delivery stream is busy. Try again shortly.');
          res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', 'x-accel-buffering': 'no' });
          res.write('retry: 4000\n\n');
          activeStreams.add(res);
          res.once('close', () => activeStreams.delete(res));
          const heartbeat = setInterval(() => res.write(': ping\n\n'), 15000);
          res.on('close', () => { clearInterval(heartbeat); unsubscribe(); });
          const replay = await fan.replaySnapshot(matchId, since === null ? {} : { since });
          send('replay', replay);
          for (const [event, data] of duringReplay) {
            if (event === 'delivery' && data.seq <= replay.latest || event === 'snapshot' && data.latest <= replay.latest) continue;
            send(event, data);
          }
          replaying = false;
          return;
        }
        if (req.method === 'GET' && ['balls', 'fan', 'leaderboard', 'chat'].includes(action)) {
          const match = await fan.availability(matchId);
          if (action === 'fan') return json(res, await fan.state(match, user));
          if (action === 'leaderboard') return json(res, { leaderboard: await fan.leaderboard(matchId) });
          if (action === 'chat') return json(res, { messages: await fan.chat(matchId) });
          const after = url.searchParams.has('since') ? cursor(url.searchParams.get('since')) : null;
          const before = url.searchParams.has('before') ? cursor(url.searchParams.get('before')) : null;
          const balls = await fan.recorded(matchId, { since: after, before });
          return json(res, { balls });
        }
        if (req.method === 'POST' && ['ask', 'predictions', 'chat', 'reactions'].includes(action)) {
          if (!user) fail(401, 'Sign in to continue.');
          const input = await body(req);
          validateFields(input, action);
          const fixture = ['ask', 'chat', 'reactions'].includes(action) ? (await real.fixture(matchId))?.match : await fan.availability(matchId);
          if (!fixture) fail(404, 'Match not found.');
          if (action === 'ask') return json(res, await fan.ask(fixture, input.question, clientIP(req), user.id));
          if (action === 'chat') return json(res, { message: await fan.say(matchId, user, input.text) }, 201);
          if (action === 'reactions') return json(res, { reactions: await fan.react(matchId, user, input.emoji) }, 201);
          await fan.predict(fixture, user, input);
          return json(res, await fan.state(fixture, user), 201);
        }
        fail(404, 'Match action not found.');
      }
      if (!demoEnabled || matchId !== 'demo') fail(404, 'Match not found.');
      if (req.method === 'GET') {
        if (action === 'snapshot') return json(res, snapshot());
        if (action === 'leaderboard') return json(res, { leaderboard: board(current().state.fixture) });
        if (action === 'chat') return json(res, { messages: statement('SELECT * FROM chat ORDER BY id DESC LIMIT 70').all().reverse() });
        if (action === 'balls') {
          const since = cursor(url.searchParams.get('since'));
          const until = url.searchParams.has('until') ? cursor(url.searchParams.get('until')) : current().seq;
          const earliest = url.searchParams.has('tail') ? Math.max(since, until - Math.min(100, cursor(url.searchParams.get('tail')))) : since;
          const page = statement('SELECT seq,data FROM balls WHERE seq>? AND seq<=? ORDER BY seq LIMIT 100');
          res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
          res.write('{"balls":[');
          let after = earliest;
          let separator = '';
          while (!res.destroyed) {
            const rows = page.all(after, until);
            if (!rows.length) break;
            const payload = separator + rows.map(row => row.data).join(',');
            if (!res.write(payload)) {
              const controller = new AbortController();
              const closed = () => controller.abort();
              res.once('close', closed);
              try { await once(res, 'drain', { signal: controller.signal }); }
              catch { return; }
              finally { res.off('close', closed); }
            }
            after = rows.at(-1).seq;
            separator = ',';
            if (rows.length < 100) break;
            await new Promise(resolve => setImmediate(resolve));
          }
          return res.end(']}');
        }
        if (action === 'predictions') {
          const user = await auth(req);
          if (!user) fail(401, 'Sign in to continue.');
          return json(res, { predictions: statement('SELECT innings,over,bucket,points,void,fixture FROM predictions WHERE user=? ORDER BY innings DESC,over DESC LIMIT 30').all(user.id) });
        }
      }
      if (req.method === 'POST') {
        if (action === 'ask') {
          await rateByIp(req, askAttempts, 25, 60000);
          const { question } = await body(req);
          if (typeof question !== 'string' || !question.trim() || question.length > 300) fail(400, 'Enter a question up to 300 characters.');
          return json(res, await ask(question));
        }
        if (action === 'activity') {
          const input = await body(req);
          return json(res, registerActivity(db, input, current().state.fixture), 202);
        }
        const user = await auth(req);
        if (!user) fail(401, 'Sign in to continue.');
        if (action === 'simulate') {
          if (user.role !== 'admin') fail(403, 'Admin access required.');
          const { outcome } = await body(req);
          if (outcome !== undefined && !outcomes.includes(outcome)) fail(400, 'Invalid delivery outcome.');
          return json(res, { ball: tick(outcome) }, 201);
        }
        if (action === 'predictions') {
          const pick = await body(req);
          if (!Number.isSafeInteger(pick.innings) || !Number.isInteger(pick.over) || pick.over < 1 || pick.over > 10 || !buckets.includes(pick.bucket)) fail(400, 'Choose a valid innings, over and bucket.');
          transaction(() => {
            if (!targets(current().state).some(target => target.innings === pick.innings && target.over === pick.over)) fail(409, 'Predictions for that over are closed.');
            if (!statement('INSERT OR IGNORE INTO predictions (user,innings,over,fixture,bucket) VALUES (?,?,?,?,?)').run(user.id, pick.innings, pick.over, round(pick.innings), pick.bucket).changes) fail(409, 'You already made a prediction for this over.');
          });
          return json(res, { prediction: { innings: pick.innings, over: pick.over, bucket: pick.bucket, points: null } }, 201);
        }
        if (action === 'chat') {
          const { text: input } = await body(req);
          if (typeof input !== 'string' || !input.trim() || input.trim().length > 400) fail(400, 'Enter a message up to 400 characters.');
          const time = Date.now();
          transaction(() => {
            statement('DELETE FROM chat_attempts WHERE at<=?').run(time - 10000);
            const window = statement('SELECT COUNT(*) AS count,MIN(at) AS oldest FROM chat_attempts WHERE user=?').get(user.id);
            if (window.count >= 5) {
              res.setHeader('retry-after', Math.max(1, Math.ceil((window.oldest + 10000 - time) / 1000)));
              fail(429, 'Slow down and try again in a moment.');
            }
            statement('INSERT INTO chat_attempts VALUES (?,?)').run(user.id, time);
          });
          let allowed;
          try { allowed = await moderate(input.trim()); }
          catch { fail(503, 'Moderation is temporarily unavailable. Please retry.'); }
          if (!allowed) fail(422, 'This message was blocked by moderation.');
          const message = transaction(() => {
            const result = statement('INSERT INTO chat(user,name,text,at) VALUES (?,?,?,?)').run(user.id, user.name, input.trim(), Date.now());
            const stored = statement('SELECT * FROM chat WHERE id=?').get(result.lastInsertRowid);
            storeEvent({ type: 'chat', message: stored });
            return stored;
          });
          eventCommitted();
          return json(res, { message }, 201);
        }
      }
    }
    const matchPage = route === '/' || route === '/scores-widget' || /^\/match\/espn-\d{1,12}-\d{1,12}$/.test(route);
    if (req.method === 'GET' && (matchPage || (demoEnabled && (route === '/demo' || route === '/mini')) || assets.has(route))) {
      const file = join(root, 'public', assets.has(route) ? route.slice(1) : matchPage ? 'matches.html' : 'index.html');
      res.writeHead(200, { 'content-type': types[extname(file)], 'cache-control': 'no-cache' });
      return createReadStream(file).pipe(res);
    }
    fail(404, 'Not found.');
  } catch (error) {
    if (res.headersSent) return res.destroy();
    if (!error.status) console.error(JSON.stringify({ level: 'error', event: 'request_failed', method: req.method }));
    if (error.retryAfter) res.setHeader('retry-after', error.retryAfter);
    return json(res, { error: error.status ? error.message : 'An unexpected error occurred.' }, error.status ?? 500);
  }
});

const sockets = new Set();
let eventCursor = statement('SELECT COALESCE(MAX(id),0) AS id FROM match_events').get().id;
function storeEvent(event) {
  statement('INSERT INTO match_events(data) VALUES (?)').run(JSON.stringify(event));
}
function flushEvents() {
  const batch = statement('SELECT id,data FROM match_events WHERE id>? ORDER BY id LIMIT 100').all(eventCursor);
  for (const row of batch) {
    eventCursor = row.id;
    broadcast(parse(row.data));
  }
  if (batch.length === 100) setImmediate(flushEvents);
}
function eventCommitted() {
  flushEvents();
  if (redisPublisher?.isReady) redisPublisher.publish('krikbuzz:demo:changes', 'wake').catch(() => {});
}
async function attachRedis() {
  if (!process.env.REDIS_URL) return;
  const { createClient } = await import('@redis/client');
  const publisher = createClient({ url: process.env.REDIS_URL });
  const subscriber = redisSubscriber = publisher.duplicate();
  publisher.on('error', () => console.error(JSON.stringify({ level: 'error', event: 'redis_publisher_error' })));
  subscriber.on('error', () => console.error(JSON.stringify({ level: 'error', event: 'redis_subscriber_error' })));
  redisPublisher = publisher;
  await Promise.all([publisher.connect(), subscriber.connect()]);
  await subscriber.subscribe('krikbuzz:demo:changes', flushEvents);
}
attachRedis().catch(() => console.error(JSON.stringify({ level: 'error', event: 'redis_connection_failed' })));
if (process.env.SHARED_HUB === '1' || process.env.REDIS_URL) setInterval(flushEvents, 150).unref();
function frame(payload, opcode = 1) {
  const data = Buffer.from(payload);
  const header = Buffer.alloc(data.length > 65535 ? 10 : data.length > 125 ? 4 : 2);
  header[0] = 128 | opcode;
  if (header.length === 10) { header[1] = 127; header.writeBigUInt64BE(BigInt(data.length), 2); }
  else if (header.length === 4) { header[1] = 126; header.writeUInt16BE(data.length, 2); }
  else header[1] = data.length;
  return Buffer.concat([header, data]);
}
function send(socket, packet) {
  if (socket.destroyed) return false;
  if (socket.writableLength > 1024 * 1024) { socket.destroy(); return false; }
  socket.write(packet);
  return true;
}
function broadcast(event) {
  const packet = frame(JSON.stringify(event));
  for (const socket of sockets) {
    if (socket.realMatch) continue;
    if (event.type === 'ball') {
      if (event.seq <= socket.lastBallSeq) continue;
      socket.lastBallSeq = event.seq;
      if (socket.replaying) {
        socket.replayBuffer.push(packet);
        if (socket.replayBuffer.length > 1024) socket.destroy();
        continue;
      }
    }
    if (!socket.replaying) send(socket, packet);
  }
}
async function replayRealSocket(socket, id, since, waiting) {
  await fan.availability(id);
  let latest = since;
  const submit = event => send(socket, frame(JSON.stringify(event)));
  const sendBall = ball => {
    if (ball.seq <= latest) return true;
    latest = ball.seq;
    return submit({ type: 'ball', ...ball });
  };
  const replay = await fan.replaySnapshot(id, { since });
  for (const ball of replay.balls) {
    if (!sendBall(ball)) return;
    if (socket.writableNeedDrain) {
      const controller = new AbortController();
      const closed = () => controller.abort();
      socket.once('close', closed);
      try { await once(socket, 'drain', { signal: controller.signal }); }
      catch { return; }
      finally { socket.off('close', closed); }
    }
  }
  const { balls: _replayed, ...snapshot } = replay;
  if (!submit({ type: 'ready', seq: latest, snapshot })) return;
  for (const [kind, data] of waiting) {
    if (kind === 'delivery') { if (!sendBall(data)) return; }
    else if (kind !== 'snapshot' || data.latest > replay.latest) {
      if (!submit({ type: kind, data })) return;
    }
  }
  socket.lastBallSeq = latest;
  socket.replaying = false;
}

server.on('upgrade', async (req, socket, head) => {
  let url;
  try { url = new URL(req.url, 'http://localhost'); }
  catch { return socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'); }
  if (req.headers.origin && !allowedOrigin(req.headers.origin, req.headers.host)) return socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
  const key = req.headers['sec-websocket-key'];
  let since;
  try { since = cursor(url.searchParams.get('since')); }
  catch { return socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'); }
  const matchId = url.searchParams.get('matchId');
  const realMatch = realWebSocket.safeParse(Object.fromEntries(url.searchParams)).success;
  const legacy = demoEnabled && matchId === 'demo';
  if ((!realMatch && !legacy) || url.pathname !== '/ws' || req.headers.upgrade?.toLowerCase() !== 'websocket' || req.headers['sec-websocket-version'] !== '13' || typeof key !== 'string' || !/^[A-Za-z0-9+/]{22}==$/.test(key)) return socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
  socket.on('error', () => socket.destroy());
  if (realMatch && !(await real.fixture(matchId).catch(() => null))) return socket.end('HTTP/1.1 404 Not Found\r\n\r\n');
  if (socket.destroyed) return;
  const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  socket.setNoDelay(true);
  socket.realMatch = realMatch;
  socket.watermark = realMatch ? since : current().seq;
  socket.lastBallSeq = socket.watermark;
  socket.replayBuffer = [];
  socket.replaying = true;
  socket.alive = true;
  sockets.add(socket);
  socket.on('close', () => sockets.delete(socket));
  let incoming = Buffer.alloc(0);
  function receive(chunk) {
    if (chunk.length + incoming.length > 4096) return socket.destroy();
    incoming = Buffer.concat([incoming, chunk]);
    while (incoming.length >= 2) {
      const opcode = incoming[0] & 15;
      const size = incoming[1] & 127;
      if (!(incoming[1] & 128) || incoming[0] & 112 || !(incoming[0] & 128) || size > 125 || ![8,9,10].includes(opcode)) return socket.end(frame(Buffer.from([3, 234]), 8));
      if (incoming.length < size + 6) return;
      const payload = Buffer.from(incoming.subarray(6, size + 6));
      for (let i = 0; i < size; i++) payload[i] ^= incoming[2 + i % 4];
      incoming = incoming.subarray(size + 6);
      if (opcode === 8) return socket.end(frame(payload, 8));
      if (opcode === 9) send(socket, frame(payload, 10));
      if (opcode === 10) socket.alive = true;
    }
  }
  socket.on('data', receive);
  if (head.length) receive(head);
  if (realMatch) {
    const waiting = [];
    const stop = fan.watch(matchId, (kind, data) => {
      if (socket.replaying) {
        if (waiting.length >= 1024) socket.destroy();
        else waiting.push([kind, data]);
        return;
      }
      if (kind === 'delivery') {
        const type = data.seq > socket.lastBallSeq ? 'ball' : 'ball.patch';
        socket.lastBallSeq = Math.max(data.seq, socket.lastBallSeq);
        send(socket, frame(JSON.stringify({ type, ...data })));
      } else send(socket, frame(JSON.stringify({ type: kind, data })));
    });
    if (!stop) return socket.end(frame(Buffer.from([3, 245]), 8));
    socket.on('close', stop);
    replayRealSocket(socket, matchId, since, waiting).catch(() => socket.destroy());
    return;
  }
  function replay(after) {
    if (socket.destroyed) return;
    const batch = statement('SELECT seq,data FROM balls WHERE seq>? AND seq<=? ORDER BY seq LIMIT 100').all(after, socket.watermark);
    for (const row of batch) if (!send(socket, frame(row.data))) return;
    if (batch.length === 100) return setImmediate(() => replay(batch.at(-1).seq));
    for (const packet of socket.replayBuffer) if (!send(socket, packet)) return;
    socket.replayBuffer = [];
    socket.replaying = false;
    send(socket, frame(JSON.stringify({ type: 'ready', seq: current().seq })));
  }
  replay(since);
});

setInterval(() => {
  for (const socket of sockets) {
    if (!socket.alive) { socket.destroy(); continue; }
    socket.alive = false;
    send(socket, frame('', 9));
  }
}, 25000).unref();
if (process.env.AI_WORKER !== '0') setInterval(() => updateRealActivities(storage, real).catch(console.error), 25000).unref();
if (process.env.AI_WORKER !== '0') setInterval(() => commentaryWorker().catch(console.error), 850).unref();
if (demoEnabled && process.env.SIMULATOR !== '0') setInterval(() => { try { tick(); } catch (error) { console.error(error); } }, 2500).unref();
async function verifyProductionAsk(commit) {
  if (!commit || !aiEnabled) return;
  const count = await cache.limit('ask-deployment-check', commit, 86400);
  if (count > 1) return;
  const board = await real.board();
  const match = [...board.results, ...board.live].find(fixture => fixture.teams.some(team => team.score));
  const result = match ? await fan.ask(match, 'What is the score?', 'deployment-check') : null;
  console.log(JSON.stringify({ level: 'info', event: 'production_ask_check', commit, engine: result?.engine ?? 'unavailable' }));
}
server.listen(Number(process.env.PORT || 3000), process.env.HOST || '127.0.0.1', () => {
  console.log(JSON.stringify({ level: 'info', event: 'listening', port: server.address().port }));
  if (production) {
    console.log(JSON.stringify({ level: 'info', event: 'production_integrations', otpEmail: mail?.transport === 'email', wicketPush: Boolean(publicPushKey), geminiConfigured: aiEnabled }));
    void verifyProductionAsk(process.env.RENDER_GIT_COMMIT).catch(() => {
      console.warn(JSON.stringify({ level: 'warn', event: 'production_ask_check', engine: 'unavailable' }));
    });
  }
});

let stopping = false;
function shutdown() {
  if (stopping) return;
  stopping = true;
  const timeout = setTimeout(() => { server.closeAllConnections(); process.exit(1); }, 5000).unref();
  for (const socket of sockets) socket.end(frame(Buffer.from([3, 233]), 8));
  for (const response of activeStreams) response.end();
  server.close(async () => {
    clearTimeout(timeout);
    if (redisPublisher?.isOpen) redisPublisher.destroy();
    if (redisSubscriber?.isOpen) redisSubscriber.destroy();
    if (postgres) await postgres.close();
    db.close();
    process.exit(0);
  });
}
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
