const valid = /^espn-\d{1,12}-\d{1,12}$/;
export function matchFromURL(url) {
  const id = url.pathname.startsWith('/match/') ? url.pathname.slice(7) : url.searchParams.get('match');
  return valid.test(id ?? '') ? id : null;
}
export const matchPath = id => valid.test(id ?? '') ? '/match/' + id : '/';

export function scoreToShare(item, telemetry, origin) {
  const url = new URL(matchPath(item.id), origin).href;
  const teams = item.teams.map(team => [team.code || team.name, team.score].filter(Boolean).join(' ')).join(' vs ');
  const batter = telemetry?.batters?.[0];
  const figure = batter?.name && batter.runs != null ?
    ' · ' + batter.name + ' ' + batter.runs + (batter.faced != null ? '(' + batter.faced + ')' : '') : '';
  const text = teams + figure + ' · ' + (item.state === 'live' ? 'Live on ' : '') + 'Krikbuzz Live';
  return { url, text, title: item.title, snapshot: text + ' ' + url };
}

export async function copyText(value) {
  try { await navigator.clipboard.writeText(value); return; } catch {}
  const prior = document.activeElement;
  const field = document.createElement('textarea');
  field.className = 'clipboard-proxy';
  field.value = value;
  field.readOnly = true;
  document.body.appendChild(field);
  try {
    field.select();
    if (!document.execCommand('copy')) throw new Error('Clipboard is unavailable.');
  } finally { field.remove(); prior?.focus(); }
}
