import assert from 'node:assert/strict';
import test from 'node:test';
import { createDeliveryAlerts, deliveryCue } from '../public/live-sound.js';
import { matchFromURL, scoreToShare } from '../public/match-links.js';

test('bells skip replay and play once for a repeated delivery event key', () => {
  const played = [];
  const receive = createDeliveryAlerts((cue, key) => played.push([cue,key]));
  const make = (seq, key, fields) => ({ seq,key,...fields });
  receive('match', { latest: 1, balls: [make(1, 'one', { wicket: true })] }, true);
  receive('match', { latest: 3, balls: [make(2, 'two', { event: 'NB', boundary: 6 }), make(3, 'three', { milestone: true })] });
  receive('match', { latest: 4, balls: [make(4, 'two', { event: '6' })] });
  receive('match', { latest: 5, balls: [make(5, 'five', { event: '0' })] });
  assert.deepEqual(played, [['six','match:two'],['milestone','match:three']]);
  assert.equal(deliveryCue({ event: '4' }), 'four');
  assert.equal(deliveryCue({ wicket: true }), 'wicket');
});

test('shared match snapshots use canonical links and server scores', () => {
  const origin = 'https://krikbuzz.example';
  const item = { id: 'espn-42-123', title: 'India vs Sri Lanka', state: 'live',
    teams: [{ code: 'IND', score: '36/0 (1.4 ov)' }, { code: 'SL' }] };
  const shared = scoreToShare(item, { batters: [{ name: 'Batter', runs: 32, faced: 10 }] }, origin);
  assert.equal(shared.url, origin + '/match/espn-42-123');
  assert.match(shared.snapshot, /IND 36\/0 \(1\.4 ov\) vs SL · Batter 32\(10\)/);
  assert.equal(matchFromURL(new URL(shared.url)), item.id);
  assert.equal(matchFromURL(new URL('/?match=espn-42-123', origin)), item.id);
  assert.equal(matchFromURL(new URL('/match/unrelated', origin)), null);
});
