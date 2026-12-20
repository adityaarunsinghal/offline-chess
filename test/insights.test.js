import assert from 'node:assert/strict';
import test from 'node:test';
import { summarizeActivity } from '../src/insights.js';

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
