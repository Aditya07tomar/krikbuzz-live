import { test, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

const url = 'http://127.0.0.1:34176';
const fixture = {
  id: 'espn-100-200', title: 'India vs Sri Lanka', league: 'Sri Lanka tour of India', format: 'T20',
  state: 'live', priority: 1, venue: 'Match venue', date: '2026-12-27T13:30:00Z',
  battingTeamId: '1', innings: 1, detail: 'India won toss & batted', toss: 'India won the toss and chose to bat',
  teams: [{ id: '1', code: 'IND', name: 'India', score: '4/0 (0.1/20 ov)' }, { id: '2', code: 'SL', name: 'Sri Lanka' }]
};
const ball = { seq: 1, innings: 1, over: 1, legalBalls: 1, ballsLimit: 120, position: '0.1', event: '4',
  total: 4, wickets: 0, team: 'IND', rate: 24, overRuns: 4, commentary: 'Four runs.', batter: 'India Batter', bowler: 'Sri Lanka Bowler',
  batters: [{ id: '1', name: 'India Batter', runs: 4, faced: 1, fours: 1, sixes: 0 }] };
const snapshot = { latest: 1, telemetry: ball, scores: [ball], balls: [ball], recent: [ball], groups: [],
  messages: [], leaderboard: [], predictions: [], reactions: {}, target: { innings: 1, over: 2 } };
const board = { live: [fixture], upcoming: [], results: [], at: Date.now() };
let child;
let serverLog = '';

test.beforeAll(async () => {
  child = spawn(process.execPath, ['server.mjs'], {
    env: { ...process.env, NODE_ENV: 'development', PORT: '34176', DB_PATH: ':memory:', ENABLE_DEMO: '0',
      RESEND_API_KEY: '', OTP_FROM: '', COOKIE_SECURE: '0', FRONTEND_URL: '', REDIS_URL: '' },
    stdio: ['ignore','pipe','pipe']
  });
  child.stdout.on('data', data => { serverLog += data.toString(); });
  await expect.poll(() => serverLog).toContain('"event":"listening"');
});

test.afterAll(async () => {
  if (child?.exitCode === null) {
    child.kill('SIGTERM');
    await once(child, 'exit');
  }
});

test('email verification and the responsive match centre', async ({ page }) => {
  await page.context().grantPermissions(['clipboard-read','clipboard-write']);
  await page.addInitScript(() => {
    Object.defineProperty(window, 'documentPictureInPicture', { value: undefined });
    window.SpeechRecognition = class Recognition {
      start() { this.onstart?.(); }
      stop() { this.onend?.(); }
      abort() { this.onend?.(); }
    };
    window.audioNotes = [];
    window.AudioContext = class TestAudio {
      state = 'suspended';
      currentTime = 0;
      destination = {};
      async resume() { this.state = 'running'; }
      createOscillator() {
        return { connect() {}, disconnect() {}, stop() {}, start() {}, frequency: { setValueAtTime(value) { window.audioNotes.push(value); } } };
      }
      createGain() { return { connect() {}, disconnect() {}, gain: { setValueAtTime(){}, exponentialRampToValueAtTime(){} } }; }
    };
  });
  const exceptions = [];
  page.on('pageerror', error => exceptions.push(error.message));
  await page.route('**/api/cricket', route => route.fulfill({ json: board }));
  await page.route('**/api/cricket/stream**', route => route.fulfill({
    contentType: 'text/event-stream', body: 'event: scores\ndata: ' + JSON.stringify(board) + '\n\n'
  }));
  await page.route('**/api/cricket/*/scorecard', route => route.fulfill({
    json: { match: fixture, cards: [], lineups: [] }
  }));
  await page.route('**/api/matches/*/fan', route => route.fulfill({ json: snapshot }));
  await page.route('**/api/matches/*/stream**', route => route.fulfill({
    contentType: 'text/event-stream', body: 'event: replay\ndata: ' + JSON.stringify(snapshot) + '\n\n'
  }));
  await page.route('**/api/matches/*/ask', route => {
    const { question } = route.request().postDataJSON();
    return route.fulfill({ json: { answer: question === 'Who is the top scorer?' ? 'India Batter has 4 runs.' : 'One boundary is recorded.' } });
  });
  await page.goto(url);
  await expect(page.getByRole('heading', { name: 'Cricket scores' })).toBeVisible();
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('button', { name: 'Create account' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Playwright Fan');
  await page.getByLabel('Email', { exact: true }).fill('browser@example.test');
  await page.getByLabel('Password', { exact: true }).fill('BoundaryBrowser9!');
  await page.getByRole('button', { name: 'Sign up' }).click();
  await expect(page.getByRole('heading', { name: 'Verify email' })).toBeVisible();
  await expect.poll(() => serverLog).toMatch(/Development verification code \d{6}/);
  const digits = serverLog.match(/Development verification code (\d{6})/)[1];
  for (const [index, digit] of Array.from(digits).entries()) await page.getByLabel('Digit ' + (index + 1)).fill(digit);
  await page.getByRole('button', { name: 'Verify', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Playwright Fan' })).toBeVisible();
  await page.getByRole('link', { name: /India.*Sri Lanka/ }).click();
  await expect(page.getByRole('heading', { name: 'India vs Sri Lanka' })).toBeVisible();
  await expect(page.getByText('India won the toss and chose to bat')).toHaveCount(1);
  await expect(page.getByText('Four runs.')).toBeVisible();
  await page.getByRole('button', { name: 'Scorecard' }).click();
  await expect(page.getByLabel('Player scorecard')).toBeVisible();
  await page.getByRole('button', { name: 'Charts & Overs' }).click();
  await expect(page.getByText('Charts appear after the first completed over.')).toBeVisible();
  await page.getByRole('button', { name: 'Match Info & XI' }).click();
  await expect(page.getByRole('heading', { name: 'Match info', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Predict', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Innings 1 · Over 2' })).toBeVisible();
  await page.getByRole('button', { name: 'Live Chat' }).click();
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Ask AI' }).click();
  await page.getByRole('button', { name: 'Turning point' }).click();
  await expect(page.getByText('One boundary is recorded.')).toBeVisible();
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
  await expect(page.locator('#ask-status')).toHaveText('Enter a question between 2 and 250 characters.');
  await page.getByRole('textbox', { name: 'Question' }).fill('Who is the top scorer?');
  await page.getByRole('textbox', { name: 'Question' }).press('Enter');
  await expect(page.getByText('India Batter has 4 runs.')).toBeVisible();
  await page.getByRole('button', { name: 'Dictate a question' }).click();
  await expect(page.getByRole('button', { name: 'Stop dictation' })).toHaveAttribute('aria-pressed','true');
  await page.getByRole('button', { name: 'Stop dictation' }).click();
  await expect(page.getByRole('button', { name: 'Dictate a question' })).toHaveAttribute('aria-pressed','false');

  await page.getByRole('button', { name: 'Share', exact: true }).click();
  const share = page.getByRole('dialog', { name: 'Share match' });
  await expect(share.getByRole('link', { name: 'WhatsApp' })).toHaveAttribute('href', /^https:\/\/wa\.me\//);
  await expect(share.getByRole('link', { name: 'X (Twitter)' })).toHaveAttribute('rel', 'noopener noreferrer');
  await share.getByRole('button', { name: 'Copy match link' }).click();
  await expect(share.getByRole('button', { name: 'Copied' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(url + '/match/' + fixture.id);
  await share.getByRole('button', { name: 'Copy live score' }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('IND 4/0 (0.1/20 ov)');
  await page.keyboard.press('Escape');
  await expect(share).toBeHidden();

  await page.getByRole('button', { name: 'Pin Mini-Score', exact: true }).click();
  const widget = page.locator('#score-float');
  const hero = page.locator('#score-detail');
  await expect(widget).toBeVisible();
  await hero.getByRole('button', { name: 'Sound off' }).click();
  await expect(widget.getByRole('button', { name: 'Sound on' })).toBeVisible();
  await page.evaluate(({ first, matchBall }) => {
    for (const [snapshot, replay] of [
      [first, true],
      [{ latest: 2, balls: [{ ...matchBall, seq: 2, key: 'first-unique-six', event: '6' }] }, false],
      [{ latest: 3, balls: [{ ...matchBall, seq: 3, key: 'first-unique-six', event: '6' }] }, false]
    ]) window.dispatchEvent(new CustomEvent('match-deliveries', { detail: { snapshot, replay } }));
  }, { first: snapshot, matchBall: ball });
  await expect.poll(() => page.evaluate(() => window.audioNotes.length)).toBe(4);
  await widget.getByRole('button', { name: 'Sound on' }).click();
  await expect(hero.getByRole('button', { name: 'Sound off' })).toBeVisible();
  await hero.getByRole('button', { name: 'Sound off' }).click();
  await page.reload();
  await expect(hero.getByRole('button', { name: 'Sound on' })).toBeVisible();
  expect(await page.evaluate(() => window.audioNotes.length)).toBe(0);

  for (const width of [1440, 1280, 768, 390, 375]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(page.getByRole('heading', { name: 'India vs Sri Lanka' })).toBeVisible();
    for (const tab of ['Predict','Live Chat','Ask AI','Scorecard','Commentary','Charts & Overs','Match Info & XI']) {
      await page.getByRole('button', { name: tab, exact: true }).click();
      if (tab === 'Ask AI') await page.getByRole('textbox', { name: 'Question' }).focus();
      const issues = await page.evaluate(() => {
        const issues = [];
        if (document.documentElement.scrollWidth > innerWidth) issues.push('page overflow');
        for (const selector of ['.search','.ask-form','.quick-asks','.score-dock','.hero-actions']) {
          const root = document.querySelector(selector);
          if (!root || !root.getClientRects().length) continue;
          const controls = [...root.querySelectorAll('input,button,a')].filter(node => node.getClientRects().length);
          for (const [index, control] of controls.entries()) {
            const a = control.getBoundingClientRect();
            for (const sibling of controls.slice(index + 1)) {
              const b = sibling.getBoundingClientRect();
              if (Math.min(a.right,b.right) - Math.max(a.left,b.left) > 1 &&
                  Math.min(a.bottom,b.bottom) - Math.max(a.top,b.top) > 1) issues.push(selector + ' controls overlap');
            }
          }
        }
        return issues;
      });
      expect(issues, width + 'px / ' + tab).toEqual([]);
    }
    await page.getByRole('button', { name: 'Share', exact: true }).click();
    const bounds = await share.boundingBox();
    expect(bounds?.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
    await page.getByRole('heading', { name: 'India vs Sri Lanka' }).click();
    await expect(share).toBeHidden();
  }
  expect(exceptions).toEqual([]);
});


test('home search and OTP fields stay inside the 375px viewport', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.route('**/api/cricket', route => route.fulfill({ json: board }));
  await page.route('**/api/cricket/stream**', route => route.fulfill({
    contentType: 'text/event-stream', body: 'event: scores\ndata: ' + JSON.stringify(board) + '\n\n'
  }));
  await page.goto(url);
  const search = page.getByRole('searchbox');
  await search.fill('India');
  await expect(page.locator('#search-results')).toBeVisible();
  const bounds = await page.locator('#search-results').boundingBox();
  expect(bounds?.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(375);
  await search.press('Escape');
  await expect(page.locator('#search-results')).toBeHidden();
  await expect(page.locator('.search-icon')).toHaveAttribute('width', '16');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('button', { name: 'Create account' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Another fan');
  await page.getByLabel('Email', { exact: true }).fill('mobile-test@example.test');
  await page.getByLabel('Password', { exact: true }).fill('MobileBrowser9!');
  await page.getByRole('button', { name: 'Sign up' }).click();
  await expect(page.getByText('Email delivery is disabled on this local server.', { exact: false })).toBeVisible();
  const fields = await page.locator('.code-grid input').evaluateAll(nodes => nodes.map(node => {
    const rect = node.getBoundingClientRect();
    return { left: rect.left, right: rect.right };
  }));
  expect(fields).toHaveLength(6);
  for (const [index, field] of fields.entries()) {
    expect(field.left).toBeGreaterThanOrEqual(0);
    expect(field.right).toBeLessThanOrEqual(375);
    if (index > 0) expect(field.left).toBeGreaterThanOrEqual(fields[index - 1].right);
  }
});
