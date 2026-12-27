export const safe = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const photoHosts = new Set(['a.espncdn.com', 'images.icc-cricket.com', 'www.rajasthanroyals.com', 'media-cdn.cortextech.io', 'www.sundaytimes.lk']);
function picture(src, className, alt = '') {
  try {
    const uri = new URL(src);
    if (uri.protocol !== 'https:' || !photoHosts.has(uri.hostname)) return '';
    return '<img class="' + className + '" src="' + safe(uri.href) + '" alt="' + safe(alt) + '" loading="lazy" decoding="async" referrerpolicy="no-referrer">';
  } catch { return ''; }
}
export function badge(team, large = false) {
  const source = String(team.code ?? '').trim();
  const initials = String(team.name ?? '').trim().split(/[^\p{L}\p{N}]+/u).filter(Boolean).map(word => [...word][0]).join('');
  const code = (/^[\p{L}\p{N}]{1,3}$/u.test(source) ? source : initials.length > 1 ? initials : source || team.name || '').toUpperCase();
  const monogram = [...code.replace(/[^\p{L}\p{N}]/gu, '')].slice(0, 3).join('');
  return '<span class="team-mark' + (large ? ' team-mark-large' : '') + '"><span aria-hidden="true">' + safe(monogram) + '</span>' +
    picture(team.logo, 'team-logo') + '</span>';
}
export function overCount(balls) {
  return Number.isFinite(balls) ? Math.floor(balls / 6) + '.' + balls % 6 : '–';
}
export function ballChip(ball, tiny = false) {
  const event = String(ball?.event ?? '');
  const color = ({ W: 'wicket', WD: 'extra', NB: 'extra', '4': 'four', '6': 'six', '0': 'dot' })[event] || '';
  return '<span class="chip ' + color + (tiny ? ' tiny' : '') + '" title="' + safe(ball?.position ? ball.position + (ball.commentary ? ' · ' + ball.commentary : '') : event) + '">' + safe(event === '0' ? '•' : event) + '</span>';
}
export function number(value, digits = 2) {
  return Number.isFinite(value) ? value.toFixed(digits) : '–';
}
export function metrics(telemetry) {
  if (!telemetry) return '';
  const { rate, target, ballsLeft, total } = telemetry;
  const need = target > 0 && total != null ? Math.max(0,target - total) : null;
  return '<div class="score-metrics"><span><small>CRR</small> <strong>' + number(rate) + '</strong></span>' +
    (need != null ? '<span><small>RRR</small> <strong>' + number(ballsLeft > 0 ? need * 6 / ballsLeft : null) +
      '</strong></span><span><small>Target</small> <strong>' + target + '</strong></span>' : '') + '</div>';
}
export function crease(data) {
  const ball = data?.telemetry;
  if (!ball?.batters?.length) return '<section class="crease"><h2>At the crease</h2><p class="muted small">Live player figures appear once recorded.</p></section>';
  const players = ball.batters.filter(player => !ball.wicket || player.id !== ball.dismissedId);
  const crossingRuns = ball.runs == null ? null : Math.max(0, ball.runs - Number(ball.noBall || ball.wide));
  const nextStriker = !ball.wicket && players.length === 2 && crossingRuns != null ?
    players[Number((crossingRuns % 2 === 1) !== ball.completed)]?.id : null;
  const bowler = ball.bowlerCard;
  const pair = data.partnership;
  const last = data.wicket;
  return '<section class="crease"><h2>At the crease</h2><div class="crease-table"><div class="crease-line crease-label"><span>Batter</span><span>R (B)</span><span>4s</span><span>6s</span><span>SR</span></div>' +
    players.map(player => '<div class="crease-line"><strong>' + safe(player.name) + (player.id && player.id === nextStriker ? ' <span class="batting-dot" title="On strike">*</span>' : '') +
      '</strong><span>' + safe(player.runs ?? '–') + ' (' + safe(player.faced ?? '–') + ')</span><span>' + safe(player.fours ?? '–') + '</span><span>' + safe(player.sixes ?? '–') + '</span><span>' +
      (player.faced > 0 ? number(player.runs * 100 / player.faced, 1) : '–') + '</span></div>').join('') +
    '</div>' + (bowler ? '<div class="crease-bowler"><small>Bowler</small><strong>' + safe(bowler.name) +
      '</strong><span class="mono">' + [bowler.overs ?? '–', bowler.maidens ?? '–', bowler.runs ?? '–', bowler.wickets ?? '–'].map(safe).join('–') + (Number.isFinite(bowler.economy) ? ' · ' + number(bowler.economy) + ' econ' : '') + '</span></div>' : '') +
    (pair || last ? '<div class="crease-note">' + (pair ? '<span><small>Partnership</small> ' + safe(pair.runs) + ' (' + safe(pair.balls) + ')</span>' : '') +
      (last ? '<span><small>Last wicket</small> ' + safe(last.dismissed) + ' · ' + safe(last.position) + '</span>' : '') + '</div>' : '') + '</section>';
}

function groupBy(rows, keyFor) {
  const groups = new Map();
  for (const item of rows) {
    const key = keyFor(item);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  return groups;
}

export function telemetryStrip(data) {
  const recent = data?.recent?.slice(-12) ?? [];
  if (!recent.length) return '';
  const groups = groupBy(recent, ball => ball.innings + '.' + ball.over);
  const live = data.telemetry;
  const legalInOver = live ? Math.max(0, Math.min(6, live.legalBalls - (live.over - 1) * 6)) : 0;
  const last = live?.overRuns != null ? '<div class="momentum"><span>' + (live.completed ? 'Over ' + live.over : 'Current over') + ' · ' +
    live.overRuns + (live.overRuns === 1 ? ' run' : ' runs') + '</span><div aria-label="' + legalInOver +
    ' of 6 legal balls">' + Array.from({length: 6}, (_, index) => '<i' + (index < legalInOver ? ' class="filled"' : '') + '></i>').join('') + '</div></div>' : '';
  return '<div class="telemetry-bottom"><div class="recent-strip">' + [...groups.values()].map(balls =>
    '<div class="recent-over"><span>Over ' + balls[0].over + '</span>' + balls.map(ball => ballChip(ball, true)).join('') + '</div>').join('') +
    '</div>' + last + '</div>';
}

export function lineups(details, match) {
  const teams = details?.lineups ?? [];
  return '<section class="panel match-info"><div class="section-head"><h2>Match info</h2></div><dl>' +
    '<div><dt>Toss</dt><dd>' + safe(match.toss || 'Awaiting toss') + '</dd></div>' +
    '<div><dt>Venue</dt><dd>' + safe(details?.venue || match.venue || 'Venue unavailable') + (details?.capacity ? ' · Capacity ' + Number(details.capacity).toLocaleString() : '') + '</dd></div>' +
    (details?.officials?.length ? '<div><dt>Officials</dt><dd>' + details.officials.map(item => safe(item.name) + (item.role ? ' · ' + safe(item.role) : '')).join('<br>') + '</dd></div>' : '') +
    '</dl></section>' + (teams.length ? '<div class="lineup-grid">' + teams.map(team => {
      const confirmed = team.xi.length === 11;
      const chosen = confirmed ? team.xi : team.squad;
      const rest = confirmed ? team.squad.filter(p => !team.xi.some(member => member.id === p.id)) : [];
      const list = rows => '<ul class="player-list">' + rows.map(p => '<li><span class="portrait"><span aria-hidden="true">' +
        safe(p.name.split(/\s+/).slice(0,2).map(value => value[0]).join('')) + '</span>' + picture(p.photo, 'player-photo', p.name) +
        '</span><span><strong>' + safe(p.name) + '</strong>' + (p.role ? '<small>' + safe(p.role) + '</small>' : '') + '</span>' +
        '<span class="player-roles">' + (p.captain ? '<abbr title="Captain">C</abbr>' : '') + (p.keeper ? '<abbr title="Wicketkeeper">WK</abbr>' : '') + '</span></li>').join('') + '</ul>';
      return '<section class="panel lineup"><div class="section-head"><h2>' + badge(team) + safe(team.name) +
        '</h2><span class="small">' + (confirmed ? 'Confirmed XI' : 'Squad · XI pending') + '</span></div>' +
        (chosen.length ? list(chosen) : '<p class="empty">Squad not published.</p>') +
        (rest.length ? '<details><summary>Other squad members</summary>' + list(rest) + '</details>' : '') + '</section>';
    }).join('') + '</div>' : '<p class="panel empty">Squads are waiting to be published.</p>');
}

export function charts(groups, selected) {
  const rows = groups ?? [];
  const overs = rows.filter(over => over.innings === selected && over.complete);
  if (!overs.length) return '<p class="panel empty">Charts appear after the first completed over.</p>';
  const reference = Math.max(1, ...overs.map(over => over.runs || 0));
  const series = [...groupBy(rows.filter(over => over.complete && over.score != null), over => over.innings)];
  const longest = Math.max(1, ...series.flatMap(([,line]) => line.map(point => point.over)));
  const high = Math.max(1, ...series.flatMap(([,line]) => line.map(point => point.score)));
  const x = value => (28 + value / longest * 556).toFixed(1);
  const y = value => (149 - value / high * 129).toFixed(1);
  return '<section class="panel chart-card"><div class="section-head"><h2>Runs per over</h2><small>Innings ' + selected +
    '</small></div><div class="chart-scroll"><div class="manhattan" aria-label="Runs in each over">' +
    overs.map(item => '<div class="over-column" tabindex="0" title="Over ' + item.over + ' · ' + (item.runs ?? '–') + ' runs · ' + item.wickets +
      ' wickets" aria-label="Over ' + item.over + ', ' + (item.runs ?? 'unknown') + ' runs, ' + item.wickets + ' wickets"><div class="over-fill"><i style="--height:' +
      Math.max(3,(item.runs || 0) / reference * 100).toFixed(2) + '%">' + (item.wickets ? '<b aria-hidden="true"></b>' : '') +
      '</i></div><span>' + item.over + '</span></div>').join('') + '</div></div></section>' +
    '<section class="panel chart-card"><div class="section-head"><h2>Cumulative runs</h2></div><svg class="worm" viewBox="0 0 600 170" role="img" aria-label="Cumulative score by completed over">' +
    [20,63,106,149].map(value => '<path class="gridline" d="M28 ' + value + 'H584"/>').join('') +
    series.map(([innings,line],index) => '<g class="series-' + (index % 4) + '"><polyline points="28,149 ' + line.map(point =>
      x(point.over) + ',' + y(point.score)).join(' ') + '"/>' + line.map(point =>
      '<circle cx="' + x(point.over) + '" cy="' + y(point.score) + '" r="5" tabindex="0"><title>Innings ' + innings + ' · Over ' + point.over + ' · ' + point.score + ' runs</title></circle>').join('') +
      '</g>').join('') + '</svg><div class="chart-legend">' + series.map(([innings],index) =>
      '<span class="series-' + (index % 4) + '">● <span>Innings ' + innings + '</span></span>').join('') + '</div></section>';
}
