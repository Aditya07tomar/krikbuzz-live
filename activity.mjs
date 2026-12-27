import { asStore } from './database.mjs';
import { connect } from 'node:http2';
import { sign } from 'node:crypto';

const { APNS_TEAM, APNS_KEY_ID, APNS_KEY, APNS_BUNDLE, APNS_PRODUCTION } = process.env;
let cached;
const pushConfigured = Boolean(APNS_TEAM && APNS_KEY_ID && APNS_KEY && APNS_BUNDLE);
const validToken = token => typeof token === 'string' && /^[a-f0-9]{32,512}$/i.test(token);
function bearer() {
  const now = Math.floor(Date.now() / 1000);
  if (cached && now - cached.now < 2400) return cached.token;
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const input = encode({ alg: 'ES256', kid: APNS_KEY_ID }) + '.' + encode({ iss: APNS_TEAM, iat: now });
  const signature = sign('sha256', Buffer.from(input), { key: APNS_KEY.replace(/\\n/g, '\n'), dsaEncoding: 'ieee-p1363' });
  cached = { now, token: input + '.' + signature.toString('base64url') };
  return cached.token;
}
export function registerActivity(db, { token, fixture }, current) {
  if (!validToken(token) || fixture !== current) {
    throw Object.assign(new Error('Expected a valid Live Activity token for the active fixture.'), { status: 400 });
  }
  db.prepare('INSERT OR REPLACE INTO activities VALUES (?,?)').run(token, fixture);
  return { registered: true, pushConfigured };
}
async function sendActivity(devices, content, time, ended, settle) {
  if (!devices.length) return;
  const client = connect(APNS_PRODUCTION === '1' ? 'https://api.push.apple.com' : 'https://api.sandbox.push.apple.com');
  client.on('error', () => {});
  const payload = JSON.stringify({ aps: {
    timestamp: time, event: ended ? 'end' : 'update', 'stale-date': time + 90,
    ...(ended ? { 'dismissal-date': time + 600 } : {}),
    'content-state': content
  } });
  try {
    await Promise.allSettled(devices.map(({ token }) => new Promise((resolve, reject) => {
      let status;
      let response = '';
      const req = client.request({ ':method': 'POST', ':path': '/3/device/' + token, authorization: 'bearer ' + bearer(), 'apns-topic': APNS_BUNDLE + '.push-type.liveactivity', 'apns-push-type': 'liveactivity', 'apns-priority': '5' });
      req.on('response', headers => { status = headers[':status']; });
      req.on('error', reject);
      req.setEncoding('utf8');
      req.on('data', chunk => {
        if (response.length < 512) response += chunk;
      });
      req.on('end', () => {
        let reason;
        try { reason = JSON.parse(response).reason; } catch { /* Success has an empty response. */ }
        if (status !== 200) console.error('APNs response', status, reason ?? 'unknown');
        Promise.resolve(settle(token, status)).then(resolve, reject);
      });
      req.setTimeout(5000, () => req.destroy(new Error('APNs timed out')));
      req.end(payload);
    })));
  } finally { client.close(); }
}

export async function publishActivity(db, ball) {
  if (!pushConfigured || !(ball.wicket || ball.completedOver || ball.ended)) return;
  const devices = db.prepare('SELECT token FROM activities WHERE fixture=?').all(ball.fixture);
  const time = Math.floor(ball.at / 1000);
  const ended = Boolean(ball.result);
  await sendActivity(devices, { team: ball.score.team, runs: ball.score.runs, wickets: ball.score.wickets,
    overs: ball.score.overs, needed: ball.score.needed, ballsLeft: ball.score.ballsLeft, updated: time, result: ball.result?.text ?? null
  }, time, ended, (token, status) => {
    if (status === 410 || (status === 200 && ended)) db.prepare('DELETE FROM activities WHERE token=?').run(token);
  });
}

export async function registerRealActivity(database, token, match) {
  if (!validToken(token) || !match || !['live', 'results'].includes(match.state)) {
    throw Object.assign(new Error('Expected a Live Activity token and a real match in progress.'), { status: 400 });
  }
  const db = asStore(database);
  if (pushConfigured) await db.prepare(`INSERT INTO real_activities(token,match_id,registered,last) VALUES (?,?,?,NULL)
    ON CONFLICT(token) DO UPDATE SET match_id=excluded.match_id,registered=excluded.registered,last=NULL`).run(token, match.id, Date.now());
  return { registered: true, pushConfigured };
}

function compactReal(match) {
  const team = match.teams.find(team => team.id === match.battingTeamId && team.score) ?? match.teams.find(team => team.score) ?? match.teams[0];
  return {
    team: team.code, runs: 0, wickets: 0, overs: '', ballsLeft: 0,
    displayScore: team.score.split(' (')[0] || '–',
    matchNote: match.teams.map(team => team.code + (team.score ? ' ' + team.score.split(' (')[0] : '')).join(' · '),
    result: match.state === 'results' ? match.detail : null
  };
}

let following = false;
export async function updateRealActivities(database, real) {
  if (!pushConfigured || following) return;
  following = true;
  const db = asStore(database);
  try {
    await db.prepare('DELETE FROM real_activities WHERE registered<?').run(Date.now() - 9 * 3600000);
    const subscriptions = await db.prepare('SELECT token,match_id,last FROM real_activities ORDER BY match_id').all();
    if (!subscriptions.length) return;
    const ids = [...new Set(subscriptions.map(item => item.match_id))];
    for (const id of ids) {
      const data = await real.fixture(id);
      if (!data || data.stale) continue;
      const info = compactReal(data.match);
      const fingerprint = JSON.stringify(info);
      const devices = subscriptions.filter(sub => sub.match_id === id && sub.last !== fingerprint);
      const time = Math.floor(Date.now() / 1000);
      const ended = data.match.state === 'results';
      await sendActivity(devices, { ...info, updated: Math.floor(data.at / 1000) }, time, ended, async (token, status) => {
        if (status === 410 || (status === 200 && ended)) await db.prepare('DELETE FROM real_activities WHERE token=?').run(token);
        else if (status === 200) await db.prepare('UPDATE real_activities SET last=? WHERE token=?').run(fingerprint, token);
      });
    }
  } finally { following = false; }
}
