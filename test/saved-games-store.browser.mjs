// Run with node --test test/saved-games-store.browser.mjs after npx playwright install chromium.
// The game record and the move review store, in real IndexedDB, as summaries replace games.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';
import { backupText, longRecord, makeArchive } from './archive-fixture.js';

async function session(t) {
  const cache = await mkdtemp(path.join(tmpdir(), 'offline-chess-saved-games-'));
  t.after(() => rm(cache, { recursive: true, force: true }));
  const server = await createServer({ configFile: false, cacheDir: cache, logLevel: 'error',
    server: { host: '127.0.0.1', port: 0 } });
  await server.listen();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext();
  await context.route('**/saved-games-fixture', route => route.fulfill({
    contentType: 'text/html', body: '<!doctype html><title>Saved games test</title>',
  }));
  async function open(page) {
    await page.goto(server.resolvedUrls.local[0] + 'saved-games-fixture');
    await page.evaluate(async () => {
      const model = await import('/src/model.js');
      const { createQualityStore } = await import('/src/quality-store.js');
      const { QUALITY_VERSION } = await import('/src/quality-engine.js');
      const { derivedOutput, differences, filterChoices } = await import('/test/derived-output.js');
      Object.assign(window, { model, createQualityStore, QUALITY_VERSION, derivedOutput, differences, filterChoices });
      window.until = condition => new Promise(resolve => {
        const timer = setInterval(() => { if (condition()) { clearInterval(timer); resolve(); } }, 10);
      });
      window.store = await model.openGameStore();
      if (store.warning) throw new Error(store.warning);
      window.calls = [];
      // A stand-in for the engine that rates each move from the move itself, so a review is
      // quick and comes out the same in every tab.
      window.rate = played => ['best', 'great', 'ok', 'miss', 'best', 'forced', 'ok', 'best'][(played.charCodeAt(0) + played.charCodeAt(3) * 3) % 8];
      window.result = played => {
        const category = rate(played);
        return { category, bestMove: played, bestSan: played, lossCp: category === 'forced' ? null : 0,
          depth: 3, reason: category === 'forced' ? 'forced' : 'score' };
      };
      window.block = '';
      window.mockEngine = () => ({
        async evaluateChoice(_position, played, signal) {
          calls.push(played);
          if (played === block) await new Promise((_resolve, reject) =>
            signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
          const { category: kind, ...rest } = result(played);
          return { kind, ...rest };
        },
        close() {},
      });
      const playerMoves = game => game.moves.filter((_uci, ply) => (ply % 2 === 0) === (game.playerColor === 'w'));
      window.reviewKey = game => JSON.stringify([QUALITY_VERSION, game.id, game.playerColor, game.moves.join(' ')]);
      // What the review store saves for a game once every one of the player's moves is rated.
      window.completeReview = game => playerMoves(game).map(result);
      window.cacheDb = () => new Promise((resolve, reject) => {
        const request = indexedDB.open('pocket-chess-move-quality', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('games');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      window.inCache = async (mode, work) => {
        const db = await cacheDb();
        try {
          return await new Promise((resolve, reject) => {
            const tx = db.transaction('games', mode);
            const read = work(tx.objectStore('games'));
            tx.oncomplete = () => resolve(read?.result);
            tx.onabort = () => reject(tx.error);
          });
        } finally { db.close(); }
      };
      window.settled = quality => new Promise((resolve, reject) => {
        const look = () => {
          const summary = quality.summary();
          if (summary.warning) reject(new Error(summary.warning));
          else if (summary.status === 'complete' || summary.status === 'empty') resolve(summary);
          else return false;
          return true;
        };
        if (look()) return;
        const unsubscribe = quality.subscribe(() => { if (look()) unsubscribe(); });
      });
      // The steps the app takes when games lose their moves: read each saved review from the
      // device, write the summaries in one transaction, then drop the per-move results.
      window.slim = async (quality, options) => {
        const full = store.state.games.filter(game => !model.isSummary(game));
        const candidates = full.slice(0, Math.max(0, Math.min(full.length - options.keep, options.atMost ?? 1)));
        const counts = await quality.reviewCounts(candidates);
        const reviews = new Map(candidates.map((game, index) => [game.id, { game, ...counts[index] }]));
        const slimmed = await store.slimGames({ ...options, reviews });
        if (slimmed.length) await quality.forget(slimmed);
        return slimmed.map(game => game.id);
      };
      window.digest = output => [...output].map(([name, text]) => {
        let a = 0x811c9dc5, b = 0x01000193;
        for (let i = 0; i < text.length; i++) {
          a = Math.imul(a ^ text.charCodeAt(i), 0x01000193);
          b = Math.imul(b + text.charCodeAt(i), 0x85ebca6b) ^ (b >>> 13);
        }
        return [name, text.length + ':' + (a >>> 0) + ':' + (b >>> 0)];
      });
    });
  }
  return { context, open };
}

test('with the real review store, every derived figure is identical before and after 250 of 300 reviewed games become summaries', async t => {
  const { context, open } = await session(t);
  const page = await context.newPage();
  await open(page);
  const games = makeArchive(300);
  const now = Math.max(...games.map(game => game.endedAt)) + 86_400_000;
  const receipt = await page.evaluate(async ({ text, now }) => {
    await store.replaceBackup(text);
    const games = store.state.games;
    // All but the newest five games already have a saved review. The store reviews those five itself.
    await inCache('readwrite', cache => { for (const game of games.slice(0, 295)) cache.put(completeReview(game), reviewKey(game)); });
    window.quality = createQualityStore({ createEngine: mockEngine });
    quality.setGames(games);
    quality.setActive(true);
    const reviewed = await settled(quality);
    const before = derivedOutput(games, quality, now);
    const perGameBefore = games.map(game => quality.summary(game));
    const useBefore = await quality.storageUse();
    const revisions = [store.state.revision, store.state.archiveRevision];

    const started = performance.now();
    const slimmed = await slim(quality, { keep: 50, atMost: 250 });
    const slimMs = performance.now() - started;
    quality.setGames(store.state.games);
    const after = derivedOutput(store.state.games, quality, now);
    const summaries = store.state.games.filter(model.isSummary);
    return {
      reviewed, engineCalls: calls.length, items: before.size, choices: filterChoices(games).length,
      slimmed: slimmed.length, slimMs: Math.round(slimMs),
      different: differences(before, after),
      counts: model.savedCounts(store.state.games),
      // Each summary carries exactly the counts its game had in the review store.
      summaryCountsMatch: summaries.every((summary, index) => model.REVIEW_KINDS
        .every(kind => summary.review[kind] === perGameBefore[index][kind]) && summary.review.method === QUALITY_VERSION),
      useBefore, useAfter: await quality.storageUse(),
      revisionsUnchanged: store.state.revision === revisions[0], archiveRevision: store.state.archiveRevision - revisions[1],
      totals: quality.summary(), digest: digest(before),
      gameBytes: [games, store.state.games].map(list => list.reduce((sum, game) => sum + JSON.stringify(game).length, 0)),
    };
  }, { text: backupText(games), now });

  assert.equal(receipt.reviewed.status, 'complete');
  assert.ok(receipt.engineCalls > 0 && receipt.engineCalls < 200, 'only the five unreviewed games reached the engine');
  assert.equal(receipt.slimmed, 250);
  assert.deepEqual(receipt.counts, { full: 50, summaries: 250 });
  assert.deepEqual(receipt.different, []);
  // Stats and Game history, Activity for three periods, 27 statistics for three periods and
  // every filter choice, and the Move quality totals and per-game counts.
  assert.equal(receipt.items, 2 + 3 + 27 * 3 * receipt.choices + 2);
  assert.ok(receipt.choices > 100);
  assert.equal(receipt.summaryCountsMatch, true);
  assert.equal(receipt.totals.status, 'complete');
  assert.deepEqual([receipt.totals.pending, receipt.totals.unavailable, receipt.totals.earlier], [0, 0, 0]);
  assert.equal(receipt.totals.analyzed, receipt.totals.total);
  // Space is freed: the saved reviews of the 250 games are gone, and their records are smaller.
  assert.deepEqual([receipt.useBefore.games, receipt.useAfter.games], [300, 50]);
  assert.ok(receipt.useAfter.bytes < receipt.useBefore.bytes / 3);
  assert.ok(receipt.gameBytes[1] < receipt.gameBytes[0]);
  assert.equal(receipt.revisionsUnchanged, true);
  assert.equal(receipt.archiveRevision, 1);

  // A new tab reads the same record from the device and reviews nothing again.
  await open(page);
  const reopened = await page.evaluate(async now => {
    const quality = createQualityStore({ createEngine: mockEngine });
    quality.setGames(store.state.games);
    quality.setActive(true);
    await settled(quality);
    return { digest: digest(derivedOutput(store.state.games, quality, now)), engineCalls: calls.length, counts: model.savedCounts(store.state.games) };
  }, now);
  assert.deepEqual(reopened.counts, { full: 50, summaries: 250 });
  assert.equal(reopened.engineCalls, 0);
  assert.deepEqual(reopened.digest, receipt.digest);
  t.diagnostic(`${receipt.items} derived items identical for 300 games, 250 of them summaries, before, after and after reopening. `
    + `Games: ${receipt.gameBytes[0]} → ${receipt.gameBytes[1]} bytes. Saved reviews: ${receipt.useBefore.bytes} → ${receipt.useAfter.bytes} bytes. `
    + `One transaction for 250 games: ${receipt.slimMs} ms.`);
});

test('two tabs never slim a game twice or more than was confirmed, a failed write changes nothing, and the live game plays on', async t => {
  const { context, open } = await session(t);
  const pages = await Promise.all([context.newPage(), context.newPage()]);
  await Promise.all(pages.map(open));
  const [first, second] = pages;
  const games = makeArchive(60);
  const ids = games.map(game => game.id);
  await first.evaluate(async text => {
    await store.replaceBackup(text);
    await store.startGame({ playerColor: 'w', level: (await import('/src/levels.js')).LEVELS[0] });
    await store.playMove(store.state.active.id, 0, 'e2e4');
  }, backupText(games));
  await second.waitForFunction(() => store.state.games.length === 60 && store.state.active?.moves.length === 1);
  await Promise.all(pages.map(page => page.evaluate(() => {
    window.quality = createQualityStore({ createEngine: mockEngine });
    window.record = () => ({ ids: store.state.games.map(game => game.id), summaries: store.state.games.map(model.isSummary),
      stats: JSON.stringify(model.getStats(store.state)), revision: store.state.revision, backup: store.exportBackup() });
  })));
  const before = await first.evaluate(() => record());
  const seen = { revision: before.revision, stats: before.stats };

  // Both tabs were told ten games would lose their moves. Ten do, not twenty.
  const confirmed = await Promise.all(pages.map(page => page.evaluate(() => slim(quality, { keep: 50, atMost: 10 }))));
  assert.deepEqual(confirmed.map(list => list.length).sort(), [0, 10]);
  const expected = ids.map((_id, index) => index < 10);
  await Promise.all(pages.map(page => page.waitForFunction(() => store.state.games.filter(model.isSummary).length === 10)));
  for (const page of pages) {
    const now = await page.evaluate(() => record());
    assert.deepEqual(now.ids, ids);
    assert.deepEqual(now.summaries, expected);
    assert.deepEqual([now.revision, now.stats], [seen.revision, seen.stats]);
  }

  // Exactly one over the limit: the automatic step runs in both tabs and one game changes.
  const single = await Promise.all(pages.map(page => page.evaluate(() => slim(quality, { keep: 49, single: true }))));
  assert.deepEqual(single.map(list => list.length).sort(), [0, 1]);
  // Two over the limit: the automatic step does nothing in either tab.
  const refused = await Promise.all(pages.map(page => page.evaluate(() => slim(quality, { keep: 47, single: true }))));
  assert.deepEqual(refused, [[], []]);
  await Promise.all(pages.map(page => page.waitForFunction(() => store.state.games.filter(model.isSummary).length === 11)));

  // The game in progress was untouched, and a move made with the revision the tab already held is accepted.
  await second.evaluate(async () => {
    const { id, moves } = store.state.active;
    await store.playMove(id, moves.length, 'e7e5');
    await store.undoTurn();
  });
  await first.waitForFunction(() => store.state.active?.moves.length === 0);

  // A write that fails part-way through a step leaves every game as it was.
  const failed = await first.evaluate(async () => {
    const snapshot = store.exportBackup();
    const original = IDBObjectStore.prototype.put;
    let puts = 0;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'archive' && ++puts === 4) throw new DOMException('Injected quota failure', 'QuotaExceededError');
      return original.apply(this, args);
    };
    try {
      await slim(quality, { keep: 30, atMost: 19 });
      return { message: 'The step unexpectedly succeeded.' };
    } catch (error) {
      return { message: error.message, unchanged: store.exportBackup() === snapshot, puts };
    } finally {
      IDBObjectStore.prototype.put = original;
    }
  });
  assert.match(failed.message, /storage is full/);
  assert.deepEqual([failed.unchanged, failed.puts], [true, 4]);
  await open(first);
  const reopened = await first.evaluate(() => ({ ids: store.state.games.map(game => game.id), summaries: store.state.games.filter(model.isSummary).length,
    stats: JSON.stringify(model.getStats(store.state)), version: JSON.parse(store.exportBackup()).version }));
  // The new active game carries its measured play time beside the split summaries.
  assert.deepEqual(reopened, { ids, summaries: 11, stats: seen.stats, version: 4 });
  assert.equal(await second.evaluate(() => store.state.games.filter(model.isSummary).length), 11);
});

test('a game that loses its moves before its review is finished keeps what was counted, and the coverage line says so', async t => {
  const { context, open } = await session(t);
  const page = await context.newPage();
  await open(page);
  const level = { id: 'club', name: 'Club', rating: 1250 };
  const game = (id, moves, startedAt) => ({ id, playerColor: 'w', level, moves, startedAt, result: 'loss', reason: 'resignation', endedAt: startedAt + 60000 });
  // Four moves by the player in the first game, three in the second and two in the third.
  const games = [
    game('first', ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'g8f6', 'd2d3'], 1000),
    game('second', ['d2d4', 'd7d5', 'c2c4', 'e7e6', 'b1c3'], 200000),
    game('third', ['c2c4', 'e7e5', 'b1c3'], 400000),
  ];
  const receipt = await page.evaluate(async text => {
    const { renderQualitySummary } = await import('/src/quality-view.js');
    await store.replaceBackup(text);
    const [first] = store.state.games;
    window.quality = createQualityStore({ createEngine: mockEngine });
    quality.setGames(store.state.games);
    // Review the oldest game first, and hold its third move.
    quality.prioritize(first);
    block = 'f1c4';
    quality.setActive(true);
    await until(() => calls.at(-1) === 'f1c4' && quality.summary(first).analyzed === 2);
    quality.setActive(false);
    const partial = quality.summary(first);
    const slimmed = await slim(quality, { keep: 2, single: true });
    quality.setGames(store.state.games);
    const summary = store.state.games[0];
    const container = document.createElement('section');
    document.body.append(container);
    const update = renderQualitySummary(container, quality);
    const paused = container.querySelector('.pc-quality-coverage').textContent;
    block = '';
    quality.setActive(true);
    const complete = await settled(quality);
    update();
    const finished = container.querySelector('.pc-quality-coverage').textContent;

    // Another tab, still reviewing that game, saves one more result after the moves were removed.
    const stale = reviewKey(first);
    await inCache('readwrite', cache => { cache.put(completeReview(first), stale); });
    const callsBefore = calls.length;
    const reopened = createQualityStore({ createEngine: mockEngine });
    reopened.setGames(store.state.games);
    reopened.setActive(true);
    const again = await settled(reopened);
    // The leftover result is removed when the review store next opens. Wait for that write.
    await reopened.storageUse();
    const keys = await inCache('readonly', cache => cache.getAllKeys());
    return { partial, slimmed, summary, paused, finished, complete, again, reReviewed: calls.length - callsBefore,
      staleRemoved: !keys.includes(stale), cached: keys.length, perGame: quality.summary(summary) };
  }, backupText(games));

  assert.deepEqual([receipt.partial.analyzed, receipt.partial.total], [2, 4]);
  assert.deepEqual(receipt.slimmed, ['first']);
  const { best, great, ok, miss, forced } = receipt.partial;
  assert.deepEqual(receipt.summary.review, { method: receipt.summary.review.method, best, great, ok, miss, forced });
  assert.equal(best + great + ok + miss + forced, 2);
  // Nine moves in all. Two of the first game's four were rated. The other two can never be.
  assert.match(receipt.paused, /^2 \/ 9 of your moves analyzed · Analysis paused · 5 pending · 2 cannot be analyzed in games saved without moves/);
  assert.match(receipt.finished, /^7 \/ 9 of your moves analyzed · 2 cannot be analyzed in games saved without moves/);
  assert.doesNotMatch(receipt.finished, /pending/);
  assert.deepEqual([receipt.complete.status, receipt.complete.analyzed, receipt.complete.total, receipt.complete.pending, receipt.complete.unavailable],
    ['complete', 7, 9, 0, 2]);
  assert.deepEqual([receipt.perGame.analyzed, receipt.perGame.total, receipt.perGame.pending, receipt.perGame.unavailable, receipt.perGame.status],
    [2, 4, 0, 2, 'complete']);
  // The late result is neither counted nor kept, and nothing is reviewed twice.
  assert.deepEqual([receipt.again.analyzed, receipt.again.total, receipt.again.unavailable], [7, 9, 2]);
  assert.deepEqual([receipt.reReviewed, receipt.staleRemoved, receipt.cached], [0, true, 2]);
});

test('upgrading from 1.9.0 keeps the longest exact saved prefix when a game loses its moves', async t => {
  const { context, open } = await session(t);
  const page = await context.newPage();
  await open(page);
  const earlier = 'garbo-review-3-adaptive4-lines-win10';
  const moves = ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'g8f6', 'd2d3'];
  const games = ['at-launch', 'interrupted', 'caught-up', 'replaced'].map((id, index) => ({
    id, playerColor: 'w', level: { id: 'club', name: 'Club', rating: 1250 }, moves,
    startedAt: 1000 + index * 2000, result: 'loss', reason: 'resignation', endedAt: 2000 + index * 2000,
  }));
  const receipt = await page.evaluate(async ({ text, earlier }) => {
    await store.replaceBackup(text);
    const [immediate, interrupted, caughtUp, replaced] = store.state.games;
    const oldKey = game => JSON.stringify([earlier, game.id, game.playerColor, game.moves.join(' ')]);
    const old = completeReview(immediate).map((move, i) => ({ ...move, category: i === 0 ? 'miss' : 'good', lossCp: i === 0 ? 300 : 20 }));
    await inCache('readwrite', cache => {
      // Each method stops at its own first unsupported grade, even when the other one recognizes it.
      cache.put(old, reviewKey(immediate));
      cache.put([old[0], old[1], { ...old[2], category: 'great' }, old[3]], oldKey(immediate));
      cache.put(old, oldKey(interrupted));
      cache.put(old.slice(0, 2), oldKey(caughtUp));
      for (const game of [immediate, replaced]) {
        cache.put(old, oldKey({ ...game, playerColor: 'b' }));
        cache.put(old, oldKey({ ...game, moves: [...game.moves, 'd7d6'] }));
      }
    });
    const quality = createQualityStore({ createEngine: mockEngine });
    const replacement = (await quality.reviewCounts([replaced]))[0];
    await slim(quality, { keep: 3, single: true });
    const beforeStats = store.state.games[0].review;
    const reviewTwo = async game => {
      quality.setGames(store.state.games);
      quality.prioritize(game);
      block = 'f1c4';
      quality.setActive(true);
      await until(() => calls.at(-1) === block && quality.summary(game).analyzed === 2);
      quality.setActive(false);
    };
    await reviewTwo(interrupted);
    await slim(quality, { keep: 2, single: true });
    await reviewTwo(caughtUp);
    const { best, great, ok, miss, forced } = quality.summary(caughtUp);
    await slim(quality, { keep: 1, single: true });
    const folded = store.state.games.map(game => game.review);
    const keys = await inCache('readonly', cache => cache.getAllKeys());
    const exactRemoved = [immediate, interrupted, caughtUp].every(game => !keys.includes(oldKey(game)) && !keys.includes(reviewKey(game)));
    quality.close();
    // An imported archive can contain only summaries. A late writer leaves a review behind.
    const summaries = [...store.state.games.slice(0, 3), model.summarizeGame(replaced, replacement)];
    await store.replaceBackup(JSON.stringify({ format: 'pocket-chess', version: 4, games: summaries, active: null }));
    await inCache('readwrite', cache => { cache.put(old, oldKey(interrupted)); });
    const reopened = createQualityStore({ createEngine: mockEngine });
    reopened.setGames(store.state.games);
    reopened.setActive(true);
    const remaining = await reopened.storageUse();
    const totals = reopened.summary();
    reopened.close();
    return { current: QUALITY_VERSION, beforeStats, replacement, folded, exactRemoved, caughtUp: { best, great, ok, miss, forced },
      remaining, totals };
  }, { text: backupText(games), earlier });

  assert.notEqual(receipt.current, earlier);
  assert.deepEqual(receipt.replacement, { method: receipt.current, best: 0, great: 0, ok: 0, miss: 0, forced: 0 });
  assert.deepEqual(receipt.beforeStats, { method: earlier, best: 0, good: 1, miss: 1, forced: 0 });
  assert.deepEqual(receipt.folded[1], { method: earlier, best: 0, good: 3, miss: 1, forced: 0 });
  assert.deepEqual(receipt.folded[2], { method: receipt.current, ...receipt.caughtUp });
  assert.equal(Object.values(receipt.caughtUp).reduce((sum, value) => sum + value, 0), 2);
  assert.equal(receipt.exactRemoved, true);
  assert.deepEqual([receipt.totals.total, receipt.totals.analyzed, receipt.totals.unavailable, receipt.totals.earlier], [16, 8, 8, 6]);
  assert.equal(receipt.totals.good, 4);
  assert.equal(receipt.totals.decisions, receipt.totals.analyzed - receipt.totals.forced);
  assert.deepEqual(receipt.remaining, { games: 0, bytes: 0 });
});

test('after a change of review method a summary keeps its counts once, and games with moves are reviewed again', async t => {
  const { context, open } = await session(t);
  const page = await context.newPage();
  await open(page);
  const level = { id: 'club', name: 'Club', rating: 1250 };
  const earlier = 'garbo-review-2-depth3-quiescence-win10';
  const receipt = await page.evaluate(async ({ level, earlier }) => {
    const { renderQualitySummary } = await import('/src/quality-view.js');
    const moves = ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'g8f6', 'd2d3'];
    const full = { id: 'kept', playerColor: 'w', level, moves, startedAt: 5000, result: 'loss', reason: 'resignation', endedAt: 6000 };
    // A summary made under the earlier method: three of its four moves had been rated.
    const summary = { id: 'older', playerColor: 'w', level, startedAt: 1000, plies: 7, opening: ['e2e4'], result: 'loss',
      reason: 'resignation', endedAt: 2000, review: { method: earlier, best: 1, good: 1, miss: 1, forced: 0 } };
    // Results left on the device by the earlier method, for both games.
    const old = moves.filter((_uci, ply) => ply % 2 === 0).map(uci => ({ category: 'miss', bestMove: uci, bestSan: uci, lossCp: 250, reason: 'score', depth: 3 }));
    await inCache('readwrite', cache => {
      cache.put(old, JSON.stringify([earlier, 'kept', 'w', moves.join(' ')]));
      cache.put(old, JSON.stringify([earlier, 'older', 'w', moves.join(' ')]));
    });
    const games = [summary, full];
    const quality = createQualityStore({ createEngine: mockEngine });
    quality.setGames(games);
    quality.setActive(true);
    const totals = await settled(quality);
    const container = document.createElement('section');
    document.body.append(container);
    renderQualitySummary(container, quality);
    await quality.storageUse();
    const keys = await inCache('readonly', cache => cache.getAllKeys());
    return { current: QUALITY_VERSION, totals, older: quality.summary(summary), kept: quality.summary(full), reviewed: [...calls],
      versions: keys.map(key => JSON.parse(key).slice(0, 2)), coverage: container.querySelector('.pc-quality-coverage').textContent,
      note: [...container.querySelectorAll('.pc-quality-method-copy')].filter(node => !node.hidden).at(-1).textContent };
  }, { level, earlier });

  assert.notEqual(receipt.current, earlier);
  // The game with moves is reviewed again under the current method. The summary cannot be, and is not.
  assert.deepEqual(receipt.reviewed, ['e2e4', 'g1f3', 'f1c4', 'd2d3']);
  assert.deepEqual(receipt.versions, [[receipt.current, 'kept']]);
  // Its three counted moves appear once in the totals, and its fourth stays unrated.
  assert.deepEqual([receipt.older.best, receipt.older.good, receipt.older.miss, receipt.older.forced], [1, 1, 1, 0]);
  assert.deepEqual([receipt.older.analyzed, receipt.older.total, receipt.older.unavailable, receipt.older.earlier], [3, 4, 1, 3]);
  assert.deepEqual([receipt.kept.analyzed, receipt.kept.total, receipt.kept.earlier], [4, 4, 0]);
  assert.deepEqual([receipt.totals.analyzed, receipt.totals.total, receipt.totals.unavailable, receipt.totals.earlier, receipt.totals.pending, receipt.totals.status],
    [7, 8, 1, 3, 0, 'complete']);
  assert.equal(receipt.totals.best + receipt.totals.great + receipt.totals.ok + receipt.totals.good + receipt.totals.miss, receipt.totals.decisions);
  assert.equal(receipt.totals.decisions + receipt.totals.forced, 7);
  assert.match(receipt.coverage, /^7 \/ 8 of your moves analyzed · 1 cannot be analyzed in games saved without moves/);
  assert.equal(receipt.note, '3 of these moves were rated by an earlier version of this method, in games saved without moves, and cannot be rated again.');
});

test('a 5,000-game record: removing moves from 4,950 games, the single automatic step, and Stats figures stay quick', async t => {
  const { context, open } = await session(t);
  const page = await context.newPage();
  await open(page);
  const games = longRecord(5000);
  const now = Math.max(...games.map(game => game.endedAt)) + 3_600_000;
  // Preparing the device is not slowed: checking every move of 5,000 games is what a 1.3.0 import already does.
  const importMs = await page.evaluate(async text => {
    window.timed = async work => { const started = performance.now(); const value = await work(); return [Math.round((performance.now() - started) * 10) / 10, value]; };
    const [importMs] = await timed(() => store.replaceBackup(text));
    // Every game has a complete saved review, written in batches as the review store would.
    for (let from = 0; from < 5000; from += 500) {
      await inCache('readwrite', cache => { for (const game of store.state.games.slice(from, from + 500)) cache.put(completeReview(game), reviewKey(game)); });
    }
    return importMs;
  }, backupText(games));
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  const receipt = await page.evaluate(async ({ now }) => {
    const { buildTrend } = await import('/src/trends.js');
    const { summarizeActivity } = await import('/src/insights.js');
    const { LEVELS } = await import('/src/levels.js');
    const quality = createQualityStore({ createEngine: mockEngine });
    const [measureFullMs, useBefore] = await timed(() => quality.storageUse());
    const figures = games => ({
      rating: timed(() => model.getStats({ games })),
      activity: timed(() => summarizeActivity(games, null, now)),
    });
    const bytes = list => list.reduce((sum, game) => sum + JSON.stringify(game).length, 0);
    const gameBytesBefore = bytes(store.state.games);

    // The player lowers the limit from All to 50: 4,950 games in one step.
    const [bulkMs, bulk] = await timed(() => slim(quality, { keep: 50, atMost: 4950 }));
    const [measureMs, useAfter] = await timed(() => quality.storageUse());

    // A game finishes, and the oldest game with moves becomes a summary.
    await store.startGame({ playerColor: 'w', level: LEVELS[0] });
    await store.playMove(store.state.active.id, 0, 'e2e4');
    const [finishMs] = await timed(() => store.resign(store.state.active.id, 1));
    const [singleMs, single] = await timed(() => slim(quality, { keep: 50, single: true }));

    // What Stats computes when it opens on this record, from a list read fresh from the device.
    const record = Object.freeze([...store.state.games]);
    const [statsMs, stats] = await timed(() => model.getStats({ games: record }));
    const [setGamesMs] = await timed(() => { quality.setGames(record); return quality.summary(); });
    // Stats is open: the 51 games that still have moves are read from the device, and the new one is reviewed.
    const [loadMs] = await timed(() => { quality.setActive(true); return settled(quality); });
    const [activityMs] = await timed(() => summarizeActivity(record, null, now));
    const [trendMs] = await timed(() => buildTrend(record, { metric: 'rating', days: null, now }));
    const [qualityTrendMs, trend] = await timed(() => buildTrend(record, { metric: 'missRate', days: null, now, qualityStore: quality }));
    const [sizeMs] = await timed(() => bytes(record));
    const totals = quality.summary();
    return {
      measureFullMs, bulkMs, bulk: bulk.length, measureMs, finishMs, singleMs, single: single.length,
      statsMs, setGamesMs, loadMs, activityMs, trendMs, qualityTrendMs, sizeMs,
      counts: model.savedCounts(record), total: stats.total, analyzed: totals.analyzed, moves: totals.total, status: totals.status,
      trendGames: trend.games, useBefore, useAfter, gameBytesBefore, gameBytesAfter: bytes(record),
    };
  }, { now });

  assert.equal(receipt.bulk, 4950);
  assert.equal(receipt.single, 1);
  assert.deepEqual(receipt.counts, { full: 50, summaries: 4951 });
  assert.equal(receipt.total, 5001);
  assert.equal(receipt.trendGames, 5001);
  // Every move of all 5,001 games is counted as analyzed: 4,951 from their summaries, 50 from the device.
  assert.deepEqual([receipt.status, receipt.moves - receipt.analyzed], ['complete', 0]);
  assert.deepEqual([receipt.useBefore.games, receipt.useAfter.games], [5000, 50]);
  t.diagnostic('Chromium at 4× CPU throttling, 5,000 finished games, every one reviewed: ' + JSON.stringify({
    'measure 5,000 saved reviews for the Settings line (ms)': receipt.measureFullMs,
    'remove moves from 4,950 games: read reviews, one transaction, drop reviews (ms)': receipt.bulkMs,
    'finish one game (ms)': receipt.finishMs,
    'automatic step for one game beside 4,950 summaries (ms)': receipt.singleMs,
    'rating, record and streaks for 5,001 games (ms)': receipt.statsMs,
    'review store indexes the record and totals Move quality (ms)': receipt.setGamesMs,
    'read the saved reviews of the 51 games with moves (ms)': receipt.loadMs,
    'Activity, all time (ms)': receipt.activityMs,
    'Trends rating, all time (ms)': receipt.trendMs,
    'Trends miss rate, all time (ms)': receipt.qualityTrendMs,
    'size of the record for the Settings line (ms)': receipt.sizeMs,
    'measure 50 saved reviews (ms)': receipt.measureMs,
    'games (bytes)': [receipt.gameBytesBefore, receipt.gameBytesAfter],
    'saved reviews (bytes)': [receipt.useBefore.bytes, receipt.useAfter.bytes],
  }) + '. Without throttling, importing the 5,000 games with moves took ' + Math.round(importMs) + ' ms.');
});
