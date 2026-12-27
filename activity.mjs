import { connect } from 'node:http2';
import { sign } from 'node:crypto';

const { APNS_TEAM, APNS_KEY_ID, APNS_KEY, APNS_BUNDLE, APNS_PRODUCTION } = process.env;
let cached;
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
  if (typeof token !== 'string' || !/^[a-f0-9]{32,512}$/i.test(token) || fixture !== current) {
    throw Object.assign(new Error('Expected a valid Live Activity token for the active fixture.'), { status: 400 });
  }
  db.prepare('INSERT OR REPLACE INTO activities VALUES (?,?)').run(token, fixture);
  return { registered: true, pushConfigured: Boolean(APNS_TEAM && APNS_KEY_ID && APNS_KEY && APNS_BUNDLE) };
}
export async function publishActivity(db, ball) {
  if (!(APNS_TEAM && APNS_KEY_ID && APNS_KEY && APNS_BUNDLE) || !(ball.wicket || ball.completedOver || ball.ended)) return;
  const devices = db.prepare('SELECT token FROM activities WHERE fixture=?').all(ball.fixture);
  if (!devices.length) return;
  const client = connect(APNS_PRODUCTION === '1' ? 'https://api.push.apple.com' : 'https://api.sandbox.push.apple.com');
  client.on('error', () => {});
  const time = Math.floor(ball.at / 1000);
  const payload = JSON.stringify({ aps: {
    timestamp: time, event: ball.result ? 'end' : 'update', 'stale-date': time + 90,
    ...(ball.result ? { 'dismissal-date': time + 600 } : {}),
    'content-state': { team: ball.score.team, runs: ball.score.runs, wickets: ball.score.wickets, overs: ball.score.overs, needed: ball.score.needed, ballsLeft: ball.score.ballsLeft, updated: time, result: ball.result?.text ?? null }
  } });
  try {
    await Promise.all(devices.map(({ token }) => new Promise((resolve, reject) => {
      const req = client.request({ ':method': 'POST', ':path': '/3/device/' + token, authorization: 'bearer ' + bearer(), 'apns-topic': APNS_BUNDLE + '.push-type.liveactivity', 'apns-push-type': 'liveactivity', 'apns-priority': '5' });
      req.on('response', headers => {
        if (headers[':status'] === 410) db.prepare('DELETE FROM activities WHERE token=?').run(token);
        if (headers[':status'] !== 200 && headers[':status'] !== 410) console.error('APNs returned HTTP', headers[':status']);
      });
      req.on('error', reject);
      req.on('end', resolve);
      req.on('data', () => {});
      req.setTimeout(5000, () => req.destroy(new Error('APNs timed out')));
      req.end(payload);
    })));
  } finally {
    client.close();
    if (ball.result) db.prepare('DELETE FROM activities WHERE fixture=?').run(ball.fixture);
  }
}
