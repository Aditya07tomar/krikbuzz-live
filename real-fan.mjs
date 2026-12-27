import { bucket, buckets } from './cricket.mjs';
import { intent, moderate, aiEnabled, choose } from './ai.mjs';

const pageSize = 150;
const matchPattern = /^espn-(\d{1,12})-(\d{1,12})$/;
const integer = value => Number.isSafeInteger(value) && value >= 0;
const name = player => player?.athlete?.displayName ?? player?.athlete?.name;
function fail(status, message) { throw Object.assign(new Error(message), { status }); }
export function deliveryFromESPN(play) {
  const o = play.over;
  const i = play.innings;
  const batter = name(play.batsman);
  const bowler = name(play.bowler);
  if (!batter || !bowler || !integer(play.sequence) || !integer(o?.number) || o.number < 1 || !integer(i?.number) || !integer(i?.balls)) return null;
  const kind = String(play.playType?.description ?? '').toLowerCase();
  if (/^retired|penalty/.test(kind) && !o.ball) return null;
  const extras = /wide|no[ -]?ball|bye/.test(kind);
  const legal = !/wide|no[ -]?ball/.test(kind);
  const dismissal = play.dismissal?.dismissal === true;
  const runs = integer(play.scoreValue) ? play.scoreValue : null;
  const event = dismissal ? 'W' : /wide/.test(kind) ? 'WD' : /no[ -]?ball/.test(kind) ? 'NB' : runs === null ? '–' : String(runs);
  const outcome = dismissal ? (name(play.dismissal.batsman) ?? batter) + ' is out.' :
    event === 'WD' ? 'Wide delivery.' : event === 'NB' ? 'No-ball.' :
    runs === null ? 'Delivery recorded.' : runs === 0 ? 'Dot ball.' : runs + (runs === 1 ? ' run' : ' runs') + (extras ? ' in extras.' : '.');
  return {
    seq: play.sequence, innings: i.number, over: o.number, position: String(o.actual ?? o.overs ?? ''),
    batter, bowler, team: play.team?.abbreviation ?? '', bowlingTeam: play.bowler?.team?.abbreviation ?? '', runs, legal, wicket: dismissal, event,
    dismissed: dismissal ? (name(play.dismissal.batsman) ?? batter) : null,
    completed: o.complete === true, overRuns: integer(o.runs) ? o.runs : null,
    legalBalls: i.balls, ballsLimit: integer(i.ballLimit) ? i.ballLimit : 0,
    battingRuns: integer(play.batsman?.totalRuns) ? play.batsman.totalRuns : null,
    bowlingWickets: integer(play.bowler?.wickets) ? play.bowler.wickets : null,
    total: integer(i.runs) ? i.runs : null, wickets: integer(i.wickets) ? i.wickets : null,
    target: integer(i.target) ? i.target : 0, ballsLeft: integer(i.remainingBalls) ? i.remainingBalls : null,
    rate: Number.isFinite(i.runRate) ? i.runRate : null,
    at: Number.isFinite(play.bbbTimestamp) && play.bbbTimestamp > 0 ? play.bbbTimestamp : null,
    commentary: outcome
  };
}
export function predictionTarget(match, latest) {
  if (match.state === 'upcoming' && Date.parse(match.date) > Date.now()) return { innings: 1, over: 1 };
  if (match.state !== 'live' || !latest) return null;
  const batting = match.teams.find(t => t.id === match.battingTeamId)?.score ?? '';
  const overText = [...batting.matchAll(/\((\d+)(?:\.([0-5]))?(?:\/\d+)? ov/g)].at(-1);
  const started = overText ? Number(overText[1]) + Number(Boolean(Number(overText[2]))) : 0;
  if (match.innings > latest.innings) return started || /[1-9]/.test(batting.split('&').at(-1) ?? '') ? null : { innings: match.innings, over: 1 };
  const next = Math.max(latest.over, started) + 1;
  if (latest.wickets >= 10 || (latest.target && latest.total >= latest.target) ||
      (latest.ballsLimit && (next - 1) * 6 >= latest.ballsLimit)) return null;
  return { innings: latest.innings, over: next };
}
async function providerPage(matchId, page) {
  const [, league, event] = matchId.match(matchPattern);
  const url = 'https://site.web.api.espn.com/apis/site/v2/sports/cricket/' + league +
    '/playbyplay?event=' + event + '&lang=en&region=in&limit=' + pageSize + '&page=' + page;
  const response = await fetch(url, { signal: AbortSignal.timeout(6500), redirect: 'error' });
  if (!response.ok) fail(503, 'Delivery feed returned HTTP ' + response.status + ' on page ' + page + '.');
  const { commentary } = await response.json();
  if (!Array.isArray(commentary?.items)) fail(503, 'This fixture has no recorded delivery feed.');
  return { pages: Math.max(1, Number(commentary.pageCount) || 1), balls: commentary.items.map(deliveryFromESPN).filter(Boolean) };
}
export function realFan(db, real, { loadPage = providerPage, onWicket } = {}) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS fan_balls (match TEXT, seq INTEGER, innings INTEGER, overs INTEGER, data TEXT, PRIMARY KEY(match,seq));
    CREATE INDEX IF NOT EXISTS fan_balls_over ON fan_balls(match,innings,overs,seq);
    CREATE TABLE IF NOT EXISTS fan_predictions (
      match TEXT,user INTEGER,innings INTEGER,overs INTEGER,bucket TEXT,created INTEGER,points INTEGER,void INTEGER DEFAULT 0,
      PRIMARY KEY(match,user,innings,overs)
    );
    CREATE TABLE IF NOT EXISTS fan_messages (id INTEGER PRIMARY KEY, match TEXT,user INTEGER,name TEXT,text TEXT,at INTEGER);
    CREATE INDEX IF NOT EXISTS fan_messages_match ON fan_messages(match,id);
    CREATE TABLE IF NOT EXISTS fan_attempts (user INTEGER,match TEXT,at INTEGER);
    CREATE INDEX IF NOT EXISTS fan_attempts_time ON fan_attempts(at);
    CREATE TABLE IF NOT EXISTS fan_highlights (match TEXT,innings INTEGER,data TEXT,PRIMARY KEY(match,innings));
    CREATE TABLE IF NOT EXISTS fan_commentary (match TEXT,seq INTEGER,text TEXT,PRIMARY KEY(match,seq));
  `);
  const prepare = sql => db.prepare(sql);
  const subscriptions = new Map();
  const syncs = new Map();
  const attempts = new Map();
  const aiJobs = new Set();
  const summaryJobs = new Set();
  const ballRow = prepare('SELECT data FROM fan_balls WHERE match=? ORDER BY seq DESC LIMIT 1');
  const overRows = prepare('SELECT data FROM fan_balls WHERE match=? AND innings=? AND overs=? ORDER BY seq');
  const upsert = prepare(`INSERT INTO fan_balls VALUES (?,?,?,?,?)
    ON CONFLICT(match,seq) DO UPDATE SET data=excluded.data WHERE data<>excluded.data`);
  const top = prepare(`SELECT u.name,u.id AS userId,SUM(p.points) AS points,COUNT(*) AS picks
    FROM fan_predictions p JOIN users u ON p.user=u.id WHERE p.match=? AND p.void=0 AND p.points IS NOT NULL
    GROUP BY p.user ORDER BY points DESC,u.name,u.id LIMIT 25`);
  const picksFor = prepare('SELECT innings,overs AS over,bucket,points,void FROM fan_predictions WHERE match=? AND user=? ORDER BY innings DESC,overs DESC LIMIT 30');
  const currentBall = id => { const row = ballRow.get(id); return row ? JSON.parse(row.data) : null; };
  const leaderboard = id => top.all(id).map((row, index) => ({ ...row, rank: index + 1 }));
  const chat = id => prepare('SELECT id,name,text,at FROM fan_messages WHERE match=? ORDER BY id DESC LIMIT 60').all(id).reverse();
  function broadcast(id, event, data) {
    for (const listener of subscriptions.get(id)?.listeners ?? []) listener(event, data);
  }
  function recorded(id, { since, before, limit = 45 } = {}) {
    if (since != null) return prepare('SELECT b.data,c.text FROM fan_balls b LEFT JOIN fan_commentary c ON c.match=b.match AND c.seq=b.seq WHERE b.match=? AND b.seq>? ORDER BY b.seq')
      .all(id, since).map(row => ({ ...JSON.parse(row.data), ...(row.text ? { commentary: row.text } : {}) }));
    return prepare('SELECT b.data,c.text FROM fan_balls b LEFT JOIN fan_commentary c ON c.match=b.match AND c.seq=b.seq WHERE b.match=? AND b.seq<? ORDER BY b.seq DESC LIMIT ?')
      .all(id, before ?? Number.MAX_SAFE_INTEGER, limit).reverse().map(row => ({ ...JSON.parse(row.data), ...(row.text ? { commentary: row.text } : {}) }));
  }
  function settle(id, keys) {
    for (const [innings, over] of keys) {
      const rows = overRows.all(id, innings, over).map(row => JSON.parse(row.data));
      const first = rows[0];
      const last = rows.findLast(ball => ball.completed && ball.overRuns !== null);
      if (first?.at && first.at <= Date.now() + 1000) {
        prepare('UPDATE fan_predictions SET void=1,points=NULL WHERE match=? AND innings=? AND overs=? AND created>=?')
          .run(id, innings, over, first.at);
      }
      if (!last) continue;
      const index = buckets.indexOf(bucket(last.overRuns));
      prepare(`UPDATE fan_predictions SET points=CASE WHEN bucket=? THEN 10 WHEN bucket IN (?,?) THEN 3 ELSE 0 END
        WHERE match=? AND innings=? AND overs=? AND void=0`).run(buckets[index], buckets[index-1] ?? '', buckets[index+1] ?? '', id, innings, over);
    }
  }
  function addCommentary(id, ball) {
    if (!aiEnabled || aiJobs.size >= 3) return;
    const key = id + ':' + ball.seq;
    if (aiJobs.has(key) || prepare('SELECT 1 FROM fan_commentary WHERE match=? AND seq=?').get(id, ball.seq)) return;
    aiJobs.add(key);
    const choices = [ball.commentary, ball.bowler + ' to ' + ball.batter + '. ' + ball.commentary];
    choose('commentary', { event: ball.commentary, batter: ball.batter, bowler: ball.bowler }, choices).then(([text]) => {
      prepare('INSERT OR REPLACE INTO fan_commentary VALUES (?,?,?)').run(id, ball.seq, text);
      broadcast(id, 'delivery', { ...ball, commentary: text });
    }).catch(() => {}).finally(() => aiJobs.delete(key));
  }
  function inningsHighlights(id, match) {
    const finished = currentBall(id)?.innings ?? 0;
    const condition = match.state === 'results' ? finished : finished - 1;
    if (condition < 1) return;
    const list = prepare('SELECT DISTINCT innings FROM fan_balls WHERE match=? AND innings<=? ORDER BY innings').all(id, condition);
    for (const { innings } of list) {
      if (prepare('SELECT 1 FROM fan_highlights WHERE match=? AND innings=?').get(id, innings)) continue;
      const rows = prepare('SELECT data FROM fan_balls WHERE match=? AND innings=? ORDER BY seq').all(id, innings).map(row => JSON.parse(row.data));
      const final = rows.at(-1);
      if (final.total === null || final.wickets === null) continue;
      const highest = rows.filter(ball => ball.battingRuns !== null).sort((a,b) => b.battingRuns - a.battingRuns)[0];
      const most = rows.filter(ball => ball.bowlingWickets !== null).sort((a,b) => b.bowlingWickets - a.bowlingWickets)[0];
      const best = rows.filter(ball => ball.completed && ball.overRuns !== null).sort((a,b) => b.overRuns - a.overRuns)[0];
      const options = [
        final.team + ' finished on ' + final.total + '/' + final.wickets + '.',
        highest && highest.batter + ' led the batting with ' + highest.battingRuns + ' runs.',
        most && most.bowler + ' had ' + most.bowlingWickets + (most.bowlingWickets === 1 ? ' wicket.' : ' wickets.'),
        best && 'Over ' + best.over + ' went for ' + best.overRuns + ' runs.'
      ].filter(Boolean);
      const store = values => prepare('INSERT OR REPLACE INTO fan_highlights VALUES (?,?,?)').run(id, innings, JSON.stringify(values));
      store(options.slice(0, 3));
      if (aiEnabled && options.length >= 3 && summaryJobs.size < 2) {
        const key = id + ':' + innings;
        summaryJobs.add(key);
        choose('innings highlights', { innings, team: final.team }, options, 3).then(result => {
          store(result);
          broadcast(id, 'fan-update', { refreshed: true });
        }).catch(() => {}).finally(() => summaryJobs.delete(key));
      }
    }
  }
  function sync(id, match) {
    const prior = syncs.get(id);
    if (prior?.pending) return prior.pending;
    if (prior?.due > Date.now()) return Promise.resolve(prior.covered);
    const state = prior ?? { page: 1, loaded: false, covered: false };
    state.pending = (async () => {
      try {
        const start = state.loaded ? Math.max(1, state.page - 1) : 1;
        const first = await loadPage(id, start);
        const pages = [first];
        for (let page = start + 1; page <= first.pages; page += 3) {
          const count = Math.min(3, first.pages - page + 1);
          pages.push(...await Promise.all(Array.from({ length: count }, (_, i) => loadPage(id, page + i))));
        }
        const seen = currentBall(id)?.seq ?? 0;
        const changes = [];
        const keys = new Map();
        db.exec('BEGIN IMMEDIATE');
        try {
          for (const ball of pages.flatMap(page => page.balls).sort((a,b) => a.seq - b.seq)) {
            if (!upsert.run(id, ball.seq, ball.innings, ball.over, JSON.stringify(ball)).changes) continue;
            changes.push(ball);
            keys.set(ball.innings + ':' + ball.over, [ball.innings, ball.over]);
          }
          settle(id, keys.values());
          const latest = currentBall(id);
          if (latest) prepare('UPDATE fan_predictions SET void=1 WHERE match=? AND innings<? AND points IS NULL').run(id, latest.innings);
          if (match.state === 'results') prepare('UPDATE fan_predictions SET void=1 WHERE match=? AND points IS NULL').run(id);
          db.exec('COMMIT');
        } catch (error) { db.exec('ROLLBACK'); throw error; }
        inningsHighlights(id, match);
        if (state.loaded) for (const ball of changes) broadcast(id, 'delivery', ball);
        if (changes.length) broadcast(id, 'fan-update', { refreshed: true });
        if (state.loaded) {
          for (const ball of changes.filter(ball => ball.seq > seen)) {
            addCommentary(id, ball);
            if (ball.wicket && match.state === 'live') onWicket?.(id, ball);
          }
        }
        state.page = first.pages;
        state.loaded = true;
        state.covered = Boolean(currentBall(id));
        state.due = Date.now() + (match.state === 'live' ? 2400 : match.state === 'results' ? 60000 : 8000);
        return state.covered;
      } catch (error) {
        console.error('Real deliveries', id, error.message);
        state.due = Date.now() + 12000;
        return Boolean(currentBall(id));
      } finally { state.pending = null; }
    })();
    syncs.set(id, state);
    return state.pending;
  }
  async function availability(id) {
    const data = await real.fixture(id);
    if (!data) fail(404, 'Match not found.');
    await sync(id, data.match);
    return data.match;
  }
  function watch(id, listener) {
    let entry = subscriptions.get(id);
    if (!entry) {
      if (subscriptions.size >= 8) return null;
      entry = { listeners: new Set() };
      subscriptions.set(id, entry);
      const poll = async () => {
        if (subscriptions.get(id) !== entry) return;
        try { await availability(id); } catch {}
        if (subscriptions.get(id) === entry) entry.timer = setTimeout(poll, 1800);
      };
      poll();
    }
    entry.listeners.add(listener);
    return () => {
      entry.listeners.delete(listener);
      if (!entry.listeners.size) { clearTimeout(entry.timer); subscriptions.delete(id); }
    };
  }
  function state(match, user) {
    const latest = currentBall(match.id);
    return { coverage: Boolean(latest), target: predictionTarget(match, latest), leaderboard: leaderboard(match.id),
      predictions: user ? picksFor.all(match.id, user.id) : [], messages: chat(match.id), latest: latest?.seq ?? 0,
      highlights: prepare('SELECT innings,data FROM fan_highlights WHERE match=? ORDER BY innings').all(match.id)
        .map(row => ({ innings: row.innings, highlights: JSON.parse(row.data) })) };
  }
  function predict(match, user, pick) {
    const target = predictionTarget(match, currentBall(match.id));
    if (!target || pick.innings !== target.innings || pick.over !== target.over) fail(409, 'This over is closed. Refresh to see the next opening.');
    if (!buckets.includes(pick.bucket)) fail(400, 'Choose a runs bucket.');
    if (overRows.get(match.id, pick.innings, pick.over)) fail(409, 'The first delivery has been recorded.');
    const change = prepare('INSERT OR IGNORE INTO fan_predictions(match,user,innings,overs,bucket,created) VALUES (?,?,?,?,?,?)')
      .run(match.id, user.id, pick.innings, pick.over, pick.bucket, Date.now());
    if (!change.changes) fail(409, 'You already picked this over.');
  }
  async function say(id, user, raw) {
    const message = typeof raw === 'string' ? raw.trim() : '';
    if (!message || message.length > 400) fail(400, 'Enter a message up to 400 characters.');
    const at = Date.now();
    db.exec('BEGIN IMMEDIATE');
    try {
      prepare('DELETE FROM fan_attempts WHERE at<=?').run(at - 10000);
      if (prepare('SELECT count(*) AS count FROM fan_attempts WHERE user=? AND match=?').get(user.id, id).count >= 5) fail(429, 'Too many messages. Try again in a few seconds.');
      prepare('INSERT INTO fan_attempts VALUES (?,?,?)').run(user.id, id, at);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    let allowed;
    try { allowed = await moderate(message); } catch { fail(503, 'Chat moderation is temporarily unavailable.'); }
    if (!allowed) fail(422, 'This message was blocked by moderation.');
    const saved = prepare('INSERT INTO fan_messages(match,user,name,text,at) VALUES (?,?,?,?,?)').run(id, user.id, user.name, message, at);
    const item = { id: Number(saved.lastInsertRowid), name: user.name, text: message, at };
    broadcast(id, 'chat', item);
    return item;
  }
  async function ask(match, text, ip) {
    const question = typeof text === 'string' ? text.trim() : '';
    if (!question || question.length > 300) fail(400, 'Enter a question up to 300 characters.');
    const now = Date.now();
    if (attempts.size > 10000) for (const [key, value] of attempts) if (value.until < now) attempts.delete(key);
    const rate = attempts.get(ip);
    const throttle = rate?.until > now ? rate : { count: 0, until: now + 60000 };
    attempts.set(ip, throttle);
    if (++throttle.count > 25) fail(429, 'Too many questions. Try again shortly.');
    const choice = await intent(question).catch(() => 'unknown');
    const ball = currentBall(match.id);
    const all = () => prepare('SELECT data FROM fan_balls WHERE match=? ORDER BY seq DESC').all(match.id).map(row => JSON.parse(row.data));
    const hasScore = match.teams.some(team => team.score);
    let answer;
    if (choice === 'score' && hasScore) answer = match.teams.filter(team => team.score).map(team => team.name + ' ' + team.score).join('; ') + '.';
    if (choice === 'lastWicket') { const found = all().find(b => b.wicket); if (found) answer = found.dismissed + ' was out at ' + found.position + ' in innings ' + found.innings + '.'; }
    if (choice === 'rate' && ball?.rate != null) answer = ball.team + ' is scoring at ' + ball.rate.toFixed(2) + ' runs per over.';
    if (choice === 'chase' && ball?.target > 0 && ball.total !== null && ball.ballsLeft !== null) answer = ball.team + ' needs ' + Math.max(0, ball.target - ball.total) + ' from ' + ball.ballsLeft + ' balls.';
    if (choice === 'boundary') {
      const filter = /last six/i.test(question) ? ['6'] : /last four/i.test(question) ? ['4'] : ['4','6'];
      const found = all().find(b => filter.includes(b.event) && b.legal && b.runs === Number(b.event));
      if (found) answer = found.batter + ' hit ' + found.runs + ' at ' + found.position + ' in innings ' + found.innings + '.';
    }
    if (choice === 'top' || choice === 'bowler') {
      const batting = choice === 'top';
      const team = match.teams.find(item => item.name && question.toLowerCase().includes(item.name.toLowerCase()))?.code;
      const figures = new Map();
      for (const delivery of all()) {
        if (team && (batting ? delivery.team : delivery.bowlingTeam) !== team) continue;
        const name = batting ? delivery.batter : delivery.bowler;
        const value = batting ? delivery.battingRuns : delivery.bowlingWickets;
        if (!name || value === null || value === undefined) continue;
        const key = delivery.innings + ':' + name;
        if (!figures.has(key)) figures.set(key, { name, innings: delivery.innings, value });
      }
      let selected = [...figures.values()];
      if (!selected.length && !team) {
        const { cards } = await real.scorecard(match).catch(() => ({ cards: [] }));
        const index = batting ? 0 : 3;
        selected = cards.filter(card => card.heading === (batting ? 'Batting' : 'Bowling'))
          .flatMap(card => card.rows.map(row => ({ ...row, innings: card.innings, value: /^\d+$/.test(row.stats[index]) ? Number(row.stats[index]) : -1 })));
      }
      const best = Math.max(-1, ...selected.map(row => row.value));
      if (best >= 0) answer = selected.filter(row => row.value === best)
        .map(row => row.name + ', ' + best + (batting ? ' runs' : ' wickets') + ' in innings ' + row.innings).join('. ') + '.';
    }
    if (choice === 'over') {
      const best = all().filter(b => b.completed && b.overRuns !== null).sort((a,b) => b.overRuns - a.overRuns)[0];
      if (best) answer = 'Over ' + best.over + ' of innings ' + best.innings + ' had ' + best.overRuns + ' runs.';
    }
    return { answer: answer ?? 'I don’t have enough recorded match data to answer that. Try the current score, top scorer, or last wicket.', seq: ball?.seq ?? 0 };
  }
  return { availability, watch, state, predict, say, ask, recorded, leaderboard, chat };
}
