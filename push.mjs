import { asStore } from './database.mjs';
const { VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT } = process.env;
export const publicPushKey = VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY && VAPID_SUBJECT ? VAPID_PUBLIC_KEY : '';
const webPush = publicPushKey ? (await import('web-push')).default : null;
if (webPush) webPush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);

export function validateSubscription(value) {
  const { endpoint, keys } = value ?? {};
  if (typeof endpoint !== 'string' || endpoint.length > 2048) return false;
  let url;
  try { url = new URL(endpoint); } catch { return false; }
  const provider = ['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com', 'notify.windows.com']
    .some(host => url.hostname === host || url.hostname.endsWith('.' + host));
  return url.protocol === 'https:' && !url.username && !url.password && !url.port && provider &&
    typeof keys?.p256dh === 'string' && /^[\w-]{80,100}$/.test(keys.p256dh) &&
    typeof keys.auth === 'string' && /^[\w-]{20,40}$/.test(keys.auth);
}

export async function pushWicket(database, ball) {
  if (!webPush || !ball.wicket) return;
  const payload = JSON.stringify({
    title: 'Wicket · ' + ball.score.team + ' ' + ball.score.runs + '/' + ball.score.wickets,
    body: ball.commentary, tag: 'wicket-' + (ball.match ?? 'demo') + '-' + ball.seq,
    match: ball.match
  });
  const db = asStore(database);
  const subscriptions = (await db.prepare('SELECT endpoint,data FROM push_subscriptions').all())
    .filter(row => (JSON.parse(row.data).match ?? 'demo') === (ball.match ?? 'demo'));
  for (let offset = 0; offset < subscriptions.length; offset += 20) {
    await Promise.all(subscriptions.slice(offset, offset + 20).map(async subscription => {
      try { await webPush.sendNotification(JSON.parse(subscription.data), payload, { TTL: 60, timeout: 4500 }); }
      catch (error) {
        if (error.statusCode === 404 || error.statusCode === 410) await db.prepare('DELETE FROM push_subscriptions WHERE endpoint=?').run(subscription.endpoint);
        else console.error('Web Push:', error.statusCode ?? error.code ?? 'delivery failed');
      }
    }));
  }
}
