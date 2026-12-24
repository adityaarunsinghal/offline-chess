import assert from 'node:assert/strict';
import test from 'node:test';
import { buildTrend, trendMetrics } from '../src/trends.js';
import { getStats, STARTING_RATING, summarizeGame } from '../src/model.js';
import { createQualityStore } from '../src/quality-store.js';
import { QUALITY_VERSION } from '../src/quality-engine.js';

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

test('opponent colors identify the games in a plotted interval without changing its value', () => {
  const games = [
    game(at(13), 'loss'), game(at(20, 9), 'win'),
    game(at(20, 10), 'draw', 'w', undefined, expert), game(at(20, 11), 'loss', 'b'),
  ];
  const options = { days: 7, now: at(20), metric: 'winRate' };
  const clubOnly = { id: 'club', name: 'Club', games: 1 };
  const expertOnly = { id: 'expert', name: 'Expert', games: 1 };
  const all = buildTrend(games, options).buckets;
  assert.deepEqual(all.at(-1).opponents, [{ ...clubOnly, games: 2 }, expertOnly]);
  assert.deepEqual(all[0].opponents, []);
  const white = buildTrend(games, { ...options, filters: { color: 'w' } }).buckets.at(-1);
  assert.deepEqual(white.opponents, [clubOnly, expertOnly]);
  assert.equal(white.value, 50);
  assert.deepEqual(buildTrend(games, { ...options, filters: { opponent: 'expert' } }).buckets.at(-1).opponents, []);
  const off = buildTrend(games, { ...options, showOpponentColors: false }).buckets;
  assert.deepEqual(off, all.map(bucket => ({ ...bucket, opponents: [] })));

  const ratings = buildTrend(games, { ...options, metric: 'rating', filters: { opponent: 'expert' } }).buckets;
  assert.ok(ratings[0].value !== null);
  assert.deepEqual(ratings[0].opponents, []); // A carried rating has no game in this interval.
  assert.deepEqual(ratings.at(-1).opponents, all.at(-1).opponents);
  const perGame = buildTrend(games, { ...options, axis: 'game' }).buckets;
  assert.deepEqual(perGame.map(bucket => bucket.opponents), [[clubOnly], [clubOnly], [expertOnly], [clubOnly]]);
});

test('partial move analysis and forced decisions retain distinct counts, denominators and unknown days', () => {
  const games = [game(at(15)), game(at(16)), game(at(17)), game(at(18), 'loss', 'w', [])];
  const summaries = new Map([
    [games[1].id, { best: 0, great: 0, ok: 1, good: 0, miss: 0, forced: 0, analyzed: 1, decisions: 1 }],
    [games[2].id, { best: 0, great: 0, ok: 0, good: 0, miss: 0, forced: 2, analyzed: 2, decisions: 0 }],
  ]);
  const opts = { days: null, qualityStore: { summary: g => summaries.get(g.id) } };
  const series = metric => buildTrend(games, { ...opts, metric }).buckets.map(b => b.value);
  assert.deepEqual(series('coverage'), [0, 50, 100, null]);
  assert.deepEqual(series('okRate'), [null, 100, null, null]);
  assert.deepEqual(series('greatRate'), [null, 0, null, null]);
  assert.deepEqual(series('bestRate'), [null, 0, null, null]);
  assert.deepEqual(series('miss'), [null, 0, 0, null]);
  assert.deepEqual(series('forced'), [null, 0, 2, null]);
});

test('mixed reviews use their own choice denominators and preserve unknown Great and OK counts', t => {
  const moves = ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'f8c5', 'd2d3', 'g8f6', 'b1c3', 'd7d6', 'c1g5'];
  function retained(time, plies, review) {
    const finished = { ...game(time, 'loss', 'w', moves.slice(0, plies)), startedAt: time, reason: 'resignation' };
    return summarizeGame(finished, review);
  }
  const earlier = { method: 'garbo-review-3-adaptive4-lines-win10', best: 1, good: 2, miss: 0, forced: 1 };
  const current = { method: QUALITY_VERSION, best: 1, great: 1, ok: 2, miss: 1, forced: 1 };
  const games = [
    retained(at(10), 7, earlier), retained(at(11, 8), 7, earlier), retained(at(11, 18), 11, current),
    retained(at(12), 3, { ...earlier, good: 0, miss: 1, forced: 0 }),
  ];
  const qualityStore = createQualityStore({ indexedDB: null });
  t.after(() => qualityStore.close());
  qualityStore.setGames(games);
  const values = (metric, axis) => buildTrend(games, { metric, axis, days: null, qualityStore }).buckets.map(b => b.value);
  const expected = {
    great: [[null, 1, 0], [null, null, 1, 0]],
    ok: [[null, 2, 0], [null, null, 2, 0]],
    greatRate: [[null, 20, null], [null, null, 20, null]],
    okRate: [[null, 40, null], [null, null, 40, null]],
    good: [[2, 2, 0], [2, 2, null, 0]],
    goodRate: [[200 / 3, 200 / 3, 0], [200 / 3, 200 / 3, null, 0]],
    bestRate: [[100 / 3, 25, 50], [100 / 3, 100 / 3, 20, 50]],
    missRate: [[0, 12.5, 50], [0, 0, 20, 50]],
    forced: [[1, 2, 0], [1, 1, 1, 0]],
    coverage: [[100, 100, 100], [100, 100, 100, 100]],
  };
  for (const [metric, [byDate, byGame]] of Object.entries(expected)) {
    assert.deepEqual(values(metric, 'date'), byDate, metric);
    assert.deepEqual(values(metric, 'game'), byGame, metric);
  }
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

test('every statistic distinguishes same-day games, including finish-time ties and a retained summary', () => {
  const win = game(at(20, 9));
  const draw = { ...game(at(20, 9), 'draw', 'b'), id: 'same-time' };
  const loss = game(at(20, 18), 'loss', 'w', []);
  const reviews = new Map([
    [win.id, { method: QUALITY_VERSION, best: 1, great: 0, ok: 0, miss: 0, forced: 0 }],
    [draw.id, { method: QUALITY_VERSION, best: 0, great: 0, ok: 0, miss: 0, forced: 1 }],
  ]);
  const qualityStore = { summary(record) {
    const review = record.review ?? reviews.get(record.id);
    if (!review) return null;
    const decisions = review.best + review.great + review.ok + review.miss;
    return { ...review, good: 0, decisions, analyzed: decisions + review.forced };
  } };
  // The archive rates the loss first. Its late finish puts it last on the chart.
  const full = [loss, win, draw];
  const retained = [loss, win, summarizeGame(draw, reviews.get(draw.id))];
  const history = getStats({ games: full }).ratingHistory;
  const ratings = [history[1].rating, history[2].rating, history[0].rating];
  const expected = {
    rating: ratings, peak: ratings.map((_, i) => Math.max(STARTING_RATING, ...ratings.slice(0, i + 1))),
    change: [history[1].change, history[2].change, history[0].change], placement: [9, 8, 7],
    games: [1, 1, 1], wins: [1, 0, 0], draws: [0, 1, 0], losses: [0, 0, 1],
    winRate: [100, 0, 0], scoreRate: [100, 50, 0], streak: [1, 0, 0], bestStreak: [1, 1, 1],
    activeDays: [1, 1, 1], moves: [2, 1, 0], movesPerGame: [2, 1, 0],
    best: [1, 0, null], great: [0, 0, null], ok: [0, 0, null], good: [null, null, null], miss: [0, 0, null], forced: [0, 1, null],
    bestRate: [100, null, null], greatRate: [0, null, null], okRate: [0, null, null], goodRate: [null, null, null],
    missRate: [0, null, null], coverage: [50, 100, null],
  };
  assert.deepEqual(Object.keys(expected).sort(), [...trendMetrics].sort());
  for (const [metric, values] of Object.entries(expected)) {
    const options = { metric, axis: 'game', qualityStore };
    const trend = buildTrend(full, options);
    assert.equal(trend.axis, 'game');
    assert.equal(trend.step, 'game');
    assert.equal(trend.gamesPerBucket, 1);
    assert.deepEqual([trend.first, trend.last], [1, 3]);
    assert.deepEqual(trend.buckets.map(b => [b.start, b.end]), [[1, 1], [2, 2], [3, 3]]);
    assert.deepEqual(trend.buckets.map(b => b.value), values, metric);
    assert.deepEqual(buildTrend(retained, options), trend, metric);
  }
});

test('game windows keep absolute numbers, apply intersecting filters after windowing, and retain full-history snapshots', () => {
  const games = Array.from({ length: 12 }, (_, i) => game(at(1 + i), 'win', 'b'));
  games[9] = game(at(10), 'draw', 'b', undefined, expert);
  games[11] = game(at(12), 'loss');
  const options = { axis: 'game', gameLimit: 10, filters: { opponent: 'club', color: 'b', opening: 'e2e4 c7c5', weekday: String(new Date(at(11)).getDay()) } };
  const trend = buildTrend(games, { ...options, metric: 'losses' });
  assert.deepEqual([trend.first, trend.last, trend.games, trend.moves], [3, 12, 2, 2]);
  assert.deepEqual(trend.buckets.filter(b => b.value !== null).map(b => [b.start, b.value]), [[4, 0], [11, 0]]);
  assert.deepEqual(buildTrend(games, { ...options, metric: 'streak' }).buckets.map(b => b.value),
    [3, 4, 5, 6, 7, 8, 9, 0, 1, 0]);
  assert.deepEqual(buildTrend(games, { ...options, metric: 'bestStreak' }).buckets.map(b => b.value),
    [3, 4, 5, 6, 7, 8, 9, 9, 9, 9]);
  const read = [];
  const qualityStore = { summary(record) {
    read.push(record.id);
    return { best: 0, great: 1, ok: 0, good: 0, miss: 0, forced: 0, analyzed: 1, decisions: 1, warning: 'Analysis warning' };
  } };
  const quality = buildTrend(games, { ...options, metric: 'greatRate', qualityStore });
  assert.deepEqual(read, [games[3].id, games[10].id]);
  assert.equal(quality.warning, 'Analysis warning');
  assert.equal(quality.analyzed, 2);
  assert.deepEqual(quality.buckets.filter(b => b.value !== null).map(b => [b.start, b.value]), [[4, 100], [11, 100]]);
});

test('long game ranges group contiguous numbers and count distinct local dates within each group', () => {
  const games = Array.from({ length: 183 }, (_, i) => game(at(1 + Math.floor(i / 5)) + i, i % 2 ? 'loss' : 'win'));
  const options = { axis: 'game', gameLimit: 174 };
  const trend = buildTrend(games, { ...options, metric: 'activeDays' });
  const history = getStats({ games }).ratingHistory;
  const ratings = buildTrend(games, { ...options, metric: 'rating' });
  assert.deepEqual([trend.first, trend.last, trend.games, trend.gamesPerBucket], [10, 183, 174, 3]);
  assert.ok(trend.buckets.length <= 60);
  let next = trend.first;
  for (const [i, bucket] of trend.buckets.entries()) {
    assert.equal(bucket.start, next);
    assert.equal(bucket.end, Math.min(next + trend.gamesPerBucket - 1, trend.last));
    assert.equal(bucket.games, bucket.end - bucket.start + 1);
    const dates = games.slice(bucket.start - 1, bucket.end).map(g => new Date(g.endedAt).toDateString());
    assert.equal(bucket.value, new Set(dates).size);
    assert.equal(ratings.buckets[i].value, history[bucket.end - 1].rating);
    next = bucket.end + 1;
  }
  assert.equal(next, trend.last + 1);
  const all = buildTrend(games, { axis: 'game', metric: 'games' });
  assert.deepEqual([all.first, all.last, all.buckets.at(-1).games], [1, 183, 3]);
  const empty = buildTrend([], options);
  assert.deepEqual([empty.first, empty.last, empty.games, empty.buckets], [null, null, 0, []]);
});
