import { apiFetch, eventFeed, useWebsocket, websocketURL } from './network.js';
import { ballChip, safe } from './broadcast.js';
import { icon } from './icons.js';
import { matchFromURL } from './match-links.js';
const id = matchFromURL(new URL(location.href));
const usable = Boolean(id) && location.pathname !== '/scores-widget';
const $ = selector => document.querySelector(selector);
const dialog = $('#fan-dialog');
let user, stream, retry, reconnects = 0, state, loading = true, retrieving = false, problem = '', draft = '', question = '', ownedView = 'predictions', exhausted = false;
let resumeSubmit, verifyEmail = '', codeEnds = 0, resendAt = 0, refreshSession, queuedRefresh = false, clockOffset = 0;
let seen = 0;
try { seen = Number(localStorage.getItem('krikbuzz.last.' + id)) || 0; } catch {}
let recap = '', filter = 'all', replayInnings = '', newest = 0;
const deliveries = new Map();
const chat = new Map();
const categories = { predictions: 'Predict', chat: 'Live Chat', ask: 'Ask AI' };
const filters = { all: 'All', wickets: 'Wickets', boundaries: 'Boundaries', milestones: 'Milestones' };
const buckets = ['0-5', '6-10', '11+'];
const emojis = { '🔥': 'Fire', '🏏': 'Cricket', '🤯': 'Mind blown', '👏': 'Applause' };
const prompts = { 'Turning point': 'What was the key turning point?', 'Win factors': 'What are the win probability factors?',
  'Bowler matchup': 'What are the bowler matchup stats?', 'Projected score': 'What is the projected score?' };
const recognition = window.SpeechRecognition ?? window.webkitSpeechRecognition;
const askHistory = [];
let asking = false, askError = '', failedQuestion = '', rateUntil = 0, speech, recording = false, verificationDelivery = 'email';

async function api(path, data) {
  const options = data === undefined ? {} : {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data)
  };
  let response = await apiFetch(path, options);
  if (response.status === 401 && (path.startsWith('/api/matches/') || path === '/api/auth/session') &&
      await restoreSession()) response = await apiFetch(path, options);
  const payload = await response.json();
  if (!response.ok) throw Object.assign(new Error(payload.error || 'Something went wrong.'), { status: response.status, retryAfter: Number(response.headers.get('retry-after')) || 0 });
  return payload;
}
async function restoreSession() {
  if (!refreshSession) {
    const renew = async () => {
      const existing = await apiFetch('/api/auth/session');
      if (existing.ok) return true;
      const response = await apiFetch('/api/auth/refresh', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      return response.ok;
    };
    refreshSession = (navigator.locks ? navigator.locks.request('krikbuzz-session', renew) : renew()).catch(() => false)
      .finally(() => { refreshSession = null; });
  }
  return refreshSession;
}
const match = (action, data) => api('/api/matches/' + id + '/' + action, data);

function balls(rows) { for (const item of rows) deliveries.set(item.seq, item); }
function ordered() { return [...deliveries.values()].sort((a,b) => b.seq - a.seq); }
function renderReplay() {
  const root = $('#match-commentary');
  if (!root) return;
  const rows = ordered();
  const innings = [...new Map(rows.map(ball => [ball.innings, ball.team]))].sort(([a], [b]) => a - b);
  const controls = '<div class="replay-controls">' + Object.entries(filters).map(([key, name]) =>
    '<button class="filter-button" data-replay-filter="' + key + '" aria-pressed="' + (filter === key) + '">' + name + '</button>').join('') +
    (innings.length > 1 ? '<select aria-label="Filter by innings" id="replay-innings"><option value="">All innings</option>' +
      innings.map(([num, name]) => '<option value="' + num + '"' + (String(num) === replayInnings ? ' selected' : '') +
        '>Innings ' + num + ' · ' + safe(name) + '</option>').join('') + '</select>' : '') + '</div>';
  const highlights = (state?.highlights ?? []).map(item => '<details class="fan-inner"><summary class="small">Innings ' +
    item.innings + ' highlights</summary><ul>' + item.highlights.map(line => '<li>' + safe(line) + '</li>').join('') + '</ul></details>').join('');
  const chosen = rows.filter(ball => (!replayInnings || String(ball.innings) === replayInnings) &&
    (filter === 'all' || filter === 'wickets' && ball.wicket || filter === 'boundaries' && (ball.boundary || ['4','6'].includes(ball.event)) ||
      filter === 'milestones' && ball.milestone));
  const summaries = new Map((state?.groups ?? []).filter(over => over.complete).map(over => [over.innings + '.' + over.over, over]));
  let previousInnings, previousOver;
  const content = chosen.map(ball => {
    const label = previousInnings === ball.innings ? '' : '<div class="fan-innings">Innings ' + ball.innings + ' · ' + safe(ball.team) + '</div>';
    const key = ball.innings + '.' + ball.over;
    const summary = summaries.get(key);
    const heading = previousOver === key ? '' : '<div class="over-heading"><span>' +
      (summary ? 'End of over ' : 'Over ') + ball.over + '</span>' +
      (summary ? '<span>' + safe(summary.runs ?? '–') + ' runs · ' + safe(summary.score ?? '–') + '</span>' : '') + '</div>';
    previousInnings = ball.innings;
    previousOver = key;
    const matchup = ball.bowler && ball.batter ? safe(ball.bowler) + ' to ' + safe(ball.batter) : 'Delivery ' + safe(ball.position);
    return label + heading + '<article class="delivery' + (ball.seq === newest ? ' new-ball' : '') +
      '"><span class="small mono fan-over">' + safe(ball.position) + '</span>' + ballChip(ball) + '<div><strong>' + matchup +
      '</strong><p>' + safe(ball.commentary) + '</p></div>' +
      (ball.total == null ? '' : '<span class="ball-score">' + safe(ball.total) + '/' + safe(ball.wickets ?? '–') + '</span>') + '</article>';
  }).join('');
  root.innerHTML = controls + highlights + (recap ? '<div class="section-head small">' + safe(recap) +
    '<button class="link-button" data-action="dismiss-recap">Dismiss</button></div>' : '') + (content ||
    '<p class="empty">' + (loading ? 'Loading recorded deliveries…' : rows.length ? 'No deliveries match this filter.' :
      problem ? 'Commentary is temporarily unavailable.' : 'No deliveries recorded yet.') + '</p>') +
    (!rows.length || exhausted ? '' : '<div class="section-head"><button class="link-button" data-action="earlier">Earlier deliveries</button></div>');
}
function predictions() {
  const target = state?.target;
  const picks = state?.predictions ?? [];
  const locked = target && picks.find(pick => pick.innings === target.innings && pick.over === target.over);
  const votes = state?.votes ?? {};
  const voteCount = Object.values(votes).reduce((total, value) => total + value, 0);
  const leader = state?.leaderboard ?? [];
  return '<div class="fan-inner"><h3>' + (target ? 'Innings ' + target.innings + ' · Over ' + target.over :
    loading ? 'Loading predictions…' : 'Predictions closed') + '</h3>' +
    (target ? '<div class="prediction-stat"><span>' + (locked ? 'Pick submitted' : 'How many runs in the over?') +
      '</span><span class="lock-state"></span></div><div class="lock-bar" aria-hidden="true"><i></i></div><div class="prediction-options">' +
      buckets.map(bucket => {
        const share = locked && voteCount ? Math.round((votes[bucket] ?? 0) / voteCount * 100) : 0;
        return '<button class="pick' + (bucket === locked?.bucket ? ' chosen' : '') + '" data-action="pick" data-bucket="' +
          bucket + '"' + (locked ? ' disabled' : '') + '><strong class="mono">' + bucket.replace('-', '–') +
          '</strong><small>' + (locked ? share + '%' : 'runs') + '</small>' +
          (locked ? '<i class="vote-fill" style="--share:' + share + '%"></i>' : '') + '</button>';
      }).join('') + '</div><p class="small">Exact 10 pts · Adjacent 3 pts</p>' : '') +
    (user ? '<div class="prediction-stat"><span>Your points <strong>' + (state?.points ?? 0) + '</strong></span><span>Streak <strong>' +
      (state?.streak ?? 0) + '</strong></span></div>' : '') +
    '<div class="detail-toolbar"><h3>Leaderboard</h3></div>' +
    (leader.length ? '<ol class="leaders">' + leader.slice(0, 5).map(row => '<li><small>#' + row.rank + '</small><span>' +
      safe(row.name) + '</span><strong class="mono points">' + row.points + ' pts</strong></li>').join('') + '</ol>' :
      '<p class="small">Points appear after an over is settled.</p>') +
    (picks.length ? '<details><summary class="small">Your picks</summary><ul class="leaders">' + picks.map(p => '<li><small>' +
      p.innings + '.' + p.over + '</small><span>' + safe(p.bucket) + '</span><small>' + (p.void ? 'Void' : p.points == null ? 'Pending' : p.points + ' pts') +
      '</small></li>').join('') + '</ul></details>' : '') + '</div>';
}
function updateCountdown() {
  const label = $('.lock-state');
  if (!label) return;
  const remaining = Math.max(0, Math.ceil((state?.locksAt - Date.now() - clockOffset) / 1000));
  label.textContent = remaining ? Math.floor(remaining / 60) + ':' + String(remaining % 60).padStart(2, '0') + ' to start' : 'Locks on first ball';
  const preceding = state?.telemetry;
  const progress = remaining ? Math.max(0, 100 - remaining * 100 / 120) :
    preceding && preceding.innings === state?.target?.innings ? 100 * (preceding.completed ? 6 : preceding.legalBalls % 6) / 6 : 0;
  $('.lock-bar i')?.style.setProperty('--progress', progress + '%');
}
function reactionMarkup() {
  return Object.entries(emojis).map(([emoji, label]) => '<button class="reaction" data-action="react" aria-label="' + label +
    '" data-emoji="' + emoji + '">' + emoji + ' <span>' + (state?.reactions?.[emoji] ?? 0) + '</span></button>').join('');
}
function chatMarkup() {
  return '<div class="fan-inner fan-chat-controls"><div class="chat-messages" id="fan-chat-log" aria-label="Chat messages"></div>' +
    '<div class="reactions">' + reactionMarkup() + '</div>' +
    (user ? '<form class="composer" data-fan-form="chat"><input name="message" aria-label="Message" placeholder="Write a message…" maxlength="300" required value="' +
      safe(draft) + '"><button class="button primary">Send</button></form>' : '<button class="button" data-action="join">Sign in to join chat</button>') + '</div>';
}
function showChat() {
  const log = $('#fan-chat-log');
  if (!log) return;
  const sticky = log.scrollHeight - log.scrollTop - log.clientHeight < 55;
  log.innerHTML = [...chat.values()].sort((a,b) => a.id-b.id).slice(-60).map(row => {
    const initials = String(row.name).split(/\s+/).slice(0, 2).map(part => part.charAt(0)).join('').toUpperCase();
    const date = new Date(row.at ?? row.createdAt ?? row.created);
    const time = Number.isNaN(date.valueOf()) ? '' : '<time class="chat-time" datetime="' + date.toISOString() + '">' +
      safe(date.toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'})) + '</time>';
    return '<div class="chat-line"><span class="avatar-dot" aria-hidden="true">' + safe(initials) + '</span><div><strong>' + safe(row.name) +
      '</strong> ' + time + '<div>' + safe(row.text) + '</div></div></div>';
  }).join('') || '<p class="small">Start the conversation.</p>';
  if (sticky) log.scrollTop = log.scrollHeight;
}
function askMarkup() {
  return '<div class="fan-inner ask-panel"><div class="quick-asks">' + Object.entries(prompts).map(([label, prompt]) =>
    '<button class="quick-ask" data-action="ask-prompt" data-question="' + safe(prompt) + '">' + label + '</button>').join('') +
    '</div><div class="ask-thread" id="fan-answer" role="log" aria-label="Match questions" aria-live="polite"></div>' +
    '<div class="ask-footer"><form class="ask-form" data-fan-form="ask" novalidate>' +
    '<input name="question" aria-label="Question" aria-describedby="ask-status" placeholder="Ask about this match…" maxlength="250" value="' +
    safe(question) + '">' + (recognition ? '<button type="button" class="button quiet ask-mic" data-action="dictate" aria-label="Dictate a question" aria-pressed="false">' +
    icon('mic') + '</button>' : '') + '<button type="submit" class="button primary">Ask</button></form>' +
    '<div id="ask-status" class="ask-status" role="status"></div></div></div>';
}
function updateAsk() {
  const thread = $('#fan-answer');
  if (!thread) return;
  thread.innerHTML = askHistory.map(entry => '<article class="ask-exchange"><p class="ask-question">' + safe(entry.question) +
    '</p>' + (entry.answer ? '<div class="ask-answer">' + entry.answer.split('\n').filter(Boolean).map(line =>
      '<p>' + safe(line.replace(/^[-•]\s*/, '')) + '</p>').join('') + '</div>' : asking ? '<p class="ask-thinking">Checking the match…</p>' : '') +
    '</article>').join('');
  thread.scrollTop = thread.scrollHeight;
  const status = $('#ask-status');
  const waiting = Math.max(0, Math.ceil((rateUntil - Date.now()) / 1000));
  status.textContent = waiting ? 'Try again in ' + waiting + 's.' : askError;
  if (!waiting && failedQuestion && askError) {
    const retryButton = document.createElement('button');
    retryButton.type = 'button';
    retryButton.className = 'link-button';
    retryButton.dataset.action = 'ask-retry';
    retryButton.textContent = 'Retry';
    status.append(' ', retryButton);
  }
  if (!waiting && !askError && !user) {
    const signin = document.createElement('button');
    signin.type = 'button';
    signin.className = 'link-button';
    signin.dataset.action = 'join';
    signin.textContent = 'Sign in to ask match questions';
    status.append(signin);
  }
  document.querySelectorAll('.quick-ask,.ask-form button[type="submit"]').forEach(button => { button.disabled = asking || waiting > 0; });
  const mic = $('.ask-mic');
  if (mic) {
    mic.setAttribute('aria-pressed', String(recording));
    mic.setAttribute('aria-label', recording ? 'Stop dictation' : 'Dictate a question');
  }
}
function render() {
  const pane = $('#fan-panel');
  if (!usable || !pane) return;
  pane.hidden = false;
  pane.className = 'panel';
  pane.innerHTML = '<nav class="fan-nav" aria-label="Match activity">' +
    Object.entries(categories).map(([key,label]) => '<button type="button" data-fan-view="' + key + '" aria-pressed="' + (key === ownedView) + '">' +
    label + '</button>').join('') + '</nav><div class="fan-content"></div><div class="fan-mode-status field-error" role="status"></div>';
  panel();
}
function panel() {
  const root = $('.fan-content');
  if (!root) return;
  if (ownedView === 'chat' && root.querySelector('#fan-chat-log')) {
    showChat();
    root.querySelectorAll('[data-emoji]').forEach(button => { button.lastElementChild.textContent = state?.reactions?.[button.dataset.emoji] ?? 0; });
    return;
  }
  if (ownedView === 'ask' && root.querySelector('#fan-answer')) return;
  root.innerHTML = { predictions, chat: chatMarkup, ask: askMarkup }[ownedView]();
  const output = $('.fan-mode-status');
  if (output) output.textContent = problem;
  showChat();
  if (ownedView === 'ask') updateAsk();
  updateCountdown();
}
function applySnapshot(next, live = false) {
  if (Number.isFinite(next.serverTime)) clockOffset = next.serverTime - Date.now();
  const first = next.latest > (state?.latest ?? 0) ? next.telemetry : null;
  const current = next.latest >= (state?.latest ?? 0);
  balls((next.balls ?? []).filter(ball => current || !deliveries.has(ball.seq)));
  if (current) state = { ...state, ...next };
  if (live && first) newest = first.seq;
  window.dispatchEvent(new CustomEvent('match-telemetry', { detail: state }));
  renderReplay();
  if (live && first) {
    window.dispatchEvent(new CustomEvent('match-ball', { detail: first }));
    window.setTimeout(() => { if (newest === first.seq) newest = 0; }, 1300);
  }
}
async function askQuestion(value) {
  if (asking || Date.now() < rateUntil) return;
  question = String(value ?? '').trim();
  const input = $('.ask-form input');
  if (input) { input.value = question; input.removeAttribute('aria-invalid'); }
  failedQuestion = '';
  askError = '';
  if (question.length < 2 || question.length > 250) {
    askError = 'Enter a question between 2 and 250 characters.';
    input?.setAttribute('aria-invalid','true');
    input?.focus();
    updateAsk();
    return;
  }
  const submitted = question;
  if (!user) {
    resumeSubmit = () => askQuestion(submitted);
    authPanel();
    return;
  }
  const entry = { question: submitted, answer: '' };
  askHistory.push(entry);
  if (askHistory.length > 30) askHistory.shift();
  asking = true;
  updateAsk();
  try {
    entry.answer = (await match('ask', { question: submitted })).answer;
    if (question === submitted) {
      question = '';
      if ($('.ask-form input')) $('.ask-form input').value = '';
    }
  } catch (error) {
    askHistory.splice(askHistory.indexOf(entry), 1);
    failedQuestion = submitted;
    if (error.status === 429) rateUntil = Date.now() + (error.retryAfter || 60) * 1000;
    if (error.status === 401) {
      user = null;
      account();
      failedQuestion = '';
      askError = 'Sign in to ask match questions.';
      resumeSubmit = () => askQuestion(submitted);
      authPanel();
    } else askError = error.status ? error.message : 'The connection dropped. Try again.';
  } finally {
    asking = false;
    updateAsk();
  }
}
function dictate() {
  if (!recognition) return;
  if (speech) { speech.stop(); return; }
  const session = new recognition();
  speech = session;
  session.lang = document.documentElement.lang || 'en';
  session.onstart = () => { recording = true; askError = ''; updateAsk(); };
  session.onresult = event => {
    question = String(event.results[0][0].transcript).trim().slice(0, 250);
    const input = $('.ask-form input');
    if (input) { input.value = question; input.focus(); }
  };
  session.onerror = event => {
    if (event.error !== 'aborted') askError = 'Dictation is unavailable. You can type your question.';
    recording = false;
    speech = null;
    updateAsk();
  };
  session.onend = () => { recording = false; speech = null; updateAsk(); };
  try { session.start(); }
  catch {
    speech = null;
    recording = false;
    askError = 'Dictation could not start.';
    updateAsk();
  }
}
function tell(error = '') {
  problem = error;
  const output = $('.fan-mode-status');
  if (output) output.textContent = error;
}
async function refresh(loadBalls = false) {
  if (retrieving) { queuedRefresh = true; return; }
  retrieving = true;
  try {
    const data = await match('fan');
    const lastVisit = seen;
    for (const message of data.messages) chat.set(message.id, message);
    loading = false;
    applySnapshot(data);
    if (loadBalls) {
      if (lastVisit && data.latest > lastVisit) {
        const missed = (await match('balls?since=' + lastVisit)).balls;
        if (missed.length >= 3) recap = 'Since your last visit · ' + missed.length + ' deliveries · ' +
          missed.filter(ball => ball.wicket).length + ' wickets';
      }
    }
    markSeen();
    loading = false;
    panel();
    renderReplay();
  } catch (error) { loading = false; tell(error.message); renderReplay(); }
  finally {
    retrieving = false;
    if (queuedRefresh) {
      queuedRefresh = false;
      void refresh();
    }
  }
}
function markSeen() {
  if (document.hidden || $('#match-commentary')?.hidden) return;
  const latest = ordered()[0]?.seq ?? 0;
  if (latest <= seen) return;
  seen = latest;
  try { localStorage.setItem('krikbuzz.last.' + id, String(seen)); } catch {}
}
let socketFallbackUntil = 0;
function receive(kind, data) {
  if (kind === 'replay' || kind === 'snapshot') {
    const replay = kind === 'replay';
    window.dispatchEvent(new CustomEvent('match-deliveries', { detail: { snapshot: data, replay } }));
    applySnapshot(data, !replay);
    markSeen();
  } else if (kind === 'delivery') {
    if (deliveries.has(data.seq)) { balls([data]); renderReplay(); }
  } else if (kind === 'fan-update') {
    refresh(!deliveries.size);
  } else if (kind === 'chat') {
    chat.set(data.id, data);
    showChat();
  } else if (kind === 'reactions' && state) {
    state.reactions = data;
    panel();
  }
}
function reconnect(client, fallback = false) {
  if (stream !== client) return;
  stream = null;
  client.close();
  if (fallback) socketFallbackUntil = Date.now() + 60000;
  clearTimeout(retry);
  retry = setTimeout(connect, Math.min(30000, 1500 * 2 ** reconnects++) + Math.random() * 600);
}
function connect() {
  if (!usable || stream) return;
  const latest = ordered()[0]?.seq ?? 0;
  if (useWebsocket && Date.now() >= socketFallbackUntil) {
    const client = new WebSocket(websocketURL('/ws?matchId=' + id + '&since=' + latest));
    stream = client;
    let ready = false;
    const startup = setTimeout(() => reconnect(client, true), 12000);
    client.addEventListener('message', event => {
      const packet = JSON.parse(event.data);
      if (packet.type === 'ready') {
        ready = true;
        clearTimeout(startup);
        reconnects = 0;
        if (packet.snapshot) receive('replay', packet.snapshot);
        refresh(!deliveries.size);
      } else if (packet.type === 'ball' && !ready) {
        balls([packet]);
      } else if (packet.type === 'ball.patch' || packet.type === 'ball') {
        receive('delivery', packet);
      } else receive(packet.type, packet.data);
    });
    client.addEventListener('close', () => { clearTimeout(startup); reconnect(client, !ready); });
    client.addEventListener('error', () => { clearTimeout(startup); reconnect(client, !ready); });
    return;
  }
  const client = eventFeed('/api/matches/' + id + '/stream' + (latest ? '?since=' + latest : ''));
  stream = client;
  for (const kind of ['replay','snapshot','delivery','fan-update','chat','reactions']) {
    client.addEventListener(kind, event => receive(kind, JSON.parse(event.data)));
  }
  client.onopen = () => { reconnects = 0; refresh(!deliveries.size); };
  client.onerror = () => reconnect(client);
}
function account() {
  $('#fan-account').textContent = user?.name ?? 'Sign in';
}
function updateVerificationClock() {
  const clock = $('#fan-code-clock');
  const resend = $('[data-action="resend-code"]');
  if (!clock || !resend) return;
  const age = Math.max(0, Math.ceil((codeEnds - Date.now()) / 1000));
  const wait = Math.max(0, Math.ceil((resendAt - Date.now()) / 1000));
  clock.textContent = age ? 'Code expires in ' + Math.floor(age / 60) + ':' + String(age % 60).padStart(2,'0') : 'Code expired.';
  resend.textContent = wait ? 'Resend in ' + wait + 's' : 'Resend code';
  resend.disabled = Boolean(wait);
}
function codePanel(mode = 'verify-otp') {
  const reset = mode === 'reset-password';
  dialog.innerHTML = '<div class="section-head"><h2>' + (reset ? 'Reset password' : 'Verify email') +
    '</h2><button class="icon-button" data-action="close-fan" aria-label="Close">' + icon('x') + '</button></div>' +
    '<form class="dialog-body" data-fan-form="' + mode + '">' +
    (verificationDelivery === 'console' ? '<p>Email delivery is disabled on this local server. Use the code printed in the server console.</p>' :
      '<p>If eligible, a code will arrive at <strong>' + safe(verifyEmail) + '</strong>. Check spam if it hasn’t arrived.</p>') +
    '<div class="code-grid" aria-label="Six-digit verification code">' +
    Array.from({length: 6}, (_, index) => '<input inputmode="numeric" maxlength="1" pattern="[0-9]" required aria-label="Digit ' +
      (index + 1) + '"' + (index === 0 ? ' autocomplete="one-time-code" autofocus' : '') + '>').join('') + '</div>' +
    (reset ? '<label>New password<input type="password" name="password" autocomplete="new-password" minlength="10" maxlength="160" required></label>' : '') +
    '<p class="small" id="fan-code-clock"></p><p class="field-error" id="fan-auth-error" role="status"></p>' +
    '<div class="dialog-buttons"><button type="button" class="link-button" data-action="resend-code" data-mode="' + mode +
    '">Resend code</button><button class="button primary">' + (reset ? 'Reset password' : 'Verify') + '</button></div></form>';
  if (!dialog.open) dialog.showModal();
  $('.code-grid input')?.focus();
  updateVerificationClock();
}
function passwordResetPanel() {
  dialog.innerHTML = '<div class="section-head"><h2>Reset password</h2><button class="icon-button" data-action="close-fan" aria-label="Close">' + icon('x') + '</button></div>' +
    '<form class="dialog-body" data-fan-form="password-reset"><label>Email<input name="email" type="email" autocomplete="email" required></label>' +
    '<p class="field-error" id="fan-auth-error" role="status"></p><div class="dialog-buttons"><button type="button" class="link-button" data-action="login-form">Sign in</button>' +
    '<button class="button primary">Send code</button></div></form>';
}
function authPanel(signup = false) {
  dialog.innerHTML = user ? '<div class="section-head"><h2>' + safe(user.name) + '</h2><button class="icon-button" data-action="close-fan" aria-label="Close">' + icon('x') + '</button></div>' +
    '<div class="dialog-body">' + (usable ? '<button class="button" data-action="alerts">Wicket alerts</button> ' : '') + '<button class="button" data-action="signout">Sign out</button><p id="fan-auth-error" class="field-error"></p></div>' :
    '<div class="section-head"><h2>' + (signup ? 'Create account' : 'Sign in') + '</h2><button class="icon-button" data-action="close-fan" aria-label="Close">' + icon('x') + '</button></div><form class="dialog-body" data-fan-form="' + (signup ? 'signup' : 'login') + '">' +
    (signup ? '<label>Name<input name="name" autocomplete="name" maxlength="40" required></label>' : '') +
    '<label>Email<input name="email" type="email" autocomplete="email" required></label><label>Password<input type="password" name="password" minlength="' + (signup ? 10 : 8) + '" maxlength="160" autocomplete="' +
    (signup ? 'new-password' : 'current-password') + '" required></label><p class="field-error" id="fan-auth-error" role="status"></p><div class="dialog-buttons"><button type="button" class="link-button" data-action="' +
    (signup ? 'login-form' : 'signup-form') + '">' + (signup ? 'I have an account' : 'Create account') + '</button>' + (signup ? '' : '<button type="button" class="link-button" data-action="reset-form">Forgot password?</button>') + '<button class="button primary">' + (signup ? 'Sign up' : 'Sign in') + '</button></div></form>';
  if (!dialog.open) dialog.showModal();
}
async function pick(payload) {
  try { applySnapshot(await match('predictions', payload)); tell(); panel(); }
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
  if (view) { if (view !== 'ask' && speech) speech.abort(); ownedView = view; problem = ''; render(); $('[data-fan-view="' + view + '"]')?.focus(); return; }
  const replayFilter = event.target.closest('[data-replay-filter]')?.dataset.replayFilter;
  if (replayFilter) {
    filter = replayFilter;
    renderReplay();
    $('[data-replay-filter="' + filter + '"]')?.focus();
    return;
  }
  const control = event.target.closest('#fan-panel [data-action], #fan-dialog [data-action], #match-commentary [data-action]');
  const action = control?.dataset.action;
  try {
    if (action === 'close-fan') dialog.close();
    if (action === 'signup-form') authPanel(true);
    if (action === 'login-form') authPanel();
    if (action === 'reset-form') passwordResetPanel();
    if (action === 'resend-code') {
      const result = await api('/api/auth/' + (control.dataset.mode === 'reset-password' ? 'password-reset' : 'resend-otp'), { email: verifyEmail });
      codeEnds = Date.now() + result.expiresIn * 1000;
      resendAt = Date.now() + result.resendIn * 1000;
      updateVerificationClock();
    }
    if (action === 'signout') { await api('/api/auth/logout', {}); user = null; dialog.close(); account(); render(); if (usable) refresh(); }
    if (action === 'pick' && state?.target) {
      const payload = { ...state.target, bucket: event.target.closest('[data-bucket]').dataset.bucket };
      if (user) pick(payload);
      else { resumeSubmit = () => pick(payload); authPanel(); }
    }
    if (action === 'dismiss-recap') { recap = ''; renderReplay(); }
    if (action === 'join') authPanel();
    if (action === 'ask-prompt') await askQuestion(control.dataset.question);
    if (action === 'ask-retry') await askQuestion(failedQuestion);
    if (action === 'react') {
      const emoji = control.dataset.emoji;
      const react = async () => {
        try {
          const data = await match('reactions', { emoji });
          if (state) state.reactions = data.reactions;
          tell();
          panel();
        } catch (error) { tell(error.message); }
      };
      if (user) await react();
      else { resumeSubmit = react; authPanel(); }
    }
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
      renderReplay();
    }
    if (action === 'dictate') dictate();
  } catch (error) { const output = $('#fan-auth-error'); if (dialog.open && output) output.textContent = error.message; else tell(error.message); }
});
document.addEventListener('input', event => {
  if (event.target.matches('.code-grid input')) {
    event.target.value = event.target.value.replace(/[^0-9]/g, '');
    if (event.target.value) event.target.nextElementSibling?.focus();
  }
  if (event.target.matches('#fan-panel input[name="message"]')) draft = event.target.value;
  if (event.target.matches('#fan-panel input[name="question"]')) {
    question = event.target.value;
    event.target.removeAttribute('aria-invalid');
  }
});
document.addEventListener('keydown', event => {
  if (event.key === 'Backspace' && event.target.matches('.code-grid input') && !event.target.value) event.target.previousElementSibling?.focus();
});
document.addEventListener('paste', event => {
  if (!event.target.matches('.code-grid input')) return;
  const digits = event.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6);
  if (!digits) return;
  event.preventDefault();
  const fields = [...document.querySelectorAll('.code-grid input')];
  fields.forEach((field, index) => { field.value = digits[index] ?? ''; });
  fields[Math.min(digits.length, 5)].focus();
});
document.addEventListener('submit', async event => {
  const type = event.target.dataset.fanForm;
  if (!type) return;
  event.preventDefault();
  const args = Object.fromEntries(new FormData(event.target));
  try {
    if (['login', 'signup', 'verify-otp', 'password-reset', 'reset-password'].includes(type)) {
      if (type === 'verify-otp' || type === 'reset-password') {
        args.email = verifyEmail;
        args.code = [...event.target.querySelectorAll('.code-grid input')].map(field => field.value).join('');
      }
      const result = await api('/api/auth/' + type, args);
      if (result.expiresIn) {
        verifyEmail = args.email.trim().toLowerCase();
        codeEnds = Date.now() + result.expiresIn * 1000;
        resendAt = Date.now() + result.resendIn * 1000;
        verificationDelivery = result.delivery;
        codePanel(type === 'password-reset' ? 'reset-password' : 'verify-otp');
        return;
      }
      if (type === 'reset-password') { authPanel(); $('#fan-auth-error').textContent = 'Password updated. Sign in to continue.'; return; }
      user = result.user;
      account(); dialog.close();
      if (usable) { render(); await refresh(); }
      const action = resumeSubmit; resumeSubmit = null; action?.();
    } else if (type === 'chat') {
      if (user) await postChat(args.message);
      else { resumeSubmit = () => postChat(args.message); authPanel(); }
    } else if (type === 'ask') await askQuestion(args.question);
  } catch (error) {
    const loginError = $('#fan-auth-error');
    if (loginError && dialog.open) loginError.textContent = error.message;
    else {
      if (type === 'ask') { askError = error.message; updateAsk(); }
      else tell(error.message);
    }
  }
});
api('/api/auth/session').then(data => { user = data.user; account(); if (usable) { render(); refresh(); } }).catch(() => {});
if (usable) {
  render(); renderReplay(); refresh(true); connect();
  setInterval(() => {
    updateCountdown();
    if (rateUntil) {
      if (Date.now() >= rateUntil) rateUntil = 0;
      updateAsk();
    }
  }, 1000);
  document.addEventListener('change', event => {
    if (event.target.id !== 'replay-innings') return;
    replayInnings = event.target.value;
    renderReplay();
    $('#replay-innings')?.focus();
  });
  document.addEventListener('visibilitychange', markSeen);
}
setInterval(updateVerificationClock, 1000);
window.addEventListener('pagehide', () => {
  const previous = stream;
  stream = null;
  previous?.close();
  clearTimeout(retry);
});
window.addEventListener('pageshow', connect);
