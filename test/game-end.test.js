import assert from 'node:assert/strict';
import test from 'node:test';
import { formatElapsed, gameEndHtml, summarizeGameEnd } from '../src/game-end.js';
import { getStats } from '../src/model.js';

const casual = { id: 'casual', name: 'Casual', rating: 850 };
const expert = { id: 'expert', name: 'Expert', rating: 1700 };
const mate = ['f2f3', 'e7e5', 'g2g4', 'd8h4'];
function game(id, result, level = casual, extra = {}) {
  return {
    id: String(id), playerColor: 'b', level, moves: mate, startedAt: 1000, endedAt: 193_000,
    result, reason: result === 'draw' ? 'repetition' : 'checkmate', ...extra,
  };
}
const text = (html, name) => html.match(new RegExp('data-end="' + name + '"[^>]*>([^<]*)<'))[1];

test('the summary reads the newest game from the stored record and nothing else', () => {
  const games = [game(1, 'win'), game(2, 'loss', expert), game(3, 'win'), game(4, 'win')];
  const stats = getStats({ games });
  const summary = summarizeGameEnd({ games }, games[3]);
  const rated = stats.ratingHistory[3];
  assert.deepEqual(
    [summary.ratingBefore, summary.rating, summary.change],
    [rated.ratingBefore, rated.rating, rated.rating - rated.ratingBefore]);
  assert.equal(summary.rating, stats.rating);
  assert.deepEqual(summary.record, { wins: 3, draws: 0, losses: 0 });
  assert.deepEqual([summary.winStreak, summary.bestWinStreak], [2, 2]);
  assert.deepEqual(summary.placement, { game: 4, of: 10 });
  assert.equal(summary.moves, 2);
  assert.equal(summary.elapsedMs, 192_000);
  assert.deepEqual([summary.title, summary.reason, summary.playerColor, summary.opponent],
    ['You won', 'Checkmate', 'Black', 'Casual']);

  // An older game has no claim on the current rating, streak or placement count.
  assert.equal(summarizeGameEnd({ games }, games[1]), null);
  assert.equal(summarizeGameEnd({ games: [] }, undefined), null);
  assert.equal(summarizeGameEnd({ games }, { ...games[3], result: undefined }), null);
});

test('placement progress stops after the tenth game and each result words its own rating change', () => {
  const ten = Array.from({ length: 10 }, (_, i) => game(i, i % 2 ? 'loss' : 'win'));
  assert.deepEqual(summarizeGameEnd({ games: ten }, ten[9]).placement, { game: 10, of: 10 });
  const eleven = [...ten, game(10, 'draw', expert, { moves: mate.slice(0, 3), endedAt: 1000 })];
  const draw = summarizeGameEnd({ games: eleven }, eleven[10]);
  assert.equal(draw.placement, null);
  assert.deepEqual([draw.title, draw.reason, draw.moves, draw.elapsedMs], ['Draw', 'Threefold repetition', 2, 0]);
  assert.deepEqual(draw.record, { wins: 0, draws: 1, losses: 0 });
  assert.deepEqual([draw.winStreak, draw.bestWinStreak], [0, 1]);

  const drawn = gameEndHtml(draw);
  assert.match(drawn, /data-result="draw"/);
  assert.equal(text(drawn, 'delta'), '+' + draw.change);
  assert.equal(text(drawn, 'caption'), 'Practice rating');
  assert.equal(text(drawn, 'record'), '0W 1D 0L');
  assert.match(drawn, /0 wins, 1 draw, 0 losses/);
  assert.match(drawn, /<span data-end="streak">0<\/span> <small>best 1<\/small>/);

  const lost = gameEndHtml(summarizeGameEnd({ games: ten }, ten[9]));
  assert.match(text(lost, 'delta'), /^−\d+$/);
  assert.match(lost, /data-trend="down"/);
  assert.match(lost, />down \d+\.</);
  assert.equal(text(lost, 'caption'), 'Practice rating · placement game 10 of 10');

  const level = gameEndHtml({ ...draw, change: 0, ratingBefore: 1200, rating: 1200, winStreak: 3, bestWinStreak: 3, opponent: 'A&B <i>' });
  assert.equal(text(level, 'delta'), '±0');
  assert.match(level, /data-trend="level"/);
  assert.match(level, />no change\.</);
  assert.match(level, /<small>your best<\/small>/);
  assert.match(level, /against A&amp;B &lt;i&gt;/);
  assert.doesNotMatch(level, /<i>/);
});

test('elapsed time reads like a chess clock and has a spoken form', () => {
  assert.deepEqual(formatElapsed(0), { text: '0:00', spoken: '0 seconds' });
  assert.deepEqual(formatElapsed(-5), { text: '0:00', spoken: '0 seconds' });
  assert.deepEqual(formatElapsed(42_999), { text: '0:42', spoken: '42 seconds' });
  assert.deepEqual(formatElapsed(61_000), { text: '1:01', spoken: '1 minute 1 second' });
  assert.deepEqual(formatElapsed(192_000), { text: '3:12', spoken: '3 minutes 12 seconds' });
  assert.deepEqual(formatElapsed(3_909_000), { text: '1:05:09', spoken: '1 hour 5 minutes' });
  assert.deepEqual(formatElapsed(183_600_000), { text: '2 d 3 h', spoken: '2 days 3 hours' });
});

test('result labels distinguish measured board time, partial time and old elapsed time', () => {
  for (const [timing, label, ms] of [
    [{ activeMs: 0 }, 'Play time', 0],
    [{ activeMs: 4_000, partialPlayTime: true }, 'Play time', 4_000],
    [{}, 'Elapsed', 192_000],
  ]) {
    const record = game(1, 'win', casual, timing);
    const summary = summarizeGameEnd({ games: [record] }, record);
    assert.equal(summary.elapsedMs, ms);
    const html = gameEndHtml(summary);
    assert.ok(html.includes('<dt>' + label + '</dt>'));
    assert.equal(html.includes('since update'), Boolean(timing.partialPlayTime));
  }
});
