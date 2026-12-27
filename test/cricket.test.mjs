import test from 'node:test';
import assert from 'node:assert/strict';
import { deliver, innings, bucket } from '../cricket.mjs';

test('extras do not advance the over and count toward its settled bucket', () => {
  let state = innings(1, 1);
  let ball;
  const input = ['WD', 'NB', 4, 1, 0, 1, 0, 2];
  for (const [index, event] of input.entries()) {
    ({ state, ball } = deliver(state, index + 1, event));
    assert.equal(ball.seq, index + 1);
  }
  assert.equal(ball.score.overs, '1.0');
  assert.equal(ball.score.runs, 10);
  assert.equal(ball.score.extras, 2);
  assert.equal(ball.score.runRate, 10);
  assert.equal(ball.completedOver, true);
  assert.equal(bucket(ball.overRuns), '6-10');
  assert.equal(deliver(state, 9, 6).state.recent.length, 1);
});

test('free hit suppresses a sampled dismissal and a wide can win the chase', () => {
  let state = innings(7, 2, 3);
  ({ state } = deliver(state, 1, 'NB'));
  const wide = deliver(state, 2, 'WD');
  const hit = deliver(wide.state, 3, 'W');
  assert.equal(hit.ball.wicket, false);
  assert.equal(hit.state.legal, 1);
  const winner = deliver(hit.state, 4, 'WD');
  assert.equal(winner.ball.ended, true);
  assert.equal(winner.state.legal, 1);
  assert.equal(winner.ball.score.needed, 0);
});
