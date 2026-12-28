import { asStore, jsonField } from './database.mjs';
import { bucket, buckets } from './cricket.mjs';
import { knownIntent, matchFacts, unsupportedQuestion, moderate, aiEnabled, choose } from './ai.mjs';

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
    innings: i.number, over: o.number, position, boundary, noBall, wide, batRuns,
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
export function realFan(database, real, { loadPage = providerPage, onWicket, selectFacts = matchFacts, modelEnabled = aiEnabled, cache } = {}) {
  const db = asStore(database);
  const field = path => jsonField(db, 'data', path);
  const messageKey = db.dialect === 'postgres' ? 'BIGINT GENERATED BY DEFAULT AS IDENTITY' : 'INTEGER';
  const ready = db.exec(`
    CREATE TABLE IF NOT EXISTS fan_balls (match TEXT, seq BIGINT, innings INTEGER, overs INTEGER, data TEXT, PRIMARY KEY(match,seq));
    CREATE UNIQUE INDEX IF NOT EXISTS fan_balls_key ON fan_balls(match,${field('$.key')}) WHERE ${field('$.key')} IS NOT NULL;
    CREATE INDEX IF NOT EXISTS fan_balls_over ON fan_balls(match,innings,overs,seq);
    CREATE TABLE IF NOT EXISTS fan_predictions (
      match TEXT,"user" BIGINT,innings INTEGER,overs INTEGER,bucket TEXT,created BIGINT,points INTEGER,void INTEGER DEFAULT 0,
      PRIMARY KEY(match,"user",innings,overs)
    );
    CREATE TABLE IF NOT EXISTS fan_messages (id ${messageKey} PRIMARY KEY, match TEXT,"user" BIGINT,name TEXT,text TEXT,at BIGINT);
    CREATE INDEX IF NOT EXISTS fan_messages_match ON fan_messages(match,id);
    CREATE TABLE IF NOT EXISTS fan_attempts ("user" BIGINT,match TEXT,at BIGINT);
    CREATE INDEX IF NOT EXISTS fan_attempts_time ON fan_attempts(at);
    CREATE TABLE IF NOT EXISTS fan_ask_usage (actor TEXT, day INTEGER, count INTEGER, PRIMARY KEY(actor,day));
    CREATE TABLE IF NOT EXISTS fan_reactions (match TEXT,emoji TEXT,count INTEGER,PRIMARY KEY(match,emoji));
    CREATE TABLE IF NOT EXISTS fan_highlights (match TEXT,innings INTEGER,data TEXT,PRIMARY KEY(match,innings));
    CREATE TABLE IF NOT EXISTS fan_commentary (match TEXT,seq BIGINT,text TEXT,PRIMARY KEY(match,seq));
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
  const existingKeys = prepare(`SELECT seq,${field('$.key')} AS key FROM fan_balls WHERE match=?`);
  const earlierNoBalls = prepare(`SELECT innings,${field('$.batters[0].id')} AS batter,COUNT(*) AS count FROM fan_balls
    WHERE match=? AND seq<? AND CAST(${field('$.noBall')} AS INTEGER)=1 GROUP BY innings,batter`);
  const top = prepare(`SELECT u.name,u.id AS "userId",SUM(p.points) AS points,COUNT(*) AS picks
    FROM fan_predictions p JOIN users u ON p."user"=u.id WHERE p.match=? AND p.void=0 AND p.points IS NOT NULL
    GROUP BY u.id,u.name ORDER BY points DESC,u.name,u.id LIMIT 25`);
  const picksFor = prepare('SELECT innings,overs AS over,bucket,points,void FROM fan_predictions WHERE match=? AND "user"=? ORDER BY innings DESC,overs DESC LIMIT 30');
  const currentBall = async id => {
    await ready;
    const row = await ballRow.get(id);
    return row ? JSON.parse(row.data) : null;
  };
  const leaderboard = async id => (await top.all(id)).map((row, index) => ({ ...row, rank: index + 1 }));
  const chat = async id => (await prepare('SELECT id,name,text,at FROM fan_messages WHERE match=? ORDER BY id DESC LIMIT 60').all(id)).reverse();
  async function lock(scope, id) {
    if (db.dialect === 'postgres') await prepare("SELECT pg_advisory_xact_lock(hashtext(? || ':' || ?))").get(scope, String(id));
  }
  function broadcast(id, event, data) {
    for (const listener of subscriptions.get(id)?.listeners ?? []) listener(event, data);
  }
  async function recorded(id, { since, before, limit = 45 } = {}) {
    if (since != null) return (await prepare('SELECT b.data,c.text FROM fan_balls b LEFT JOIN fan_commentary c ON c.match=b.match AND c.seq=b.seq WHERE b.match=? AND b.seq>? ORDER BY b.seq')
      .all(id, since)).map(row => ({ ...JSON.parse(row.data), ...(row.text ? { commentary: row.text } : {}) }));
    return (await prepare('SELECT b.data,c.text FROM fan_balls b LEFT JOIN fan_commentary c ON c.match=b.match AND c.seq=b.seq WHERE b.match=? AND b.seq<? ORDER BY b.seq DESC LIMIT ?')
      .all(id, before ?? Number.MAX_SAFE_INTEGER, limit)).reverse().map(row => ({ ...JSON.parse(row.data), ...(row.text ? { commentary: row.text } : {}) }));
  }
  async function settle(id, keys) {
    for (const [innings, over] of keys) {
      const rows = (await overRows.all(id, innings, over)).map(row => JSON.parse(row.data));
      const first = rows[0];
      const last = rows.findLast(ball => ball.completed && ball.overRuns !== null);
      if (first?.at && first.at <= Date.now() + 1000) {
        await prepare('UPDATE fan_predictions SET void=1,points=NULL WHERE match=? AND innings=? AND overs=? AND created>=?')
          .run(id, innings, over, first.at);
      }
      if (!last) continue;
      const index = buckets.indexOf(bucket(last.overRuns));
      await prepare(`UPDATE fan_predictions SET points=CASE WHEN bucket=? THEN 10 WHEN bucket IN (?,?) THEN 3 ELSE 0 END
        WHERE match=? AND innings=? AND overs=? AND void=0`).run(buckets[index], buckets[index-1] ?? '', buckets[index+1] ?? '', id, innings, over);
    }
  }
  async function addCommentary(id, ball) {
    if (!aiEnabled || aiJobs.size >= 3) return;
    const key = id + ':' + ball.seq;
    if (aiJobs.has(key) || await prepare('SELECT 1 FROM fan_commentary WHERE match=? AND seq=?').get(id, ball.seq)) return;
    aiJobs.add(key);
    const choices = [ball.commentary, ball.bowler + ' to ' + ball.batter + '. ' + ball.commentary];
    choose('commentary', { event: ball.commentary, batter: ball.batter, bowler: ball.bowler }, choices).then(async ([text]) => {
      await prepare('INSERT INTO fan_commentary VALUES (?,?,?) ON CONFLICT(match,seq) DO UPDATE SET text=excluded.text').run(id, ball.seq, text);
      broadcast(id, 'delivery', { ...ball, commentary: text });
    }).catch(() => {}).finally(() => aiJobs.delete(key));
  }
  async function inningsHighlights(id, match) {
    const finished = (await currentBall(id))?.innings ?? 0;
    const condition = match.state === 'results' && !match.replayPending ? finished : finished - 1;
    if (condition < 1) return;
    const list = await prepare('SELECT DISTINCT innings FROM fan_balls WHERE match=? AND innings<=? ORDER BY innings').all(id, condition);
    for (const { innings } of list) {
      if (await prepare('SELECT 1 FROM fan_highlights WHERE match=? AND innings=?').get(id, innings)) continue;
      const rows = (await prepare('SELECT data FROM fan_balls WHERE match=? AND innings=? ORDER BY seq').all(id, innings)).map(row => JSON.parse(row.data));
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
      const store = values => prepare('INSERT INTO fan_highlights VALUES (?,?,?) ON CONFLICT(match,innings) DO UPDATE SET data=excluded.data').run(id, innings, JSON.stringify(values));
      await store(options.slice(0, 3));
      if (aiEnabled && options.length >= 3 && summaryJobs.size < 2) {
        const key = id + ':' + innings;
        summaryJobs.add(key);
        choose('innings highlights', { innings, team: final.team }, options, 3).then(async result => {
          await store(result);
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
        const changes = [];
        let seen;
        await db.transaction(async () => {
          await lock('match', id);
          seen = (await currentBall(id))?.seq ?? 0;
          const previous = new Map((await existingKeys.all(id)).map(row => [row.key,row.seq]));
          const unique = new Map();
          const keys = new Map();
          for (const ball of pages.flatMap(page => page.balls)) {
            const original = ball.key ? previous.get(ball.key) : undefined;
            if (original != null) ball.seq = original;
            unique.set(ball.key ?? ball.seq, ball);
          }
          const rows = [...unique.values()].sort((a,b) => a.seq - b.seq);
          const noBalls = new Map((await earlierNoBalls.all(id, rows[0]?.seq ?? 0)).map(row => [row.innings + ':' + row.batter, Number(row.count)]));
          for (const ball of rows) {
            if (ball.noBall && ball.batters?.[0]?.id) {
              const key = ball.innings + ':' + ball.batters[0].id;
              noBalls.set(key, (noBalls.get(key) ?? 0) + 1);
            }
            for (const batter of ball.batters ?? []) {
              if (integer(batter.providerFaced)) batter.faced = Math.max(0, batter.providerFaced - (noBalls.get(ball.innings + ':' + batter.id) ?? 0));
            }
          }
          for (let start = 0; start < rows.length; start += 120) {
            const chunk = rows.slice(start, start + 120);
            const values = chunk.flatMap(ball => [id, ball.seq, ball.innings, ball.over, JSON.stringify(ball)]);
            const flags = chunk.map(() => '(?,?,?,?,?)').join(',');
            const updated = new Set((await prepare('INSERT INTO fan_balls VALUES ' + flags +
              ' ON CONFLICT(match,seq) DO UPDATE SET data=excluded.data WHERE fan_balls.data<>excluded.data RETURNING seq')
              .all(...values)).map(row => row.seq));
            for (const ball of chunk) {
              if (!updated.has(ball.seq)) continue;
              changes.push(ball);
              keys.set(ball.innings + ':' + ball.over, [ball.innings, ball.over]);
            }
          }
          await settle(id, keys.values());
          const latest = await currentBall(id);
          if (latest) await prepare('UPDATE fan_predictions SET void=1 WHERE match=? AND innings<? AND points IS NULL').run(id, latest.innings);
          if (match.state === 'results' && !match.replayPending) {
            await prepare('UPDATE fan_predictions SET void=1 WHERE match=? AND points IS NULL').run(id);
          }
        });
        await inningsHighlights(id, match);
        if (changes.length) {
          void real.pushed?.().catch(() => {});
          broadcast(id, 'snapshot', { ...await matchSnapshot(id), balls: changes });
          if (state.loaded) for (const ball of changes) broadcast(id, 'delivery', ball);
        }
        if (changes.length) broadcast(id, 'fan-update', { refreshed: true });
        if (state.loaded) {
          for (const ball of changes.filter(ball => ball.seq > seen)) {
            void addCommentary(id, ball).catch(() => {});
            if (ball.wicket && match.state === 'live') onWicket?.(id, ball);
          }
        }
        state.page = first.pages;
        state.loaded = true;
        state.covered = Boolean(await currentBall(id));
        state.due = Date.now() + (match.state === 'live' || match.replayPending ? 2400 : match.state === 'results' ? 60000 : 8000);
        return state.covered;
      } catch (error) {
        console.error('Real deliveries', id, error.message);
        state.due = Date.now() + 12000;
        return Boolean(await currentBall(id));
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
  const reactions = async id => Object.fromEntries((await prepare('SELECT emoji,count FROM fan_reactions WHERE match=?').all(id)).map(row => [row.emoji, row.count]));
  const matchSnapshot = async id => {
    await ready;
    return db.transaction(() => readSnapshot(id), { readOnly: true });
  };
  async function replaySnapshot(id, cursor) {
    await ready;
    return db.transaction(async () => ({ ...await readSnapshot(id), balls: await recorded(id, cursor) }), { readOnly: true });
  }
  async function readSnapshot(id) {
    const latest = await currentBall(id);
    const recent = await recorded(id, { limit: 18 });
    const groups = await prepare(`SELECT innings,overs AS over,MAX(CAST(${field('$.completed')} AS INTEGER)) AS complete,
      MAX(CAST(${field('$.overRuns')} AS INTEGER)) AS runs,MAX(CAST(${field('$.total')} AS INTEGER)) AS score,
      SUM(CAST(${field('$.wicket')} AS INTEGER)) AS wickets FROM fan_balls WHERE match=? GROUP BY innings,overs ORDER BY innings,overs`).all(id);
    const lastWicket = await prepare(`SELECT data FROM fan_balls WHERE match=? AND CAST(${field('$.wicket')} AS INTEGER)=1 ORDER BY seq DESC LIMIT 1`).get(id);
    const wicket = lastWicket ? JSON.parse(lastWicket.data) : null;
    if (latest) {
      const currentOver = (await overRows.all(id, latest.innings, latest.over)).map(row => JSON.parse(row.data));
      if (currentOver.every(ball => ball.runs != null)) latest.overRuns = currentOver.reduce((sum, ball) => sum + ball.runs, 0);
    }
    const partnership = latest?.total != null && (wicket?.innings !== latest.innings || wicket.total != null)
      ? { runs: latest.total - (wicket?.innings === latest.innings ? wicket.total : 0),
          balls: latest.legalBalls - (wicket?.innings === latest.innings ? wicket.legalBalls : 0) } : null;
    const wickets = (await prepare(`SELECT data FROM fan_balls WHERE match=? AND CAST(${field('$.wicket')} AS INTEGER)=1 ORDER BY seq`).all(id))
      .map(row => JSON.parse(row.data)).filter(ball => ball.wickets != null && ball.total != null);
    const dotRows = await prepare(`SELECT innings,${field('$.bowlerCard.id')} AS id,COUNT(*) AS dots FROM fan_balls
      WHERE match=? AND CAST(${field('$.legal')} AS INTEGER)=1 AND CAST(${field('$.runs')} AS INTEGER)=0 GROUP BY innings,id`).all(id);
    const scores = (await prepare(`SELECT b.data FROM fan_balls b JOIN
      (SELECT MAX(seq) AS seq FROM fan_balls WHERE match=? GROUP BY innings) final ON final.seq=b.seq
      WHERE b.match=? ORDER BY b.innings`).all(id,id)).map(row => JSON.parse(row.data));
    return { latest: latest?.seq ?? 0, telemetry: latest, scores, recent, groups, wicket, wickets, dotRows, partnership };
  }
  async function scorecards(match, lineups, existing) {
    const result = [...existing];
    const rows = (await prepare('SELECT data FROM fan_balls WHERE match=? ORDER BY seq').all(match.id)).map(row => JSON.parse(row.data));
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
  async function state(match, user) {
    await ready;
    return db.transaction(() => readState(match, user), { readOnly: true });
  }
  async function readState(match, user) {
    const snapshot = await readSnapshot(match.id);
    const target = predictionTarget(match, snapshot.telemetry);
    const predictions = user ? await picksFor.all(match.id, user.id) : [];
    const votes = target ? Object.fromEntries((await prepare('SELECT bucket,count(*) AS count FROM fan_predictions WHERE match=? AND innings=? AND overs=? AND void=0 GROUP BY bucket')
      .all(match.id, target.innings, target.over)).map(row => [row.bucket,row.count])) : {};
    const settled = predictions.filter(pick => !pick.void && pick.points !== null);
    const firstMiss = settled.findIndex(pick => pick.points !== 10);
    const locksAt = target && match.state === 'upcoming' ? Date.parse(match.date) : null;
    return { ...snapshot, serverTime: Date.now(), balls: await recorded(match.id), coverage: Boolean(snapshot.latest), target, locksAt, votes, leaderboard: await leaderboard(match.id), predictions,
      points: settled.reduce((total, pick) => total + pick.points, 0), streak: firstMiss < 0 ? settled.length : firstMiss,
      messages: await chat(match.id), reactions: await reactions(match.id),
      highlights: (await prepare('SELECT innings,data FROM fan_highlights WHERE match=? ORDER BY innings').all(match.id))
        .map(row => ({ innings: row.innings, highlights: JSON.parse(row.data) })) };
  }
  async function react(id, user, emoji) {
    if (!['🔥','🏏','🤯','👏'].includes(emoji)) fail(400, 'Unknown reaction.');
    const key = id + ':' + user.id;
    const now = Date.now();
    if ((reactionTimes.get(key) ?? 0) + 1600 > now) fail(429, 'Wait a moment before reacting again.');
    if (reactionTimes.size > 5000) for (const [key, time] of reactionTimes) if (now - time > 60000) reactionTimes.delete(key);
    reactionTimes.set(key, now);
    await prepare('INSERT INTO fan_reactions VALUES (?,?,1) ON CONFLICT(match,emoji) DO UPDATE SET count=fan_reactions.count+1').run(id, emoji);
    const totals = await reactions(id);
    broadcast(id, 'reactions', totals);
    return totals;
  }
  async function predict(match, user, pick) {
    if (!buckets.includes(pick.bucket)) fail(400, 'Choose a runs bucket.');
    await db.transaction(async () => {
      await lock('match', match.id);
      const target = predictionTarget(match, await currentBall(match.id));
      if (!target || pick.innings !== target.innings || pick.over !== target.over) fail(409, 'This over is closed. Refresh to see the next opening.');
      if (await overRows.get(match.id, pick.innings, pick.over)) fail(409, 'The first delivery has been recorded.');
      const change = await prepare('INSERT INTO fan_predictions(match,"user",innings,overs,bucket,created) VALUES (?,?,?,?,?,?) ON CONFLICT DO NOTHING')
        .run(match.id, user.id, pick.innings, pick.over, pick.bucket, Date.now());
      if (!change.changes) fail(409, 'You already picked this over.');
    });
    broadcast(match.id, 'fan-update', { refreshed: true });
  }
  async function say(id, user, raw) {
    const message = typeof raw === 'string' ? raw.replace(/\p{Cc}/gu, ' ').trim() : '';
    if (!message || message.length > 300 || /[<>]/.test(message)) fail(400, 'Enter a plain-text message up to 300 characters.');
    const at = Date.now();
    await db.transaction(async () => {
      await lock('chat', user.id + ':' + id);
      await prepare('DELETE FROM fan_attempts WHERE at<=?').run(at - 10000);
      if ((await prepare('SELECT count(*) AS count FROM fan_attempts WHERE "user"=? AND match=?').get(user.id, id)).count >= 5) {
        fail(429, 'Too many messages. Try again in a few seconds.');
      }
      await prepare('INSERT INTO fan_attempts VALUES (?,?,?)').run(user.id, id, at);
    });
    let allowed;
    try { allowed = await moderate(message); } catch { fail(503, 'Chat moderation is temporarily unavailable.'); }
    if (!allowed) fail(422, 'This message was blocked by moderation.');
    const saved = await prepare('INSERT INTO fan_messages(match,"user",name,text,at) VALUES (?,?,?,?,?) RETURNING id').get(id, user.id, user.name, message, at);
    const item = { id: Number(saved.id), name: user.name, text: message, at };
    broadcast(id, 'chat', item);
    return item;
  }
  let lastAskWarning = -Infinity;
  function askWarning(reason, providerStatus) {
    if (Date.now() - lastAskWarning < 60000) return;
    lastAskWarning = Date.now();
    console.warn(JSON.stringify({ level: 'warn', event: 'ask_stats_fallback', reason, providerStatus }));
  }
  function askThrottle(until) {
    throw Object.assign(new Error('Too many questions. Try again shortly.'), {
      status: 429, retryAfter: Math.max(1, Math.ceil((until - Date.now()) / 1000))
    });
  }
  async function ask(match, text, ip, userId) {
    const question = typeof text === 'string' ? text.replace(/\p{Cc}/gu, ' ').trim() : '';
    if (question.length < 2 || question.length > 250) fail(400, 'Enter a question between 2 and 250 characters.');
    const now = Date.now();
    if (attempts.size > 10000) for (const [key, value] of attempts) if (value.until < now) attempts.delete(key);
    const sharedIp = await cache?.limit('real-ask-ip', ip, 60);
    const sharedUser = userId == null ? null : await cache?.limit('real-ask-user', userId, 60);
    if (sharedIp > 25 || sharedUser > 15) askThrottle(now + 60000);
    const rate = attempts.get(ip);
    const throttle = rate?.until > now ? rate : { count: 0, until: now + 60000 };
    attempts.set(ip, throttle);
    if (++throttle.count > 25 && sharedIp == null) askThrottle(throttle.until);
    if (userAttempts.size > 10000) for (const [key, value] of userAttempts) if (value.until < now) userAttempts.delete(key);
    const previous = userAttempts.get(userId);
    const perUser = previous?.until > now ? previous : { count: 0, until: now + 60000 };
    userAttempts.set(userId, perUser);
    if (++perUser.count > 15 && sharedUser == null) askThrottle(perUser.until);
    if (userId != null) {
      const day = Math.floor(now / 86400000);
      await prepare('DELETE FROM fan_ask_usage WHERE day<?').run(day);
      const daily = await prepare(`INSERT INTO fan_ask_usage VALUES (?,?,1) ON CONFLICT(actor,day) DO UPDATE SET count=fan_ask_usage.count+1
        WHERE fan_ask_usage.count<? RETURNING count`).get('user:' + userId, day, 120);
      if (!daily) askThrottle((day + 1) * 86400000);
    }
    const choice = knownIntent(question);
    const snapshot = await matchSnapshot(match.id);
    const ball = snapshot.telemetry;
    const refusal = 'I don’t have enough recorded match data to answer that. Try the current score, top scorer, or last wicket.';
    if (unsupportedQuestion(question)) return { answer: refusal, seq: snapshot.latest, engine: 'local' };
    const safeText = value => String(value ?? '').replace(/[<>\p{Cc}]/gu, '').trim().slice(0, 140);
    const rows = (await prepare('SELECT data FROM fan_balls WHERE match=? AND seq<=? ORDER BY seq DESC')
      .all(match.id, snapshot.latest)).map(row => JSON.parse(row.data));
    const threeOvers = rows.filter(row => row.innings === ball?.innings && row.over >= ball.over - 2).slice(0, 42).reverse();
    const team = match.teams.find(item => item.name && question.toLowerCase().includes(item.name.toLowerCase()))?.code;
    function leaders(batting) {
      const figures = new Map();
      for (const row of rows) {
        if (team && (batting ? row.team : row.bowlingTeam) !== team) continue;
        const name = batting ? row.batter : row.bowler;
        const runs = batting ? row.battingRuns : row.bowlingWickets;
        if (!name || runs == null) continue;
        const key = row.innings + ':' + name;
        if (!figures.has(key)) figures.set(key, { name: safeText(name), innings: row.innings, value: runs });
      }
      return [...figures.values()].sort((a,b) => b.value - a.value).slice(0, 3);
    }
    const batting = leaders(true);
    const bowling = leaders(false);
    const over = snapshot.groups.filter(group => group.complete && group.runs != null).reduce((best, group) =>
      !best || group.runs > best.runs ? group : best, null);
    const wicket = snapshot.wicket;
    const target = ball?.target > 0 ? ball.target : null;
    const needed = target && ball.total != null ? Math.max(0, target - ball.total) : null;
    const finiteChase = needed != null && ball.ballsLeft != null && ball.ballsLimit > 0;
    const rrr = finiteChase && ball.ballsLeft > 0 ? (needed * 6 / ball.ballsLeft).toFixed(2) : null;
    const matchups = ball ? rows.filter(row => row.innings === ball.innings &&
      row.bowler === ball.bowler && row.batter === ball.batter && row.legal) : [];
    const scores = snapshot.scores.length ? snapshot.scores.filter(row => row.total != null && row.wickets != null)
      .map(row => safeText(row.team) + ' ' + row.total + '/' + row.wickets + ' (' + Math.floor(row.legalBalls / 6) + '.' + row.legalBalls % 6 + ' ov)') :
      match.teams.filter(side => side.score).map(side => safeText(side.name) + ' ' + safeText(side.score));
    const requested = /last six/i.test(question) ? [6] : /last four/i.test(question) ? [4] : [4,6];
    const boundary = rows.find(row => requested.includes(Number(row.boundary || row.event)));
    const list = (players, label) => players.filter(player => player.value === players[0].value)
      .map(player => player.name + ', ' + player.value + ' ' + label + ' in innings ' + player.innings).join('; ') + '.';
    const facts = Object.fromEntries(Object.entries({
      score: scores.length && scores.join(' · ') + '.',
      rate: ball?.rate != null && safeText(ball.team) + ' is scoring at ' + ball.rate.toFixed(2) + ' runs per over.',
      chase: finiteChase && safeText(ball.team) + ' needs ' + needed + ' from ' + ball.ballsLeft + ' balls.' + (rrr ? ' Required rate ' + rrr + '.' : ''),
      projection: ball?.rate != null && ball.total != null && ball.ballsLeft != null && ball.ballsLimit > 0 &&
        'At ' + ball.rate.toFixed(2) + ' runs per over, ' + safeText(ball.team) + ' projects to ' +
        Math.round(ball.total + ball.rate * ball.ballsLeft / 6) + ' runs if they bat out the remaining ' + ball.ballsLeft + ' balls.',
      outlook: ball && [[ball.wickets != null && (10 - ball.wickets) + ' wickets in hand.', finiteChase && needed + ' needed from ' +
        ball.ballsLeft + ' balls.'].filter(Boolean).join(' '), 'A calibrated win probability is unavailable.'].filter(Boolean).join(' '),
      matchup: ball && safeText(ball.batter) + ' has faced ' + matchups.length + ' recorded legal balls from ' + safeText(ball.bowler) +
        ' this innings.' + (matchups.length && matchups.every(row => row.batRuns != null) ?
          ' Bat runs on those balls: ' + matchups.reduce((total, row) => total + row.batRuns, 0) + '.' : ''),
      over: over && 'Over ' + over.over + ' of innings ' + over.innings + ' had ' + over.runs + ' runs.',
      lastWicket: wicket && safeText(wicket.dismissed) + ' was out at ' + safeText(wicket.position) + ' in innings ' + wicket.innings + '.',
      boundary: boundary && safeText(boundary.batter) + ' hit ' + (boundary.boundary || boundary.event) + ' at ' + safeText(boundary.position) +
        ' in innings ' + boundary.innings + '.',
      top: batting.length > 0 && list(batting, 'runs'),
      bowler: bowling.length > 0 && list(bowling, 'wickets'),
      toss: safeText(match.toss),
      venue: safeText(match.venue),
      partnership: snapshot.partnership && 'The partnership is ' + snapshot.partnership.runs + ' runs from ' + snapshot.partnership.balls + ' legal balls.',
      crease: ball && safeText(ball.batter) + ' faced the last delivery from ' + safeText(ball.bowler) + '.'
    }).filter(([,value]) => typeof value === 'string' && value.length));
    const local = choice === 'turning' ? ['over','lastWicket'] : [choice];
    let selection = [];
    if (modelEnabled && Object.keys(facts).length) {
      try {
        selection = await selectFacts(question, {
          teams: match.teams.map(side => safeText(side.name)), format: safeText(match.format), venue: facts.venue, toss: facts.toss,
          scores, crr: ball?.rate, rrr, target, batters: ball?.batters?.map(player => ({ name: safeText(player.name), runs: player.runs, faced: player.faced })),
          bowler: ball?.bowlerCard && { name: safeText(ball.bowlerCard.name), runs: ball.bowlerCard.runs, wickets: ball.bowlerCard.wickets },
          partnership: snapshot.partnership, lastWicket: facts.lastWicket, batting, bowling,
          recent: threeOvers.map(row => ({ over: row.over, position: safeText(row.position), event: safeText(row.event), runs: row.runs }))
        }, facts);
      } catch (error) { askWarning('model_unavailable', error?.providerStatus); }
    } else if (!modelEnabled) askWarning('gemini_not_configured');
    const relevant = choice === 'unknown' ? selection : [...selection.filter(id => local.includes(id)), ...local];
    const selected = [...new Set(relevant)].filter(id => Object.hasOwn(facts,id)).slice(0, 3);
    const answer = selected.map(id => facts[id]).join('\n');
    return { answer: answer || refusal, seq: snapshot.latest, engine: selected.some(id => selection.includes(id)) ? 'gemini' : 'local' };
  }
  return { ready, availability, watch, state, matchSnapshot, replaySnapshot, scorecards, predict, say, react, ask, recorded, leaderboard, chat };
}
