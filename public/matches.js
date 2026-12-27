const $ = selector => document.querySelector(selector);
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const groups = ['live', 'upcoming', 'results'];
const labels = { live: 'Live', upcoming: 'Upcoming', results: 'Results' };
const query = new URLSearchParams(location.search);
const id = /^espn-\d+-\d+$/.test(query.get('match') ?? '') ? query.get('match') : null;
const mini = location.pathname === '/scores-widget';
const track = id ?? 'featured';
let group = groups.includes(query.get('view')) ? query.get('view') : 'live';
let board;
let focusedMatch;
let widgetMatch;
let cards;
let cardProblem = false;
let failure = false;
let expanded = false;
let openPrefs = false;
let pin;
let popout;
let refreshing = false;
let wicketFlash = "";
let scoreStream;
let streaming = false;

function stored() {
  try { return JSON.parse(localStorage.getItem('krikbuzz.realWidget')) || {}; }
  catch { return {}; }
}
const prefs = { opacity: 95, theme: 'solid', corner: 'bottom-right', ...stored() };
function store() {
  try { localStorage.setItem('krikbuzz.realWidget', JSON.stringify(prefs)); } catch {}
}
pin = mini || Boolean(prefs.pinned);
const widgetTrack = () => mini ? track : prefs.matchId ?? track;

const day = instant => new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', ...(new Date(instant).getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) }).format(new Date(instant));
const time = instant => new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(new Date(instant));
const checkedAt = instant => new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' }).format(new Date(instant));
const fixtureLink = match => '/?match=' + encodeURIComponent(match.id) + '&view=' + match.state;

async function get(path) {
  const result = await fetch(path);
  if (!result.ok) throw new Error('Cricket data is temporarily unavailable.');
  const data = await result.json();
  return { ...data, stale: data.stale || result.headers.get('x-krikbuzz-offline') === '1' };
}
function stateLabel(match, stale) {
  if (match.state === 'live') {
    const saved = stale && match.scoreSource !== 'Roanuz';
    return '<span class="live-pill ' + (saved ? 'offline' : '') + '"><i></i>' + (saved ? 'Last known' : 'Live') + '</span>';
  }
  return '<span class="small">' + (match.state === 'upcoming' ? 'Scheduled' : 'Result') + '</span>';
}
function teamScore(value) {
  if (!value) return '<span class="muted">–</span>';
  const [score, suffix] = value.split(/\s+\(/, 2);
  return esc(score) + (suffix ? ' <small>(' + esc(suffix) + '</small>' : '');
}
function teamRows(match) {
  return '<div class="fixture-teams">' + match.teams.map(team => '<div class="real-team"><span' + (team.winner ? ' class="team-win"' : '') + '>' +
    esc(team.name) + '</span><span class="team-score mono">' + teamScore(team.score) + '</span></div>').join('') + '</div>';
}
function caption(match) {
  if (match.state === 'upcoming') return day(match.date) + (match.scheduledTime ? ' · ' + time(match.date) : '');
  return match.detail || (match.state === 'results' ? 'Result unavailable' : 'Awaiting score');
}
function card(match) {
  return '<a class="panel fixture-card" href="' + fixtureLink(match) + '"><div class="fixture-bar"><span class="league">' + esc(match.league) +
    '</span>' + stateLabel(match, board.stale) + '</div>' + teamRows(match) + '<p class="fixture-status">' + esc(match.state === 'results' ? caption(match) + ' · ' + day(match.date) : caption(match)) + '</p></a>';
}

function renderBoard() {
  const grid = $('#match-grid');
  const search = $('#search').value.toLowerCase().trim();
  for (const link of document.querySelectorAll('[data-group]')) {
    const key = link.dataset.group;
    if (key === group) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current');
    link.href = id ? '/?match=' + id + '&view=' + key + '#fixtures-list' : '/?view=' + key + '#fixtures-list';
    link.innerHTML = labels[key] + (board ? '<span class="count">' + board[key].length + '</span>' : '');
  }
  $('#freshness').textContent = board ? (board.stale ? 'Saved at ' : 'Checked ') + checkedAt(board.at) : '';
  if (!board) {
    if (failure) {
      grid.setAttribute('aria-busy', 'false');
      grid.innerHTML = '<p class="panel empty">Couldn’t load the cricket feed. <button class="link-button" data-action="refresh">Retry</button></p>';
    }
    return;
  }
  grid.setAttribute('aria-busy', 'false');
  const matches = board[group].filter(match => !search || [match.league, match.title, ...match.teams.flatMap(team => [team.name, team.code])].join(' ').toLowerCase().includes(search));
  if (!matches.length) {
    const message = search ? 'No matches found for that search.' : { live: 'No matches are live right now.', upcoming: 'No upcoming fixtures in the feed.', results: 'No recent results in the feed.' }[group];
    grid.innerHTML = '<p class="panel empty">' + message + '</p>';
    return;
  }
  const hasInternational = matches.some(match => match.priority <= 1);
  let previous;
  grid.innerHTML = matches.map(match => {
    const category = match.priority <= 1 ? 'International' : 'Other matches';
    const heading = hasInternational && category !== previous ? '<h2 class="day-heading">' + category + '</h2>' : '';
    previous = category;
    return heading + card(match);
  }).join('');
}
function scorecard(data) {
  if (!data?.length) return '<p class="panel empty">' + (cardProblem ? 'Scorecard temporarily unavailable.' : 'Player figures are not available yet.') + '</p>';
  return data.map(card => '<section class="panel"><div class="section-head"><h3>' + esc(card.team) + ' · ' + esc(card.heading) +
    '</h3><span class="small">Innings ' + esc(card.innings) + '</span></div>' +
    (card.rows.length ? '<div class="scroll-table"><table><thead><tr><th scope="col">Player</th>' + card.labels.map(label => '<th scope="col">' + esc(label) + '</th>').join('') +
      '</tr></thead><tbody>' + card.rows.map(row => '<tr><td><button class="link-button" data-action="pin-player" data-player="' + esc(row.name) + '">' + esc(row.name) + '</button>' + (row.dismissal ? ' <small>' + esc(row.dismissal) + '</small>' : '') + '</td>' +
      row.stats.map(stat => '<td class="mono">' + esc(stat || '–') + '</td>').join('') + '</tr>').join('') + '</tbody></table></div>' : '<p class="empty">No figures yet.</p>') +
    (card.total ? '<div class="section-head small">' + esc(card.runs) + ' ' + esc(card.total) + (card.extras ? ' · Extras ' + esc(card.extras) : '') + '</div>' : '') + '</section>').join('');
}
function deliveries(match) {
  if (!match.recentBalls?.length) return '';
  const chips = match.recentBalls.map(ball => {
    const result = ball.wicket ? 'Wicket' : ball.event === 'WD' ? 'Wide' : ball.event === 'NB' ? 'No-ball' :
      ball.runs === 0 ? 'Dot ball' : ball.runs + (ball.runs === 1 ? ' run' : ' runs');
    const color = ball.wicket ? 'wicket' : ball.event === '4' ? 'four' : ball.event === '6' ? 'six' : '';
    return '<span class="chip mono ' + color + '" title="' + esc(ball.over + ' · ' + result) + '" aria-label="' +
      esc(ball.over + ' · ' + result) + '">' + esc(ball.runs === 0 && !ball.wicket && ball.event === '0' ? '•' : ball.event) + '</span>';
  });
  return '<div class="score-footer"><span class="small">Latest balls</span><div class="chips">' + chips.reverse().join('') + '</div></div>';
}
function renderDetail() {
  if (!id || mini) return;
  const detail = $('#score-detail');
  detail.hidden = false;
  detail.classList.add('match-detail');
  if (!focusedMatch) {
    detail.innerHTML = '<a href="/" class="link-button detail-back">← All matches</a><p class="panel empty">' + (failure ? 'Match details are unavailable.' : 'Loading match…') + '</p>';
    return;
  }
  const { match, stale } = focusedMatch;
  document.title = match.title + ' · Krikbuzz Live';
  detail.innerHTML = '<a href="/" class="link-button detail-back">← All matches</a><div class="match-heading"><div><p class="eyebrow">' + esc(match.league) +
    '</p><h1>' + esc(match.title.replace(/\bv\b/, 'vs')) + '</h1></div>' + stateLabel(match, stale) +
    '</div><div class="panel"><div class="real-score">' + teamRows(match) + '<p class="fixture-status">' + esc(caption(match)) + '</p>' + (match.venue ? '<p class="small">' + esc(match.venue) + '</p>' : '') +
    (match.scoreSource ? '<p class="small">Scores from ' + esc(match.scoreSource) + '</p>' : '') +
    '</div>' + deliveries(match) + '</div><div class="detail-toolbar"><button type="button" class="button" data-action="pin">' +
    (pin && widgetTrack() === id ? 'Unpin score' : 'Pin score ↗') + '</button></div>';
  const scorecards = $('#player-scorecard');
  scorecards.hidden = false;
  scorecards.innerHTML = '<div class="detail-toolbar"><h2>Scorecard</h2></div><div class="innings-grid">' +
    (cards ? scorecard(cards.cards) : (cardProblem ? '<p class="panel empty">Scorecard temporarily unavailable.</p>' : '<p class="panel empty">Loading scorecard…</p>')) +
    '</div>' + (cards?.cardStale ? '<p class="source">Saved scorecard · ' + time(cards.cardAt) + '</p>' : '');
}
function updateWidget() {
  const root = $('#score-float');
  root.hidden = !pin || Boolean(popout);
  const remote = popout?.document.querySelector('#score-float');
  for (const target of [root, remote].filter(Boolean)) {
    target.dataset.style = prefs.theme;
    target.dataset.corner = prefs.corner;
    target.style.setProperty('--float-alpha', String(prefs.opacity / 100));
    if (target.hidden || (openPrefs && target.contains(target.ownerDocument.activeElement) && target.ownerDocument.activeElement?.matches('[data-pref]'))) continue;
    const data = widgetMatch ?? (widgetTrack() === track ? focusedMatch : null) ?? (board && widgetTrack() === 'featured' ? { match: board.live[0] ?? board.upcoming[0] ?? board.results[0], stale: board.stale } : null);
    if (!data?.match) {
      target.innerHTML = '<div class="float-card">' + (failure ? 'Score unavailable' : 'Loading score…') + '</div>';
      continue;
    }
    const { match, stale } = data;
    if (!expanded) {
      const scores = match.teams.map(t => esc(t.code) + (t.score ? ' ' + esc(t.score.split(' (')[0]) : '')).join(' · ');
      target.innerHTML = '<button class="float-pill" data-action="expand" aria-expanded="false"><span class="float-score-text">' + scores + '</span>' + (wicketFlash ? ' <span>' + esc(wicketFlash) + '</span>' : '') + stateLabel(match, stale) + '<span aria-hidden="true">⌃</span></button>';
    } else {
      const selected = prefs.player?.match === match.id ? prefs.player.name : null;
      const player = selected && cards?.cards?.findLast(card => card.heading === 'Batting' && card.rows.some(row => row.name === selected));
      const stats = player?.rows.find(row => row.name === selected)?.stats;
      const playerLine = selected ? '<div class="row small"><span>' + esc(selected) + (stats ? ' · ' + esc(stats[0]) + ' (' + esc(stats[1]) + ')' : '') + '</span><button class="link-button" data-action="clear-player">Clear</button></div>' : '';
      target.innerHTML = '<section class="float-card"><div class="row">' + stateLabel(match, stale) + '<div class="row"><button class="icon-button" aria-label="Appearance" data-action="settings">⚙</button><button class="icon-button" aria-label="Collapse score" data-action="expand">−</button>' +
        (mini ? '' : '<button class="icon-button" aria-label="Unpin score" data-action="pin">×</button>') + '</div></div>' + teamRows(match) + playerLine + '<p class="fixture-status">' + esc(caption(match)) + '</p>' +
        '<div class="row"><a class="link-button" href="' + fixtureLink(match) + '"' + (mini || remote ? ' target="_blank" rel="noopener"' : '') + '>Scorecard ↗</a>' +
        (!mini && !remote ? '<button class="link-button" data-action="popout">Pop out ↗</button>' : '') + '</div>' +
        (openPrefs ? '<div class="float-settings"><label>Opacity<input type="range" data-pref="opacity" min="55" max="100" value="' + prefs.opacity + '"></label>' +
        '<label>Appearance<select data-pref="theme">' + Object.entries({ solid: 'Solid', glass: 'Glass', contrast: 'High contrast' }).map(([key, value]) => '<option value="' + key + '"' + (prefs.theme === key ? ' selected' : '') + '>' + value + '</option>').join('') + '</select></label>' +
        '<label>Corner<select data-pref="corner">' + ['bottom-right','bottom-left','top-right','top-left'].map(key => '<option' + (prefs.corner === key ? ' selected' : '') + '>' + key + '</option>').join('') + '</select></label></div>' : '') + '</section>';
    }
  }
}

async function refresh() {
  if (refreshing) return;
  refreshing = true;
  try {
    const tasks = [mini ? Promise.resolve() : get('/api/cricket').then(data => { board = data; })];
    if (id || mini) tasks.push(get('/api/cricket/' + track).then(data => { focusedMatch = data; }));
    const responses = await Promise.allSettled(tasks);
    failure = responses.some(result => result.status === 'rejected');
    if (board && responses[0].status === 'rejected') board.stale = true;
    if (focusedMatch && responses[1]?.status === 'rejected') focusedMatch.stale = true;
    if (!mini) { renderBoard(); renderDetail(); }
    if (pin && widgetTrack() !== track) {
      const pinnedId = widgetTrack();
      try {
        const update = await get('/api/cricket/' + pinnedId);
        if (widgetTrack() === pinnedId) widgetMatch = update;
      } catch { if (widgetMatch?.match.id === pinnedId) widgetMatch.stale = true; }
    }
    updateWidget();
    if (id && !cards) await refreshScorecard();
  } finally { refreshing = false; }
}

function applyStreamBoard(data) {
  board = data;
  failure = false;
  const byId = [...data.live, ...data.upcoming, ...data.results];
  const find = key => key === 'featured' ? byId[0] : byId.find(match => match.id === key);
  const current = find(track);
  if (id || mini) {
    if (current) focusedMatch = { match: current, at: data.at, stale: data.stale };
    else if (focusedMatch) focusedMatch.stale = true;
  }
  const pinned = find(widgetTrack());
  if (pinned) widgetMatch = { match: pinned, at: data.at, stale: data.stale };
  else if (widgetMatch) widgetMatch.stale = true;
  if (!mini) { renderBoard(); renderDetail(); }
  updateWidget();
}
function startStream() {
  if (!('EventSource' in window) || scoreStream) return;
  const followed = id ?? (pin ? prefs.matchId : null);
  scoreStream = new EventSource('/api/cricket/stream' + (followed ? '?match=' + encodeURIComponent(followed) : ''));
  scoreStream.addEventListener('scores', event => {
    streaming = true;
    applyStreamBoard(JSON.parse(event.data));
  });
  scoreStream.addEventListener('freshness', event => {
    if (!board) return;
    board.at = JSON.parse(event.data).at;
    if (!mini) $('#freshness').textContent = (board.stale ? 'Saved at ' : 'Checked ') + checkedAt(board.at);
  });
  scoreStream.addEventListener('unavailable', () => {
    if (!board) { failure = true; if (!mini) renderBoard(); }
  });
  scoreStream.onerror = () => { streaming = false; refresh(); };
}
async function refreshScorecard() {
  if (!id || mini || !focusedMatch) return;
  try { cards = await get('/api/cricket/' + track + '/scorecard'); cardProblem = false; }
  catch { cardProblem = true; if (cards) cards.cardStale = true; }
  renderDetail();
}

function pinOnScreen() {
  const platform = navigator.userAgent;
  const handheld = /Android|iPhone|iPad|iPod/i.test(platform);
  if (handheld && location.protocol === 'https:') {
    const match = new URL('/', location.href);
    match.searchParams.set('match', widgetTrack());
    const target = 'krikbuzz-score://pin?url=' + encodeURIComponent(match.href);
    if (/Android/i.test(platform)) {
      const fallback = encodeURIComponent(location.href);
      location.href = 'intent://pin?url=' + encodeURIComponent(match.href) +
        '#Intent;scheme=krikbuzz-score;package=live.krikbuzz.score;S.browser_fallback_url=' + fallback + ';end';
    } else {
      location.href = target;
    }
    return;
  }
  if (!handheld && window.documentPictureInPicture) pop();
  else if (!handheld && /Macintosh/i.test(platform)) {
    const match = new URL('/', location.href);
    match.searchParams.set('match', widgetTrack());
    location.href = 'krikbuzz-score://pin?url=' + encodeURIComponent(match.href);
  }
}

async function pop() {
  const link = '/scores-widget?match=' + encodeURIComponent(widgetTrack());
  if (!window.documentPictureInPicture) { window.open(link, 'krikbuzz-real', 'popup,width=375,height=330'); return; }
  try {
    popout = await window.documentPictureInPicture.requestWindow({ width: 370, height: expanded ? 335 : 65 });
    const doc = popout.document;
    for (const href of ['/style.css', '/matches.css']) {
      const css = doc.createElement('link');
      css.rel = 'stylesheet'; css.href = new URL(href, location.href).href;
      doc.head.appendChild(css);
    }
    doc.title = 'Krikbuzz live score';
    doc.body.className = 'float-mini';
    doc.body.innerHTML = '<div class="float-root" id="score-float"></div>';
    doc.addEventListener('click', click);
    doc.addEventListener('change', change);
    doc.addEventListener('input', change);
    popout.addEventListener('pagehide', () => { popout = null; updateWidget(); }, { once: true });
    updateWidget();
  } catch { window.open(link, 'krikbuzz-real', 'popup,width=375,height=330'); }
}
function click(event) {
  const link = event.target.closest('[data-group]');
  if (link && !event.metaKey && !event.ctrlKey) {
    event.preventDefault();
    group = link.dataset.group;
    history.replaceState(null, '', link.href);
    renderBoard();
    return;
  }
  const action = event.target.closest('[data-action]')?.dataset.action;
  if (action === 'refresh') refresh();
  if (action === 'pin-player') {
    prefs.player = { name: event.target.closest('[data-player]').dataset.player, match: id };
    prefs.matchId = id; prefs.pinned = true; pin = true; expanded = true;
    store(); renderDetail(); updateWidget();
  }
  if (action === 'clear-player') { delete prefs.player; store(); updateWidget(); }
  if (action === 'pin') {
    const fromWidget = Boolean(event.target.closest('.float-card'));
    const same = widgetTrack() === id;
    pin = !(pin && (fromWidget || same));
    if (pin) prefs.matchId = id ?? 'featured';
    else delete prefs.matchId;
    widgetMatch = null;
    prefs.pinned = pin;
    store();
    if (!pin) popout?.close();
    renderDetail(); updateWidget();
    if (pin && !fromWidget) pinOnScreen();

  }
  if (action === 'expand') {
    expanded = !expanded; openPrefs = false;
    if (popout) { try { popout.resizeTo(370, expanded ? 335 : 65); } catch {} }
    updateWidget();
  }
  if (action === 'settings') { openPrefs = !openPrefs; updateWidget(); }
  if (action === 'popout') pop();
}
function change(event) {
  const key = event.target.dataset.pref;
  if (!key) return;
  prefs[key] = key === 'opacity' ? Number(event.target.value) : event.target.value;
  store();
  updateWidget();
}
document.addEventListener('click', click);
document.addEventListener('change', change);
document.addEventListener('input', change);
$('#search').addEventListener('input', renderBoard);
if (mini) document.body.classList.add('float-mini');
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
renderBoard();
renderDetail();
updateWidget();
refresh();
startStream();
setInterval(() => {
  if (!streaming) refresh();
}, 3000);
setInterval(refreshScorecard, 15000);
window.addEventListener('krikbuzz-wicket', event => {
  if (!pin || widgetTrack() !== id) return;
  wicketFlash = (event.detail.dismissed || 'Wicket') + (event.detail.dismissed ? ' out' : '');
  updateWidget();
  setTimeout(() => { wicketFlash = ''; updateWidget(); }, 4000);
});
window.addEventListener('online', refresh);
window.addEventListener('pagehide', () => { scoreStream?.close(); scoreStream = null; streaming = false; });
window.addEventListener('pageshow', startStream);
