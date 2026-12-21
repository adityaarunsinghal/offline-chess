import { Chess } from 'chess.js';
import { createQualityEngine, QUALITY_VERSION } from './quality-engine.js';

const categories = ['best', 'good', 'miss', 'forced'];
const storageWarning = 'Could not save or load move analysis on this device. Retry analysis to continue.';
const engineWarning = 'Some moves could not be analyzed. Retry analysis to continue.';

function counts() {
  return { best: 0, good: 0, miss: 0, forced: 0 };
}

function playerOffset(game) { return game.playerColor === 'w' ? 0 : 1; }

function gameKey(game) {
  // Keep an exact key even when a backup reuses an ID with a changed line or side.
  return JSON.stringify([QUALITY_VERSION, game.id, game.playerColor, game.moves.join(' ')]);
}

function newEntry(game, key) {
  return {
    key, game, total: Math.floor((game.moves.length + 1 - playerOffset(game)) / 2),
    results: [], counts: counts(), loaded: false, failed: false,
  };
}

function validResult(result) {
  return categories.includes(result?.category) && /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(result.bestMove)
    && typeof result.bestSan === 'string' && result.bestSan.length > 0
    && (result.lossCp === null || Number.isFinite(result.lossCp) && result.lossCp >= 0)
    && Number.isInteger(result.depth) && result.depth >= 0 && typeof result.reason === 'string';
}

// The value is a contiguous prefix of the human's moves. An invalid suffix can
// be recomputed without presenting it as evidence or throwing away a valid prefix.
function validPrefix(value, total) {
  if (!Array.isArray(value)) return [];
  let length = 0;
  while (length < value.length && length < total && validResult(value[length])) length++;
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

// A changed review method saves under a new version and never reads the earlier keys.
// Remove those results so that each method does not leave its predecessor's on the device.
function dropOtherVersions(db) {
  try {
    const current = JSON.stringify([QUALITY_VERSION]).slice(0, -1) + ',';
    const store = db.transaction('games', 'readwrite').objectStore('games');
    store.delete(IDBKeyRange.upperBound(current, true));
    store.delete(IDBKeyRange.lowerBound(current + '\uffff', true));
  } catch {
    // Unread results only take up space. Review continues without this cleanup.
  }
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
    return entry && !entry.failed && entry.results.length < entry.total;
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
        const { kind, bestMove, bestSan, lossCp, reason, depth } = await engine.evaluateChoice(
          { fen: cursor.chess.fen(), history: cursor.history }, entry.game.moves[ply], signal);
        move = { category: kind, bestMove, bestSan, lossCp, reason, depth };
        if (!validResult(move)) throw new Error('Incomplete engine result.');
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

  async function processQueue(signal) {
    if (!db) {
      const factory = 'indexedDB' in options ? options.indexedDB : globalThis.indexedDB;
      db = await openCache(factory, options.databaseName ?? 'pocket-chess-move-quality');
      if (closed) { db.close(); db = undefined; return; }
      db.onversionchange = () => {
        db.close();
        db = undefined;
        cacheFailed = true;
        stop();
      };
      dropOtherVersions(db);
    }
    const unread = [...entries.values()].filter(entry => pending(entry) && !entry.loaded);
    for (let i = 0; i < unread.length && !signal.aborted; i += 32) {
      const batch = unread.slice(i, i + 32);
      const saved = await readBatch(db, batch);
      batch.forEach((entry, j) => { accept(entry, saved[j]); entry.loaded = true; });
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
    if (run || !visible() || cacheFailed || !nextEntry()) return;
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
      const stats = { ...counts(), total: 0 };
      let reading = false;
      let failed = false;
      let remaining = false;
      const selected = record ? [entryFor(record)] : entries.values();
      for (const entry of selected) {
        if (!entry) continue;
        for (const kind of categories) stats[kind] += entry.counts[kind];
        stats.total += entry.total;
        failed ||= entry.failed;
        if (pending(entry)) { remaining = true; reading ||= !entry.loaded; }
      }
      stats.decisions = stats.best + stats.good + stats.miss;
      stats.analyzed = stats.decisions + stats.forced;
      stats.pending = stats.total - stats.analyzed;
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
