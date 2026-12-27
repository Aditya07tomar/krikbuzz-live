import { apiFetch, eventFeed } from './network.js';
import { icon } from './icons.js';
import { createDeliveryAlerts, createLiveSound } from './live-sound.js';
import { matchFromURL, matchPath, scoreToShare } from './match-links.js';
import { createShare } from './share.js';
import { badge, ballChip, charts, crease, lineups, overCount, metrics, number, safe, telemetryStrip } from './broadcast.js';

const $ = selector => document.querySelector(selector);
const groups = ['live', 'upcoming', 'results'];
const labels = { live: 'Live', upcoming: 'Upcoming', results: 'Results' };
const query = new URLSearchParams(location.search);
const id = matchFromURL(new URL(location.href));
const mini = location.pathname === '/scores-widget';
const track = id ?? 'featured';
document.body.dataset.page = id ? 'match' : 'hub';
if (mini) document.body.classList.add('float-mini');

function readPrefs() { try { return JSON.parse(localStorage.getItem('krikbuzz.realWidget')) ?? {}; } catch { return {}; } }
const prefs = { opacity: 100, theme: 'solid', corner: 'bottom-right', light: false, ...readPrefs() };
function save() { try { localStorage.setItem('krikbuzz.realWidget', JSON.stringify(prefs)); } catch {} }
function theme() {
  document.documentElement.dataset.theme = prefs.light ? 'light' : 'dark';
  $('#theme').setAttribute('aria-pressed', String(prefs.light));
  $('#theme').innerHTML = icon(prefs.light ? 'moon' : 'sun');
}
theme();

let group = groups.includes(query.get('view')) ? query.get('view') : 'live';
let competitionFilter = 'all', core = 'commentary', chosenInnings;
let board, focusedMatch, details, telemetry, detailError;
let waitingForEngine = false, failure = false, online = false, refreshing = false, widgetMatch, scoreStream, popout;
let pin = mini || Boolean(prefs.pinned), expanded = false, settings = false, flash = '';
let widgetFeed, watchedWidget, widgetTelemetry;
const sound = createLiveSound(updateSoundButtons);
const ingestSound = createDeliveryAlerts((cue, key) => sound.alert(cue, key));
const sharing = createShare($('#match-share'), () => focusedMatch &&
  scoreToShare(deliveryScore(focusedMatch.match, telemetry), telemetry?.telemetry, location.origin), say);
const widgetTrack = () => mini ? track : prefs.matchId ?? track;
const fixtureGroup = item => item.state === 'upcoming' && item.toss ? 'live' : item.state;
const fixtureLink = item => matchPath(item.id) + '?view=' + fixtureGroup(item);
const day = instant => new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' }).format(new Date(instant));
const time = instant => new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(new Date(instant));
let noticeTimeout;

function say(text) {
  const notice = $('#notice');
  notice.textContent = text;
  clearTimeout(noticeTimeout);
  noticeTimeout = setTimeout(() => { notice.textContent = ''; }, 2750);
}
async function get(path) {
  const response = await apiFetch(path);
  if (!response.ok) throw new Error('Match data is temporarily unavailable.');
  const data = await response.json();
  return { ...data, stale: data.stale || response.headers.get('x-krikbuzz-offline') === '1' };
}
function updateSync() {
  const node = $('#freshness');
  if (!board) { node.textContent = waitingForEngine ? 'Waking live engine…' : failure ? 'Feed unavailable' : ''; return; }
  const age = Math.max(0, Math.floor((Date.now() - board.at) / 1000));
  node.dataset.stale = String(board.stale || !online);
  node.textContent = board.stale ? 'Saved · ' + time(board.at) : 'Synced · ' + (age < 60 ? age + 's ago' : Math.floor(age / 60) + 'm ago');
}
function stateLabel(item, stale = false) {
  if (item.state === 'live') return '<span class="status-label ' + (stale && item.scoreSource !== 'Roanuz' ? 'saved' : 'live') + '"><i></i>' +
    (stale && item.scoreSource !== 'Roanuz' ? 'Saved' : 'Live') + '</span>';
  if (item.state === 'upcoming' && item.toss) return '<span class="status-label toss">Toss done</span>';
  return '<span class="status-label">' + (item.state === 'upcoming' ? 'Scheduled' : 'Result') + '</span>';
}
function meta(item) {
  return (item.format ? '<span class="format-badge">' + safe(item.format) + '</span>' : '') + stateLabel(item, board?.stale);
}
function teamScore(raw) {
  if (!raw) return '<span class="muted">–</span>';
  const value = String(raw);
  const open = value.endsWith(')') ? value.lastIndexOf('(') : -1;
  return open > 0 ? '<span>' + safe(value.slice(0, open).trimEnd()) + '</span><small>' + safe(value.slice(open)) + '</small>' :
    '<span>' + safe(value) + '</span>';
}
function teamRows(item) {
  return '<div class="fixture-teams">' + item.teams.map(team => '<div class="real-team">' + badge(team) +
    '<span class="team-name ' + (team.winner ? 'team-win' : '') + '">' + safe(team.name) +
    (team.id === item.battingTeamId && item.state === 'live' ? '<i class="batting-dot" title="Batting"></i>' : '') +
    '</span><span class="team-score mono">' + teamScore(team.score) + '</span></div>').join('') + '</div>';
}
function deliveryScore(item, snapshot) {
  if (!snapshot?.telemetry || item.state === 'results') return item;
  const current = snapshot.telemetry;
  const teams = item.teams.map(team => {
    const innings = snapshot.scores.filter(ball => ball.team === team.code && ball.total != null && ball.wickets != null);
    if (!innings.length) return { ...team, score: '' };
    const totals = innings.map(ball => ball.total + '/' + ball.wickets +
      (ball.seq === current.seq ? ' (' + overCount(ball.legalBalls) + (ball.ballsLimit ? '/' + ball.ballsLimit / 6 : '') + ' ov)' : ''));
    return { ...team, score: totals.join(' & ') };
  });
  return { ...item, teams, battingTeamId: teams.find(team => team.code === current.team)?.id ?? item.battingTeamId };
}
function heroStatus(item) {
  const detail = item.detail?.trim() ?? '';
  const descriptive = detail && (!item.toss || !/\btoss\b/i.test(detail));
  if (item.state === 'upcoming') return item.toss || caption(item);
  if (descriptive) return detail;
  return item.toss || caption(item);
}
function caption(item) {
  if (item.state === 'upcoming') return day(item.date) + (item.scheduledTime ? ' · ' + time(item.date) : '');
  return item.detail || (item.state === 'results' ? 'Result unavailable' : 'Awaiting score');
}
function card(item) {
  const recent = item.recentBalls?.slice(-6) ?? [];
  return '<a class="panel fixture-card" href="' + fixtureLink(item) + '"><div class="fixture-bar"><span class="league" title="' +
    safe(item.league) + '">' + safe(item.league) + '</span><div class="fixture-meta">' + meta(item) + '</div></div>' + teamRows(item) +
    (fixtureGroup(item) === 'live' ? '<div class="card-mini-balls">' + recent.map(ball => ballChip(ball, true)).join('') + (recent.length ? '' : '<small class="feed-pending">Ball feed pending</small>') +
      (Number.isFinite(item.runRate) || Number.isFinite(item.requiredRate) ? '<small class="card-rates">' +
        (Number.isFinite(item.runRate) ? 'CRR ' + number(item.runRate) : '') +
        (Number.isFinite(item.requiredRate) ? ' · RRR ' + number(item.requiredRate) : '') + '</small>' : '') + '</div>' : '') +
    (item.toss && item.state === 'upcoming' ? '<p class="card-toss">' + safe(item.toss) + '</p>' : '') +
    '<p class="fixture-status" title="' + safe(caption(item)) + '">' + safe(caption(item)) + '</p></a>';
}
function relevant(item, text) {
  return !text || [item.title, item.league, ...item.teams.flatMap(team => [team.name, team.code])].join(' ').toLowerCase().includes(text);
}
function included(item) {
  if (competitionFilter === 'international') return item.priority <= 1;
  if (competitionFilter === 'leagues') return item.priority === 2 || (item.priority > 1 && ['T20','T10','100'].includes(item.format));
  if (competitionFilter === 'domestic') return item.priority > 1;
  return true;
}
function renderBoard() {
  updateSync();
  if (id || mini) return;
  const grid = $('#match-grid');
  for (const link of document.querySelectorAll('[data-group]')) {
    const key = link.dataset.group;
    if (key === group) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current');
    link.innerHTML = labels[key] + (board ? '<span class="count">' + board[key].length + '</span>' : '');
  }
  for (const button of document.querySelectorAll('[data-filter]')) button.setAttribute('aria-pressed', String(button.dataset.filter === competitionFilter));
  if (!board) {
    if (failure) grid.innerHTML = '<p class="panel empty">The score feed is unavailable. <button class="link-button" data-action="refresh">Retry</button></p>';
    return;
  }
  grid.setAttribute('aria-busy', 'false');
  const text = $('#search').value.toLowerCase().trim();
  const matches = board[group].filter(item => included(item) && relevant(item, text));
  if (!matches.length) {
    grid.innerHTML = '<p class="panel empty">' + (text || competitionFilter !== 'all' ? 'No matching fixtures.' :
      { live: 'No matches live right now.', upcoming: 'No upcoming fixtures.', results: 'No recent results.' }[group]) + '</p>';
    return;
  }
  let section;
  grid.innerHTML = matches.map(item => {
    const next = item.priority <= 1 ? 'International' : 'Other matches';
    const heading = competitionFilter === 'all' && next !== section && matches.some(m => m.priority <= 1) && matches.some(m => m.priority > 1)
      ? '<h2 class="day-heading">' + next + '</h2>' : '';
    section = next;
    return heading + card(item);
  }).join('');
}
function search() {
  renderBoard();
  const results = $('#search-results');
  const value = $('#search').value.toLowerCase().trim();
  if (!value || !board) { results.hidden = true; return; }
  const found = [...board.live, ...board.upcoming, ...board.results].filter(item => relevant(item, value)).slice(0, 6);
  const players = (details?.lineups ?? []).flatMap(team => team.squad).filter(p => p.name.toLowerCase().includes(value)).slice(0, 5);
  results.innerHTML = found.map(item => '<a href="' + fixtureLink(item) + '"><span>' + safe(item.title) + '</span><small>' + safe(item.league) + '</small></a>').join('') +
    players.map(player => '<button data-action="show-lineup"><span>' + safe(player.name) + '</span><small>Match lineup</small></button>').join('');
  results.hidden = !results.innerHTML;
}
function markCore() {
  for (const item of document.querySelectorAll('[data-core]')) item.setAttribute('aria-pressed', String(item.dataset.core === core));
  for (const [tab, selector] of Object.entries({ commentary: '#match-commentary', scorecard: '#player-scorecard', charts: '#match-charts', lineups: '#match-lineups' })) {
    $(selector).hidden = tab !== core;
  }
}
function inningsSelector(rows) {
  return '<nav class="innings-nav" aria-label="Innings">' + rows.map(row =>
    '<button type="button" data-innings="' + row.innings + '" aria-pressed="' + (row.innings === chosenInnings) + '">Innings ' + row.innings +
    (row.team ? ' · ' + safe(row.team) : '') + (row.runs ? ' ' + safe(row.runs) : '') + '</button>').join('') + '</nav>';
}
function scorecard(cards) {
  const rows = [...new Map(cards.map(item => [item.innings, item])).values()];
  if (!chosenInnings || !rows.some(row => row.innings === chosenInnings)) chosenInnings = rows.at(-1)?.innings;
  const active = telemetry?.telemetry;
  return inningsSelector(rows) + cards.filter(card => card.innings === chosenInnings).map(card => {
    const batting = card.heading === 'Batting';
    const falls = card.falls?.length ? card.falls : batting ? (telemetry?.wickets ?? []).filter(ball => ball.innings === card.innings)
      .map(ball => ({ number: ball.wickets, score: ball.total, batter: ball.dismissed, over: ball.position })) : [];
    return '<section class="panel stat-table"><div class="section-head"><h2>' + safe(card.team) + ' · ' + safe(card.heading) + '</h2></div>' +
      (card.rows.length ? '<div class="scroll-table"><table><colgroup><col>' +
        card.labels.map(label => '<col class="' + (['SR','ECON'].includes(label) ? 'wide' : 'number') + '-col">').join('') + '</colgroup><thead><tr><th scope="col">Player</th>' + card.labels.map(label => '<th scope="col">' + safe(label) + '</th>').join('') +
        '</tr></thead><tbody>' + card.rows.map(row => {
          const current = active?.innings === card.innings && (batting ? active.batters?.some(p => p.id === row.id) && (!row.dismissal || /not out/i.test(row.dismissal)) : active.bowlerCard?.id === row.id);
          return '<tr' + (current ? ' class="active-player"' : '') + '><td><button class="link-button" data-action="pin-player" data-player="' + safe(row.name) + '">' + safe(row.name) +
            '</button>' + (row.dismissal ? ' <small>' + safe(row.dismissal) + '</small>' : '') + '</td>' +
            row.stats.map((stat, index) => {
              const dots = !batting && index === 5 && stat === '' && telemetry?.dotRows?.find(item => item.innings === card.innings && item.id === row.id);
              return '<td class="mono">' + safe(dots ? dots.dots : stat === '' ? '–' : stat) + '</td>';
            }).join('') + '</tr>';
        }).join('') + '</tbody></table></div>' : '<p class="empty">No figures yet.</p>') +
      (card.total ? '<div class="score-rows"><div><span>Extras</span><strong>' + safe(card.extras || '–') + '</strong></div><div><span>Total</span><strong>' + safe(card.runs) + ' ' + safe(card.total) + '</strong></div>' +
        (card.didNotBat?.length ? '<div><span>' + (focusedMatch?.match.state === 'results' || (focusedMatch?.match.innings ?? 0) > card.innings ? 'Did not bat' : 'Yet to bat') +
          '</span><strong>' + card.didNotBat.map(safe).join(', ') + '</strong></div>' : '') + '</div>' : '') +
      (falls.length ? '<div class="fall-strip"><span>Fall of wickets</span>' + falls.map(wicket => '<span class="mini-tag">' + safe(wicket.number + '–' + wicket.score) +
        ' <small>' + safe(wicket.batter || '') + ' ' + safe(wicket.over) + '</small></span>').join('') + '</div>' : '') + '</section>';
  }).join('');
}
function renderCore() {
  if (!id || mini || !focusedMatch) return;
  markCore();
  const item = focusedMatch.match;
  if (core === 'scorecard') $('#player-scorecard').innerHTML = details?.cards?.length ? scorecard(details.cards) :
    '<p class="panel empty">' + (detailError ? 'Scorecard temporarily unavailable.' : 'Player figures are not available yet.') + '</p>';
  if (core === 'lineups') $('#match-lineups').innerHTML = lineups(details, item);
  if (core === 'charts') {
    const rows = [...new Set((telemetry?.groups ?? []).map(over => over.innings))].map(innings => ({ innings }));
    if (!rows.some(row => row.innings === chosenInnings)) chosenInnings = rows.at(-1)?.innings;
    $('#match-charts').innerHTML = inningsSelector(rows) + charts(telemetry?.groups, chosenInnings);
  }
}
function renderDetail() {
  if (!id || mini) return;
  const detail = $('#score-detail');
  detail.hidden = false;
  if (!focusedMatch) {
    detail.innerHTML = '<a href="/" class="breadcrumb">' + icon('back') + 'All matches</a><div class="panel skeleton-card"></div>';
    return;
  }
  const { match: item, stale } = focusedMatch;
  $('#match-workspace').hidden = false;
  document.title = item.title + ' · Krikbuzz Live';
  const miniPinned = pin && widgetTrack() === id;
  const focusedAction = detail.contains(document.activeElement) && document.activeElement?.dataset.action;
  detail.innerHTML = '<div class="hero-meta"><a href="/" class="breadcrumb">' + icon('back') + 'All matches</a><span>' + safe(item.league) + '</span>' +
    (item.format ? '<span class="format-badge">' + safe(item.format) + '</span>' : '') + (item.session ? '<span>' + safe(item.session) + '</span>' : '') +
    (item.venue ? '<span class="venue">' + safe(item.venue) + '</span>' : '') + '<div class="hero-actions">' +
    '<button class="button" data-action="pin">' + icon('pin') + (miniPinned ? 'Unpin Mini-Score' : 'Pin Mini-Score') + '</button>' +
    soundButton(false) + '<button class="button quiet" data-action="share" aria-controls="match-share" aria-expanded="' +
    sharing.expanded + '">' + icon('share') + 'Share</button></div></div>' +
    '<div class="panel broadcast-hero"><div class="hero-content"><div class="real-score"><div class="score-title"><h1>' +
    safe(item.title.replace(/\bv\b/, 'vs')) + '</h1>' + stateLabel(item, stale) + '</div>' + teamRows(deliveryScore(item, telemetry)) +
    '<p class="hero-status">' + safe(heroStatus(item)) + '</p>' +
    metrics(telemetry?.telemetry) + '</div>' + crease(telemetry) + '</div>' + telemetryStrip(telemetry) + '</div>';
  if (focusedAction) detail.querySelector('[data-action="' + focusedAction + '"]')?.focus({ preventScroll: true });
  sharing.position();
  renderCore();
}
function soundButton(compact = true) {
  const label = 'Sound ' + (sound.enabled ? 'on' : 'off');
  return '<button class="' + (compact ? 'icon-button dock-sound' : 'button quiet') +
    '" data-action="sound" aria-label="' + label + '" title="' + label + '" aria-pressed="' + sound.enabled +
    '">' + icon(sound.enabled ? 'volume' : 'mute') + (compact ? '' : '<span>' + label + '</span>') + '</button>';
}
function updateSoundButtons() {
  for (const doc of [document, popout?.document].filter(Boolean)) {
    for (const button of doc.querySelectorAll('[data-action="sound"]')) {
      const proxy = doc.createElement('template');
      proxy.innerHTML = soundButton(button.classList.contains('dock-sound'));
      const next = proxy.content.firstElementChild;
      for (const { name, value } of next.attributes) button.setAttribute(name, value);
      button.innerHTML = next.innerHTML;
    }
    const volume = doc.querySelector('[data-pref="volume"]');
    if (volume) volume.value = sound.volume;
  }
}
function updateWidget() {
  const root = $('#score-float');
  root.hidden = !pin || Boolean(popout);
  const remote = popout?.document.querySelector('#score-float');
  for (const target of [root, remote].filter(Boolean)) {
    target.dataset.style = prefs.theme;
    target.dataset.corner = prefs.corner;
    target.style.setProperty('--float-alpha', String(prefs.opacity / 100));
    if (target.hidden || (settings && target.ownerDocument.activeElement?.matches('[data-pref]'))) continue;
    const data = widgetMatch ?? (widgetTrack() === track ? focusedMatch : null) ?? (board && widgetTrack() === 'featured' ?
      { match: board.live[0] ?? board.upcoming[0] ?? board.results[0], stale: board.stale } : null);
    if (!data?.match) { target.innerHTML = '<div class="float-card">Loading score…</div>'; continue; }
    const { match, stale } = data;
    const stats = match.id === id && !mini ? telemetry : widgetTelemetry;
    const item = deliveryScore(match, stats);
    const recent = (stats?.recent ?? item.recentBalls)?.slice(-3) || [];
    const format = item.teams.map(team => '<span>' + safe(team.code) + ' ' + safe(team.score?.split(' (')[0] || '–') + '</span>').join('<span aria-hidden="true">·</span>');
    if (!expanded) {
      target.innerHTML = '<div class="score-dock"><button class="float-pill" data-action="expand" aria-expanded="false">' + stateLabel(item, stale) +
        '<strong class="mono">' + format + '</strong>' + recent.map(ball => ballChip(ball, true)).join('') + (flash ? '<small>' + safe(flash) + '</small>' : '') +
        icon('expand') + '</button>' + soundButton() +
        (mini ? '' : '<button class="dock-close" data-action="pin" aria-label="Close mini score">' + icon('x') + '</button>') + '</div>';
    } else {
      const playerName = prefs.player?.match === item.id ? prefs.player.name : null;
      const player = playerName && details?.cards?.findLast(card => card.heading === 'Batting' && card.rows.some(row => row.name === playerName))?.rows.find(row => row.name === playerName);
      target.innerHTML = '<section class="float-card"><div class="row">' + stateLabel(item, stale) + '<div class="row">' + soundButton() +
        '<button class="icon-button" aria-label="Appearance" data-action="settings">' + icon('settings') + '</button>' +
        '<button class="icon-button" aria-label="Collapse score" data-action="expand">' + icon('collapse') + '</button>' +
        (mini ? '' : '<button class="icon-button" aria-label="Unpin score" data-action="pin">' + icon('x') + '</button>') +
        '</div></div>' + teamRows(item) + '<p class="fixture-status">' + safe(item.toss && item.state === 'upcoming' ? item.toss : caption(item)) + '</p>' +
        (playerName ? '<div class="row small">' + safe(playerName) + (player ? ' · ' + safe(player.stats[0]) + ' (' + safe(player.stats[1]) + ')' : '') +
          '<button class="link-button" data-action="clear-player">Clear</button></div>' : '') +
        '<div class="row"><a class="link-button" href="' + fixtureLink(item) + '"' + (mini || remote ? ' target="_blank" rel="noopener"' : '') + '>Match centre ' + icon('external') + '</a>' +
        (!mini && !remote ? '<button class="link-button" data-action="popout">Pop out ' + icon('external') + '</button>' : '') + '</div>' +
        (settings ? '<div class="float-settings"><label>Opacity<input type="range" data-pref="opacity" min="70" max="100" value="' + prefs.opacity + '"></label>' +
          '<label>Volume<input type="range" data-pref="volume" min="0" max="100" value="' + sound.volume + '"></label>' +
          '<label>Appearance<select data-pref="theme">' + Object.entries({ solid: 'Obsidian', glass: 'Translucent', contrast: 'High contrast' }).map(([key,value]) =>
            '<option value="' + key + '"' + (prefs.theme === key ? ' selected' : '') + '>' + value + '</option>').join('') + '</select></label>' +
          '<label>Corner<select data-pref="corner">' + ['bottom-right','bottom-left','top-right','top-left'].map(key =>
            '<option' + (prefs.corner === key ? ' selected' : '') + '>' + key + '</option>').join('') + '</select></label></div>' : '') + '</section>';
    }
  }
}
function acceptBoard(data) {
  board = data;
  failure = false;
  const list = [...data.live, ...data.upcoming, ...data.results];
  const find = key => key === 'featured' ? list[0] : list.find(item => item.id === key);
  const current = find(track);
  if (id || mini) {
    if (current) focusedMatch = { match: current, at: data.at, stale: data.stale };
    else if (focusedMatch) focusedMatch.stale = true;
  }
  const pinned = find(widgetTrack());
  if (pinned) widgetMatch = { match: pinned, at: data.at, stale: data.stale };
  else if (widgetMatch) widgetMatch.stale = true;
  followWidget();
  renderBoard();
  renderDetail();
  updateWidget();
}
async function refreshDetail() {
  if (!id || mini) return;
  try {
    details = await get('/api/cricket/' + id + '/scorecard');
    if (details.match && !focusedMatch) focusedMatch = { match: details.match, at: details.at, stale: details.stale };
    detailError = false;
  } catch { detailError = true; }
  renderDetail();
}
async function refresh() {
  if (refreshing) return;
  refreshing = true;
  const warmup = setTimeout(() => { waitingForEngine = !board; updateSync(); }, 3000);
  try {
    if (mini) { focusedMatch = await get('/api/cricket/' + track); followWidget(); }
    else acceptBoard(await get('/api/cricket'));
    if (id && !details && !mini) await refreshDetail();
    updateWidget();
  } catch {
    failure = true;
    if (board) board.stale = true;
    renderBoard();
    renderDetail();
  } finally {
    clearTimeout(warmup);
    waitingForEngine = false;
    refreshing = false;
    updateSync();
  }
}
function startStream() {
  if (scoreStream || !('EventSource' in window)) return;
  const followed = id ?? (pin ? prefs.matchId : null);
  scoreStream = eventFeed('/api/cricket/stream' + (followed ? '?match=' + encodeURIComponent(followed) : ''));
  scoreStream.addEventListener('scores', event => { online = true; acceptBoard(JSON.parse(event.data)); });
  scoreStream.addEventListener('freshness', event => { if (board) { board.at = JSON.parse(event.data).at; updateSync(); } });
  scoreStream.addEventListener('unavailable', () => { if (!board) { failure = true; renderBoard(); } });
  scoreStream.onerror = () => { online = false; updateSync(); refresh(); };
}
async function pop() {
  const link = '/scores-widget?match=' + encodeURIComponent(widgetTrack());
  if (!window.documentPictureInPicture) { window.open(link, 'krikbuzz-real', 'popup,width=400,height=300'); return; }
  try {
    popout = await window.documentPictureInPicture.requestWindow({ width: 410, height: expanded ? 310 : 58 });
    const doc = popout.document;
    for (const href of ['/style.css','/matches.css']) {
      const css = doc.createElement('link');
      css.rel = 'stylesheet'; css.href = new URL(href, location.href).href; doc.head.appendChild(css);
    }
    doc.title = 'Krikbuzz Live';
    doc.documentElement.dataset.theme = prefs.light ? 'light' : 'dark';
    doc.body.className = 'float-mini';
    doc.body.innerHTML = '<div class="float-root" id="score-float"></div>';
    doc.addEventListener('click', click);
    doc.addEventListener('change', change);
    doc.addEventListener('input', change);
    popout.addEventListener('pagehide', () => { popout = null; updateWidget(); }, { once: true });
    updateWidget();
  } catch { updateWidget(); }
}
function pinOnScreen() {
  const platform = navigator.userAgent;
  const phone = /Android|iPhone|iPad|iPod/i.test(platform);
  const match = new URL('/', location.href);
  match.searchParams.set('match', widgetTrack());
  const encoded = encodeURIComponent(match.href);
  if (phone && location.protocol === 'https:') {
    location.href = /Android/i.test(platform) ? 'intent://pin?url=' + encoded +
      '#Intent;scheme=krikbuzz-score;package=live.krikbuzz.score;S.browser_fallback_url=' + encodeURIComponent(location.href) +
      ';end' : 'krikbuzz-score://pin?url=' + encoded;
  } else if (!phone && window.documentPictureInPicture) pop();
  else if (!phone && /Macintosh/i.test(platform)) location.href = 'krikbuzz-score://pin?url=' + encoded;
}
function applyWidgetStyle() {
  for (const target of [$('#score-float'),popout?.document.querySelector('#score-float')].filter(Boolean)) {
    target.dataset.style = prefs.theme;
    target.dataset.corner = prefs.corner;
    target.style.setProperty('--float-alpha', String(prefs.opacity / 100));
  }
}
function change(event) {
  const key = event.target.dataset.pref;
  if (!key) return;
  if (key === 'volume') { sound.setVolume(Number(event.target.value)); return; }
  prefs[key] = key === 'opacity' ? Number(event.target.value) : event.target.value;
  save();
  applyWidgetStyle();
}
function followWidget() {
  const next = pin ? widgetMatch?.match.id ?? (widgetTrack() === 'featured' ? focusedMatch?.match.id : widgetTrack()) : null;
  if (next === watchedWidget) return;
  widgetFeed?.close();
  widgetFeed = null;
  widgetTelemetry = null;
  watchedWidget = next;
  if (!next || (!mini && next === id)) return;
  const client = eventFeed('/api/matches/' + next + '/stream');
  widgetFeed = client;
  function receive(event, replay) {
    const snapshot = JSON.parse(event.data);
    if (widgetFeed !== client) return;
    widgetTelemetry = snapshot;
    ingestSound(next, snapshot, replay);
    updateWidget();
  }
  client.addEventListener('replay', event => receive(event, true));
  client.addEventListener('snapshot', event => receive(event, false));
}
async function click(event) {
  const groupLink = event.target.closest('[data-group]');
  if (groupLink && !event.metaKey && !event.ctrlKey) {
    event.preventDefault(); group = groupLink.dataset.group;
    history.replaceState(null, '', groupLink.href); renderBoard(); return;
  }
  const format = event.target.closest('[data-filter]')?.dataset.filter;
  if (format) { competitionFilter = format; renderBoard(); return; }
  const mainTab = event.target.closest('[data-core]')?.dataset.core;
  if (mainTab) { core = mainTab; renderCore(); return; }
  const innings = event.target.closest('[data-innings]')?.dataset.innings;
  if (innings) { chosenInnings = Number(innings); renderCore(); return; }
  const button = event.target.closest('[data-action]');
  switch (button?.dataset.action) {
    case 'refresh': return refresh();
    case 'show-lineup': $('#search-results').hidden = true; core = 'lineups'; return renderCore();
    case 'pin': {
      const fromWidget = Boolean(button.closest('.float-card,.score-dock'));
      pin = !(pin && (fromWidget || widgetTrack() === id));
      if (pin) prefs.matchId = id ?? 'featured'; else delete prefs.matchId;
      widgetMatch = null; prefs.pinned = pin; save(); followWidget();
      if (!pin) popout?.close();
      renderDetail(); updateWidget();
      if (pin && !fromWidget) pinOnScreen();
      return;
    }
    case 'pin-player':
      prefs.player = { name: button.dataset.player, match: id };
      prefs.matchId = id; prefs.pinned = true; pin = true; expanded = true;
      save(); renderDetail(); updateWidget(); return;
    case 'clear-player': delete prefs.player; save(); updateWidget(); return;
    case 'expand':
      expanded = !expanded; settings = false;
      if (popout) { try { popout.resizeTo(410, expanded ? 310 : 58); } catch {} }
      updateWidget(); return;
    case 'settings': settings = !settings; updateWidget(); return;
    case 'popout': return pop();
    case 'share': return sharing.open();
    case 'sound':
      try { await sound.toggle(button.ownerDocument.defaultView); }
      catch (error) { say(error.message); }
      return;
  }
}
document.addEventListener('click', event => {
  if (!event.target.closest('.global-search')) $('#search-results').hidden = true;
  click(event).catch(() => say('Action unavailable.'));
});
document.addEventListener('change', change);
document.addEventListener('input', change);
$('#search').addEventListener('input', search);
$('#search').addEventListener('focus', search);
document.addEventListener('error', event => {
  if (event.target.matches?.('.team-logo,.player-photo')) event.target.hidden = true;
}, true);
$('#theme').addEventListener('click', () => { prefs.light = !prefs.light; save(); theme(); });
document.addEventListener('keydown', event => {
  if (event.key.toLowerCase() === 'k' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); $('#search').focus(); }
  if (event.key === 'Escape') $('#search-results').hidden = true;
  if (event.target === $('#search') && !$('#search-results').hidden && ['ArrowDown','Enter'].includes(event.key)) {
    const choice = $('#search-results').querySelector('a,button');
    if (choice) { event.preventDefault(); if (event.key === 'Enter') choice.click(); else choice.focus(); }
  }
});
window.addEventListener('match-telemetry', event => { telemetry = event.detail; renderDetail(); updateWidget(); });
window.addEventListener('match-ball', event => {
  const ball = event.detail;
  if (ball.wicket && pin && widgetTrack() === id) {
    flash = (ball.dismissed || 'Batter') + ' out'; updateWidget();
    setTimeout(() => { flash = ''; updateWidget(); }, 4000);
  }
});
window.addEventListener('match-deliveries', event => {
  const { snapshot, replay } = event.detail;
  ingestSound(id, snapshot, replay || (pin && widgetTrack() !== id));
});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
renderBoard();
renderDetail();
updateWidget();
refresh();
startStream();
setInterval(() => { if (!online) refresh(); updateSync(); }, 3000);
setInterval(refreshDetail, 12000);
window.addEventListener('online', refresh);
window.addEventListener('pagehide', () => {
  scoreStream?.close();
  widgetFeed?.close();
  scoreStream = null;
  watchedWidget = null;
  online = false;
});
window.addEventListener('pageshow', () => { startStream(); followWidget(); });
