import assert from 'node:assert/strict';
import test from 'node:test';
import { buildTrend } from '../src/trends.js';
import { getStats } from '../src/model.js';

const at = (d, h = 12) => new Date(2026, 11, d, h).getTime();
const club = { id: 'club', name: 'Club', rating: 1250 };
const expert = { id: 'expert', name: 'Expert', rating: 1700 };
function game(date, result = 'win', color = 'w', moves = ['e2e4', 'c7c5', 'g1f3'], level = club) {
  return { id: String(date), endedAt: date, level, result, moves, playerColor: color };
}

test('date plots retain recorded per-game ratings across out-of-order archives, windows and game filters', () => {
  const games = [game(at(20), 'draw'), game(at(1), 'loss'), game(at(15)), game(at(16))];
  const history = getStats({ games }).ratingHistory;
  const options = { days: 7, now: at(20), filters: { color: 'b' } };
  const plotted = buildTrend(games, options).buckets;
  assert.deepEqual(plotted.map(b => b.value), [history[1].rating, history[2].rating, history[3].rating,
    history[3].rating, history[3].rating, history[3].rating, history[0].rating]);
  assert.deepEqual(buildTrend(games, { ...options, metric: 'streak' }).buckets.map(b => b.value), [0, 1, 2, 2, 2, 2, 0]);
  assert.equal(buildTrend(games, { ...options, metric: 'peak' }).buckets.at(-1).value, Math.max(...history.map(h => h.rating)));
  assert.equal(buildTrend(games, { ...options, metric: 'change' }).games, 0);
});

test('game metrics honor local midnights and intersect opponent, side, opening and weekday filters', () => {
  const games = [
    game(at(13, 23)), game(at(14, 0)), game(at(20, 4), 'win', 'b'),
    game(at(20, 6), 'draw', 'b'), game(at(20, 8), 'loss', 'w'),
    game(at(20, 10), 'win', 'b', ['e2e4', 'e7e5']), game(at(20, 11), 'loss', 'b', undefined, expert),
    game(at(21, 0)),
  ];
  const opts = { days: 7, now: at(20), filters: { opponent: 'club', color: 'b', opening: 'e2e4 c7c5', weekday: String(new Date(at(20)).getDay()) } };
  assert.equal(buildTrend(games, { ...opts, metric: 'games', filters: {} }).games, 6);
  for (const [metric, expected] of Object.entries({ games: 2, wins: 1, draws: 1, losses: 0, moves: 2, movesPerGame: 1, scoreRate: 75, winRate: 50, activeDays: 1 })) {
    const { buckets } = buildTrend(games, { ...opts, metric });
    assert.equal(buckets.at(-1).value, expected);
    assert.equal(buckets[0].games, 0);
  }
  assert.equal(buildTrend(games, { ...opts, metric: 'winRate' }).buckets[0].value, null);
  assert.equal(buildTrend(games, { ...opts, metric: 'wins' }).buckets[0].value, 0);
});

test('partial move analysis and forced decisions retain distinct counts, denominators and unknown days', () => {
  const games = [game(at(15)), game(at(16)), game(at(17)), game(at(18), 'loss', 'w', [])];
  const summaries = new Map([
    [games[1].id, { best: 0, good: 1, miss: 0, forced: 0, analyzed: 1, decisions: 1 }],
    [games[2].id, { best: 0, good: 0, miss: 0, forced: 2, analyzed: 2, decisions: 0 }],
  ]);
  const opts = { days: null, qualityStore: { summary: g => summaries.get(g.id) } };
  const series = metric => buildTrend(games, { ...opts, metric }).buckets.map(b => b.value);
  assert.deepEqual(series('coverage'), [0, 50, 100, null]);
  assert.deepEqual(series('goodRate'), [null, 100, null, null]);
  assert.deepEqual(series('bestRate'), [null, 0, null, null]);
  assert.deepEqual(series('miss'), [null, 0, 0, null]);
  assert.deepEqual(series('forced'), [null, 0, 2, null]);
});

test('the calendar spans seasonal clock changes and adapts long archives to a bounded number of periods', () => {
  const time = (...args) => new Date(...args).getTime();
  const games = [game(time(2026, 2, 6, 23, 59)), game(time(2026, 2, 7, 0)), game(time(2026, 2, 8, 23, 59)), game(time(2026, 2, 13, 23, 59))];
  const week = buildTrend(games, { metric: 'games', days: 7, now: time(2026, 2, 13, 9) });
  assert.deepEqual(week.buckets.map(b => b.value), [1, 1, 0, 0, 0, 0, 1]);
  for (const [year, step] of [[2026, 'week'], [2024, 'month'], [1969, 'year']]) {
    const all = buildTrend([game(time(year, 0, 1)), game(time(2026, 6, 1))], { metric: 'activeDays', days: null });
    assert.equal(all.step, step);
    assert.ok(all.buckets.length <= 61);
    assert.equal(all.buckets.reduce((sum, b) => sum + b.value, 0), 2);
    for (let i = 1; i < all.buckets.length; i++) assert.equal(all.buckets[i].start, all.buckets[i - 1].end + 1);
  }
});

test('the peak series counts the starting rating, matches Stats, and follows the rating once it climbs', () => {
  const beginner = { id: 'beginner', name: 'Beginner', rating: 450 };
  const games = [game(at(10), 'loss', 'w', undefined, beginner), game(at(11)), game(at(12), 'loss'), game(at(13)), game(at(14))];
  const series = metric => buildTrend(games, { metric, days: 7, now: at(14) }).buckets.map(bucket => bucket.value);
  assert.deepEqual(series('rating'), [null, null, 1137, 1179, 1153, 1194, 1231]);
  // The peak used to read 1137, 1179, 1179, 1194, 1231: below the 1200 the player began with.
  assert.deepEqual(series('peak'), [null, null, 1200, 1200, 1200, 1200, 1231]);
  for (let count = 1; count <= games.length; count++) {
    const played = games.slice(0, count);
    const lastValue = buildTrend(played, { metric: 'peak', days: null }).buckets.at(-1).value;
    assert.equal(lastValue, getStats({ games: played }).peakRating);
  }
});
