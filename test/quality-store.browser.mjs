import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';

async function session(t) {
  const cache = await mkdtemp(path.join(tmpdir(), 'offline-chess-quality-'));
  t.after(() => rm(cache, { recursive: true, force: true }));
  const server = await createServer({ configFile: false, cacheDir: cache, logLevel: 'error',
    server: { host: '127.0.0.1', port: 0 } });
  await server.listen();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route('**/quality-fixture', route => route.fulfill({
    contentType: 'text/html', body: '<!doctype html><title>Move analysis test</title>',
  }));
  async function open() {
    await page.goto(server.resolvedUrls.local[0] + 'quality-fixture');
    await page.evaluate(async () => {
      const { createQualityStore } = await import('/src/quality-store.js');
      window.createQualityStore = createQualityStore;
      window.calls = [];
      window.aborted = [];
      window.block = '';
      window.bad = '';
      // Gated results exercise interruption and failure at specific commit boundaries.
      window.mockEngine = () => ({
        async evaluateChoice(position, played, signal) {
          calls.push({ played, position: structuredClone(position) });
          if (played === block) await new Promise((_resolve, reject) =>
            signal.addEventListener('abort', () => { aborted.push(played); reject(signal.reason); }, { once: true }));
          if (played === bad) return {};
          const kind = ({ g1f3: 'best', f3g1: 'great', e2e4: 'miss', f1c4: 'forced' })[played] ?? 'ok';
          if (kind === 'miss') return { kind, bestMove: 'd2d4', bestSan: 'd4', lossCp: 200,
            depth: 4, reason: 'score', playedLine: ['e2e4', 'e7e5'], bestLine: ['d2d4', 'd7d5'] };
          return { kind, bestMove: played, bestSan: played, lossCp: kind === 'forced' ? null : 0,
            depth: 2, reason: kind === 'forced' ? 'forced' : 'score' };
        },
        close() {},
      });
      window.quality = createQualityStore({ createEngine: mockEngine });
      window.game = (id, playerColor, moves) => ({ id, playerColor, moves, result: 'loss', reason: 'resignation' });
      window.white = game('same-id', 'w', ['g1f3', 'g8f6', 'f3g1', 'f6g8', 'e2e4', 'd7d6', 'f1c4']);
      window.black = game('other', 'b', ['e2e4', 'a7a6', 'e4e5', 'd7d5', 'e5d6']);
    });
  }
  await open();
  return { page, open };
}

test('review priority, foreground cancellation, reload, exact input/side keys and uninterrupted attribution', async t => {
  const { page, open } = await session(t);
  await page.evaluate(() => {
    quality.setGames([white, black]);
    block = 'a7a6';
    quality.setActive(true);
  });
  await page.waitForFunction(() => calls.at(-1)?.played === 'a7a6');
  await page.evaluate(() => { block = 'f3g1'; quality.prioritize(white); });
  await page.waitForFunction(() => calls.at(-1)?.played === 'f3g1');
  assert.deepEqual(await page.evaluate(() => ({
    aborted, analyzed: quality.summary().analyzed, best: quality.summary(white).best,
    total: quality.summary().total, whitePly: quality.moveAt(white, 0)?.category, opponent: quality.moveAt(white, 1),
  })), { aborted: ['a7a6'], analyzed: 1, best: 1, total: 6, whitePly: 'best', opponent: null });
  await page.evaluate(() => { quality.setActive(false); });
  assert.deepEqual(await page.evaluate(() => [quality.summary().status, aborted.at(-1)]), ['paused', 'f3g1']);

  // Reopen while the next move is still computing. Only the first committed move survives.
  await page.evaluate(() => quality.setActive(true));
  await page.waitForFunction(() => calls.filter(c => c.played === 'f3g1').length === 2);
  await open();
  await page.evaluate(() => { quality.setGames([white, black]); quality.prioritize(white); quality.setActive(true); });
  await page.waitForFunction(() => quality.summary().status === 'complete');
  const resumed = await page.evaluate(() => ({
    played: calls.map(c => c.played), historyBeforeNf3Back: calls[0].position.historyMoves,
    historyAfterPawnMoves: calls[2].position.historyMoves,
    historyStartsAtD6: calls[2].position.historyFen === calls[2].position.fen, summary: quality.summary(),
    blackResults: black.moves.map((_uci, i) => quality.moveAt(black, i)?.category ?? null),
  }));
  assert.deepEqual(resumed.played, ['f3g1', 'e2e4', 'f1c4', 'a7a6', 'd7d5']);
  assert.deepEqual(resumed.historyBeforeNf3Back, ['g1f3', 'g8f6']);
  assert.deepEqual(resumed.historyAfterPawnMoves, []);
  assert.equal(resumed.historyStartsAtD6, true);
  assert.deepEqual(resumed.blackResults, [null, 'ok', null, 'ok', null]);
  assert.deepEqual(resumed.summary, { best: 1, great: 1, ok: 2, good: 0, miss: 1, forced: 1, decisions: 5,
    analyzed: 6, total: 6, unavailable: 0, earlier: 0, pending: 0, status: 'complete', warning: '' });

  // Replacement with the same ID and color but a different line, then the same line as Black.
  await page.evaluate(() => {
    quality.setActive(false);
    window.replacement = game(white.id, 'w', ['d2d4', 'g8f6']);
    quality.setGames([replacement]);
  });
  assert.deepEqual(await page.evaluate(() => [quality.summary().analyzed, quality.summary().total,
    quality.summary(white).total, quality.moveAt(white, 0)]), [0, 1, 0, null]);
  await page.evaluate(() => quality.setActive(true));
  await page.waitForFunction(() => quality.summary().status === 'complete');
  await page.evaluate(() => { window.asBlack = { ...replacement, playerColor: 'b' }; quality.setGames([asBlack]); });
  await page.waitForFunction(() => quality.summary().status === 'complete');
  assert.deepEqual(await page.evaluate(() => [calls.at(-2).played, calls.at(-1).played,
    quality.moveAt(asBlack, 0), quality.moveAt(asBlack, 1).bestMove]), ['d2d4', 'g8f6', null, 'g8f6']);
});

test('unfinished, failed and uncommitted moves stay out of totals until a successful retry', async t => {
  const { page } = await session(t);
  await page.evaluate(() => {
    bad = 'g1f3';
    quality.setGames([black, white, { ...white, id: 'live', result: undefined }, game('no-player-ply', 'b', ['e2e4'])]);
    quality.setActive(true);
  });
  await page.waitForFunction(() => quality.summary().status === 'error');
  assert.deepEqual(await page.evaluate(() => [quality.summary().analyzed, quality.summary().pending,
    quality.summary().total, quality.summary(white).warning !== '', quality.summary(black).status]),
  [2, 4, 6, true, 'complete']);
  await page.evaluate(() => {
    window.originalPut = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'games') throw new DOMException('Forced storage failure', 'QuotaExceededError');
      return originalPut.apply(this, args);
    };
    bad = '';
    quality.retry();
  });
  await page.waitForFunction(() => quality.summary().warning.includes('save or load'));
  assert.equal(await page.evaluate(() => quality.summary().analyzed), 2);
  await page.evaluate(() => { IDBObjectStore.prototype.put = originalPut; quality.retry(); });
  await page.waitForFunction(() => quality.summary().status === 'complete');
  assert.deepEqual(await page.evaluate(() => [quality.summary().analyzed, quality.summary().warning]), [6, '']);
});

test('a blocked cache open reports busy and closes its connection when the blocker leaves', async t => {
  const { page } = await session(t);
  await page.evaluate(async () => {
    const name = 'review-blocked-open';
    const request = indexedDB.open(name, 1);
    window.blocker = await new Promise(resolve => { request.onsuccess = () => resolve(request.result); });
    // Request an upgrade through the supplied factory so the held connection blocks the real open.
    const factory = { open(database, version) {
      window.openArgs = [database, version];
      return indexedDB.open(database, version + 1);
    } };
    window.blockedStore = createQualityStore({ indexedDB: factory, databaseName: name });
    blockedStore.storageUse().catch(error => { window.busyMessage = error.message; });
  });
  await page.waitForFunction(() => window.busyMessage);
  assert.deepEqual(await page.evaluate(() => [openArgs, busyMessage]),
    [['review-blocked-open', 1], 'Move analysis storage is busy.']);
  await page.evaluate(() => {
    blocker.close();
    const request = indexedDB.deleteDatabase('review-blocked-open');
    request.onblocked = () => { window.deleted = 'blocked'; };
    request.onsuccess = () => { window.deleted = 'deleted'; };
  });
  await page.waitForFunction(() => window.deleted);
  assert.equal(await page.evaluate(() => deleted), 'deleted');
});

test('overlapping cache writers adopt the committed prefix, and a fresh store reuses every move', async t => {
  const { page, open } = await session(t);
  await page.evaluate(() => {
    // Hold A between reading an empty cache and writing its first move.
    window.unblock = undefined;
    const base = mockEngine();
    window.slow = createQualityStore({ createEngine: () => ({
      async evaluateChoice(...args) {
        await new Promise(resolve => { unblock = resolve; });
        return base.evaluateChoice(...args);
      }, close() {},
    }) });
    slow.setGames([white]);
    slow.setActive(true);
  });
  await page.waitForFunction(() => Boolean(unblock));
  await page.evaluate(() => { quality.setGames([white]); quality.setActive(true); });
  await page.waitForFunction(() => quality.summary().status === 'complete');
  await page.evaluate(() => unblock());
  await page.waitForFunction(() => slow.summary().status === 'complete');
  assert.equal(await page.evaluate(() => calls.length), 5);
  await open();
  await page.evaluate(() => { quality.setGames([white]); quality.setActive(true); });
  await page.waitForFunction(() => quality.summary().status === 'complete');
  assert.deepEqual(await page.evaluate(() => [calls.length, quality.summary().analyzed]), [0, 4]);
  const miss = await page.evaluate(() => quality.moveAt(white, 4));
  assert.deepEqual(miss.playedLine, ['e2e4', 'e7e5']);
  assert.deepEqual(miss.bestLine, ['d2d4', 'd7d5']);
});

test('a legacy archive and a live Undo reach the real local evaluator through version 1 game records', async t => {
  const { page, open } = await session(t);
  const receipt = await page.evaluate(async () => {
    const { openGameStore } = await import('/src/model.js');
    const { LEVELS } = await import('/src/levels.js');
    const store = await openGameStore();
    const level = { id: LEVELS[0].id, rating: LEVELS[0].rating, name: LEVELS[0].name };
    const legacy = { ...game('legacy', 'b', ['f2f3', 'e7e5', 'g2g4', 'd8h4']), startedAt: 1,
      endedAt: 2, level, reason: 'checkmate', result: 'win' };
    await store.replaceBackup(JSON.stringify({ format: 'pocket-chess', version: 1, games: [legacy], active: null }));
    await store.startGame({ playerColor: 'w', level });
    const id = store.state.active.id;
    await store.playMove(id, 0, 'e2e4');
    await store.undoTurn();
    await store.playMove(id, 0, 'd2d4');
    await store.resign(id, 1);
    const before = store.exportBackup();
    const quality = createQualityStore();
    quality.setGames(store.state.games);
    const started = performance.now();
    await new Promise((resolve, reject) => {
      quality.subscribe(() => {
        if (quality.summary().status === 'complete') resolve();
        if (quality.summary().warning) reject(new Error(quality.summary().warning));
      });
      quality.setActive(true);
    });
    const ms = Math.round(performance.now() - started);
    const result = { ms, total: quality.summary().total, played: store.state.games[1].moves,
      mate: quality.moveAt(store.state.games[0], 3), sameBackup: before === store.exportBackup() };
    quality.close();
    store.close();
    return result;
  });
  assert.equal(receipt.total, 3);
  assert.deepEqual(receipt.played, ['d2d4']);
  assert.equal(receipt.sameBackup, true);
  assert.deepEqual([receipt.mate.category, receipt.mate.bestSan], ['best', 'Qh4#']);
  t.diagnostic('Three human plies with the real local evaluator and committed IndexedDB results: ' + receipt.ms + 'ms.');
  await open();
  await page.evaluate(async () => {
    const { openGameStore } = await import('/src/model.js');
    window.records = await openGameStore();
    quality.setGames(records.state.games);
    quality.setActive(true);
  });
  await page.waitForFunction(() => quality.summary().status === 'complete');
  assert.deepEqual(await page.evaluate(() => [calls.length, quality.summary().analyzed, quality.moveAt(records.state.games[0], 3).bestSan]),
    [0, 3, 'Qh4#']);
});

test('the earlier review is removed only when the final current move commits, including after an abort', async t => {
  const { page } = await session(t);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const receipt = await page.evaluate(async () => {
    const { QUALITY_VERSION } = await import('/src/quality-engine.js');
    const databaseName = 'review-method-change';
    const earlier = 'garbo-review-1-depth3-tactical1-pawn100';
    // Well-formed results for the same game, side and line. Only their version differs.
    const stale = ['g1f3', 'f3g1', 'e2e4', 'f1c4'].map(uci => (
      { category: 'miss', bestMove: uci, bestSan: uci, lossCp: 250, reason: 'score', depth: 3 }));
    const request = indexedDB.open(databaseName, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('games');
    const db = await new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const transaction = (mode, work) => new Promise((resolve, reject) => {
      const tx = db.transaction('games', mode);
      const read = work(tx.objectStore('games'));
      tx.oncomplete = () => resolve(read?.result);
      tx.onabort = () => reject(tx.error);
    });
    const key = method => JSON.stringify([method, white.id, 'w', white.moves.join(' ')]);
    const splitMethod = 'garbo-review-4-adaptive4-lines-win3-10';
    await transaction('readwrite', store => {
      store.put(stale, key(earlier));
      store.put([{ ...stale[0], category: 'great' }, { ...stale[1], category: 'ok' }],
        JSON.stringify([splitMethod, black.id, 'b', black.moves.join(' ')]));
    });
    const store = createQualityStore({ databaseName, createEngine: mockEngine });
    // If the player removes moves before Stats opens, preserve the categories saved by 1.12.
    const [splitCounts] = await store.reviewCounts([black]);
    await store.forget([black]);
    store.setGames([white]);
    const waitForStatus = status => new Promise(resolve => {
      const unsubscribe = store.subscribe(() => {
        if (store.summary().status === status) { unsubscribe(); resolve(); }
      });
    });
    // Abort after the final put and the obsolete-key delete both report success.
    const originalDelete = IDBObjectStore.prototype.delete;
    IDBObjectStore.prototype.delete = function (...args) {
      const deletion = originalDelete.apply(this, args);
      if (args[0] === key(earlier)) deletion.addEventListener('success', () => this.transaction.abort());
      return deletion;
    };
    store.setActive(true);
    await waitForStatus('error');
    IDBObjectStore.prototype.delete = originalDelete;
    const interrupted = {
      published: store.summary().analyzed,
      saved: (await transaction('readonly', games => games.get(key(QUALITY_VERSION)))).length,
      earlier: (await transaction('readonly', games => games.get(key(earlier)))).length,
      counts: await store.reviewCounts([white]),
    };
    store.retry();
    await waitForStatus('complete');
    const { best, great, ok, good, miss, forced } = store.summary();
    store.close();
    const versions = (await transaction('readonly', games => games.getAllKeys())).map(key => JSON.parse(key)[0]);
    db.close();
    return { earlier, current: QUALITY_VERSION, splitMethod, splitCounts, interrupted,
      reviewed: calls.map(call => call.played), counts: { best, great, ok, good, miss, forced }, versions };
  });
  assert.deepEqual(errors, []);
  assert.deepEqual(receipt.splitCounts, { method: receipt.splitMethod, best: 0, great: 1, ok: 1, miss: 0, forced: 0 });
  const { published, saved, earlier, counts } = receipt.interrupted;
  assert.deepEqual([published, saved, earlier, counts[0].method, counts[0].miss], [3, 3, 4, receipt.earlier, 4]);
  assert.notEqual(receipt.current, receipt.earlier);
  assert.deepEqual(receipt.reviewed, ['g1f3', 'f3g1', 'e2e4', 'f1c4', 'f1c4']);
  assert.deepEqual(receipt.counts, { best: 1, great: 1, ok: 0, good: 0, miss: 1, forced: 1 });
  assert.deepEqual(receipt.versions, [receipt.current]);
});

test('a repeat that began with a pinned en-passant square reviews to the end, and a finished position is refused', async t => {
  const { page } = await session(t);
  const outcome = await page.evaluate(async () => {
    const { replayGame } = await import('/src/model.js');
    const line = text => {
      const position = replayGame({ moves: [] });
      return text.split(' ').map(san => position.move(san).lan);
    };
    // After 7. e4 the d4 pawn is pinned to its king and cannot capture on e3. chess.js counts
    // that position apart from its two later repeats, so the game is not over at Black's last move.
    const pinned = game('pinned', 'b', line('h4 d5 Rh3 d4 Rg3 Kd7 Rg4 Kc6 Nh3 Kb5 Ng1 Ka4 e4 Ka5 Nh3 Ka4 Ng1 Ka5 Nh3 Ka4 Ng1 Ka5'));
    // The starting position for the third time, followed by one more move.
    const finished = game('finished', 'w', line('Nf3 Nf6 Ng1 Ng8 Nf3 Nf6 Ng1 Ng8 Nf3'));
    const settle = store => new Promise(resolve => {
      const unsubscribe = store.subscribe(() => {
        const summary = store.summary();
        if (summary.status === 'complete' || summary.status === 'error') { unsubscribe(); resolve(summary); }
      });
    });
    const result = {};
    for (const record of [pinned, finished]) {
      const store = createQualityStore({ databaseName: 'repetition-' + record.id });
      store.setGames([record]);
      const settled = settle(store);
      store.setActive(true);
      const { status, analyzed, total, warning } = await settled;
      result[record.id] = { status, analyzed, total, warned: warning !== '',
        last: store.moveAt(record, record.moves.length - 1)?.category ?? null };
      store.close();
    }
    return result;
  });
  assert.deepEqual({ ...outcome.pinned, last: null }, { status: 'complete', analyzed: 11, total: 11, warned: false, last: null });
  assert.ok(['best', 'great', 'ok', 'miss'].includes(outcome.pinned.last));
  assert.deepEqual(outcome.finished, { status: 'error', analyzed: 4, total: 5, warned: true, last: null });
});

test('a 300-game cache hydrates verified results in batches without rerunning the engine', async t => {
  const { page } = await session(t);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  const receipt = await page.evaluate(async () => {
    const { replayGame } = await import('/src/model.js');
    const position = replayGame({ moves: [] });
    // Anderssen–Kieseritzky, London 1851. Evaluate both sides once, then use the
    // same verified line under 300 fixture IDs to measure cache hydration alone.
    const moves = 'e4 e5 f4 exf4 Bc4 Qh4+ Kf1 b5 Bxb5 Nf6 Nf3 Qh6 d3 Nh5 Nh4 Qg5 Nf5 c6 g4 Nf6 Rg1 cxb5 h4 Qg6 h5 Qg5 Qf3 Ng8 Bxf4 Qf6 Nc3 Bc5 Nd5 Qxb2 Bd6 Bxg1 e5 Qxa1+ Ke2 Na6 Nxg7+ Kd8 Qf6+ Nxf6 Be7#'
      .split(' ').map(san => position.move(san).lan);
    const databaseName = 'archive-review-load-test';
    const real = createQualityStore({ databaseName });
    const completion = store => new Promise((resolve, reject) => {
      const unsubscribe = store.subscribe(() => {
        const summary = store.summary();
        if (summary.warning || summary.status === 'complete') {
          unsubscribe();
          if (summary.warning) reject(new Error(summary.warning));
          else resolve();
        }
      });
    });
    real.setGames([game('w', 'w', moves), game('b', 'b', moves)]);
    const searchStart = performance.now();
    real.setActive(true);
    await completion(real);
    const reviewMs = Math.round(performance.now() - searchStart);
    real.close();
    const records = Array.from({ length: 300 }, (_, i) => game('fixture-' + i, i % 2 ? 'b' : 'w', moves));
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open(databaseName);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise((resolve, reject) => {
      const tx = db.transaction('games', 'readwrite');
      const store = tx.objectStore('games');
      const keys = store.getAllKeys();
      keys.onsuccess = () => {
        for (const key of keys.result) {
          const [version, , color, line] = JSON.parse(key);
          const read = store.get(key);
          read.onsuccess = () => {
            for (const record of records) if (record.playerColor === color) {
              store.put(read.result, JSON.stringify([version, record.id, color, line]));
            }
          };
        }
      };
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
    });
    db.close();

    const loaded = createQualityStore({ databaseName, createEngine: mockEngine });
    let frames = 0;
    let frame;
    function tick() { frames++; frame = requestAnimationFrame(tick); }
    frame = requestAnimationFrame(tick);
    const loadStart = performance.now();
    loaded.setGames(records);
    loaded.setActive(true);
    await completion(loaded);
    const hydrateMs = Math.round(performance.now() - loadStart);
    cancelAnimationFrame(frame);
    const analyzed = loaded.summary().analyzed;
    loaded.close();
    return { analyzed, engineCallsOnLoad: calls.length, frames, hydrateMs, reviewMs };
  });
  assert.equal(receipt.analyzed, 6750);
  assert.equal(receipt.engineCallsOnLoad, 0);
  assert.ok(receipt.frames > 1);
  t.diagnostic('Chromium at 4× renderer CPU throttling: ' + JSON.stringify(receipt));
});
