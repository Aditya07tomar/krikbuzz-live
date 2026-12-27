const id = new URLSearchParams(location.search).get('match');
const usable = /^espn-\d+-\d+$/.test(id ?? '') && location.pathname === '/';
const $ = selector => document.querySelector(selector);
const safe = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const dialog = $('#fan-dialog');
let user, stream, retry, state, loading = true, retrieving = false, problem = '', askAnswer = '', draft = '', question = '', ownedView = 'replay', exhausted = false;
let resumeSubmit;
let seen = 0;
try { seen = Number(localStorage.getItem('krikbuzz.last.' + id)) || 0; } catch {}
let recap = '';
const deliveries = new Map();
const chat = new Map();
const categories = { replay: 'Replay', predictions: 'Predict', chat: 'Chat', ask: 'Ask' };
const recognition = window.SpeechRecognition ?? window.webkitSpeechRecognition;

async function api(path, data) {
  const response = await fetch(path, data === undefined ? {} : {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data)
  });
  const payload = await response.json();
  if (!response.ok) throw Object.assign(new Error(payload.error || 'Something went wrong.'), { status: response.status });
  return payload;
}
const match = (action, data) => api('/api/matches/' + id + '/' + action, data);

function balls(rows) { for (const item of rows) deliveries.set(item.seq, item); }
function ordered() { return [...deliveries.values()].sort((a,b) => b.seq - a.seq); }
function scorecardAction() {
  return '<a class="link-button" href="#player-scorecard">Scorecard ↓</a>';
}
function replay() {
  const rows = ordered();
  if (!rows.length) return '<p class="empty">' + (loading ? 'Loading recorded deliveries…' : 'No deliveries are available for this fixture yet.') + '</p>';
  let innings;
  const highlights = (state?.highlights ?? []).map(item => '<details class="fan-inner"><summary class="small">Innings ' +
    item.innings + ' highlights</summary><ul>' + item.highlights.map(line => '<li>' + safe(line) + '</li>').join('') + '</ul></details>').join('');
  return highlights + (recap ? '<div class="section-head small">' + safe(recap) + '<button class="link-button" data-action="dismiss-recap">Dismiss</button></div>' : '') + rows.map(ball => {
    const label = ball.innings !== innings ? '<div class="fan-innings">Innings ' + ball.innings + ' · ' + safe(ball.team) + '</div>' : '';
    innings = ball.innings;
    return label + '<article class="delivery"><span class="small mono fan-over">' + safe(ball.position) + '</span><span class="chip big mono ' +
      (ball.wicket ? 'wicket' : ball.event === '4' ? 'four' : ball.event === '6' ? 'six' : '') + '">' + safe(ball.event === '0' ? '•' : ball.event) +
      '</span><div><strong>' + safe(ball.bowler) + ' to ' + safe(ball.batter) + '</strong><p>' + safe(ball.commentary) +
      (ball.total === null ? '' : ' · ' + safe(ball.team) + ' ' + ball.total + '/' + (ball.wickets ?? '–')) + '</p></div></article>';
  }).join('') + (exhausted ? '' : '<div class="section-head"><button class="link-button" data-action="earlier">Earlier deliveries</button></div>');
}
function predictions() {
  const target = state?.target;
  const picks = state?.predictions ?? [];
  const locked = target && picks.find(p => p.innings === target.innings && p.over === target.over);
  const leader = state?.leaderboard ?? [];
  return '<div class="fan-inner"><h3>' + (target ? 'Innings ' + target.innings + ' · Over ' + target.over : 'Predictions closed') + '</h3>' +
    (target ? '<p class="small">' + (locked ? 'Your pick is locked in' : 'How many runs in the over?') + '</p><div class="prediction-options">' +
      ['0-5','6-10','11+'].map(bucket => '<button class="pick' + (bucket === locked?.bucket ? ' chosen' : '') + '" data-action="pick" data-bucket="' +
      bucket + '"' + (locked ? ' disabled' : '') + '><strong class="mono">' + bucket + '</strong><small>runs</small></button>').join('') +
      '</div><p class="small">Exact 10 pts · Adjacent 3 pts</p>' : '') +
    '<div class="detail-toolbar"><h3>Leaderboard</h3></div>' +
    (leader.length ? '<ol class="leaders">' + leader.map(row => '<li><small>#' + row.rank + '</small><span>' +
      safe(row.name) + '</span><strong class="mono points">' + row.points + ' pts</strong></li>').join('') + '</ol>' :
      '<p class="small">Points appear after an over is settled.</p>') +
    (picks.length ? '<details><summary class="small">Your picks</summary><ul class="leaders">' + picks.map(p => '<li><small>' +
      p.innings + '.' + p.over + '</small><span>' + safe(p.bucket) + '</span><small>' + (p.void ? 'Void' : p.points == null ? 'Pending' : p.points + ' pts') +
      '</small></li>').join('') + '</ul></details>' : '') + '</div>';
}
function chatMarkup() {
  return '<div class="fan-inner fan-chat-controls"><div class="chat-messages" id="fan-chat-log" aria-label="Chat messages"></div>' +
    '<form class="composer" data-fan-form="chat"><input name="message" aria-label="Message" placeholder="Write a message…" maxlength="400" required value="' +
    safe(draft) + '"><button class="button primary">' + (user ? 'Send' : 'Sign in') + '</button></form></div>';
}
function showChat() {
  const log = $('#fan-chat-log');
  if (!log) return;
  const sticky = log.scrollHeight - log.scrollTop - log.clientHeight < 55;
  log.innerHTML = [...chat.values()].sort((a,b) => a.id-b.id).slice(-60).map(row => '<div class="chat-line"><strong>' + safe(row.name) + '</strong> ' +
    safe(row.text) + '</div>').join('') || '<p class="small">Start the conversation.</p>';
  if (sticky) log.scrollTop = log.scrollHeight;
}
function askMarkup() {
  return '<div class="fan-inner"><form class="composer" data-fan-form="ask"><input name="question" aria-label="Question" placeholder="Who is the top scorer?" maxlength="300" required value="' +
    safe(question) + '">' + (recognition ? '<button type="button" class="button" data-action="dictate">Dictate</button>' : '') +
    '<button type="submit" class="button primary">Ask</button></form><p class="fan-answer" id="fan-answer" aria-live="polite">' + safe(askAnswer) + '</p></div>';
}
function render() {
  const pane = $('#fan-panel');
  if (!usable || !pane) return;
  pane.hidden = false;
  pane.className = 'panel';
  pane.innerHTML = '<div class="row selected-row"><nav class="fan-nav" aria-label="Match activity">' +
    Object.entries(categories).map(([key,label]) => '<button type="button" data-fan-view="' + key + '" aria-pressed="' + (key === ownedView) + '">' +
    label + '</button>').join('') + '</nav><div style="padding-right:14px">' + scorecardAction() + '</div></div><div class="fan-content"></div>' +
    '<div class="fan-mode-status field-error" style="padding-inline:14px" role="status"></div>';
  panel();
}
function panel() {
  const root = $('.fan-content');
  if (!root) return;
  if (ownedView === 'chat' && root.querySelector('#fan-chat-log')) { showChat(); return; }
  if (ownedView === 'ask' && root.querySelector('#fan-answer')) return;
  root.innerHTML = { replay, predictions, chat: chatMarkup, ask: askMarkup }[ownedView]();
  const output = $('.fan-mode-status');
  if (output) output.textContent = problem;
  showChat();
}
function tell(error = '') {
  problem = error;
  const output = $('.fan-mode-status');
  if (output) output.textContent = error;
}
async function refresh(loadBalls = false) {
  if (retrieving) return;
  retrieving = true;
  try {
    const data = await match('fan');
    state = data;
    for (const message of data.messages) chat.set(message.id, message);
    if (loadBalls || !deliveries.size) {
      balls((await match('balls')).balls);
      if (seen && data.latest > seen) {
        const missed = (await match('balls?since=' + seen)).balls;
        if (missed.length >= 3) recap = 'Since your last visit · ' + missed.length + ' deliveries · ' +
          missed.filter(ball => ball.wicket).length + ' wickets';
      }
    }
    markSeen();
    loading = false;
    panel();
  } catch (error) { loading = false; tell(error.message); }
  finally { retrieving = false; }
}
function markSeen() {
  if (document.hidden || ownedView !== 'replay') return;
  const latest = ordered()[0]?.seq ?? 0;
  if (latest <= seen) return;
  seen = latest;
  try { localStorage.setItem('krikbuzz.last.' + id, String(seen)); } catch {}
}
function connect() {
  if (!usable || stream) return;
  const latest = ordered()[0]?.seq;
  const client = new EventSource('/api/matches/' + id + '/stream' + (latest ? '?since=' + latest : ''));
  stream = client;
  client.addEventListener('replay', event => { balls(JSON.parse(event.data).balls); panel(); });
  client.addEventListener('delivery', event => {
    const ball = JSON.parse(event.data);
    const first = !deliveries.has(ball.seq);
    balls([ball]);
    if (first && ball.wicket) window.dispatchEvent(new CustomEvent('krikbuzz-wicket', { detail: ball }));
    if (ownedView === 'replay') { panel(); markSeen(); }
  });
  client.addEventListener('fan-update', () => refresh(!deliveries.size));
  client.addEventListener('chat', event => {
    const row = JSON.parse(event.data);
    chat.set(row.id, row);
    showChat();
  });
  client.onopen = () => refresh(!deliveries.size);
  client.onerror = () => {
    client.close(); stream = null;
    clearTimeout(retry);
    retry = setTimeout(connect, 3500);
  };
}
function account() {
  $('#fan-account').textContent = user?.name ?? 'Sign in';
}
function authPanel(signup = false) {
  dialog.innerHTML = user ? '<div class="section-head"><h2>' + safe(user.name) + '</h2><button class="icon-button" data-action="close-fan" aria-label="Close">×</button></div>' +
    '<div class="dialog-body">' + (usable ? '<button class="button" data-action="alerts">Wicket alerts</button> ' : '') + '<button class="button" data-action="signout">Sign out</button><p id="fan-auth-error" class="field-error"></p></div>' :
    '<div class="section-head"><h2>' + (signup ? 'Create account' : 'Sign in') + '</h2><button class="icon-button" data-action="close-fan" aria-label="Close">×</button></div><form class="dialog-body" data-fan-form="' + (signup ? 'signup' : 'login') + '">' +
    (signup ? '<label>Name<input name="name" autocomplete="name" maxlength="40" required></label>' : '') +
    '<label>Email<input name="email" type="email" autocomplete="email" required></label><label>Password<input type="password" name="password" minlength="8" maxlength="160" autocomplete="' +
    (signup ? 'new-password' : 'current-password') + '" required></label><p class="field-error" id="fan-auth-error" role="status"></p><div class="dialog-buttons"><button type="button" class="link-button" data-action="' +
    (signup ? 'login-form' : 'signup-form') + '">' + (signup ? 'I have an account' : 'Create account') + '</button><button class="button primary">' + (signup ? 'Sign up' : 'Sign in') + '</button></div></form>';
  if (!dialog.open) dialog.showModal();
}
async function pick(payload) {
  try { state = await match('predictions', payload); tell(); panel(); }
  catch (error) { tell(error.message); if (error.status === 409) refresh(); }
}
async function postChat(message) {
  try {
    const saved = await match('chat', { text: message });
    chat.set(saved.message.id, saved.message);
    draft = '';
    const input = $('#fan-panel input[name="message"]');
    if (input) input.value = '';
    tell(); showChat();
  } catch (error) { tell(error.message); }
}
$('#fan-account').addEventListener('click', () => { resumeSubmit = null; authPanel(); });
document.addEventListener('click', async event => {
  const view = event.target.closest('[data-fan-view]')?.dataset.fanView;
  if (view) { ownedView = view; problem = ''; render(); return; }
  const action = event.target.closest('#fan-panel [data-action], #fan-dialog [data-action]')?.dataset.action;
  try {
    if (action === 'close-fan') dialog.close();
    if (action === 'signup-form') authPanel(true);
    if (action === 'login-form') authPanel();
    if (action === 'signout') { await api('/api/auth/logout', {}); user = null; dialog.close(); account(); render(); if (usable) refresh(); }
    if (action === 'pick' && state?.target) {
      const payload = { ...state.target, bucket: event.target.closest('[data-bucket]').dataset.bucket };
      if (user) pick(payload);
      else { resumeSubmit = () => pick(payload); authPanel(); }
    }
    if (action === 'dismiss-recap') { recap = ''; panel(); }
    if (action === 'alerts') {
      const output = $('#fan-auth-error');
      const { key } = await api('/api/push/key');
      if (!key || !('serviceWorker' in navigator) || !('Notification' in window)) {
        output.textContent = 'Background alerts are unavailable on this server or browser.';
        return;
      }
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') { output.textContent = 'Allow notifications to get wicket alerts.'; return; }
      const registration = await navigator.serviceWorker.ready;
      const encoded = key.replace(/-/g, '+').replace(/_/g, '/');
      const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
      const subscription = await registration.pushManager.getSubscription() ??
        await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes });
      await api('/api/push/subscription', { ...subscription.toJSON(), match: id });
      output.textContent = 'Wicket alerts enabled for this match.';
    }
    if (action === 'earlier') {
      const first = ordered().at(-1)?.seq;
      if (!first) return;
      const older = await match('balls?before=' + first);
      balls(older.balls);
      exhausted = older.balls.length < 45;
      panel();
    }
    if (action === 'dictate' && recognition) {
      const speech = new recognition();
      speech.lang = 'en-IN';
      speech.onresult = data => {
        question = data.results[0][0].transcript;
        const input = $('#fan-panel input[name="question"]');
        if (input) { input.value = question; input.focus(); }
      };
      speech.onerror = () => tell('Dictation is temporarily unavailable.');
      speech.start();
    }
  } catch (error) { const output = $('#fan-auth-error'); if (dialog.open && output) output.textContent = error.message; else tell(error.message); }
});
document.addEventListener('input', event => {
  if (event.target.matches('#fan-panel input[name="message"]')) draft = event.target.value;
  if (event.target.matches('#fan-panel input[name="question"]')) question = event.target.value;
});
document.addEventListener('submit', async event => {
  const type = event.target.dataset.fanForm;
  if (!type) return;
  event.preventDefault();
  const args = Object.fromEntries(new FormData(event.target));
  try {
    if (type === 'login' || type === 'signup') {
      user = (await api('/api/auth/' + type, args)).user;
      account(); dialog.close();
      if (usable) { render(); await refresh(); }
      const action = resumeSubmit; resumeSubmit = null; action?.();
    } else if (type === 'chat') {
      if (user) await postChat(args.message);
      else { resumeSubmit = () => postChat(args.message); authPanel(); }
    } else if (type === 'ask') {
      const output = $('#fan-answer');
      output.textContent = 'Checking the match…';
      askAnswer = (await match('ask', args)).answer;
      output.textContent = askAnswer;
      tell();
    }
  } catch (error) {
    const loginError = $('#fan-auth-error');
    if (loginError && dialog.open) loginError.textContent = error.message;
    else {
      if (type === 'ask') { askAnswer = error.message; const output = $('#fan-answer'); if (output) output.textContent = askAnswer; }
      else tell(error.message);
    }
  }
});
api('/api/auth/session').then(data => { user = data.user; account(); if (usable) refresh(); }).catch(() => {});
if (usable) { render(); refresh(true); connect(); }
window.addEventListener('pagehide', () => { stream?.close(); stream = null; clearTimeout(retry); });
window.addEventListener('pageshow', connect);
