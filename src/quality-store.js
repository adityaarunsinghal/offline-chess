import { Chess } from 'chess.js';
import { isSummary, LEGACY_REVIEW_KINDS, playerMoveCount, REVIEW_KINDS } from './model.js';
import { createQualityEngine, QUALITY_VERSION } from './quality-engine.js';

const allCategories = [...REVIEW_KINDS, 'good'];
const uciMove = /^[a-h][1-8][a-h][1-8][qrbn]?$/;
const storageWarning = 'Could not save or load move analysis on this device. Retry analysis to continue.';
const engineWarning = 'Some moves could not be analyzed. Retry analysis to continue.';

function counts(categories) {
  return Object.fromEntries(categories.map(kind => [kind, 0]));
}

function playerOffset(game) { return game.playerColor === 'w' ? 0 : 1; }

function gameKey(game) {
  // A summary has no moves to review, so its key never matches a saved result.
  if (isSummary(game)) return JSON.stringify([0, game.id, game.playerColor, game.plies, game.review]);
  // Keep an exact key even when a backup reuses an ID with a changed line or side.
  return JSON.stringify([QUALITY_VERSION, game.id, game.playerColor, game.moves.join(' ')]);
}

function newEntry(game, key) {
  const entry = { key, game, total: playerMoveCount(game), results: [], counts: counts(REVIEW_KINDS), loaded: false, failed: false };
  if (isSummary(game)) {
    // The record carries the counts made while the game still had its moves. They are final:
    // nothing is read from the cache for this game, so no move can be counted twice.
    entry.summary = true;
    entry.loaded = true;
    entry.counts = game.review;
    entry.earlier = Object.hasOwn(game.review, 'good') || game.review.method !== QUALITY_VERSION;
  }
  return entry;
}

function tally(results, categories) {
  const total = counts(categories);
  for (const move of results) total[move.category]++;
  return total;
}

function validResult(result, categories = REVIEW_KINDS) {
  return categories.includes(result?.category) && uciMove.test(result.bestMove)
    && typeof result.bestSan === 'string' && result.bestSan.length > 0
    && (result.lossCp === null || Number.isFinite(result.lossCp) && result.lossCp >= 0)
    && Number.isInteger(result.depth) && result.depth >= 0 && typeof result.reason === 'string';
}

// Lines are optional. A missing or malformed preview must not discard a usable rating.
function saveLine(move, field, line, firstMove) {
  if (Array.isArray(line) && line.length >= 1 && line.length <= 6 && line[0] === firstMove
    && line.every(uci => typeof uci === 'string' && uciMove.test(uci))) move[field] = line;
}

// The value is a contiguous prefix of the human's moves. An invalid suffix can
// be recomputed without presenting it as evidence or throwing away a valid prefix.
function validPrefix(value, total, categories = REVIEW_KINDS) {
  if (!Array.isArray(value)) return [];
  let length = 0;
  while (length < value.length && length < total && validResult(value[length], categories)) length++;
  return length === value.length ? value : value.slice(0, length);
}

function accept(entry, results) {
  for (let index = entry.results.length; index < results.length; index++) {
    const move = results[index];
    entry.results.push(move);
    entry.counts[move.category]++;
  }
}

function openCache(factory, name) {
  return new Promise((resolve, reject) => {
    const request = factory.open(name, 1);
    let blocked = false;
    request.onupgradeneeded = () => request.result.createObjectStore('games');
    request.onblocked = () => {
      blocked = true;
      reject(new Error('Move analysis storage is busy.'));
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      if (blocked) request.result.close();
      else resolve(request.result);
    };
  });
}

// Index the earlier methods by exact game, side and line. Their counts may still be
// needed if the game loses its moves before the current method finishes reviewing it.
function earlierReviewKeys(db) {
  return new Promise((resolve, reject) => {
    const current = JSON.stringify([QUALITY_VERSION]).slice(0, -1) + ',';
    const tx = db.transaction('games', 'readonly');
    const store = tx.objectStore('games');
    const before = store.getAllKeys(IDBKeyRange.upperBound(current, true));
    const after = store.getAllKeys(IDBKeyRange.lowerBound(current + '\uffff', true));
    tx.onabort = () => reject(tx.error);
    tx.oncomplete = () => {
      const keys = new Map();
      for (const key of [...before.result, ...after.result]) {
        let parts;
        try { parts = JSON.parse(key); } catch { continue; }
        if (!Array.isArray(parts) || parts.length !== 4
          || typeof parts[0] !== 'string' || !/^[A-Za-z0-9._-]{1,80}$/.test(parts[0])) continue;
        const currentKey = JSON.stringify([QUALITY_VERSION, ...parts.slice(1)]);
        if (!keys.has(currentKey)) keys.set(currentKey, []);
        keys.get(currentKey).push(key);
      }
      resolve(keys);
    };
  });
}

// A summary's review was folded into its record when its moves were removed. A result still
// saved under its ID was written by another tab after that, and can never be read again.
function dropSummaryReviews(db, games) {
  const ids = new Set();
  for (const game of games ?? []) if (isSummary(game)) ids.add(game.id);
  if (!ids.size) return;
  try {
    const store = db.transaction('games', 'readwrite').objectStore('games');
    const keys = store.getAllKeys();
    keys.onsuccess = () => {
      for (const key of keys.result) {
        let id;
        try { id = JSON.parse(key)[1]; } catch { continue; }
        if (ids.has(id)) store.delete(key);
      }
    };
  } catch {
    // Unread results only take up space.
  }
}

// Saved results for games given as `{ key, total }`. With many games, list the keys first:
// an imported record can hold thousands of games and no saved result at all.
function readSaved(db, wanted, earlier) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('games', 'readonly');
    const store = tx.objectStore('games');
    let reads;
    const readAll = present => {
      reads = wanted.map(({ key }) => [key, ...(earlier.get(key) ?? [])]
        .filter(candidate => !present || present.has(candidate))
        .map(candidate => ({ key: candidate, request: store.get(candidate) })));
    };
    if (wanted.length > 64) {
      const keys = store.getAllKeys();
      keys.onsuccess = () => readAll(new Set(keys.result));
    } else readAll();
    tx.onabort = () => reject(tx.error);
    tx.oncomplete = () => resolve(reads.map((candidates, i) => {
      // A summary has one method. Keep the longest committed prefix, with ties
      // going to the current method; overlapping moves are never added together.
      let best = [];
      let method = QUALITY_VERSION;
      for (const { key, request } of candidates) {
        const current = key === wanted[i].key;
        const results = validPrefix(request.result, wanted[i].total, current ? REVIEW_KINDS : LEGACY_REVIEW_KINDS);
        if (results.length > best.length) {
          best = results;
          method = current ? QUALITY_VERSION : JSON.parse(key)[0];
        }
      }
      return { method, ...tally(best, method === QUALITY_VERSION ? REVIEW_KINDS : LEGACY_REVIEW_KINDS) };
    }));
  });
}

function deleteKeys(db, keys) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('games', 'readwrite');
    const store = tx.objectStore('games');
    for (const key of keys) store.delete(key);
    tx.onabort = () => reject(tx.error);
    tx.oncomplete = () => resolve();
  });
}

function measure(db) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('games', 'readonly');
    const walk = tx.objectStore('games').openCursor();
    const use = { games: 0, bytes: 0 };
    walk.onsuccess = () => {
      const cursor = walk.result;
      if (!cursor) return;
      use.games++;
      use.bytes += String(cursor.key).length + JSON.stringify(cursor.value).length;
      cursor.continue();
    };
    tx.onabort = () => reject(tx.error);
    tx.oncomplete = () => resolve(use);
  });
}

function readBatch(db, entries) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('games', 'readonly');
    const store = tx.objectStore('games');
    const reads = entries.map(entry => store.get(entry.key));
    tx.onabort = () => reject(tx.error);
    tx.oncomplete = () => resolve(reads.map((read, i) => validPrefix(read.result, entries[i].total)));
  });
}

function saveMove(db, entry, index, move) {
  return new Promise((resolve, reject) => {
    // Transactions across tabs cannot replace a longer saved prefix with a
    // shorter one. A duplicate computation adopts the already committed result.
    const tx = db.transaction('games', 'readwrite');
    const store = tx.objectStore('games');
    const read = store.get(entry.key);
    let saved;
    let failure;
    read.onsuccess = () => {
      try {
        if (read.result?.length > index) saved = validPrefix(read.result, entry.total);
        if (!saved || saved.length <= index) {
          saved = [...entry.results.slice(0, index), move];
          store.put(saved, entry.key);
        }
        if (saved.length === entry.total && entry.earlierKeys) {
          for (const key of entry.earlierKeys) store.delete(key);
        }
      } catch (error) {
        failure = error;
        tx.abort();
      }
    };
    tx.onabort = () => reject(failure ?? tx.error);
    tx.oncomplete = () => resolve(saved);
  });
}

// Wait for a quiet frame before starting another search. A hidden page or a
// switch to the board must be able to end this wait immediately.
function idle(signal) {
  return new Promise(resolve => {
    if (signal.aborted) return resolve();
    const useIdle = typeof globalThis.requestIdleCallback === 'function';
    const finish = () => {
      signal.removeEventListener('abort', cancel);
      resolve();
    };
    const cancel = () => {
      if (useIdle) globalThis.cancelIdleCallback(handle);
      else clearTimeout(handle);
      finish();
    };
    const handle = useIdle ? globalThis.requestIdleCallback(finish, { timeout: 100 }) : setTimeout(finish, 0);
    signal.addEventListener('abort', cancel, { once: true });
  });
}

async function advance(cursor, game, ply, signal) {
  // Replay only the game in progress. Keep the cursor across evaluations and
  // bound main-thread work when restoring a long, partially analyzed game.
  let sliceStart = performance.now();
  while (cursor.ply < ply && !signal.aborted) {
    const uci = game.moves[cursor.ply];
    // chess.js counts a position with an en-passant square it cannot use, such as a pinned
    // capture, apart from the same placement later, but leaves that square out of its usual
    // FEN. Writing the square keeps the reviewer's repetition count equal to the rules' count.
    const before = cursor.chess.fen({ forceEnpassantSquare: true });
    const move = cursor.chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    if (move.lan !== uci) throw new Error('Invalid archive move.');
    if (move.piece === 'p' || move.captured) cursor.history.length = 0;
    else cursor.history.push(before);
    cursor.ply++;
    if (performance.now() - sliceStart >= 6) {
      await idle(signal);
      sliceStart = performance.now();
    }
  }
}

export function createQualityStore(options = {}) {
  const makeEngine = options.createEngine ?? createQualityEngine;
  let games;
  let entries = new Map();
  let byRecord = new WeakMap();
  let priority;
  let active = false;
  let pageHidden = false;
  let closed = false;
  let run;
  let db;
  let earlierKeys;
  let opening;
  let swept = false;
  let cacheFailed = false;
  let notifyTimer;
  const listeners = new Set();

  function visible() {
    return active && !closed && !pageHidden && globalThis.document?.visibilityState !== 'hidden';
  }
  function notify() {
    if (notifyTimer !== undefined || closed) return;
    notifyTimer = setTimeout(() => {
      notifyTimer = undefined;
      for (const listener of listeners) {
        try { listener(); } catch (error) { console.error(error); }
      }
    }, 100);
  }
  function pending(entry) {
    return entry && !entry.failed && !entry.summary && entry.results.length < entry.total;
  }
  function nextEntry() {
    if (pending(priority)) return priority;
    // setGames indexes newest first, matching the archive's review order.
    for (const entry of entries.values()) if (pending(entry)) return entry;
  }
  function entryFor(record) {
    return record && (byRecord.get(record) ?? entries.get(gameKey(record)));
  }
  function stop() {
    run?.abort();
    notify();
  }

  async function analyze(entry, engine, signal) {
    const cursor = { chess: new Chess(), ply: 0, history: [] };
    const offset = playerOffset(entry.game);
    while (pending(entry) && !signal.aborted) {
      await idle(signal);
      if (signal.aborted) return;
      const index = entry.results.length;
      const ply = offset + 2 * index;
      let move;
      try {
        await advance(cursor, entry.game, ply, signal);
        if (signal.aborted) return;
        const played = entry.game.moves[ply];
        const { kind, bestMove, bestSan, lossCp, reason, depth, playedLine, bestLine, quiescence } = await engine.evaluateChoice(
          { fen: cursor.chess.fen({ forceEnpassantSquare: true }), history: cursor.history }, played, signal);
        move = { category: kind, bestMove, bestSan, lossCp, reason, depth };
        if (quiescence === false) move.quiescence = false;
        if (!validResult(move)) throw new Error('Incomplete engine result.');
        if (kind === 'miss') {
          saveLine(move, 'playedLine', playedLine, played);
          saveLine(move, 'bestLine', bestLine, bestMove);
        }
      } catch {
        if (!signal.aborted) { entry.failed = true; notify(); }
        return;
      }
      if (signal.aborted) return;
      // Publish this move only after the database confirms the whole transaction.
      accept(entry, await saveMove(db, entry, index, move));
      notify();
    }
  }

  // One connection serves the review queue and the reads made when a game's moves are removed.
  function openDb() {
    if (db) return Promise.resolve(db);
    opening ??= (async () => {
      const factory = 'indexedDB' in options ? options.indexedDB : globalThis.indexedDB;
      const opened = await openCache(factory, options.databaseName ?? 'pocket-chess-move-quality');
      if (closed) { opened.close(); return undefined; }
      let changed = false;
      opened.onversionchange = () => {
        changed = true;
        opened.close();
        if (db === opened) db = undefined;
        cacheFailed = true;
        stop();
      };
      try {
        earlierKeys = await earlierReviewKeys(opened);
      } catch (error) {
        opened.close();
        throw error;
      }
      if (closed || changed) { opened.close(); return undefined; }
      db = opened;
      return opened;
    })().finally(() => { opening = undefined; });
    return opening;
  }
  async function requireDb() {
    const cache = await openDb();
    if (!cache) throw new Error(storageWarning);
    return cache;
  }

  async function processQueue(signal) {
    if (!await openDb()) return;
    if (!swept) {
      swept = true;
      dropSummaryReviews(db, games);
    }
    const unread = [...entries.values()].filter(entry => pending(entry) && !entry.loaded);
    for (let i = 0; i < unread.length && !signal.aborted; i += 32) {
      const batch = unread.slice(i, i + 32);
      const saved = await readBatch(db, batch);
      const obsolete = [];
      batch.forEach((entry, j) => {
        accept(entry, saved[j]);
        entry.loaded = true;
        entry.earlierKeys = earlierKeys.get(entry.key);
        if (entry.results.length === entry.total && entry.earlierKeys) obsolete.push(...entry.earlierKeys);
      });
      if (obsolete.length) await deleteKeys(db, obsolete);
      notify();
      if (i + 32 < unread.length) await idle(signal);
    }

    if (signal.aborted || !nextEntry()) return;
    const engine = makeEngine();
    try {
      let entry;
      while (!signal.aborted && (entry = nextEntry())) await analyze(entry, engine, signal);
    } finally {
      engine.close();
    }
  }

  function start() {
    if (run || !visible() || cacheFailed || !nextEntry() && (swept || !entries.size)) return;
    const controller = new AbortController();
    run = controller;
    processQueue(controller.signal)
      .catch(() => {
        if (!controller.signal.aborted) {
          cacheFailed = true;
          db?.close();
          db = undefined;
        }
      })
      .finally(() => { run = undefined; notify(); start(); });
    notify();
  }
  function refreshPending() {
    for (const entry of entries.values()) if (pending(entry)) entry.loaded = false;
  }
  function onVisibility() {
    if (visible()) { refreshPending(); start(); }
    else stop();
  }
  function onPageHide() { pageHidden = true; stop(); }
  function onPageShow() { pageHidden = false; onVisibility(); }
  globalThis.document?.addEventListener('visibilitychange', onVisibility);
  globalThis.addEventListener?.('pagehide', onPageHide);
  globalThis.addEventListener?.('pageshow', onPageShow);

  return {
    setGames(records) {
      if (closed || games === records) return;
      stop();
      games = records;
      const updated = new Map();
      const lookup = new WeakMap();
      for (let i = records.length - 1; i >= 0; i--) {
        const game = records[i];
        if (!game.result) continue;
        const key = byRecord.get(game)?.key ?? gameKey(game);
        const entry = entries.get(key) ?? newEntry(game, key);
        updated.set(key, entry);
        lookup.set(game, entry);
      }
      entries = updated;
      byRecord = lookup;
      priority = priority && entries.get(priority.key);
      start();
    },
    setActive(value) {
      if (closed || active === value) return;
      active = value;
      onVisibility();
    },
    prioritize(record) {
      const entry = entryFor(record);
      if (priority === entry) return;
      priority = entry;
      if (pending(entry)) { stop(); start(); }
    },
    summary(record) {
      // `unavailable` counts moves that were never analyzed before their game lost its moves.
      // `earlier` counts analyzed moves a summary carries from a previous review method.
      const stats = { ...counts(allCategories), total: 0, unavailable: 0, earlier: 0 };
      let reading = false;
      let failed = false;
      let remaining = false;
      const selected = record ? [entryFor(record)] : entries.values();
      for (const entry of selected) {
        if (!entry) continue;
        let analyzed = 0;
        for (const kind of allCategories) {
          const count = entry.counts[kind] ?? 0;
          stats[kind] += count;
          analyzed += count;
        }
        stats.total += entry.total;
        if (entry.summary) {
          stats.unavailable += entry.total - analyzed;
          if (entry.earlier) stats.earlier += analyzed;
        }
        failed ||= entry.failed;
        if (pending(entry)) { remaining = true; reading ||= !entry.loaded; }
      }
      stats.decisions = stats.best + stats.great + stats.ok + stats.good + stats.miss;
      stats.analyzed = stats.decisions + stats.forced;
      stats.pending = stats.total - stats.analyzed - stats.unavailable;
      stats.warning = stats.pending && cacheFailed ? storageWarning : failed ? engineWarning : '';
      if (!stats.total) stats.status = 'empty';
      else if (!stats.pending) stats.status = 'complete';
      else if (cacheFailed || failed && !remaining) stats.status = 'error';
      else if (!visible()) stats.status = 'paused';
      else stats.status = reading ? 'loading' : 'running';
      return stats;
    },
    moveAt(record, plyIndex) {
      const entry = entryFor(record);
      if (!entry || !Number.isInteger(plyIndex)) return null;
      const index = (plyIndex - playerOffset(record)) / 2;
      return entry.results[index] ?? null;
    },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    /**
     * The saved review of each given game with moves, with the method and its category counts.
     * Read from the device, so it is right whether or not Stats has been open in this tab.
     */
    async reviewCounts(records) {
      const wanted = records.map(record => ({ key: gameKey(record), total: playerMoveCount(record) }));
      return readSaved(await requireDb(), wanted, earlierKeys);
    },
    /** Remove the saved reviews of games whose moves are no longer kept. */
    async forget(records) {
      const cache = await requireDb();
      const keys = records.map(gameKey).flatMap(key => [key, ...(earlierKeys.get(key) ?? [])]);
      await deleteKeys(cache, keys);
    },
    /** How many games have a saved review, and about how many bytes those reviews take. */
    async storageUse() {
      return measure(await requireDb());
    },
    retry() {
      stop();
      cacheFailed = false;
      for (const entry of entries.values()) entry.failed = false;
      refreshPending();
      start();
    },
    close() {
      closed = true;
      stop();
      db?.close();
      clearTimeout(notifyTimer);
      listeners.clear();
      globalThis.document?.removeEventListener('visibilitychange', onVisibility);
      globalThis.removeEventListener?.('pagehide', onPageHide);
      globalThis.removeEventListener?.('pageshow', onPageShow);
    },
  };
}
