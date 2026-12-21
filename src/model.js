import { Chess } from 'chess.js';
import { LEVELS } from './levels.js';

export const STARTING_RATING = 1200;
export const PLACEMENT_GAMES = 10;
// The app shipped as Pocket Chess through 1.2.0. Backup, database, cache and preference
// identifiers keep that name so earlier exported backups and browser installs stay readable.
const BACKUP_FORMAT = 'pocket-chess';
const BACKUP_VERSION = 1;
// Far above any real archive (an export is a few hundred bytes per game), and low enough
// that a crafted file is refused before it can exhaust a phone's memory.
export const MAX_BACKUP_BYTES = 50 * 1024 * 1024;
const MAX_BACKUP_GAMES = 100000;
const UCI = /^[a-h][1-8][a-h][1-8][qrbn]?$/;
const gameFields = ['id', 'playerColor', 'level', 'moves', 'startedAt'];
const finishedFields = [...gameFields, 'result', 'reason', 'endedAt'];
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

function applyMove(chess, uci) {
  const move = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
  // chess.js ignores a promotion suffix on an ordinary move. Stored UCI must be exact.
  requireValue(move.lan === uci, 'The move has an invalid promotion.');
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
  const date = new Date(game.startedAt).toISOString().slice(0, 10).replaceAll('-', '.');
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
  return chess.pgn({ maxWidth: 80 });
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
    rating: STARTING_RATING, peakRating: null, ratingHistory: [],
    bestWinStreak: 0, currentWinStreak: 0, playerMoves: 0,
  };
  for (const game of games) {
    const { level, result, playerColor } = game;
    const ratingBefore = stats.rating;
    const expectedScore = 1 / (1 + 10 ** ((level.rating - ratingBefore) / 400));
    const k = stats.total < PLACEMENT_GAMES ? 64 : 32;
    stats.rating = Math.round(ratingBefore + k * (scoreValues[result] - expectedScore));
    stats.peakRating = Math.max(stats.peakRating ?? stats.rating, stats.rating);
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
    stats.playerMoves += Math.floor((game.moves.length + (playerColor === 'w' ? 1 : 0)) / 2);
  }
  stats.winRate = stats.total ? stats.wins / stats.total : null;
  stats.scoreRate = stats.total ? (stats.wins + 0.5 * stats.draws) / stats.total : null;
  stats.placementGamesRemaining = Math.max(0, PLACEMENT_GAMES - stats.total);
  stats.provisional = stats.placementGamesRemaining > 0;
  if (Object.isFrozen(games)) statsCache.set(games, stats);
  return stats;
}

function* checkBackupGame(game, completed) {
  requireValue(hasFields(game, completed ? finishedFields : gameFields), 'A game has missing or unknown fields.');
  requireValue(typeof game.id === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(game.id), 'A game ID is invalid.');
  requireValue(['w', 'b'].includes(game.playerColor), 'A player color is invalid.');
  requireValue(timestamp(game.startedAt), 'A start date is invalid.');
  requireValue(hasFields(game.level, ['id', 'name', 'rating']), 'An opponent level is invalid.');
  // The recorded nominal rating belongs to the game, even if a preset changes later.
  requireValue(typeof game.level.id === 'string' && /^[a-z][a-z0-9-]{0,47}$/.test(game.level.id)
    && typeof game.level.name === 'string' && /^[\p{L}\p{N} ._-]{1,80}$/u.test(game.level.name)
    && Number.isInteger(game.level.rating) && game.level.rating >= 0 && game.level.rating <= 4000,
  'An opponent level is invalid.');
  requireValue(completed || LEVELS.some(level => level.id === game.level.id),
    'The active game uses an unavailable opponent level.');
  requireValue(Array.isArray(game.moves), 'A game is missing its move list.');
  const chess = new Chess();
  for (const [ply, uci] of game.moves.entries()) {
    requireValue(typeof uci === 'string' && UCI.test(uci), 'A recorded move is invalid.');
    // Mate and stalemate already rule out a subsequent legal move.
    requireValue(!chess.isThreefoldRepetition() && !chess.isInsufficientMaterial() && !chess.isDrawByFiftyMoves(),
      'A game continues beyond its draw.');
    applyMove(chess, uci);
    if ((ply + 1) % 8 === 0) yield;
  }
  const final = outcome(chess, game.playerColor);
  if (!completed) {
    requireValue(final === null, 'The active game has already ended.');
    return;
  }
  requireValue(timestamp(game.endedAt) && game.endedAt >= game.startedAt, 'A finish date is invalid.');
  if (game.reason === 'resignation') {
    requireValue(final === null && game.result === 'loss', 'The resignation result is invalid.');
    return;
  }
  requireValue(final && final.reason === game.reason && final.result === game.result,
    'A recorded result disagrees with the final position.');
}

function readBackup(text) {
  try {
    requireValue(text.length <= MAX_BACKUP_BYTES, 'The file is larger than 50 MB.');
    const data = JSON.parse(text);
    requireValue(data?.format === BACKUP_FORMAT && data.version === BACKUP_VERSION,
      'Choose an Offline Chess version 1 backup.');
    requireValue(hasFields(data, ['format', 'version', 'active', 'games']) && Array.isArray(data.games),
      'The backup has missing or unknown fields.');
    requireValue(data.games.length <= MAX_BACKUP_GAMES, 'The backup holds more than 100,000 games.');
    return data;
  } catch (error) {
    const message = error instanceof SyntaxError ? 'The file is not valid JSON.' : error.message;
    throw new Error('Could not import this backup. ' + message);
  }
}

function* verifyBackup(data) {
  try {
    const ids = new Set();
    let checked = 0;
    function* verify(game, completed) {
      requireValue(!ids.has(game?.id), 'The backup contains a duplicate game.');
      for (const _ of checkBackupGame(game, completed)) yield checked;
      ids.add(game.id);
      freezeGame(game);
      yield ++checked;
    }
    for (const game of data.games) yield* verify(game, true);
    if (data.active !== null) yield* verify(data.active, false);
  } catch (error) {
    throw new Error('Could not import this backup. ' + error.message);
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
    Object.freeze(game.moves);
    Object.freeze(game.level);
    Object.freeze(game);
  }
  return game;
}

function emptyState() {
  return Object.freeze({ revision: 0, archiveRevision: 0, active: null, games: Object.freeze([]) });
}

// A change edits one active game, appends one finish, or explicitly replaces a backup.
function applyChange(current, change) {
  if (!change) return current;
  let games = current.games;
  if (change.replaceGames) {
    games = Object.freeze(change.replaceGames.map(freezeGame));
  } else if (change.finished) {
    games = Object.freeze([...games, freezeGame(change.finished)]);
  }
  return Object.freeze({
    revision: current.revision + 1,
    archiveRevision: current.archiveRevision + (games === current.games ? 0 : 1),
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
function transact(db, cached, modify) {
  return new Promise((resolve, reject) => {
    const mode = modify ? 'readwrite' : 'readonly';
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
          const current = Object.freeze({ ...meta, active: freezeGame(meta.active), games });
          const change = modify?.(current);
          result = applyChange(current, change);
          if (!change) return;
          if (change.replaceGames) {
            archive.clear();
            for (const game of change.replaceGames) archive.add(game);
          } else if (change.finished) {
            archive.add(change.finished);
          }
          const { revision, archiveRevision, active } = result;
          session.put({ revision, archiveRevision, active }, 'current');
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

function requireRevision(current, expected) {
  requireValue(current.revision === expected,
    'The position changed since you opened it. Check the current board and try again.');
}

function activeAt(current, id, ply, revision) {
  requireRevision(current, revision);
  const game = current.active;
  requireValue(game && game.id === id && game.moves.length === ply,
    'This turn has already changed. Check the current board.');
  return game;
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

  function publish(updated, force = false) {
    if (updated.revision < state.revision) return state;
    const changed = force || updated.revision !== state.revision;
    state = updated;
    if (changed) {
      for (const listener of listeners) {
        try { listener(state); } catch (error) { console.error(error); }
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
      db.close();
      closed = true;
      warning = 'Saved game storage changed. Reload this tab to continue.';
      publish(state, true);
    };
  }

  async function change(modify) {
    requireValue(!closed, 'Reload this tab to reopen saved games.');
    if (!db) return publish(applyChange(state, modify(state)));
    let updated;
    try {
      updated = await transact(db, state, modify);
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
    const hadWarning = Boolean(warning);
    warning = '';
    publish(updated, hadWarning);
    if (closed) return state;
    if (channel) channel.postMessage(updated.revision);
    else {
      try { globalThis.localStorage?.setItem(storageKey, String(updated.revision)); } catch { /* Focus also refreshes. */ }
    }
    return state;
  }

  return {
    get state() { return state; },
    get warning() { return warning; },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    refresh,
    startGame({ playerColor, level }, revision = state.revision, { replaceExisting = false } = {}) {
      return change(current => {
        requireRevision(current, revision);
        requireValue(!current.active || replaceExisting, 'Finish or discard the current game first.');
        requireValue(['w', 'b'].includes(playerColor), 'Choose White or Black.');
        return { active: {
          id: generateId(), playerColor, level: levelSnapshot(level), startedAt: now(), moves: [],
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
        return { active: { ...game, moves: game.moves.slice(0, index) } };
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
      return JSON.stringify({ format: BACKUP_FORMAT, version: BACKUP_VERSION, active: state.active, games: state.games }, null, 2);
    },
    async replaceBackup(source, revision = state.revision) {
      const backup = preparedBackups.has(source) ? source : await prepareBackup(source);
      return change(current => {
        requireRevision(current, revision);
        return { active: backup.active, replaceGames: backup.games };
      });
    },
    close() {
      closed = true;
      listeners.clear();
      channel?.close();
      db?.close();
      globalThis.removeEventListener?.('storage', onStorage);
      globalThis.removeEventListener?.('focus', onExternalChange);
      globalThis.document?.removeEventListener('visibilitychange', onVisible);
    },
  };
}
