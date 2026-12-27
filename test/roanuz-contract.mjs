import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

const folder = await mkdtemp(join(tmpdir(), 'krikbuzz-roanuz-'));
const dbPath = join(folder, 'provider.sqlite');
const db = new DatabaseSync(dbPath);
const fixture = { id: 'espn-45-123', state: 'live', teams: [{ id: '1', code: 'AUS' }, { id: '2', code: 'NZ' }] };
db.exec('CREATE TABLE cricket_cache (id TEXT PRIMARY KEY, value TEXT, at INTEGER)');
db.prepare('INSERT INTO cricket_cache VALUES (?,?,?)').run('board:ranked', JSON.stringify({ live: [fixture], upcoming: [], results: [] }), Date.now());
db.close();
const key = 'local-test-provider-key';
const proc = spawn(process.execPath, ['server.mjs'], {
  env: { ...process.env, PORT: '34174', DB_PATH: dbPath, SIMULATOR: '0', SEED_DEMO: '0',
    ROANUZ_API_KEY: key, ROANUZ_MATCH_MAP: '{"international_test":"espn-45-123"}', CRICKET_POLL_MS: '60000' },
  stdio: ['ignore', 'pipe', 'pipe']
});
const base = 'http://127.0.0.1:34174';
const listeners = new AbortController();
const timing = [];
async function nextEvent(reader, check) {
  const decoder = new TextDecoder();
  let tail = '';
  for (;;) {
    const { value, done } = await reader.read();
    assert.ok(!done, 'Stream ended before the expected event');
    tail += decoder.decode(value, { stream: true });
    const frames = tail.split('\n\n');
    tail = frames.pop();
    for (const frame of frames) {
      const data = frame.split('\n').find(line => line.startsWith('data: '));
      if (data) {
        const payload = JSON.parse(data.slice(6));
        if (check(payload)) return payload;
      }
    }
  }
}
try {
  await Promise.race([once(proc.stdout, 'data'), once(proc, 'exit').then(() => assert.fail('Test server stopped'))]);
  const readers = await Promise.all(Array.from({ length: 2 }, async () => {
    const response = await fetch(base + '/api/cricket/stream', { signal: listeners.signal });
    assert.equal(response.status, 200);
    const reader = response.body.getReader();
    await nextEvent(reader, payload => payload.live?.length);
    return reader;
  }));
  const endpoint = base + '/api/providers/roanuz/push';
  const unauthorized = await fetch(endpoint, { method: 'POST', body: '{}' });
  assert.equal(unauthorized.status, 401);
  const at = Date.now() / 1000;
  const data = { sport: 'cricket', data_kind: 'match-detail-update', data: { matchkey: 'international_test',
    match_push_kind: 'Ball', ts: at, ball: { ball_key: 13, detail: { team_score: { runs: 4 }, batsman: { is_four: true },
      overs: [1, 3], innings: 'a_1', batting_team: 'a', updated_time: at } } } };
  const received = readers.map(async reader => {
    const payload = await nextEvent(reader, item => item.live?.[0].recentBalls?.length);
    timing.push(performance.now() - start);
    assert.equal(payload.live[0].recentBalls[0].event, '4');
  });
  const start = performance.now();
  assert.equal((await fetch(endpoint, { method: 'POST',
    headers: { 'rs-api-key': key, 'content-encoding': 'gzip' }, body: gzipSync(JSON.stringify(data))
  })).status, 200);
  let timeout;
  try {
    await Promise.race([Promise.all(received), new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error('Test push did not reach both browsers in under a second')), 1000);
    })]);
  } finally { clearTimeout(timeout); }
  assert.ok(timing.every(ms => ms < 1000));
  const scores = readers.map(reader => nextEvent(reader, item => item.live?.[0].scoreSource === 'Roanuz'));
  const snapshot = { ts: at, data: { key: 'international_test', teams: { a: { code: 'AUS' }, b: { code: 'NZ' } },
    play: { live: { innings: 'a_1', batting_team: 'a', score: { runs: 12, wickets: 0, overs: [1, 3] } } } } };
  assert.equal((await fetch(endpoint, { method: 'POST', headers: { 'rs-api-key': key }, body: JSON.stringify(snapshot) })).status, 200);
  for (const event of await Promise.all(scores)) assert.equal(event.live[0].teams[0].score, '12/0 (1.3 ov)');
  console.log('Test delivery reached both SSE listeners in at most ' + Math.round(Math.max(...timing)) + ' ms, and the score snapshot updated both clients.');
} finally {
  listeners.abort();
  if (proc.exitCode === null) {
    const exited = once(proc, 'exit');
    proc.kill();
    await exited;
  }
  await rm(folder, { recursive: true, force: true });
}
