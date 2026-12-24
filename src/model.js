import { Chess } from 'chess.js';
import { LEVELS } from './levels.js';
import { createPlayClock, includePlayTime } from './play-clock.js';

export const STARTING_RATING = 1200;
export const PLACEMENT_GAMES = 10;
// The app shipped as Pocket Chess through 1.2.0. Backup, database, cache and preference
// identifiers keep that name so earlier exported backups and browser installs stay readable.
const BACKUP_FORMAT = 'pocket-chess';
// Version 2 added summaries, version 3 added foreground time, and version 4 added
// separate Great and OK counts. Export uses the earliest format that holds the record.
const BACKUP_VERSION = 4;
// Far above any real archive (an export is a few hundred bytes per game), and low enough
// that a crafted file is refused before it can exhaust a phone's memory.
export const MAX_BACKUP_BYTES = 50 * 1024 * 1024;
const MAX_BACKUP_GAMES = 100000;
const UCI = /^[a-h][1-8][a-h][1-8][qrbn]?$/;
const gameFields = ['id', 'playerColor', 'level', 'moves', 'startedAt'];
const finishedFields = [...gameFields, 'result', 'reason', 'endedAt'];
const summaryFields = ['id', 'playerColor', 'level', 'startedAt', 'plies', 'opening', 'result', 'reason', 'endedAt', 'review'];
/** The move-review categories a summary counts, in the order they are stored. */
export const REVIEW_KINDS = ['best', 'great', 'ok', 'miss', 'forced'];
export const LEGACY_REVIEW_KINDS = ['best', 'good', 'miss', 'forced'];
// Captures and pawn moves restart the fifty-move count at most 126 times, and the game is
// drawn 100 half-moves after the last of them. No game the app accepts can be longer.
const MAX_GAME_PLIES = 12700;
const statsCache = new WeakMap();
const preparedBackups = new WeakSet();

function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}

function hasFields(value, names) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === names.length
    && names.every(name => Object.hasOwn(value, name));
}

function timestamp(value) {
  return Number.isSafeInteger(value) && value >= 0 && value <= 8.64e15;
}

function levelSnapshot(level) {
  const preset = LEVELS.find(item => item.id === level?.id);
  requireValue(preset && preset.name === level.name && preset.rating === level.rating,
    'Choose an available opponent level.');
  return { id: preset.id, name: preset.name, rating: preset.rating };
}

function moveUci(move) {
  const uci = typeof move === 'string' ? move : (move?.from ?? '') + (move?.to ?? '') + (move?.promotion ?? '');
  requireValue(UCI.test(uci), 'Choose a legal move on the board.');
  return uci;
}

// chess.js rejects an illegal move by throwing a message that quotes its own input.
// The reason is returned here so each caller can word it for the person reading it.
function moveProblem(chess, uci) {
  let move;
  try {
    move = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
  } catch {
    return 'illegal';
  }
  // chess.js ignores a promotion suffix on an ordinary move. Stored UCI must be exact.
  return move.lan === uci ? '' : 'promotion';
}

function applyMove(chess, uci) {
  const problem = moveProblem(chess, uci);
  requireValue(problem !== 'illegal', 'That move is not legal in this position.');
  requireValue(!problem, 'The move has an invalid promotion.');
}

/** A summary is an older finished game stored without its move list. */
export function isSummary(game) {
  return game.moves === undefined;
}

/** How many half-moves (one side's turn each) the game lasted. */
export function halfMoveCount(game) {
  return isSummary(game) ? game.plies : game.moves.length;
}

/** How many of those half-moves were the player's. */
export function playerMoveCount(game) {
  return Math.floor((halfMoveCount(game) + (game.playerColor === 'w' ? 1 : 0)) / 2);
}

// White chooses the first move. Black's reply only makes sense alongside White's move.
function openingPlies(game) {
  return game.playerColor === 'w' ? 1 : 2;
}

/**
 * The player's first move, after the move it answers when they played Black.
 * Null when the game ended before the player moved.
 */
export function openingMoves(game) {
  const plies = openingPlies(game);
  const moves = isSummary(game) ? game.opening : game.moves.slice(0, plies);
  return moves.length === plies ? moves : null;
}

function reviewKinds(review) {
  return Object.hasOwn(review, 'good') ? LEGACY_REVIEW_KINDS : REVIEW_KINDS;
}

function validReview(review, version) {
  if (!review || typeof review !== 'object') return false;
  const kinds = reviewKinds(review);
  return (version >= 4 || kinds === LEGACY_REVIEW_KINDS)
    && hasFields(review, ['method', ...kinds])
    && typeof review.method === 'string' && /^[A-Za-z0-9._-]{1,80}$/.test(review.method)
    && kinds.every(kind => Number.isInteger(review[kind]) && review[kind] >= 0);
}

/** Includes forced moves and uses the categories recorded by that review. */
export function reviewedMoveCount(review) {
  return reviewKinds(review).reduce((sum, kind) => sum + review[kind], 0);
}

/**
 * The summary that replaces a finished game when its moves are no longer kept. It holds
 * what the rating, the record, Activity and Trends read from the game. `review` counts the
 * player's moves in each review category, as rated by the review method named `method`.
 */
export function summarizeGame(game, review) {
  // The retention queue attaches the source game so it can verify the exact move list.
  const { game: sourceGame, ...counts } = review ?? {};
  requireValue(game.result && !isSummary(game) && validReview(counts, BACKUP_VERSION)
    && reviewedMoveCount(counts) <= playerMoveCount(game),
    'This game cannot be saved without its moves.');
  const { id, playerColor, level, startedAt, moves, result, reason, endedAt } = game;
  return {
    id, playerColor, level: { id: level.id, name: level.name, rating: level.rating }, startedAt,
    plies: moves.length, opening: moves.slice(0, openingPlies(game)), result, reason, endedAt,
    review: counts,
    ...(game.activeMs === undefined ? {} : { activeMs: game.activeMs }),
    ...(game.partialPlayTime ? { partialPlayTime: true } : {}),
  };
}

/** How many finished games still have their moves, and how many are summaries. */
export function savedCounts(games) {
  let summaries = 0;
  for (const game of games) if (isSummary(game)) summaries++;
  return { full: games.length - summaries, summaries };
}

export function replayGame(game) {
  const chess = new Chess();
  for (const uci of game.moves) applyMove(chess, uci);
  return chess;
}

// Moves are stored in order from White's first ply. Slicing before this index
// restores the player's turn, whether the bot has replied yet or not.
export function lastPlayerMoveIndex(game) {
  if (!game || game.result || !game.moves.length) return -1;
  const last = game.moves.length - 1;
  const lastColor = last % 2 === 0 ? 'w' : 'b';
  return lastColor === game.playerColor ? last : last - 1;
}

function outcome(chess, playerColor) {
  if (chess.isCheckmate()) {
    return { result: chess.turn() === playerColor ? 'loss' : 'win', reason: 'checkmate' };
  }
  if (chess.isStalemate()) return { result: 'draw', reason: 'stalemate' };
  if (chess.isInsufficientMaterial()) return { result: 'draw', reason: 'insufficient-material' };
  if (chess.isThreefoldRepetition()) return { result: 'draw', reason: 'repetition' };
  if (chess.isDrawByFiftyMoves()) return { result: 'draw', reason: 'fifty-move' };
  return null;
}

export function gamePgn(game) {
  const chess = replayGame(game);
  // chess.js writes tag values as given, so quote marks and backslashes are escaped here.
  const tagText = value => String(value).replace(/[\\"]/g, '\\$&');
  const botName = tagText('Offline Chess ' + game.level.name);
  // The PGN Date tag is the local calendar date on which the game started, as Game history shows it.
  const started = new Date(game.startedAt);
  const date = [started.getFullYear(), started.getMonth() + 1, started.getDate()]
    .map((part, index) => String(part).padStart(index ? 2 : 4, '0')).join('.');
  let result = '*';
  if (game.result === 'draw') result = '1/2-1/2';
  else if (game.result) {
    const whiteWon = (game.result === 'win') === (game.playerColor === 'w');
    result = whiteWon ? '1-0' : '0-1';
  }
  chess.setHeader('Event', 'Offline Chess practice');
  chess.setHeader('Site', 'Local');
  chess.setHeader('Date', date);
  chess.setHeader('White', game.playerColor === 'w' ? 'Player' : botName);
  chess.setHeader('Black', game.playerColor === 'b' ? 'Player' : botName);
  chess.setHeader('Result', result);
  if (game.reason) chess.setHeader('Termination', tagText(game.reason.replaceAll('-', ' ')));
  const pgn = chess.pgn({ maxWidth: 80 });
  // With no moves, chess.js puts the result straight after the tags. The PGN standard
  // separates the tag section from the movetext with an empty line.
  return game.moves.length ? pgn : pgn.replace(/\n (\S+)$/, '\n\n$1');
}

function scoreline() {
  return { total: 0, wins: 0, draws: 0, losses: 0 };
}

const scoreFields = { win: 'wins', draw: 'draws', loss: 'losses' };
const scoreValues = { win: 1, draw: 0.5, loss: 0 };

export function getStats({ games }) {
  if (statsCache.has(games)) return statsCache.get(games);
  const stats = {
    ...scoreline(), byColor: { w: scoreline(), b: scoreline() }, byLevel: Object.create(null),
    // The peak is the highest rating the player has held, counting the rating they start with.
    rating: STARTING_RATING, peakRating: STARTING_RATING, ratingHistory: [],
    bestWinStreak: 0, currentWinStreak: 0, playerMoves: 0,
  };
  for (const game of games) {
    const { level, result, playerColor } = game;
    const ratingBefore = stats.rating;
    const expectedScore = 1 / (1 + 10 ** ((level.rating - ratingBefore) / 400));
    const k = stats.total < PLACEMENT_GAMES ? 64 : 32;
    stats.rating = Math.round(ratingBefore + k * (scoreValues[result] - expectedScore));
    stats.peakRating = Math.max(stats.peakRating, stats.rating);
    stats.ratingHistory.push({
      gameId: game.id, endedAt: game.endedAt, ratingBefore, rating: stats.rating,
      change: stats.rating - ratingBefore,
    });
    const opponent = stats.byLevel[level.id] ??= { ...level, ...scoreline() };
    for (const group of [stats, stats.byColor[playerColor], opponent]) {
      group.total++;
      group[scoreFields[result]]++;
    }
    stats.currentWinStreak = result === 'win' ? stats.currentWinStreak + 1 : 0;
    stats.bestWinStreak = Math.max(stats.bestWinStreak, stats.currentWinStreak);
    stats.playerMoves += playerMoveCount(game);
  }
  stats.winRate = stats.total ? stats.wins / stats.total : null;
  stats.scoreRate = stats.total ? (stats.wins + 0.5 * stats.draws) / stats.total : null;
  stats.placementGamesRemaining = Math.max(0, PLACEMENT_GAMES - stats.total);
  stats.provisional = stats.placementGamesRemaining > 0;
  if (Object.isFrozen(games)) statsCache.set(games, stats);
  return stats;
}

// An import failure is always the same pair of plain sentences: what is wrong with the
// file, then what to choose instead. Parser and library messages never reach the page.
const IMPORT_FAILED = 'Could not import this backup. ';
const NOT_A_BACKUP = 'This is not an Offline Chess backup. Choose the .json file saved by Export backup.';
const CHOOSE_UNEDITED = 'Choose a backup file that has not been edited.';

class BackupProblem extends Error {}

function requireBackup(condition, problem, advice = CHOOSE_UNEDITED) {
  if (!condition) throw new BackupProblem(advice ? problem + ' ' + advice : problem);
}

function importFailure(error) {
  const detail = error instanceof BackupProblem ? error.message : 'This backup file is damaged. ' + CHOOSE_UNEDITED;
  return new Error(IMPORT_FAILED + detail);
}

// The details a game with moves and a summary have in common.
function checkBackupIdentity(game, subject) {
  requireBackup(typeof game.id === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(game.id), subject + ' has an invalid ID.');
  requireBackup(['w', 'b'].includes(game.playerColor), subject + ' does not say whether you played White or Black.');
  requireBackup(timestamp(game.startedAt), subject + ' has an invalid start date.');
  // The recorded nominal rating belongs to the game, even if a preset changes later.
  requireBackup(hasFields(game.level, ['id', 'name', 'rating'])
    && typeof game.level.id === 'string' && /^[a-z][a-z0-9-]{0,47}$/.test(game.level.id)
    && typeof game.level.name === 'string' && /^[\p{L}\p{N} ._-]{1,80}$/u.test(game.level.name)
    && Number.isInteger(game.level.rating) && game.level.rating >= 0 && game.level.rating <= 4000,
  subject + ' has an invalid opponent.');
}

function checkGameFields(game, fields, subject, version) {
  const timed = version >= 3 && game && Object.hasOwn(game, 'activeMs');
  const partial = timed && Object.hasOwn(game, 'partialPlayTime');
  const allowed = timed ? [...fields, 'activeMs', ...(partial ? ['partialPlayTime'] : [])] : fields;
  requireBackup(hasFields(game, allowed), subject + ' has missing or unexpected details.');
  if (timed) {
    requireBackup(Number.isSafeInteger(game.activeMs) && game.activeMs >= 0
      && (!partial || game.partialPlayTime === true), subject + ' has an invalid play time.');
  }
}

function* checkBackupGame(game, completed, version) {
  const subject = completed ? 'A game in this backup' : 'The unfinished game in this backup';
  checkGameFields(game, completed ? finishedFields : gameFields, subject, version);
  checkBackupIdentity(game, subject);
  requireBackup(completed || LEVELS.some(level => level.id === game.level.id),
    'The unfinished game in this backup is against an opponent this version does not have.',
    'Finish or discard that game where it was saved, then export a new backup.');
  requireBackup(Array.isArray(game.moves), subject + ' is missing its moves.');
  const chess = new Chess();
  for (const [ply, uci] of game.moves.entries()) {
    requireBackup(typeof uci === 'string' && UCI.test(uci), subject + ' contains a move the app cannot read.');
    // Mate and stalemate already rule out a subsequent legal move.
    requireBackup(!chess.isThreefoldRepetition() && !chess.isInsufficientMaterial() && !chess.isDrawByFiftyMoves(),
      subject + ' continues after it was drawn.');
    requireBackup(!moveProblem(chess, uci), subject + ' contains an illegal move.');
    if ((ply + 1) % 8 === 0) yield;
  }
  const final = outcome(chess, game.playerColor);
  if (!completed) {
    requireBackup(final === null, 'The unfinished game in this backup has already ended.');
    return;
  }
  requireBackup(timestamp(game.endedAt) && game.endedAt >= game.startedAt, subject + ' has an invalid finish date.');
  const mismatch = subject + ' has a result that does not match its final position.';
  if (game.reason === 'resignation') {
    requireBackup(final === null && game.result === 'loss', mismatch);
    return;
  }
  requireBackup(final && final.reason === game.reason && final.result === game.result, mismatch);
}

// A summary has no moves to replay, so its result is checked against what any game allows.
function summaryResultFits({ result, reason, plies, playerColor }) {
  if (reason === 'resignation') return result === 'loss';
  if (reason === 'checkmate') {
    // The side that moved last gave mate. Black cannot mate before move 2, or White before move 3.
    const winner = plies % 2 ? 'w' : 'b';
    return plies >= (winner === 'w' ? 5 : 4) && result === (winner === playerColor ? 'win' : 'loss');
  }
  if (reason === 'repetition') return result === 'draw' && plies >= 8;
  if (reason === 'fifty-move') return result === 'draw' && plies >= 100;
  return (reason === 'stalemate' || reason === 'insufficient-material') && result === 'draw';
}

const SUMMARY = 'A game saved without moves in this backup';

// `legalOpenings` remembers each opening already replayed, so a long record is checked quickly.
function checkBackupSummary(game, legalOpenings, version) {
  checkGameFields(game, summaryFields, 'A game in this backup', version);
  checkBackupIdentity(game, SUMMARY);
  requireBackup(timestamp(game.endedAt) && game.endedAt >= game.startedAt, SUMMARY + ' has an invalid finish date.');
  requireBackup(Number.isInteger(game.plies) && game.plies >= 0 && game.plies <= MAX_GAME_PLIES,
    SUMMARY + ' has an invalid number of moves.');
  requireBackup(Array.isArray(game.opening) && game.opening.length === Math.min(game.plies, openingPlies(game))
    && game.opening.every(uci => typeof uci === 'string' && UCI.test(uci)), SUMMARY + ' has an invalid first move.');
  const line = game.opening.join(' ');
  if (!legalOpenings.has(line)) {
    const chess = new Chess();
    legalOpenings.set(line, game.opening.every(uci => !moveProblem(chess, uci)));
  }
  requireBackup(legalOpenings.get(line), SUMMARY + ' has an illegal first move.');
  requireBackup(summaryResultFits(game), SUMMARY + ' has a result that does not match how it ended.');
  const review = game.review;
  requireBackup(validReview(review, version), SUMMARY + ' has an invalid move review.');
  requireBackup(reviewedMoveCount(review) <= playerMoveCount(game), SUMMARY + ' has more reviewed moves than you played.');
}

function readBackup(text) {
  try {
    requireBackup(typeof text === 'string', NOT_A_BACKUP, '');
    requireBackup(text.length <= MAX_BACKUP_BYTES, 'The file is larger than 50 MB.', '');
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      // A PGN, a photo or a cut-off download all end up here.
      throw new BackupProblem(NOT_A_BACKUP);
    }
    requireBackup(data?.format === BACKUP_FORMAT, NOT_A_BACKUP, '');
    requireBackup(!(Number.isInteger(data.version) && data.version > BACKUP_VERSION),
      'This backup uses a newer format than this version of Offline Chess can read.',
      'Update the app, then import it again.');
    requireBackup(Number.isInteger(data.version) && data.version >= 1 && hasFields(data, ['format', 'version', 'active', 'games'])
      && Array.isArray(data.games), 'This backup has missing or unexpected details.');
    requireBackup(data.games.length <= MAX_BACKUP_GAMES, 'The backup holds more than 100,000 games.', '');
    return data;
  } catch (error) {
    throw importFailure(error);
  }
}

function* verifyBackup(data) {
  try {
    const ids = new Set();
    const legalOpenings = new Map();
    let checked = 0;
    let movesSeen = false;
    function* verify(game, completed) {
      requireBackup(!ids.has(game?.id), 'This backup contains the same game twice.');
      // Version 1 has no summaries: every finished game there must carry its moves.
      const summary = completed && data.version > 1 && game !== null && typeof game === 'object' && !Object.hasOwn(game, 'moves');
      if (summary) {
        // The app only ever removes moves from the oldest games, so summaries come first.
        requireBackup(!movesSeen, SUMMARY + ' comes after a game that has its moves.');
        checkBackupSummary(game, legalOpenings, data.version);
      } else {
        for (const _ of checkBackupGame(game, completed, data.version)) yield checked;
        movesSeen = true;
      }
      ids.add(game.id);
      freezeGame(game);
      yield ++checked;
    }
    for (const game of data.games) yield* verify(game, true);
    if (data.active !== null) yield* verify(data.active, false);
  } catch (error) {
    throw importFailure(error);
  }
}

function prepared(data) {
  const backup = Object.freeze({ active: data.active, games: Object.freeze(data.games) });
  preparedBackups.add(backup);
  return backup;
}

export function validateBackup(text) {
  const data = readBackup(text);
  for (const _ of verifyBackup(data)) { /* Verify every move before returning. */ }
  return prepared(data);
}

export async function prepareBackup(text, onProgress) {
  const data = readBackup(text);
  const total = data.games.length + (data.active ? 1 : 0);
  let sliceStart = performance.now();
  onProgress?.(0, total);
  for (const checked of verifyBackup(data)) {
    if (performance.now() - sliceStart >= 12) {
      onProgress?.(checked, total);
      await new Promise(resolve => setTimeout(resolve, 0));
      sliceStart = performance.now();
    }
  }
  onProgress?.(total, total);
  return prepared(data);
}

function freezeGame(game) {
  if (game && !Object.isFrozen(game)) {
    Object.freeze(game.moves ?? game.opening);
    Object.freeze(game.review);
    Object.freeze(game.level);
    Object.freeze(game);
  }
  return game;
}

function emptyState() {
  return Object.freeze({ revision: 0, archiveRevision: 0, active: null, games: Object.freeze([]) });
}

// A change edits one active game, appends one finish, explicitly replaces a backup, or
// turns finished games into summaries. That last kind leaves the position and its revision alone.
function applyChange(current, change) {
  if (!change) return current;
  if (change.summaries) {
    const games = Object.freeze(current.games.map((game, index) => freezeGame(change.summaries.get(index)) ?? game));
    return Object.freeze({ ...current, archiveRevision: current.archiveRevision + 1, games });
  }
  let games = current.games;
  if (change.replaceGames) {
    games = Object.freeze(change.replaceGames.map(freezeGame));
  } else if (change.finished) {
    games = Object.freeze([...games, freezeGame(change.finished)]);
  }
  const sameGame = change.active && change.active.id === current.active?.id && !change.replaceGames;
  return Object.freeze({
    revision: current.revision + 1,
    archiveRevision: current.archiveRevision + (games === current.games ? 0 : 1),
    clockGeneration: sameGame ? current.clockGeneration ?? 0 : current.revision + 1,
    clockWindows: sameGame ? current.clockWindows : undefined,
    active: freezeGame(change.active), games,
  });
}

function openDatabase(factory, name) {
  return new Promise((resolve, reject) => {
    const request = factory.open(name, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('session');
      request.result.createObjectStore('archive', { autoIncrement: true });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// IndexedDB serializes overlapping read/write transactions across tabs. The active
// position, archive append and revision all commit together or all roll back.
function transact(db, cached, modify, samples = []) {
  return new Promise((resolve, reject) => {
    const mode = modify || samples.length ? 'readwrite' : 'readonly';
    const tx = db.transaction(['session', 'archive'], mode, { durability: 'strict' });
    const session = tx.objectStore('session');
    const archive = tx.objectStore('archive');
    let result;
    let operationError;
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(operationError ?? tx.error ?? new Error('The browser interrupted the save. Try again.'));
    const read = session.get('current');
    read.onsuccess = () => {
      const meta = read.result ?? { revision: 0, archiveRevision: 0, active: null };
      function useGames(games) {
        try {
          if (meta.clockWindows) {
            meta.clockWindows.forEach(Object.freeze);
            Object.freeze(meta.clockWindows);
          }
          const stored = Object.freeze({ ...meta, active: freezeGame(meta.active), games });
          const current = includePlayTime(stored, samples);
          const change = modify?.(current);
          result = applyChange(current, change);
          if (!change && stored === current) return;
          if (change?.summaries) {
            // Each summary overwrites its own game in place, so the archive keeps its order.
            const readKeys = archive.getAllKeys();
            readKeys.onsuccess = () => {
              try {
                requireValue(readKeys.result.length === games.length, 'Saved games changed while they were being updated. Try again.');
                for (const [index, summary] of change.summaries) archive.put(summary, readKeys.result[index]);
              } catch (error) {
                operationError = error;
                tx.abort();
              }
            };
          } else if (change?.replaceGames) {
            archive.clear();
            for (const game of change.replaceGames) archive.add(game);
          } else if (change?.finished) {
            archive.add(change.finished);
          }
          const { revision, archiveRevision, active, clockGeneration, clockWindows } = result;
          session.put({ revision, archiveRevision, active, clockGeneration, clockWindows }, 'current');
        } catch (error) {
          operationError = error;
          tx.abort();
        }
      }
      if (meta.archiveRevision === cached.archiveRevision) {
        useGames(cached.games);
      } else {
        const readArchive = archive.getAll();
        readArchive.onsuccess = () => useGames(Object.freeze(readArchive.result.map(freezeGame)));
      }
    };
  });
}

function requireRevision(current, expected, message = 'The position changed since you opened it. Check the current board and try again.') {
  requireValue(current.revision === expected, message);
}

function activeAt(current, id, ply, revision) {
  requireRevision(current, revision);
  const game = current.active;
  requireValue(game && game.id === id && game.moves.length === ply,
    'This turn has already changed. Check the current board.');
  return game;
}

function sameMoves(a, b) {
  return a === b || (a?.id === b.id && a.playerColor === b.playerColor && Array.isArray(a.moves)
    && a.moves.length === b.moves.length && a.moves.every((uci, index) => uci === b.moves[index]));
}

function generateId() {
  if (globalThis.crypto.randomUUID) return globalThis.crypto.randomUUID();
  return Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
}

function friendlyStorageError(error) {
  if (error.name === 'QuotaExceededError') return 'Device storage is full. Export a backup, free space and try again.';
  if (error instanceof DOMException) return 'The browser could not save this change. Reopen this tab and try again.';
  return '';
}

export async function openGameStore(options = {}) {
  const name = options.databaseName ?? 'pocket-chess';
  const now = options.now ?? Date.now;
  let state = emptyState();
  let db;
  let channel;
  let closed = false;
  let warning = '';
  let clockActive = false;
  const clock = createPlayClock({ now: options.clockNow, checkpoint: flushPlayClock });
  const listeners = new Set();
  try {
    const factory = 'indexedDB' in options ? options.indexedDB : globalThis.indexedDB;
    if (!factory) throw new Error('IndexedDB unavailable');
    db = await openDatabase(factory, name);
    state = await transact(db, state);
  } catch {
    db?.close();
    db = undefined;
    warning = 'Device storage is unavailable. Games last for this tab session. Export a backup before closing it.';
  }

  function publish(updated, force = false, finished) {
    // Removing a game's moves advances the archive revision alone.
    if (updated.revision < state.revision
      || (updated.revision === state.revision && updated.archiveRevision < state.archiveRevision)
      || (updated.revision === state.revision && updated.archiveRevision === state.archiveRevision
        && (updated.active?.activeMs ?? -1) < (state.active?.activeMs ?? -1))) return state;
    const changed = force || updated.revision !== state.revision || updated.archiveRevision !== state.archiveRevision;
    state = updated;
    if (clockActive) clock.watch(state.active?.id, state.clockGeneration ?? 0);
    if (changed) {
      for (const listener of listeners) {
        try { listener(state, finished); } catch (error) { console.error(error); }
      }
    }
    return state;
  }
  async function refresh() {
    if (!db || closed) return state;
    return publish(await transact(db, state));
  }
  function onExternalChange() {
    refresh().catch(() => {
      warning = 'Could not refresh saved games. Reopen this tab to reconnect.';
      publish(state, true);
    });
  }
  const storageKey = name + '-revision';
  function onStorage(event) {
    if (event.key === storageKey) onExternalChange();
  }
  function onVisible() {
    if (globalThis.document?.visibilityState === 'visible') onExternalChange();
  }
  if (db) {
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        channel = new BroadcastChannel(name + '-updates');
        channel.onmessage = onExternalChange;
      } catch { /* Storage events cover browsers that disable BroadcastChannel. */ }
    }
    globalThis.addEventListener?.('storage', onStorage);
    globalThis.addEventListener?.('focus', onExternalChange);
    globalThis.document?.addEventListener('visibilitychange', onVisible);
    db.onversionchange = () => {
      clockActive = false;
      clock.stop();
      db.close();
      closed = true;
      warning = 'Saved game storage changed. Reload this tab to continue.';
      publish(state, true);
    };
  }

  async function change(modify, samples = clock.sample()) {
    requireValue(!closed, 'Reload this tab to reopen saved games.');
    // Subscribers can distinguish a game finished here from a backup or another tab's
    // archive refresh. The event is delivered only after the change commits.
    let finished;
    const edit = modify && (current => {
      const operation = modify(current);
      finished = operation?.finished;
      return operation;
    });
    if (!db) {
      const current = includePlayTime(state, samples);
      const updated = applyChange(current, edit?.(current));
      clock.saved(samples);
      return publish(updated, false, finished);
    }
    let updated;
    try {
      updated = await transact(db, state, edit, samples);
    } catch (error) {
      await refresh().catch(() => {});
      const message = friendlyStorageError(error);
      if (message) {
        warning = message;
        publish(state, true);
        throw new Error(message, { cause: error });
      }
      throw error;
    }
    clock.saved(samples);
    const hadWarning = Boolean(warning);
    warning = '';
    publish(updated, hadWarning, finished);
    if (closed || !modify) return state;
    if (channel) channel.postMessage(updated.revision);
    else {
      // A storage event only fires when the value changes, so both revisions are written.
      try {
        globalThis.localStorage?.setItem(storageKey, updated.revision + '.' + updated.archiveRevision);
      } catch { /* Focus also refreshes. */ }
    }
    return state;
  }

  function flushPlayClock() {
    // A transaction also sees checkpoints committed by other visible windows before export.
    return change(undefined);
  }

  function setPlayClockActive(enabled) {
    clockActive = enabled && !closed;
    if (clockActive) {
      clock.watch(state.active?.id, state.clockGeneration ?? 0);
    } else if (clock.running) {
      const samples = clock.sample();
      clock.stop();
      return change(undefined, samples);
    }
    return Promise.resolve(state);
  }

  return {
    get state() { return state; },
    get warning() { return warning; },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    refresh, setPlayClockActive, flushPlayClock,
    startGame({ playerColor, level }, revision = state.revision, { replaceExisting = false } = {}) {
      return change(current => {
        requireRevision(current, revision);
        requireValue(!current.active || replaceExisting, 'Finish or discard the current game first.');
        requireValue(['w', 'b'].includes(playerColor), 'Choose White or Black.');
        return { active: {
          id: generateId(), playerColor, level: levelSnapshot(level), startedAt: now(), activeMs: 0, moves: [],
        } };
      });
    },
    playMove(id, ply, move, revision = state.revision) {
      return change(current => {
        const game = activeAt(current, id, ply, revision);
        const chess = replayGame(game);
        const uci = moveUci(move);
        applyMove(chess, uci);
        const next = { ...game, moves: [...game.moves, uci] };
        const final = outcome(chess, game.playerColor);
        if (!final) return { active: next };
        return { active: null, finished: { ...next, ...final, endedAt: Math.max(now(), game.startedAt) } };
      });
    },
    undoTurn() {
      const seen = state;
      const game = seen.active;
      const index = lastPlayerMoveIndex(game);
      return change(current => {
        requireValue(index >= 0, 'Play a move before using Undo.');
        const ply = game.moves.length;
        // A bot reply can commit between the tap and this transaction. Accept
        // that single continuation, while rejecting a stale Undo or a new game.
        const replyArrived = index === ply - 1 && current.revision === seen.revision + 1 &&
          current.archiveRevision === seen.archiveRevision && current.active?.id === game.id &&
          current.active.moves.length === ply + 1;
        if (!replyArrived) activeAt(current, game.id, ply, seen.revision);
        return { active: { ...current.active, moves: current.active.moves.slice(0, index) } };
      });
    },
    resign(id, ply, revision = state.revision) {
      return change(current => {
        if (current.games.some(game => game.id === id && game.reason === 'resignation')) return null;
        const game = activeAt(current, id, ply, revision);
        return { active: null, finished: {
          ...game, result: 'loss', reason: 'resignation', endedAt: Math.max(now(), game.startedAt),
        } };
      });
    },
    discardGame(id, ply, revision = state.revision) {
      return change(current => {
        activeAt(current, id, ply, revision);
        return { active: null };
      });
    },
    exportBackup() {
      // A full disk can prevent a final checkpoint. The backup can still carry the
      // time this tab has observed, and those samples stay available for a later save.
      const { active, games } = includePlayTime(state, clock.sample());
      const timed = active?.activeMs !== undefined || games.some(game => game.activeMs !== undefined);
      const split = games.some(game => isSummary(game) && Object.hasOwn(game.review, 'great'));
      const version = split ? 4 : timed ? 3 : games.some(isSummary) ? 2 : 1;
      return JSON.stringify({ format: BACKUP_FORMAT, version, active, games }, null, 2);
    },
    /**
     * Turns the oldest games that still have their moves into summaries, in one transaction,
     * so that moves stay for the newest `keep` games. At most `atMost` games change. With
     * `single`, nothing changes unless exactly one game is over the limit. `reviews` maps a
     * game's ID to its source game, review method and that method's category counts. A game
     * that is missing there, or whose moves differ, is left as it is along with every newer game.
     * Resolves to the games that lost their moves. The position and its revision do not change.
     */
    async slimGames({ keep, atMost = 1, single = false, reviews, archiveRevision = state.archiveRevision }) {
      requireValue(Number.isSafeInteger(keep) && keep >= 1 && Number.isSafeInteger(atMost) && atMost >= 1,
        'Keep the moves of at least one game.');
      let slimmed = [];
      await change(current => {
        slimmed = [];
        // An import can replace the archive while the review cache is being read.
        if (current.archiveRevision !== archiveRevision) return null;
        const full = [];
        current.games.forEach((game, index) => { if (!isSummary(game)) full.push(index); });
        const excess = full.length - keep;
        if (excess < 1 || (single && excess !== 1)) return null;
        const summaries = new Map();
        for (const index of full.slice(0, Math.min(excess, atMost))) {
          const game = current.games[index];
          const review = reviews.get(game.id);
          if (!review || !sameMoves(review.game, game)) break;
          summaries.set(index, summarizeGame(game, review));
          slimmed.push(game);
        }
        return summaries.size ? { summaries } : null;
      });
      return slimmed;
    },
    async replaceBackup(source, revision = state.revision) {
      const backup = preparedBackups.has(source) ? source : await prepareBackup(source);
      return change(current => {
        requireRevision(current, revision, 'Your games changed after you chose this file. Nothing was imported. Cancel, then choose the file again.');
        return { active: backup.active, replaceGames: backup.games };
      });
    },
    close() {
      const saved = setPlayClockActive(false);
      closed = true;
      listeners.clear();
      channel?.close();
      db?.close();
      globalThis.removeEventListener?.('storage', onStorage);
      globalThis.removeEventListener?.('focus', onExternalChange);
      globalThis.document?.removeEventListener('visibilitychange', onVisible);
      return saved;
    },
  };
}
