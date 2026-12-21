// Shared by the saved-games tests. Not a test file itself.
import { summarizeActivity } from '../src/insights.js';
import { getStats, openingMoves } from '../src/model.js';
import { buildTrend, trendMetrics } from '../src/trends.js';

export const PERIODS = [7, 30, null];

/** Every single filter value the record offers, and the combinations of two or three of them. */
export function filterChoices(games) {
  const opponents = [...new Set(games.map(game => game.level.id))];
  const openings = new Map();
  for (const game of games) {
    const key = openingMoves(game)?.join(' ');
    if (key) openings.set(key, (openings.get(key) ?? 0) + 1);
  }
  const weekdays = ['0', '1', '2', '3', '4', '5', '6'];
  const choices = [['no filter', {}]];
  for (const color of ['w', 'b']) choices.push(['color ' + color, { color }]);
  for (const opponent of opponents) choices.push(['opponent ' + opponent, { opponent }]);
  for (const opening of openings.keys()) choices.push(['opening ' + opening, { opening }]);
  for (const weekday of weekdays) choices.push(['weekday ' + weekday, { weekday }]);
  for (const color of ['w', 'b']) {
    for (const opponent of opponents) choices.push([`color ${color} opponent ${opponent}`, { color, opponent }]);
    for (const weekday of weekdays) choices.push([`color ${color} weekday ${weekday}`, { color, weekday }]);
  }
  for (const opponent of opponents) {
    for (const weekday of weekdays) choices.push([`opponent ${opponent} weekday ${weekday}`, { opponent, weekday }]);
  }
  const common = [...openings].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([opening]) => opening);
  for (const opening of common) {
    for (const opponent of opponents) {
      choices.push([`opening ${opening} opponent ${opponent}`, { opening, opponent }]);
      choices.push([`opening ${opening} opponent ${opponent} weekday 6`, { opening, opponent, weekday: '6' }]);
    }
  }
  return choices;
}

/**
 * Everything the app derives from the finished games, as one entry of JSON text per item:
 * the rating, record and streaks, each row of Game history, Activity for each period, every
 * Trends statistic for each period and filter choice, and the Move quality totals.
 */
export function derivedOutput(games, qualityStore, now) {
  const output = new Map();
  const add = (name, value) => output.set(name, JSON.stringify(value));
  const stats = getStats({ games });
  add('stats', stats);
  add('game history', games.map((game, index) => [game.id, game.result, game.reason, game.playerColor, game.level,
    game.startedAt, game.endedAt, stats.ratingHistory[index].rating, stats.ratingHistory[index].change]));
  for (const days of PERIODS) add('activity ' + days, summarizeActivity(games, days, now));
  const choices = filterChoices(games);
  for (const metric of trendMetrics) {
    for (const days of PERIODS) {
      for (const [name, filters] of choices) {
        add(`trend ${metric} · ${days} days · ${name}`, buildTrend(games, { metric, days, now, filters, qualityStore }));
      }
    }
  }
  add('move quality totals', qualityStore.summary());
  add('move quality by game', games.map(game => qualityStore.summary(game)));
  return output;
}

/** The names of the items that differ between two outputs of `derivedOutput`. */
export function differences(before, after) {
  const names = new Set([...before.keys(), ...after.keys()]);
  return [...names].filter(name => before.get(name) !== after.get(name));
}
