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
  const shortText = String(play.shortText ?? '').split(',').at(-1).toLowerCase();
  const wide = Number(o.wide) > 0 || /\bwide\b/.test(kind);
  const noBall = Number(o.noBall) > 0 || /\bno[ -]?ball\b/.test(kind) || /\(no[ -]?ball\)/.test(shortText);
  const extras = wide || noBall || /bye/.test(kind) || Number(o.byes) > 0 || Number(o.legByes) > 0;
  const legal = !wide && !noBall;
  if (legal && i.balls < 1) return null;
  const dismissal = play.dismissal?.dismissal === true;
  const runs = integer(play.scoreValue) ? play.scoreValue : null;
  const event = dismissal ? 'W' : wide ? 'WD' : noBall ? 'NB' : runs === null ? '–' : String(runs);
  const batRuns = integer(play.batsman?.runs) ? play.batsman.runs : null;
  const boundary = /^(four|six)$/.test(kind) && [4,6].includes(batRuns ?? runs) ? batRuns ?? runs : null;
  const eventId = String(play.id ?? play.sequence);
  const position = legal ? Math.floor((i.balls - 1) / 6) + '.' + ((i.balls - 1) % 6 + 1) :
    Math.floor(i.balls / 6) + '.' + i.balls % 6 + (wide ? ' wd' : ' nb');
  const player = batter => ({
    id: String(batter?.athlete?.id ?? ''), name: name(batter), runs: batter?.totalRuns,
    providerFaced: batter?.faced, faced: batter?.faced, fours: batter?.fours, sixes: batter?.sixes
  });
  const outcome = dismissal ? (name(play.dismissal.batsman) ?? batter) + ' is out.' :
    event === 'WD' ? 'Wide · ' + (runs ?? 1) + ((runs ?? 1) === 1 ? ' extra.' : ' extras.') :
    event === 'NB' ? 'No-ball' + (batRuns ? ' · ' + batRuns + (batRuns === 1 ? ' run' : ' runs') + ' off the bat' : '') + '.' :
    runs === null ? 'Delivery recorded.' : runs === 0 ? 'Dot ball.' : runs + (runs === 1 ? ' run' : ' runs') + (extras ? ' in extras.' : '.');
  return {
    seq: play.sequence, key: [i.number, o.number, o.ball ?? o.unique ?? position, eventId].join('-'),
    innings: i.number, over: o.number, position, boundary, noBall, wide,
    batter, bowler, team: play.team?.abbreviation ?? '', bowlingTeam: play.bowler?.team?.abbreviation ?? '', runs, legal, wicket: dismissal, event,
    dismissed: dismissal ? (name(play.dismissal.batsman) ?? batter) : null,
    dismissedId: dismissal ? String(play.dismissal.batsman?.athlete?.id ?? play.batsman?.athlete?.id ?? '') : '',
    dismissalText: dismissal ? String(play.dismissal.text || play.dismissal.type || 'Out').replace(/<[^>]*>/g, '').slice(0, 160) : '',
    completed: o.complete === true, overRuns: integer(o.runs) ? o.runs : null,
    legalBalls: i.balls, ballsLimit: integer(i.ballLimit) ? i.ballLimit : 0,
    battingRuns: integer(play.batsman?.totalRuns) ? play.batsman.totalRuns : null,
    bowlingWickets: integer(play.bowler?.wickets) ? play.bowler.wickets : null,
    total: integer(i.runs) ? i.runs : null, wickets: integer(i.wickets) ? i.wickets : null,
    target: integer(i.target) ? i.target : 0, ballsLeft: integer(i.remainingBalls) ? i.remainingBalls : null,
    rate: Number.isFinite(i.runRate) ? i.runRate : null,
    batters: [player(play.batsman), player(play.otherBatsman)].filter(item => item.name),
    bowlerCard: { id: String(play.bowler?.athlete?.id ?? ''), name: bowler, overs: play.bowler?.overs, maidens: play.bowler?.maidens, runs: play.bowler?.conceded, wickets: play.bowler?.wickets, economy: play.bowler?.economyRate ?? (play.bowler?.balls > 0 && integer(play.bowler?.conceded) ? play.bowler.conceded * 6 / play.bowler.balls : null) },
    milestone: Boolean(play.batsman?.runs && play.batsman.totalRuns > 0 &&
      Math.floor(play.batsman.totalRuns / 50) > Math.floor((play.batsman.totalRuns - play.batsman.runs) / 50)),
    at: Number.isFinite(play.bbbTimestamp) && play.bbbTimestamp > 0 ? play.bbbTimestamp : null,
    commentary: outcome
  };
}
export function predictionTarget(match, latest) {
  if (match.state === 'upcoming' && Date.parse(match.date) > Date.now()) return { innings: 1, over: 1 };
  if (match.state !== 'live' || !latest) return null;
  const batting = match.teams.find(t => t.id === match.battingTeamId)?.score ?? '';
  const overText = [...batting.matchAll(/\(([^()]+) ov\b/g)].at(-1)?.[1];
  const [overs, deliveries] = overText?.split('/')[0].split('.') ?? [];
  const started = (Number(overs) || 0) + Number(Boolean(Number(deliveries)));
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
  const response = await fetch(url, { signal: AbortSignal.timeout(5000), redirect: 'error' });
  if (!response.ok) fail(503, 'Delivery feed returned HTTP ' + response.status + ' on page ' + page + '.');
  const { commentary } = await response.json();
  if (!Array.isArray(commentary?.items)) fail(503, 'This fixture has no recorded delivery feed.');
  return { pages: Math.max(1, Number(commentary.pageCount) || 1), balls: commentary.items.map(deliveryFromESPN).filter(Boolean) };
}
export function realFan(db, real, { loadPage = providerPage, onWicket } = {}) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS fan_balls (match TEXT, seq INTEGER, innings INTEGER, overs INTEGER, data TEXT, PRIMARY KEY(match,seq));
    CREATE UNIQUE INDEX IF NOT EXISTS fan_balls_key ON fan_balls(match,json_extract(data,'$.key')) WHERE json_extract(data,'$.key') IS NOT NULL;
    CREATE INDEX IF NOT EXISTS fan_balls_over ON fan_balls(match,innings,overs,seq);
    CREATE TABLE IF NOT EXISTS fan_predictions (
      match TEXT,user INTEGER,innings INTEGER,overs INTEGER,bucket TEXT,created INTEGER,points INTEGER,void INTEGER DEFAULT 0,
      PRIMARY KEY(match,user,innings,overs)
    );
    CREATE TABLE IF NOT EXISTS fan_messages (id INTEGER PRIMARY KEY, match TEXT,user INTEGER,name TEXT,text TEXT,at INTEGER);
    CREATE INDEX IF NOT EXISTS fan_messages_match ON fan_messages(match,id);
    CREATE TABLE IF NOT EXISTS fan_attempts (user INTEGER,match TEXT,at INTEGER);
    CREATE INDEX IF NOT EXISTS fan_attempts_time ON fan_attempts(at);
    CREATE TABLE IF NOT EXISTS fan_ask_usage (actor TEXT, day INTEGER, count INTEGER, PRIMARY KEY(actor,day));
    CREATE TABLE IF NOT EXISTS fan_reactions (match TEXT,emoji TEXT,count INTEGER,PRIMARY KEY(match,emoji));
    CREATE TABLE IF NOT EXISTS fan_highlights (match TEXT,innings INTEGER,data TEXT,PRIMARY KEY(match,innings));
    CREATE TABLE IF NOT EXISTS fan_commentary (match TEXT,seq INTEGER,text TEXT,PRIMARY KEY(match,seq));
  `);
  const prepare = sql => db.prepare(sql);
  const subscriptions = new Map();
  const syncs = new Map();
  const attempts = new Map();
  const userAttempts = new Map();
  const reactionTimes = new Map();
  const aiJobs = new Set();
  const summaryJobs = new Set();
  const ballRow = prepare('SELECT data FROM fan_balls WHERE match=? ORDER BY seq DESC LIMIT 1');
  const overRows = prepare('SELECT data FROM fan_balls WHERE match=? AND innings=? AND overs=? ORDER BY seq');
  const upsert = prepare(`INSERT INTO fan_balls VALUES (?,?,?,?,?)
    ON CONFLICT(match,seq) DO UPDATE SET data=excluded.data WHERE data<>excluded.data`);
  const originalSequence = prepare("SELECT seq FROM fan_balls WHERE match=? AND json_extract(data,'$.key')=?");
  const earlierNoBalls = prepare(`SELECT innings,json_extract(data,'$.batters[0].id') AS batter,COUNT(*) AS count FROM fan_balls
    WHERE match=? AND seq<? AND json_extract(data,'$.noBall')=1 GROUP BY innings,batter`);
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
          const unique = new Map();
          for (const ball of pages.flatMap(page => page.balls)) {
            const existing = ball.key && originalSequence.get(id, ball.key);
            if (existing) ball.seq = existing.seq;
            unique.set(ball.key ?? ball.seq, ball);
          }
          const rows = [...unique.values()].sort((a,b) => a.seq - b.seq);
          const noBalls = new Map(earlierNoBalls.all(id, rows[0]?.seq ?? 0).map(row => [row.innings + ':' + row.batter, row.count]));
          for (const ball of rows) {
            if (ball.noBall && ball.batters?.[0]?.id) {
              const key = ball.innings + ':' + ball.batters[0].id;
              noBalls.set(key, (noBalls.get(key) ?? 0) + 1);
            }
            for (const batter of ball.batters ?? []) {
              if (integer(batter.providerFaced)) batter.faced = Math.max(0, batter.providerFaced - (noBalls.get(ball.innings + ':' + batter.id) ?? 0));
            }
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
        if (changes.length) {
          real.pushed?.();
          broadcast(id, 'snapshot', { ...matchSnapshot(id), balls: changes });
          if (state.loaded) for (const ball of changes) broadcast(id, 'delivery', ball);
        }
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
  const reactions = id => Object.fromEntries(prepare('SELECT emoji,count FROM fan_reactions WHERE match=?').all(id).map(row => [row.emoji, row.count]));
  function matchSnapshot(id) {
    const latest = currentBall(id);
    const recent = recorded(id, { limit: 18 });
    const groups = prepare(`SELECT innings,overs AS over,MAX(CAST(json_extract(data,'$.completed') AS INTEGER)) AS complete,
      MAX(CAST(json_extract(data,'$.overRuns') AS INTEGER)) AS runs,MAX(CAST(json_extract(data,'$.total') AS INTEGER)) AS score,
      SUM(CAST(json_extract(data,'$.wicket') AS INTEGER)) AS wickets FROM fan_balls WHERE match=? GROUP BY innings,overs ORDER BY innings,overs`).all(id);
    const lastWicket = prepare("SELECT data FROM fan_balls WHERE match=? AND json_extract(data,'$.wicket')=1 ORDER BY seq DESC LIMIT 1").get(id);
    const wicket = lastWicket ? JSON.parse(lastWicket.data) : null;
    if (latest) {
      const currentOver = overRows.all(id, latest.innings, latest.over).map(row => JSON.parse(row.data));
      if (currentOver.every(ball => ball.runs != null)) latest.overRuns = currentOver.reduce((sum, ball) => sum + ball.runs, 0);
    }
    const partnership = latest?.total != null && (wicket?.innings !== latest.innings || wicket.total != null)
      ? { runs: latest.total - (wicket?.innings === latest.innings ? wicket.total : 0),
          balls: latest.legalBalls - (wicket?.innings === latest.innings ? wicket.legalBalls : 0) } : null;
    const wickets = prepare("SELECT data FROM fan_balls WHERE match=? AND json_extract(data,'$.wicket')=1 ORDER BY seq").all(id)
      .map(row => JSON.parse(row.data)).filter(ball => ball.wickets != null && ball.total != null);
    const dotRows = prepare(`SELECT innings,json_extract(data,'$.bowlerCard.id') AS id,COUNT(*) AS dots FROM fan_balls
      WHERE match=? AND json_extract(data,'$.legal')=1 AND json_extract(data,'$.runs')=0 GROUP BY innings,id`).all(id);
    const scores = prepare(`SELECT b.data FROM fan_balls b JOIN
      (SELECT MAX(seq) AS seq FROM fan_balls WHERE match=? GROUP BY innings) final ON final.seq=b.seq
      WHERE b.match=? ORDER BY b.innings`).all(id,id).map(row => JSON.parse(row.data));
    return { latest: latest?.seq ?? 0, telemetry: latest, scores, recent, groups, wicket, wickets, dotRows, partnership };
  }
  function scorecards(match, lineups, existing) {
    const result = [...existing];
    const rows = prepare('SELECT data FROM fan_balls WHERE match=? ORDER BY seq').all(match.id).map(row => JSON.parse(row.data));
    const byInnings = new Map();
    const show = value => value == null ? '' : String(value);
    for (const ball of rows) {
      if (!byInnings.has(ball.innings)) byInnings.set(ball.innings, { batters: new Map(), bowlers: new Map(), outs: new Map(), falls: [] });
      const group = byInnings.get(ball.innings);
      group.last = ball;
      for (const batter of ball.batters ?? []) if (batter.id) group.batters.set(batter.id, batter);
      const bowler = ball.bowlerCard;
      if (bowler?.id) {
        const dots = (group.bowlers.get(bowler.id)?.dots ?? 0) + Number(ball.legal && ball.runs === 0);
        group.bowlers.set(bowler.id, { ...bowler, dots });
      }
      if (ball.wicket && ball.dismissedId) group.outs.set(ball.dismissedId, ball.dismissalText || 'Out');
      if (ball.wicket && ball.total != null && ball.wickets != null) group.falls.push({
        number: ball.wickets, score: ball.total, batter: ball.dismissed, over: ball.position
      });
    }
    for (const [innings, group] of byInnings) {
      const { last, batters, bowlers, outs, falls } = group;
      const battingSide = match.teams.find(team => team.code === last.team);
      const bowlingSide = match.teams.find(team => team.code === last.bowlingTeam);
      if (!result.some(card => card.innings === innings && card.heading === 'Batting' && card.rows.length) && batters.size) {
        const squad = lineups.find(team => team.id === battingSide?.id)?.xi ?? [];
        const extras = [...batters.values()].every(player => player.runs != null) && last.total != null
          ? last.total - [...batters.values()].reduce((sum, player) => sum + player.runs, 0) : null;
        result.push({ innings, team: battingSide?.name ?? last.team, heading: 'Batting', labels: ['R','B','4s','6s','SR'],
          runs: last.total != null ? last.total + '/' + (last.wickets ?? '–') : '',
          total: '(' + Math.floor(last.legalBalls / 6) + '.' + last.legalBalls % 6 + ' ov)',
          extras: extras >= 0 ? show(extras) : '', didNotBat: squad.filter(player => !batters.has(player.id)).map(player => player.name), falls,
          rows: [...batters.values()].map(player => ({ id: player.id, name: player.name, dismissal: outs.get(player.id),
            stats: [player.runs,player.faced,player.fours,player.sixes,player.faced > 0 && player.runs != null ? (player.runs * 100 / player.faced).toFixed(2) : null].map(show) })) });
      }
      if (!result.some(card => card.innings === innings && card.heading === 'Bowling' && card.rows.length) && bowlers.size) {
        result.push({ innings, team: bowlingSide?.name ?? last.bowlingTeam, heading: 'Bowling', labels: ['O','M','R','W','ECON','0s'],
          rows: [...bowlers.values()].map(player => ({ id: player.id, name: player.name,
            stats: [player.overs,player.maidens,player.runs,player.wickets,player.economy?.toFixed(2),player.dots].map(show) })) });
      }
    }
    return result.filter(card => card.rows.length).sort((a,b) => a.innings - b.innings || (a.heading === 'Batting' ? -1 : 1));
  }
  function state(match, user) {
    const snapshot = matchSnapshot(match.id);
    const target = predictionTarget(match, snapshot.telemetry);
    const predictions = user ? picksFor.all(match.id, user.id) : [];
    const votes = target ? Object.fromEntries(prepare('SELECT bucket,count(*) AS count FROM fan_predictions WHERE match=? AND innings=? AND overs=? AND void=0 GROUP BY bucket')
      .all(match.id, target.innings, target.over).map(row => [row.bucket,row.count])) : {};
    const settled = predictions.filter(pick => !pick.void && pick.points !== null);
    const firstMiss = settled.findIndex(pick => pick.points !== 10);
    const locksAt = target && match.state === 'upcoming' ? Date.parse(match.date) : null;
    return { ...snapshot, serverTime: Date.now(), balls: recorded(match.id), coverage: Boolean(snapshot.latest), target, locksAt, votes, leaderboard: leaderboard(match.id), predictions,
      points: settled.reduce((total, pick) => total + pick.points, 0), streak: firstMiss < 0 ? settled.length : firstMiss,
      messages: chat(match.id), reactions: reactions(match.id),
      highlights: prepare('SELECT innings,data FROM fan_highlights WHERE match=? ORDER BY innings').all(match.id)
        .map(row => ({ innings: row.innings, highlights: JSON.parse(row.data) })) };
  }
  function react(id, user, emoji) {
    if (!['🔥','🏏','🤯','👏'].includes(emoji)) fail(400, 'Unknown reaction.');
    const key = id + ':' + user.id;
    const now = Date.now();
    if ((reactionTimes.get(key) ?? 0) + 1600 > now) fail(429, 'Wait a moment before reacting again.');
    if (reactionTimes.size > 5000) for (const [key, time] of reactionTimes) if (now - time > 60000) reactionTimes.delete(key);
    reactionTimes.set(key, now);
    prepare('INSERT INTO fan_reactions VALUES (?,?,1) ON CONFLICT(match,emoji) DO UPDATE SET count=count+1').run(id, emoji);
    const totals = reactions(id);
    broadcast(id, 'reactions', totals);
    return totals;
  }
  function predict(match, user, pick) {
    if (!buckets.includes(pick.bucket)) fail(400, 'Choose a runs bucket.');
    db.exec('BEGIN IMMEDIATE');
    try {
      const target = predictionTarget(match, currentBall(match.id));
      if (!target || pick.innings !== target.innings || pick.over !== target.over) fail(409, 'This over is closed. Refresh to see the next opening.');
      if (overRows.get(match.id, pick.innings, pick.over)) fail(409, 'The first delivery has been recorded.');
      const change = prepare('INSERT OR IGNORE INTO fan_predictions(match,user,innings,overs,bucket,created) VALUES (?,?,?,?,?,?)')
        .run(match.id, user.id, pick.innings, pick.over, pick.bucket, Date.now());
      if (!change.changes) fail(409, 'You already picked this over.');
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    broadcast(match.id, 'fan-update', { refreshed: true });
  }
  async function say(id, user, raw) {
    const message = typeof raw === 'string' ? raw.replace(/\p{Cc}/gu, ' ').trim() : '';
    if (!message || message.length > 300 || /[<>]/.test(message)) fail(400, 'Enter a plain-text message up to 300 characters.');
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
  async function ask(match, text, ip, userId) {
    const question = typeof text === 'string' ? text.replace(/\p{Cc}/gu, ' ').trim() : '';
    if (!question || question.length > 250) fail(400, 'Enter a question up to 250 characters.');
    const now = Date.now();
    if (attempts.size > 10000) for (const [key, value] of attempts) if (value.until < now) attempts.delete(key);
    const rate = attempts.get(ip);
    const throttle = rate?.until > now ? rate : { count: 0, until: now + 60000 };
    attempts.set(ip, throttle);
    if (++throttle.count > 25) fail(429, 'Too many questions. Try again shortly.');
    if (userAttempts.size > 10000) for (const [key, value] of userAttempts) if (value.until < now) userAttempts.delete(key);
    const previous = userAttempts.get(userId);
    const perUser = previous?.until > now ? previous : { count: 0, until: now + 60000 };
    userAttempts.set(userId, perUser);
    if (++perUser.count > 12) fail(429, 'Too many questions. Try again shortly.');
    if (userId != null) {
      const day = Math.floor(now / 86400000);
      prepare('DELETE FROM fan_ask_usage WHERE day<?').run(day);
      const daily = prepare(`INSERT INTO fan_ask_usage VALUES (?,?,1) ON CONFLICT(actor,day) DO UPDATE SET count=count+1
        WHERE count<? RETURNING count`).get('user:' + userId, day, 120);
      if (!daily) fail(429, 'You’ve reached today’s question limit.');
    }
    const choice = await intent(question).catch(() => 'unknown');
    const topic = question.toLowerCase();
    const ball = currentBall(match.id);
    const all = () => prepare('SELECT data FROM fan_balls WHERE match=? ORDER BY seq DESC').all(match.id).map(row => JSON.parse(row.data));
    const hasScore = match.teams.some(team => team.score);
    let answer;
    if (/projected score|project score/.test(topic) && ball?.rate != null && ball.total != null && ball.ballsLeft != null && ball.ballsLimit > 0) {
      answer = 'At ' + ball.rate.toFixed(2) + ' runs per over, ' + ball.team + ' projects to ' + Math.round(ball.total + ball.rate * ball.ballsLeft / 6) + ' runs if they bat out the remaining ' + ball.ballsLeft + ' balls.';
    }
    if (/win probability factors/.test(topic) && ball) answer = (match.detail ? match.detail + '. ' : '') +
      (ball.wickets != null ? (10 - ball.wickets) + ' wickets in hand. ' : '') +
      (ball.target && ball.ballsLeft != null && ball.total != null ? Math.max(0, ball.target - ball.total) + ' runs needed from ' + ball.ballsLeft + ' balls.' : 'A calibrated win probability is unavailable for this match.');
    if (/bowler matchup/.test(topic) && ball) {
      const played = all().filter(row => row.innings === ball.innings && row.bowler === ball.bowler && row.batter === ball.batter && row.legal);
      const runs = played.reduce((total, row) => total + (row.runs ?? 0), 0);
      answer = ball.batter + ' and ' + ball.bowler + ' have met on ' + played.length + ' recorded legal balls this innings, with ' + runs + ' runs scored on those deliveries.';
    }
    if (/turning point/.test(topic)) {
      const swings = all().filter(row => row.completed && row.overRuns != null).sort((a,b) => (b.overRuns ?? -1) - (a.overRuns ?? -1));
      const highest = swings[0], last = all().find(row => row.wicket);
      answer = [highest && 'The highest-scoring completed over was over ' + highest.over + ' of innings ' + highest.innings + ' with ' + highest.overRuns + ' runs.',
        last && 'The most recent wicket was ' + last.dismissed + ' at ' + last.position + '.'].filter(Boolean).join(' ');
    }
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
  return { availability, watch, state, matchSnapshot, scorecards, predict, say, react, ask, recorded, leaderboard, chat };
}
