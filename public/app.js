const $ = selector => document.querySelector(selector);
const e = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const read = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
const save = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} };
const mini = location.pathname === '/mini';
if (mini) document.body.classList.add('float-mini');
const initialPrefs = { pinned: false, alpha: 95, style: 'solid', size: 'small', corner: 'bottom-right', flash: true };
const prefs = { ...initialPrefs, ...read('krikbuzz.prefs', {}) };
let token = '';
try { localStorage.removeItem('krikbuzz.token'); } catch {}
let user = null;
let snap, view = 'feed', status = 'Connecting', ws, resumeTimer, retry = 500;
let messages = [], picks = [], expanded = false, settings = false, popout, recap, chatDraft = '', questionDraft = '', answer = null, askBusy = false, flash = '';
let pickKey = '', predictionError = '', chatError = '', visibleSeq = read('krikbuzz.seen', 0);
let feedSince = null, initialLoading = true;
let pushKey = '';
const flags = { IND: '🇮🇳', AUS: '🇦🇺' };
const names = { IND: 'India', AUS: 'Australia' };
const scoreText = s => s.runs + '/' + s.wickets;
const ballText = ball => ball.event === 'W' ? 'Wicket' : ball.event === 'WD' ? 'Wide' : ball.event === 'NB' ? 'No-ball' : ball.event === '0' ? 'Dot ball' : ball.event + (ball.event === '1' ? ' run' : ' runs');
const chip = (ball, big = false) => '<span class="chip mono ' + (big ? 'big ' : '') + ({ W: 'wicket', '4': 'four', '6': 'six', WD: 'extra', NB: 'extra' }[ball.event] || '') + '" title="' + e(ballText(ball)) + '" aria-label="' + e(ballText(ball)) + '">' + e(ball.event === '0' ? '•' : ball.event) + '</span>';
const chase = s => s.target === null ? '' : s.team + ' need ' + s.needed + ' from ' + s.ballsLeft + ' balls';
const fmtRate = value => value == null ? '–' : value.toFixed(2);
const badge = () => '<span class="live-pill ' + (status === 'Live' ? '' : 'offline') + '"><i></i>' + e(status) + '</span>';

async function api(path, options = {}) {
  const { data, ...rest } = options;
  const res = await fetch(path, { ...rest, headers: { ...(data ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: 'Bearer ' + token } : {}) }, ...(data ? { body: JSON.stringify(data) } : {}) });
  const result = await res.json();
  if (!res.ok) throw new Error(result.error || 'Request failed.');
  return { ...result, cached: res.headers.get('x-krikbuzz-offline') === '1' };
}
const matchApi = (route, options) => api('/api/matches/demo/' + route, options);
let noticeTimer;
function notice(message) {
  clearTimeout(noticeTimer);
  $('#notice').textContent = message;
  noticeTimer = setTimeout(() => { $('#notice').textContent = ''; }, 3200);
}
function storePrefs() { save('krikbuzz.prefs', prefs); }
function setLive(next) {
  status = next;
  const label = $('#match-status');
  label.classList.toggle('offline', next !== 'Live');
  label.innerHTML = '<i></i> ' + e(next);
  renderFloat();
}
function scorecardLink() { return '<button class="link-button" data-view="scorecard">Full scorecard ↗</button>'; }
function renderScore() {
  if (!snap || mini) return;
  const { score: s, prior, result } = snap;
  const other = s.team === 'IND' ? 'AUS' : 'IND';
  $('#score').setAttribute('aria-busy', 'false');
  $('#score').innerHTML = '<div class="score-upper"><div><div class="team"><span class="flag" aria-hidden="true">' + flags[s.team] + '</span>' + names[s.team] + '</div>' +
    '<strong class="score-number mono">' + scoreText(s) + '</strong><span class="score-meta mono">' + e(s.overs) + ' overs · RR ' + fmtRate(s.runRate) + '</span></div>' +
    '<div class="side-score"><div class="team"><span class="flag" aria-hidden="true">' + flags[other] + '</span>' + names[other] + '</div><strong class="score-number mono">' +
    (prior ? scoreText(prior) : '–') + '</strong><span class="score-meta">' + (prior ? e(prior.overs) + ' overs' : 'Yet to bat') + '</span></div>' +
    '<div class="chase"><p class="eyebrow">Fixture ' + s.fixture + ' · Innings ' + s.index + '</p><strong>' + e(chase(s) || '10 overs per side') + '</strong>' +
    (result ? '<p class="fixture-note">Previous · ' + e(result.text) + '</p>' : '') + '</div></div>' +
    '<div class="score-footer"><span class="small">Last deliveries</span><div class="chips">' + (s.recent?.slice(-8).map(b => chip(b)).join('') || '<span class="small">Awaiting first ball</span>') + '</div></div>';
}
function feed() {
  const items = snap.balls;
  let previous;
  return '<section class="panel"><div class="section-head"><h2>Ball by ball</h2><button class="link-button" data-action="recap">Catch me up</button></div>' +
    (items.length ? items.map(ball => {
      const key = ball.fixture + ':' + ball.innings + ':' + ball.over;
      const heading = key !== previous ? '<div class="over-label">' + e(ball.score.team) + ' · Over ' + ball.over + '</div>' : '';
      previous = key;
      return heading + '<article class="delivery" id="ball-' + ball.seq + '"><span class="mono muted small">' + (ball.over - 1) + '.' + ball.position + '</span>' + chip(ball, true) +
        '<div><strong>' + e(ballText(ball)) + ' <span class="small">· ' + e(ball.batter) + '</span></strong><p>' + e(ball.commentary) + '</p></div></article>';
    }).join('') + '<div class="section-head"><button class="link-button" data-action="older">Load earlier deliveries</button></div>' :
      '<p class="empty">The first delivery will appear here.</p>') + '</section>';
}
function table(rows, type) {
  if (!rows.length) return '<p class="empty">Figures will appear after play starts.</p>';
  const batter = type === 'bat';
  return '<div class="scroll-table"><table><thead><tr><th>' + (batter ? 'Batter' : 'Bowler') + '</th>' + (batter ? '<th>R</th><th>B</th><th>4s</th><th>6s</th>' : '<th>O</th><th>R</th><th>W</th>') + '</tr></thead><tbody>' +
    rows.map(([name, row]) => '<tr><td><button class="link-button" data-action="player" data-player="' + e(name) + '">' + e(name) + '</button>' +
      (batter && row.out ? '' : batter ? ' <small>*</small>' : '') + '</td>' +
      (batter ? [row.runs, row.balls, row.fours, row.sixes] : [Math.floor(row.balls / 6) + '.' + row.balls % 6, row.runs, row.wickets]).map(n => '<td class="mono">' + e(n) + '</td>').join('') + '</tr>').join('') + '</tbody></table></div>';
}
function scorecard() {
  return [snap.score, snap.prior].filter(Boolean).map(s => {
    const highlights = snap.summaries.find(summary => summary.innings === s.innings)?.highlights;
    return '<section class="panel"><div class="section-head"><h2>' + flags[s.team] + ' ' + names[s.team] + '</h2><span class="mono">' + scoreText(s) + ' (' + e(s.overs) + ')</span></div>' +
      table(Object.entries(s.batters), 'bat') + table(Object.entries(s.bowlers), 'bowl') + '<div class="section-head small">Extras · ' + s.extras + '</div>' +
      (highlights ? '<div class="section-head"><h3>Innings highlights</h3></div><ul>' + highlights.map(line => '<li>' + e(line) + '</li>').join('') + '</ul>' : '') + '</section>';
  }).join('');
}
const targetKey = target => target.innings + ':' + target.over;
function predict() {
  const available = snap.targets ?? [];
  const now = available.find(item => targetKey(item) === pickKey) ?? available[0];
  const currentPick = now && picks.find(p => p.over === now.over && p.innings === now.innings);
  return '<div class="section-head"><h2>Predict the over</h2><span class="small">10 pts exact</span></div>' +
    (now ? '<label class="row selected-row"><span class="small">Runs in the over</span><select data-pick-target aria-label="Select prediction over">' +
      available.map(t => '<option value="' + targetKey(t) + '"' + (t === now ? ' selected' : '') + '>Innings ' + ((t.innings - 1) % 2 + 1) + ' · Over ' + t.over + (t.fixture !== snap.score.fixture ? ' · Next match' : '') + '</option>').join('') + '</select></label>' +
      '<div class="prediction-options">' + ['0-5','6-10','11+'].map(v => '<button class="pick ' + (currentPick?.bucket === v ? 'chosen' : '') + '" data-action="predict" data-bucket="' + v + '" data-innings="' + now.innings + '" data-over="' + now.over + '"' + (currentPick ? ' disabled' : '') + '><strong class="mono">' + v + '</strong><small>runs</small></button>').join('') + '</div>' +
      '<p class="small" style="margin-top:8px">' + (currentPick ? 'Pick locked in' : user ? 'Closes on the first delivery' : 'Sign in to lock in a pick') + '</p>' : '<p class="small">Waiting for the next over.</p>') +
    '<p class="field-error">' + e(predictionError) + '</p>' +
    (picks.length ? '<details><summary class="small">Your picks</summary><ul class="leaders">' + picks.slice(0, 8).map(p => '<li><span class="small">O' + p.over + '</span><span>' + e(p.bucket) + '</span><span class="small">' + (p.void ? 'Void' : p.points == null ? 'Pending' : '+' + p.points + ' pts') + '</span></li>').join('') + '</ul></details>' : '');
}
function leaders() {
  const entries = snap.leaderboard ?? [];
  const top = entries.slice(0, 5);
  const self = entries.find(entry => entry.userId === user?.id);
  if (self && !top.includes(self)) top.push(self);
  return '<div class="section-head"><h2>Leaderboard</h2><span class="small">Fixture ' + snap.score.fixture + '</span></div>' +
    (top.length ? '<ol class="leaders">' + top.map(entry => '<li><span class="mono small">#' + entry.rank + '</span><span>' + e(entry.name) + '</span><strong class="mono points">' + entry.points + ' pts</strong></li>').join('') + '</ol>' :
      '<p class="small">The first settled over will set the rankings.</p>');
}
function chat() {
  return '<div class="section-head"><h2>Fan chat</h2><span class="small">Live</span></div><div class="chat-messages" aria-label="Messages">' +
    (messages.length ? messages.map(chatLine).join('') : '<p class="small">Start the conversation.</p>') +
    '</div><form class="composer" data-form="chat"><input aria-label="Chat message" name="text" placeholder="Write a message…" maxlength="400" value="' + e(chatDraft) + '" required><button class="button primary" type="submit">' + (user ? 'Send' : 'Sign in') + '</button></form><p class="field-error">' + e(chatError) + '</p>';
}
function chatLine(m) { return '<div class="chat-line" data-chat-id="' + m.id + '"><strong>' + e(m.name) + '</strong> ' + e(m.text) + '</div>'; }
function renderChat() {
  document.querySelectorAll('.chat-messages').forEach(list => {
    const stick = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
    list.innerHTML = messages.length ? messages.map(chatLine).join('') : '<p class="small">Start the conversation.</p>';
    if (stick) list.scrollTop = list.scrollHeight;
    list.closest('.panel').querySelector('.field-error').textContent = chatError;
  });
}
function renderContent() {
  if (!snap || mini) return;
  if (view === 'chat' && document.activeElement?.closest('[data-form="chat"]')) return;
  const brief = recap ? '<section class="panel recap"><div class="row selected-row"><h2>Since you stepped away</h2><button class="icon-button" data-action="dismiss-recap" aria-label="Dismiss recap">×</button></div><p>' +
    e(recap.text) + '</p>' + (recap.first ? '<button class="link-button" data-action="missed" data-seq="' + recap.first + '">First missed ball ↗</button>' : '') + '</section>' : '';
  $('#content').innerHTML = brief + ({ feed, scorecard, predict: () => '<section class="panel side-panel">' + predict() + '</section><section class="panel side-panel">' + leaders() + '</section>', chat: () => '<section class="panel side-panel">' + chat() + '</section>' }[view]());
  document.querySelectorAll('.chat-messages').forEach(list => { if (!list.scrollTop) list.scrollTop = list.scrollHeight; });
}
function renderSidebar(includeChat = false) {
  if (!snap || mini) return;
  $('#side-predict').innerHTML = predict();
  $('#side-leaders').innerHTML = leaders();
  if (includeChat) $('#side-chat').innerHTML = chat();
}
function activePlayers(s) {
  const bat = s.active.map(name => {
    const row = s.batters[name];
    return '<button class="link-button" data-action="player" data-player="' + e(name) + '">' + e(name) + '</button><span class="mono">' + (row?.runs ?? 0) + ' (' + (row?.balls ?? 0) + ')</span>';
  });
  const last = snap.balls.find(ball => ball.innings === s.innings);
  if (last) {
    const row = s.bowlers[last.bowler];
    if (row) bat.push('<button class="link-button" data-action="player" data-player="' + e(last.bowler) + '">' + e(last.bowler) + '</button><span class="mono">' + row.wickets + '/' + row.runs + '</span>');
  }
  return bat.map(line => '<div class="row">' + line + '</div>').join('');
}
function widget() {
  if (!snap) return '<div class="float-card">Connecting…</div>';
  const s = snap.score;
  if (!expanded) return '<button class="float-pill" data-action="expand" aria-expanded="false">' + badge() + ' <span class="mono">' +
    e(s.team) + ' ' + scoreText(s) + ' · ' + e(s.overs) + ' ov</span>' + (flash && prefs.flash ? '<span>' + e(flash) + '</span>' : '') + '<span aria-hidden="true">⌃</span></button>';
  const pinned = prefs.player?.fixture === s.fixture ? prefs.player.name : null;
  const batting = s.batters[pinned] ?? snap.prior?.batters[pinned];
  const bowling = s.bowlers[pinned] ?? snap.prior?.bowlers[pinned];
  return '<section class="float-card" aria-label="Floating score"><div class="row">' + badge() + '<div class="row"><button class="icon-button" data-action="widget-settings" aria-label="Appearance">⚙</button>' +
    '<button class="icon-button" data-action="expand" aria-label="Collapse score">−</button><button class="icon-button" data-action="unpin" aria-label="Unpin score">×</button></div></div>' +
    '<div class="team">' + flags[s.team] + ' ' + names[s.team] + '</div><strong class="score-number mono">' + scoreText(s) + '</strong><p class="small">' + e(s.overs) + ' ov · RR ' + fmtRate(s.runRate) + '</p>' +
    (chase(s) ? '<p>' + e(chase(s)) + '</p>' : '') + '<div class="chips">' + (s.recent ?? []).slice(-6).map(b => chip(b)).join('') + '</div>' + activePlayers(s) +
    (pinned ? '<div class="row"><p class="small">Pinned · ' + e(pinned) + ' ' + (batting ? batting.runs + ' (' + batting.balls + ')' : bowling ? bowling.wickets + '/' + bowling.runs : '') + '</p><button class="link-button" data-action="unplayer">Clear</button></div>' : '') +
    '<div class="row">' + (mini ? '<a class="link-button" href="/demo" target="_blank" rel="noopener">Match centre ↗</a>' : scorecardLink() + '<button class="link-button" data-action="popout">Pop out ↗</button>') + '</div>' +
    (settings ? '<div class="float-settings"><label>Style <select data-pref="style">' + ['solid','glass','contrast'].map(k => '<option value="' + k + '"' + (prefs.style === k ? ' selected' : '') + '>' + ({ solid: 'Solid', glass: 'Glass', contrast: 'High contrast' }[k]) + '</option>').join('') +
      '</select></label><label>Background opacity <input data-pref="alpha" type="range" min="50" max="100" value="' + prefs.alpha + '"></label>' +
      '<label>Size <select data-pref="size"><option value="small">Compact</option><option value="wide"' + (prefs.size === 'wide' ? ' selected' : '') + '>Wide</option></select></label>' +
      '<label>Corner <select data-pref="corner">' + ['bottom-right','bottom-left','top-right','top-left'].map(k => '<option value="' + k + '"' + (prefs.corner === k ? ' selected' : '') + '>' + k.replace('-', ' ') + '</option>').join('') +
      '</select></label><label>Wicket glance <input type="checkbox" data-pref="flash"' + (prefs.flash ? ' checked' : '') + '></label><button class="link-button" data-action="reset-widget">Reset appearance</button></div>' : '') + '</section>';
}
function styleWidget(container) {
  container.dataset.corner = prefs.corner;
  container.dataset.style = prefs.style;
  container.dataset.size = prefs.size;
  container.style.setProperty('--float-alpha', String(prefs.alpha / 100));
}
function renderFloat(force = false) {
  const display = $('#float-root');
  display.hidden = !(prefs.pinned || mini) || Boolean(popout);
  styleWidget(display);
  const remote = popout?.document.querySelector('#float-root');
  for (const target of [display, remote].filter(Boolean)) {
    if (target === remote) styleWidget(target);
    if (target.hidden || (!force && settings && target.contains(target.ownerDocument.activeElement))) continue;
    const focused = target.ownerDocument.activeElement?.dataset.action;
    target.innerHTML = widget();
    if (focused) target.querySelector('[data-action="' + focused + '"]')?.focus({ preventScroll: true });
  }
}
function renderAccount() { $('#account').textContent = user ? user.name : 'Sign in'; }

async function getHistory() {
  try {
    const response = await matchApi('chat');
    const merged = new Map([...response.messages, ...messages].map(m => [m.id, m]));
    messages = [...merged.values()].sort((a,b) => a.id - b.id).slice(-70);
    renderChat();
  } catch {}
  if (user) {
    try { picks = (await matchApi('predictions')).predictions; renderSidebar(); if (view === 'predict') renderContent(); } catch {}
  }
}

function connect() {
  clearTimeout(resumeTimer);
  if (!snap || !navigator.onLine) { setLive('Offline'); return; }
  if (ws && ws.readyState <= 1) return;
  const socket = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws?matchId=demo&since=' + snap.seq);
  ws = socket;
  socket.onmessage = ({ data }) => {
    const event = JSON.parse(data);
    if (event.type === 'ready') {
      retry = 500;
      setLive('Live');
      if (!mini) {
        getHistory();
        matchApi('snapshot').then(fresh => {
          const commentary = new Map(fresh.balls.map(ball => [ball.seq, ball.commentary]));
          snap.balls.forEach(ball => { if (commentary.has(ball.seq)) ball.commentary = commentary.get(ball.seq); });
          snap.summaries = fresh.summaries;
          if (fresh.score.fixture === snap.score.fixture) snap.leaderboard = fresh.leaderboard;
          renderContent(); renderSidebar();
        }).catch(() => {});
      }
    } else if (event.type === 'ball') {
      if (event.seq <= snap.seq) return;
      if (event.seq !== snap.seq + 1) { socket.close(); return; }
      snap.seq = event.seq;
      snap.score = event.nextScore;
      snap.prior = event.prior;
      snap.targets = event.targets;
      if (event.result) snap.result = event.result;
      if (event.at) snap.at = event.at;
      snap.balls.unshift(event);
      if (!feedSince) snap.balls.length = Math.min(snap.balls.length, 55);
      if (event.wicket && status === 'Live' && prefs.flash) {
        flash = event.batter + ' out';
        setTimeout(() => { flash = ''; renderFloat(); }, 3800);
        if (!pushKey && read('krikbuzz.wickets', false) && document.hidden) navigator.serviceWorker?.ready.then(registration =>
          registration.showNotification('Wicket · ' + event.score.team + ' ' + scoreText(event.score), { body: event.commentary, tag: 'wicket-' + event.seq })).catch(() => {});
      }
      if (event.completedOver || event.ended) getHistory();
      renderScore(); renderSidebar();
      if ((view !== 'feed' || scrollY < 420) && !$('#dialog').open) renderContent();
      if (view === 'feed' && scrollY >= 420 && !mini) {
        const head = $('#content .section-head');
        if (head) head.innerHTML = '<h2>Ball by ball</h2><button class="link-button" data-action="latest">New deliveries ↑</button>';
      }
      renderFloat();
      if (!mini && !document.hidden && scrollY < 420 && !recap) { visibleSeq = event.seq; save('krikbuzz.seen', visibleSeq); }
    } else if (event.type === 'commentary') {
      const ball = snap.balls.find(b => b.seq === event.ballSeq);
      if (ball) { ball.commentary = event.commentary; const node = $('#ball-' + event.ballSeq + ' p'); if (node) node.textContent = event.commentary; }
    } else if (event.type === 'leaderboard') { snap.leaderboard = event.leaderboard; renderSidebar(); if (view === 'predict') renderContent(); }
    else if (event.type === 'summary') {
      snap.summaries = [...snap.summaries.filter(s => s.innings !== event.summary.innings), event.summary];
      if (view === 'scorecard') renderContent();
    } else if (event.type === 'chat') {
      if (!messages.some(m => m.id === event.message.id)) messages = [...messages, event.message].slice(-70);
      renderChat();
    }
  };
  socket.onclose = () => {
    setLive(navigator.onLine ? 'Reconnecting' : 'Offline');
    resumeTimer = setTimeout(connect, retry + Math.random() * 250);
    retry = Math.min(8000, retry * 1.6);
  };
  socket.onerror = () => socket.close();
}

function setView(next) {
  if (mini) { open('/demo', '_blank', 'noopener'); return; }
  view = next;
  document.querySelectorAll('.nav-item[data-view]').forEach(btn => btn.dataset.view === view ? btn.setAttribute('aria-current', 'page') : btn.removeAttribute('aria-current'));
  renderContent();
}
const dialog = $('#dialog');
let authMode = 'login', resumeAction = null;
function showDialog(markup) {
  dialog.innerHTML = markup;
  if (!dialog.open) dialog.showModal();
}
function authDialog(mode = 'login') {
  authMode = mode;
  if (user) return showDialog('<div class="section-head"><h2>' + e(user.name) + '</h2><button class="icon-button" data-action="close">×</button></div><div class="dialog-body"><p class="small">' + e(user.email) + '</p><div class="dialog-buttons"><button class="button" data-action="notifications">Wicket alerts</button><button class="button" data-action="logout">Sign out</button></div></div>');
  showDialog('<div class="section-head"><h2>' + (mode === 'login' ? 'Sign in' : 'Create account') + '</h2><button class="icon-button" aria-label="Close" data-action="close">×</button></div><form class="dialog-body" data-form="auth">' +
    (mode === 'signup' ? '<label>Name<input name="name" maxlength="40" autocomplete="name" required></label>' : '') +
    '<label>Email<input name="email" type="email" autocomplete="email" required></label><label>Password<input name="password" type="password" minlength="8" maxlength="160" autocomplete="' + (mode === 'login' ? 'current-password' : 'new-password') + '" required></label><p class="field-error" role="alert"></p><div class="dialog-buttons"><button class="link-button" type="button" data-action="auth-toggle">' + (mode === 'login' ? 'Create account' : 'I have an account') + '</button><button class="button primary">' + (mode === 'login' ? 'Sign in' : 'Sign up') + '</button></div></form>');
}
const speech = window.SpeechRecognition ?? window.webkitSpeechRecognition;
function showAsk() {
  showDialog('<div class="section-head"><h2>✧ Ask the match</h2><button class="icon-button" aria-label="Close" data-action="close">×</button></div><div class="dialog-body"><form data-form="ask"><label>Question<input name="question" maxlength="300" placeholder="Who is the top scorer?" required value="' + e(questionDraft) + '"></label><div class="row">' +
    (speech ? '<button class="button" type="button" data-action="voice">Dictate</button>' : '') + '<button class="button primary"' + (askBusy ? ' disabled' : '') + '>' + (askBusy ? 'Asking…' : 'Ask') + '</button></div></form><div aria-live="polite">' +
    (answer ? '<div class="answer"><p>' + e(answer.answer) + '</p>' + (answer.seq != null ? '<small>Through ball #' + answer.seq + '</small>' : '') + '</div>' : '') + '</div></div>');
}
async function makePick(data) {
  try {
    const { prediction } = await matchApi('predictions', { method: 'POST', data });
    picks = [prediction, ...picks]; predictionError = ''; notice('Prediction saved');
  } catch (error) { predictionError = error.message; }
  renderSidebar();
  if (view === 'predict') renderContent();
}
async function showRecap(since = visibleSeq, override = false) {
  const end = snap.seq;
  if (!since || since >= end) { notice('You’re up to date'); return; }
  const earlier = snap.balls.find(b => b.seq === since);
  const response = await matchApi('balls?since=' + since + '&until=' + end);
  const { balls } = response;
  if (!balls.length) return;
  const last = balls.at(-1);
  const runs = balls.reduce((sum, b) => sum + b.runs, 0);
  const wickets = balls.filter(b => b.wicket).length;
  const transitions = balls.filter(b => b.ended).map(b => b.result?.text || b.score.team + ' innings ended');
  recap = { first: balls[0].seq, text: balls.length + ' deliveries · ' + runs + ' runs · ' + wickets + ' wickets. ' +
    (transitions.length ? transitions.join('. ') + '. ' : '') + (earlier ? 'Previously ' + scoreText(earlier.score) + '. ' : '') +
    'Latest: ' + last.score.team + ' ' + scoreText(last.score) + '.' };
  if (override) notice('You’re live again');
  renderContent();
}
async function popScore() {
  try {
    if (!window.documentPictureInPicture) throw new Error();
    popout = await window.documentPictureInPicture.requestWindow({ width: 365, height: expanded ? 400 : 58 });
    const doc = popout.document;
    const style = doc.createElement('link');
    style.rel = 'stylesheet'; style.href = new URL('/style.css', location.href).href;
    doc.head.append(style);
    doc.title = 'Krikbuzz score';
    doc.body.classList.add('float-mini');
    doc.body.innerHTML = '<div id="float-root" class="float-root"></div>';
    doc.addEventListener('click', click);
    doc.addEventListener('input', inputChanged);
    doc.addEventListener('change', inputChanged);
    popout.addEventListener('pagehide', () => { popout = null; renderFloat(true); }, { once: true });
    renderFloat(true);
  } catch { open('/mini', 'krikbuzz-score', 'popup,width=370,height=400'); }
}

async function click(event) {
  const button = event.target.closest('button');
  if (!button || button.disabled) return;
  if (button.dataset.view) return setView(button.dataset.view);
  const action = button.dataset.action;
  switch (action) {
    case 'ask': return showAsk();
    case 'close': return dialog.close();
    case 'auth-toggle': return authDialog(authMode === 'login' ? 'signup' : 'login');
    case 'logout':
      try { await api('/api/auth/logout', { method: 'POST' }); } catch {}
      token = ''; user = null; picks = [];
      renderAccount(); dialog.close(); renderSidebar(true); renderContent(); return;
    case 'predict': {
      const data = { innings: Number(button.dataset.innings), over: Number(button.dataset.over), bucket: button.dataset.bucket };
      if (!user) { resumeAction = () => makePick(data); return authDialog(); }
      return makePick(data);
    }
    case 'recap': return showRecap(feedSince || Math.max(0, snap.seq - 12)).catch(error => notice(error.message));
    case 'dismiss-recap': recap = null; visibleSeq = snap.seq; save('krikbuzz.seen', visibleSeq); return renderContent();
    case 'latest': feedSince = null; window.scrollTo({ top: 0 }); return renderContent();
    case 'missed': {
      const seq = Number(button.dataset.seq);
      if (!snap.balls.some(b => b.seq === seq)) {
        const result = await matchApi('balls?since=' + (seq - 1) + '&until=' + snap.seq);
        snap.balls = result.balls.reverse();
        feedSince = seq - 1;
      }
      setView('feed'); $('#ball-' + seq)?.scrollIntoView({ block: 'center' }); return;
    }
    case 'older': {
      const before = snap.balls.at(-1)?.seq;
      if (!before || before <= 1) return notice('You’ve reached the first delivery');
      const result = await matchApi('balls?since=' + Math.max(0, before - 26) + '&until=' + (before - 1));
      feedSince = Math.max(0, before - 26) || 1;
      snap.balls = [...snap.balls, ...result.balls.reverse()];
      return renderContent();
    }
    case 'expand':
      expanded = !expanded;
      if (popout) { try { popout.resizeTo(365, expanded ? 405 : 58); } catch {} }
      renderFloat(true);
      (popout?.document ?? document).querySelector('#float-root [data-action="expand"]')?.focus({ preventScroll:true });
      return;
    case 'widget-settings': settings = !settings; return renderFloat(true);
    case 'reset-widget': Object.assign(prefs, initialPrefs, { pinned: true }); storePrefs(); return renderFloat(true);
    case 'unpin': prefs.pinned = false; settings = false; expanded = false; storePrefs(); if (mini) close(); if (popout) popout.close(); return renderFloat(true);
    case 'popout': return popScore();
    case 'player':
      prefs.player = { name: button.dataset.player, fixture: snap.score.fixture };
      prefs.pinned = true; expanded = true; storePrefs(); renderFloat(true); return notice('Player pinned');
    case 'unplayer': delete prefs.player; storePrefs(); return renderFloat(true);
    case 'notifications': {
      if (!('Notification' in window) || !navigator.serviceWorker) return notice('Notifications are unavailable in this browser');
      if (read('krikbuzz.wickets', false)) {
        const registration = await navigator.serviceWorker.ready;
        const subscription = await registration.pushManager?.getSubscription();
        if (subscription) {
          await api('/api/push/subscription', { method: 'DELETE', data: { endpoint: subscription.endpoint } });
          await subscription.unsubscribe();
        }
        save('krikbuzz.wickets', false);
        return notice('Wicket alerts off');
      }
      if (await Notification.requestPermission() !== 'granted') return notice('Notification permission was declined');
      if (pushKey) {
        const registration = await navigator.serviceWorker.ready;
        const bytes = Uint8Array.from(atob(pushKey.replace(/-/g, '+').replace(/_/g, '/')), ch => ch.charCodeAt(0));
        const sub = await registration.pushManager.getSubscription() ?? await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes });
        await api('/api/push/subscription', { method: 'POST', data: sub.toJSON() });
      }
      save('krikbuzz.wickets', true);
      return notice(pushKey ? 'Wicket alerts on' : 'Wicket alerts on while match is open');
    }
    case 'voice': {
      if (!speech) return;
      const recognition = new speech();
      recognition.lang = 'en-IN';
      recognition.onresult = result => { questionDraft = result.results[0][0].transcript; showAsk(); };
      recognition.onerror = () => notice('Dictation unavailable');
      recognition.start(); return;
    }
  }
}
document.addEventListener('click', event => { click(event).catch(error => notice(error.message)); });
$('#pin-top').addEventListener('click', () => { prefs.pinned = !prefs.pinned; storePrefs(); renderFloat(true); });
$('#account').addEventListener('click', () => { resumeAction = null; authDialog(); });
function inputChanged(event) {
  const { target } = event;
  if (target.closest('[data-form="chat"]')) chatDraft = target.value;
  if (target.name === 'question') questionDraft = target.value;
  if (target.hasAttribute('data-pick-target')) { pickKey = target.value; predictionError = ''; renderSidebar(); if (view === 'predict') renderContent(); }
  const key = target.dataset.pref;
  if (!key) return;
  prefs[key] = target.type === 'checkbox' ? target.checked : target.type === 'range' ? Number(target.value) : target.value;
  storePrefs();
  if (key === 'alpha') {
    styleWidget($('#float-root'));
    const remote = popout?.document.querySelector('#float-root'); if (remote) styleWidget(remote);
  } else if (event.type === 'change') renderFloat(true);
}
document.addEventListener('input', inputChanged);
document.addEventListener('change', inputChanged);
let drag;
$('#float-root').addEventListener('pointerdown', event => {
  if (!event.target.closest('.float-pill') || mini) return;
  drag = { x: event.clientX, y: event.clientY };
});
window.addEventListener('pointerup', event => {
  if (!drag) return;
  const moved = Math.hypot(event.clientX - drag.x, event.clientY - drag.y) > 20;
  drag = null;
  if (!moved) return;
  prefs.corner = (event.clientY < innerHeight / 2 ? 'top' : 'bottom') + '-' + (event.clientX < innerWidth / 2 ? 'left' : 'right');
  storePrefs(); renderFloat(true);
});

document.addEventListener('submit', async event => {
  const form = event.target;
  if (!form.dataset.form) return;
  event.preventDefault();
  const data = Object.fromEntries(new FormData(form));
  switch (form.dataset.form) {
    case 'auth':
      try {
        const output = await api('/api/auth/' + authMode, { method: 'POST', data });
        ({ token, user } = output);
        renderAccount(); dialog.close(); renderSidebar(true); renderContent(); getHistory();
        const fn = resumeAction; resumeAction = null; if (fn) fn();
      } catch (error) { form.querySelector('.field-error').textContent = error.message; }
      break;
    case 'chat':
      chatDraft = data.text;
      if (!user) { resumeAction = () => form.isConnected && form.querySelector('input').focus(); authDialog(); return; }
      try { await matchApi('chat', { method: 'POST', data }); chatDraft = ''; chatError = ''; document.querySelectorAll('.composer input').forEach(input => { input.value = ''; }); }
      catch (error) { chatError = error.message; }
      renderChat(); break;
    case 'ask':
      questionDraft = data.question; askBusy = true; showAsk();
      try { answer = await matchApi('ask', { method: 'POST', data }); }
      catch (error) { answer = { answer: error.message }; }
      askBusy = false; if (dialog.open && dialog.querySelector('[data-form="ask"]')) showAsk();
      break;
  }
});

window.addEventListener('online', () => { setLive('Reconnecting'); if (snap) connect(); else start(); });
window.addEventListener('offline', () => { setLive('Offline'); ws?.close(); });
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && snap && !mini && snap.seq > visibleSeq + 2 && visibleSeq) showRecap(visibleSeq, true).catch(() => {});
});
async function start() {
  try {
    snap = await matchApi('snapshot');
    if (!mini) api('/api/push/key').then(response => { pushKey = response.key; }).catch(() => {});
    initialLoading = false;
    if (snap.cached || !navigator.onLine) setLive('Offline');
    renderScore(); renderContent(); renderSidebar(true); renderFloat(true);
    if (snap.cached && snap.balls[0]) notice('Saved score · ' + new Date(snap.balls[0].at).toLocaleTimeString());
    if (!mini) api('/api/auth/session').then(data => { user = data.user; renderAccount(); renderSidebar(true); renderContent(); getHistory(); }).catch(() => {});
    if (!mini && visibleSeq && snap.seq > visibleSeq + 2) showRecap(visibleSeq).catch(() => {});
    if (!mini && !visibleSeq) { visibleSeq = snap.seq; save('krikbuzz.seen', visibleSeq); }
    connect();
  } catch {
    if (initialLoading) $('#content').innerHTML = '<div class="panel empty">The match is unavailable. Reconnecting…</div>';
    setLive(navigator.onLine ? 'Reconnecting' : 'Offline');
    setTimeout(start, 2500);
  }
}
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
start();
