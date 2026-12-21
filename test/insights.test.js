import assert from 'node:assert/strict';
import test from 'node:test';
import { summarizeActivity } from '../src/insights.js';
import { inTimeZone, moduleUrl } from './time-zone.js';

const end = (day, hour = 12, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();
const now = end(20);

function game(endedAt, result, playerColor = 'w', moves = ['e2e4', 'c7c5']) {
  return {
    id: String(endedAt), level: { id: 'casual', name: 'Casual', rating: 850 },
    playerColor, moves, result, endedAt,
  };
}

test('the current local day and six prior calendar days define the seven-day view', () => {
  const games = [
    game(end(13, 23, 59), 'loss'), game(end(14, 0), 'win'), game(end(20, 7), 'draw'),
    game(end(20, 8), 'loss'), game(end(21, 0), 'loss'),
  ];
  const week = summarizeActivity(games, 7, now);
  assert.deepEqual([week.total, week.wins, week.draws, week.losses, week.scoreRate, week.activeDays], [3, 1, 1, 1, .5, 2]);
  assert.deepEqual(week.weekdayCounts, [1, 0, 0, 0, 0, 0, 2]);
  assert.equal(summarizeActivity(games, 30, now).total, 4);
  assert.equal(summarizeActivity(games, null, now).total, 5);
});

test('30-day period crosses months at local midnight', () => {
  const previousMonth = (day, hour) => new Date(2026, 10, day, hour).getTime();
  const games = [game(previousMonth(20, 23), 'loss'), game(previousMonth(21, 0), 'win')];
  assert.equal(summarizeActivity(games, 30, now).total, 1);
  assert.equal(summarizeActivity(games, 7, now).scoreRate, null);
});

test('opening counts separate a first move as White from a response as Black, and omit games with no player move', () => {
  const games = [
    game(now, 'win'), game(now, 'draw', 'w', ['e2e4', 'e7e5']),
    game(now, 'loss', 'b'), game(now, 'win', 'b'), game(now, 'loss', 'b', ['e2e4']),
    game(now, 'loss', 'w', []), game(now, 'win', 'w', ['g1f3']),
  ];
  const stats = summarizeActivity(games, null, now);
  assert.equal(stats.total, 7);
  assert.deepEqual(stats.openings, [
    { line: '1. e4', color: 'w', total: 2, scoreRate: .75 },
    { line: '1. e4 c5', color: 'b', total: 2, scoreRate: .5 },
  ]);
});

test('an empty period has no percentage or attributed opening', () => {
  assert.deepEqual(summarizeActivity([], 7, now), {
    total: 0, wins: 0, draws: 0, losses: 0, activeDays: 0,
    scoreRate: null, weekdayCounts: [0, 0, 0, 0, 0, 0, 0], openings: [],
  });
});

test('a period that begins or ends on a day without a midnight still covers whole local days', () => {
  // Clocks in Cairo skip from 00:00 to 01:00 on 24 April 2026, and in Santiago on 6 September 2026.
  for (const [zone, month, changeDay] of [['Africa/Cairo', 3, 24], ['America/Santiago', 8, 6]]) {
    const counted = inTimeZone(zone, `
      const { summarizeActivity } = await import(${moduleUrl('insights.js')});
      const { buildTrend } = await import(${moduleUrl('trends.js')});
      const changeDay = ${changeDay};
      const at = (day, hour, minute = 0) => new Date(2026, ${month}, day, hour, minute).getTime();
      // Whether a game that finished at this moment falls in the seven days ending today,
      // according to Activity and according to Trends.
      const counts = (endedAt, now) => {
        const games = [{ id: 'game', endedAt, level: { id: 'club', name: 'Club', rating: 1250 },
          result: 'win', moves: ['e2e4'], playerColor: 'w' }];
        return [summarizeActivity(games, 7, now).total, buildTrend(games, { metric: 'games', days: 7, now }).games];
      };
      const onChangeDay = at(changeDay, 12), sixDaysLater = at(changeDay + 6, 12);
      return {
        firstInstantOfChangeDay: new Date(2026, ${month}, changeDay).getHours(),
        // Today is the day of the change. The first of the seven days starts at its own midnight.
        dayBeforeTheWindow: counts(at(changeDay - 7, 23, 50), onChangeDay),
        firstHalfHourOfTheWindow: counts(at(changeDay - 6, 0, 30), onChangeDay),
        lastHalfHourOfToday: counts(at(changeDay, 23, 30), onChangeDay),
        firstHalfHourOfTomorrow: counts(at(changeDay + 1, 0, 30), onChangeDay),
        // The day of the change is the first of the seven. It starts at 01:00.
        eveningBeforeTheChange: counts(at(changeDay - 1, 23, 50), sixDaysLater),
        firstMinutesAfterTheChange: counts(at(changeDay, 1, 10), sixDaysLater),
      };`);
    assert.deepEqual(counted, {
      firstInstantOfChangeDay: 1,
      dayBeforeTheWindow: [0, 0], firstHalfHourOfTheWindow: [1, 1],
      lastHalfHourOfToday: [1, 1], firstHalfHourOfTomorrow: [0, 0],
      eveningBeforeTheChange: [0, 0], firstMinutesAfterTheChange: [1, 1],
    }, zone);
  }
});
