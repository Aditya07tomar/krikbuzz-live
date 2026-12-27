import { matchMap } from '../roanuz.mjs';

const project = process.env.ROANUZ_PROJECT_KEY;
const token = process.env.ROANUZ_ACCESS_TOKEN;
const matches = matchMap(process.env.ROANUZ_MATCH_MAP);
if (!project || !token || !matches.size) {
  console.error('Set ROANUZ_PROJECT_KEY, ROANUZ_ACCESS_TOKEN, and ROANUZ_MATCH_MAP before subscribing.');
  process.exit(1);
}
const base = 'https://api.sports.roanuz.com/v5/cricket/' + encodeURIComponent(project) + '/match/';
for (const match of matches.keys()) {
  const target = base + encodeURIComponent(match) + '/';
  for (const operation of ['subscribe', 'detail-updates-subscribe']) {
    const response = await fetch(target + operation + '/', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'rs-token': token },
      body: JSON.stringify({ method: 'web_hook' }),
      signal: AbortSignal.timeout(10000)
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || result.status === false || result.status === 'error') {
      console.error(operation + ' failed for ' + match + ' (HTTP ' + response.status + ').');
      process.exit(1);
    }
    console.log(operation + ' accepted for ' + match);
  }
}
