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
  await page.route('**/api/matches/*/ask', route => route.fulfill({ json: { answer: 'One boundary is recorded.' } }));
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
  await page.addInitScript(() => Object.defineProperty(window, 'documentPictureInPicture', { value: undefined }));
  await page.reload();
  await page.getByRole('button', { name: 'Pin Mini-Score', exact: true }).click();
  await expect(page.locator('#score-float')).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('heading', { name: 'India vs Sri Lanka' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(exceptions).toEqual([]);
});
