// Shared by the saved-games tests. Not a test file itself.
import { Chess } from 'chess.js';
import { LEVELS } from '../src/levels.js';
import { QUALITY_VERSION } from '../src/quality-engine.js';

export const LEGACY_METHOD = 'garbo-review-3-adaptive4-lines-win10';

function generator(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

function line(sans) {
  const chess = new Chess();
  return sans.split(' ').map(san => chess.move(san).lan);
}

// Short games that end in each way the app records, beside the random ones below.
const fixed = [
  { color: 'b', moves: line('f3 e5 g4 Qh4#'), reason: 'checkmate', result: 'win' },
  { color: 'w', moves: line('f3 e5 g4 Qh4#'), reason: 'checkmate', result: 'loss' },
  { color: 'w', moves: line('e4 e5 Qh5 Ke7 Qxe5#'), reason: 'checkmate', result: 'win' },
  { color: 'w', moves: line('Nf3 Nf6 Ng1 Ng8 Nf3 Nf6 Ng1 Ng8'), reason: 'repetition', result: 'draw' },
  { color: 'b', moves: line('Nf3 Nf6 Ng1 Ng8 Nf3 Nf6 Ng1 Ng8'), reason: 'repetition', result: 'draw' },
  { color: 'b', moves: line('e3 a5 Qh5 Ra6 Qxa5 h5 Qxc7 Rah6 h4 f6 Qxd7+ Kf7 Qxb7 Qd3 Qxb8 Qh7 Qxc8 Kg6 Qe6'),
    reason: 'stalemate', result: 'draw' },
  // Resigned before the player moved: no opening and no move to review.
  { color: 'w', moves: [], reason: 'resignation', result: 'loss' },
  { color: 'b', moves: [], reason: 'resignation', result: 'loss' },
  { color: 'b', moves: line('d4'), reason: 'resignation', result: 'loss' },
  { color: 'w', moves: line('c4'), reason: 'resignation', result: 'loss' },
];

/**
 * `count` finished games with distinct legal move lists, both colours, every opponent, every
 * way of ending, several games on some days and none on others, and a few that finished
 * out of archive order. The same seed always gives the same record.
 */
export function makeArchive(count, { seed = 83, start = Date.UTC(2025, 9, 3, 7, 40), maxPlies = 70 } = {}) {
  // Each game follows from the ones before it, so a shorter record is the start of a longer one.
  const name = [seed, start, maxPlies].join(' ');
  if (!(generated.get(name)?.length >= count)) generated.set(name, generate(count, seed, start, maxPlies));
  return structuredClone(generated.get(name).slice(0, count));
}

const generated = new Map();

function generate(count, seed, start, maxPlies) {
  const random = generator(seed);
  const games = [];
  let clock = start;
  while (games.length < count) {
    const index = games.length;
    let playerColor = index % 3 ? 'w' : 'b';
    let moves, reason, result;
    if (index % 9 === 4) {
      ({ color: playerColor, moves, reason, result } = fixed[Math.floor(index / 9) % fixed.length]);
    } else {
      const chess = new Chess();
      moves = [];
      const target = 6 + Math.floor(random() * (maxPlies - 5));
      while (moves.length < target && !chess.isGameOver()) {
        const legal = chess.moves();
        const mate = legal.find(san => san.endsWith('#'));
        const tactical = legal.filter(san => san.includes('x') || san.endsWith('+'));
        const choices = tactical.length && random() < 0.55 ? tactical : legal;
        moves.push(chess.move(mate ?? choices[Math.floor(random() * choices.length)]).lan);
      }
      reason = 'resignation';
      result = 'loss';
      if (chess.isCheckmate()) {
        reason = 'checkmate';
        result = chess.turn() === playerColor ? 'loss' : 'win';
      } else if (chess.isStalemate()) [reason, result] = ['stalemate', 'draw'];
      else if (chess.isInsufficientMaterial()) [reason, result] = ['insufficient-material', 'draw'];
      else if (chess.isThreefoldRepetition()) [reason, result] = ['repetition', 'draw'];
      else if (chess.isDrawByFiftyMoves()) [reason, result] = ['fifty-move', 'draw'];
    }
    const { id, name, rating } = LEVELS[Math.floor(random() * LEVELS.length)];
    // Between twenty minutes and three days apart, so some days hold several games.
    clock += Math.floor((random() < 0.6 ? 20 + random() * 300 : 600 + random() * 3700) * 60_000);
    const startedAt = clock;
    let endedAt = startedAt + 4000 + moves.length * 9000;
    // One game in fifteen was finished late, after games that started later.
    if (index % 15 === 7) endedAt += 5 * 86_400_000;
    games.push({ id: 'game-' + String(index).padStart(5, '0'), playerColor, level: { id, name, rating }, moves, startedAt, result, reason, endedAt });
  }
  return games;
}

function playerMoves(game) {
  return Math.floor((game.moves.length + (game.playerColor === 'w' ? 1 : 0)) / 2);
}

/** A complete review of each game: every one of the player's moves in exactly one category. */
export function makeReviews(games, { seed = 7, method = QUALITY_VERSION } = {}) {
  const random = generator(seed);
  const reviews = new Map();
  for (const game of games) {
    const review = { game, method, best: 0, ...(method === LEGACY_METHOD ? { good: 0 } : { great: 0, ok: 0 }), miss: 0, forced: 0 };
    for (let move = 0; move < playerMoves(game); move++) {
      const roll = random();
      let category = roll < 0.42 ? 'best' : roll < 0.61 ? 'great' : roll < 0.78 ? 'ok' : roll < 0.94 ? 'miss' : 'forced';
      if (method === LEGACY_METHOD && (category === 'great' || category === 'ok')) category = 'good';
      review[category]++;
    }
    reviews.set(game.id, review);
  }
  return reviews;
}

export function backupText(games, active = null) {
  const hasSplit = games.some(game => game.review && 'great' in game.review);
  const timed = active?.activeMs !== undefined || games.some(game => game.activeMs !== undefined);
  const version = hasSplit ? 4 : timed ? 3 : games.some(game => game.moves === undefined) ? 2 : 1;
  return JSON.stringify({ format: 'pocket-chess', version, active, games });
}

/**
 * A long record for timing: the 300 generated games repeated under new IDs, three hours
 * apart, so `count` games span about `count / 8` days.
 */
export function longRecord(count, start = Date.UTC(2025, 2, 1, 6)) {
  const base = makeArchive(300);
  return Array.from({ length: count }, (_, index) => {
    const game = base[index % base.length];
    const startedAt = start + index * 3 * 3_600_000;
    return { ...game, id: 'long-' + String(index).padStart(6, '0'), startedAt, endedAt: startedAt + (game.endedAt - game.startedAt) % 3_000_000 };
  });
}
