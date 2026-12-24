// Run with node --test test/model.browser.mjs after npx playwright install chromium.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { chromium } from '@playwright/test';
import { Chess } from 'chess.js';
import { createServer } from 'vite';
import { LEVELS } from '../src/levels.js';

async function browserSession(t) {
  const cache = await mkdtemp(path.join(tmpdir(), 'offline-chess-indexeddb-'));
  t.after(() => rm(cache, { recursive: true, force: true }));
  const server = await createServer({
    configFile: false, cacheDir: cache, logLevel: 'error',
    server: { host: '127.0.0.1', port: 0 },
    plugins: [{
      name: 'model-fixture',
      configureServer(vite) {
        vite.middlewares.use('/model-fixture', (_request, response) => {
          response.setHeader('Content-Type', 'text/html; charset=utf-8');
          response.end('<!doctype html><title>Offline Chess records test</title>');
        });
      },
    }],
  });
  await server.listen();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext();
  async function open(page) {
    await page.goto(server.resolvedUrls.local[0] + 'model-fixture');
    await page.evaluate(async () => {
      const { openGameStore, replayGame, getStats, prepareBackup } = await import('/src/model.js');
      const { LEVELS } = await import('/src/levels.js');
      window.club = LEVELS.find(level => level.id === 'club');
      window.clockTick = 0;
      window.store = await openGameStore({ clockNow: () => window.clockTick });
      window.board = () => replayGame(store.state.active);
      window.stats = () => getStats(store.state);
      window.prepareBackup = prepareBackup;
      if (store.warning) throw new Error(store.warning);
    });
  }
  return { context, open };
}

test('overlapping foreground tabs count once and reopening begins a new observed interval', async t => {
  const { context, open } = await browserSession(t);
  const first = await context.newPage();
  const second = await context.newPage();
  await open(first);
  await open(second);
  await first.evaluate(() => store.startGame({ playerColor: 'w', level: club }));
  await second.waitForFunction(() => store.state.active);
  const seenRevision = await first.evaluate(() => store.state.revision);
  const watch = (page, at, enabled) => page.evaluate(([at, enabled]) => {
    window.clockTick = at;
    return store.setPlayClockActive(enabled);
  }, [at, enabled]);
  const checkpoint = (page, at) => page.evaluate(async at => {
    window.clockTick = at;
    await store.flushPlayClock();
    return store.state.active.activeMs;
  }, at);
  await watch(first, 1_000, true);
  await watch(second, 2_000, true);
  // The window that started later commits first. Both its overlap and the earlier
  // window's initial second must be handled even though they arrive in this order.
  assert.equal(await checkpoint(second, 4_000), 2_000);
  assert.equal(await checkpoint(first, 5_000), 4_000);
  await watch(second, 5_500, false);
  assert.equal(await second.evaluate(() => store.state.active.activeMs), 4_500);
  assert.equal(await second.evaluate(() => store.state.revision), seenRevision);
  // Terminate the first document without an explicit stop. Only its checkpoints survive.
  await first.close();
  const returned = await context.newPage();
  await open(returned);
  assert.equal(await returned.evaluate(() => store.state.active.activeMs), 4_500);
  await watch(returned, 7_200_000, true);
  await returned.evaluate(async revision => {
    window.clockTick += 1_000;
    await store.playMove(store.state.active.id, 0, 'e2e4', revision);
  }, seenRevision);
  assert.equal(await returned.evaluate(() => store.state.active.activeMs), 5_500);
  await second.waitForFunction(() => store.state.active.moves.length === 1);
  await watch(second, 7_201_000, true);
  const concurrent = await Promise.all([checkpoint(second, 7_203_000), checkpoint(returned, 7_203_000)]);
  assert.deepEqual(concurrent, [7_500, 7_500]);
  // A failed final checkpoint remains available with its original endpoint. Retrying
  // after an hour in the background adds only that last second.
  await assert.rejects(returned.evaluate(async () => {
    window.clockTick += 1_000;
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'session') throw new DOMException('Injected save failure', 'QuotaExceededError');
      return original.apply(this, args);
    };
    try { await store.setPlayClockActive(false); }
    finally { IDBObjectStore.prototype.put = original; }
  }), /storage is full/);
  assert.equal(await returned.evaluate(() => JSON.parse(store.exportBackup()).active.activeMs), 8_500);
  assert.equal(await checkpoint(returned, 10_804_000), 8_500);
  await returned.evaluate(() => store.resign(store.state.active.id, 1));
  await second.waitForFunction(() => store.state.active === null);
  assert.equal(await second.evaluate(() => JSON.parse(store.exportBackup()).games[0].activeMs), 8_500);
});

test('two browser tabs commit one move and one finish, survive reload, and recover from a failed write', async t => {
  const { context, open } = await browserSession(t);
  const pages = await Promise.all([context.newPage(), context.newPage()]);
  await Promise.all(pages.map(open));
  const [first, second] = pages;
  const pageErrors = [];
  first.on('pageerror', error => pageErrors.push(error.message));
  await first.evaluate(async () => {
    await store.startGame({ playerColor: 'w', level: club });
    await store.playMove(store.state.active.id, 0, 'e2e4');
  });
  await second.waitForFunction(() => store.state.active?.moves.length === 1);
  await open(first);
  assert.equal(await first.evaluate(() => board().turn()), 'b');
  const turn = await first.evaluate(() => ({ id: store.state.active.id, ply: 1, revision: store.state.revision }));
  const plays = await Promise.allSettled(pages.map((page, index) =>
    page.evaluate(({ turn, move }) => store.playMove(turn.id, turn.ply, move, turn.revision),
      { turn, move: index ? 'c7c5' : 'e7e5' })));
  assert.equal(plays.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(plays.filter(result => result.status === 'rejected').length, 1);
  await Promise.all(pages.map(page => page.waitForFunction(() => store.state.active?.moves.length === 2)));
  const before = await first.evaluate(() => store.exportBackup());
  assert.equal(await second.evaluate(() => store.exportBackup()), before);

  // Fail after the archive append was queued. The session and append must both roll back.
  const failure = await first.evaluate(async () => {
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'session') throw new DOMException('Injected quota failure', 'QuotaExceededError');
      return original.apply(this, args);
    };
    try {
      await store.resign(store.state.active.id, 2);
      throw new Error('The save unexpectedly succeeded.');
    } catch (error) {
      return { message: error.message, cause: error.cause?.name, warning: store.warning, backup: store.exportBackup() };
    } finally {
      IDBObjectStore.prototype.put = original;
    }
  });
  assert.match(failure.message, /storage is full/);
  assert.equal(failure.cause, 'QuotaExceededError');
  assert.equal(failure.message, failure.warning);
  assert.equal(failure.backup, before);
  await open(first);
  assert.equal(await first.evaluate(() => store.exportBackup()), before);

  const revision = await first.evaluate(() => store.state.revision);
  await Promise.all(pages.map(page => page.evaluate(({ id, revision }) =>
    store.resign(id, 2, revision), { id: turn.id, revision })));
  await Promise.all(pages.map(page => page.waitForFunction(() => !store.state.active && store.state.games.length === 1)));
  assert.equal(await second.evaluate(() => stats().losses), 1);
  await open(second);
  assert.equal(await second.evaluate(() => stats().losses), 1);
  const after = await second.evaluate(() => store.exportBackup());
  await second.evaluate(source => store.replaceBackup(source), before);
  await first.waitForFunction(() => store.state.active?.moves.length === 2 && store.state.games.length === 0);
  assert.equal(await first.evaluate(() => store.exportBackup()), before);
  await first.evaluate(source => store.replaceBackup(source), after);
  await second.waitForFunction(() => store.state.games.length === 1 && store.state.active === null);
  assert.equal(await second.evaluate(() => store.exportBackup()), after);

  // An asynchronous request failure also rolls back the clear and every queued
  // add. Keep its original cause even when later requests reject with AbortError.
  const cause = await first.evaluate(async () => {
    const backup = JSON.parse(store.exportBackup());
    backup.games = ['first', 'second', 'third'].map(id => ({ ...backup.games[0], id }));
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (value, ...args) {
      if (this.name === 'archive') return add.call(this, value, 1);
      return add.call(this, value, ...args);
    };
    try {
      await store.replaceBackup(JSON.stringify(backup));
    } catch (error) {
      return error.cause?.name;
    } finally {
      IDBObjectStore.prototype.add = add;
    }
  });
  assert.equal(cause, 'ConstraintError');
  await open(first);
  assert.equal(await first.evaluate(() => store.exportBackup()), after);
  assert.deepEqual(pageErrors, []);
});

// Generate six weeks of deterministic, distinct move histories outside the timed region.
function sixWeekBackup() {
  let seed = 83;
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  }
  const games = [];
  while (games.length < 300) {
    const chess = new Chess();
    const moves = [];
    const target = 30 + Math.floor(random() * 41);
    while (moves.length < target && !chess.isGameOver()) {
      const legal = chess.moves();
      const mate = legal.find(san => san.endsWith('#'));
      const tactical = legal.filter(san => san.includes('x') || san.endsWith('+'));
      const choices = tactical.length && random() < 0.55 ? tactical : legal;
      moves.push(chess.move(mate ?? choices[Math.floor(random() * choices.length)]).lan);
    }
    if (moves.length < 30) continue;
    const playerColor = games.length % 2 ? 'b' : 'w';
    let reason = 'resignation';
    let result = 'loss';
    if (chess.isCheckmate()) {
      reason = 'checkmate';
      result = chess.turn() === playerColor ? 'loss' : 'win';
    } else if (chess.isDraw()) {
      if (chess.isStalemate()) reason = 'stalemate';
      else if (chess.isInsufficientMaterial()) reason = 'insufficient-material';
      else if (chess.isThreefoldRepetition()) reason = 'repetition';
      else reason = 'fifty-move';
      result = 'draw';
    }
    const { id, name, rating } = LEVELS[games.length % LEVELS.length];
    const startedAt = Date.UTC(2026, 10, 1) + games.length * 12_096_000;
    games.push({
      id: 'archive-' + games.length, level: { id, name, rating }, playerColor, moves, startedAt,
      reason, result, endedAt: startedAt + moves.length * 8000,
    });
  }
  return JSON.stringify({ format: 'pocket-chess', version: 1, active: null, games });
}

test('a 300-game backup keeps yielding to the page while it validates legal moves', async t => {
  const { context, open } = await browserSession(t);
  const page = await context.newPage();
  await open(page);
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  const backup = sixWeekBackup();
  const receipt = await page.evaluate(async text => {
    const start = performance.now();
    let frameCount = 0;
    let largestGap = 0;
    let lastFrame = start;
    let frameId;
    function frame() {
      frameCount++;
      const timestamp = performance.now();
      largestGap = Math.max(largestGap, timestamp - lastFrame);
      lastFrame = timestamp;
      frameId = requestAnimationFrame(frame);
    }
    frameId = requestAnimationFrame(frame);
    let progressCount = 0;
    const backup = await prepareBackup(text, checked => {
      if (checked > 0 && checked < 300) progressCount++;
    });
    const validationMs = performance.now() - start;
    cancelAnimationFrame(frameId);
    const writeStart = performance.now();
    await store.replaceBackup(backup);
    const writeMs = performance.now() - writeStart;
    const statsStart = performance.now();
    const summary = stats();
    const statsMs = performance.now() - statsStart;
    return {
      bytes: text.length,
      games: summary.total,
      plies: store.state.games.reduce((sum, game) => sum + game.moves.length, 0),
      progressCount, frameCount,
      validationMs: Math.round(validationMs), writeMs: Math.round(writeMs),
      statsMs: Math.round(statsMs * 10) / 10, largestFrameGapMs: Math.round(largestGap),
    };
  }, backup);
  t.diagnostic(JSON.stringify(receipt));
  assert.equal(receipt.games, 300);
  assert.ok(receipt.plies >= 9000 && receipt.plies <= 21000);
  assert.ok(receipt.progressCount > 1);
  assert.ok(receipt.frameCount > 1);
  await open(page);
  assert.equal(await page.evaluate(() => stats().total), 300);
});

test('a bot reply racing Undo cannot replay a stale move or rewind a second decision', async t => {
  const { context, open } = await browserSession(t);
  const page = await context.newPage();
  await open(page);
  const result = await page.evaluate(async () => {
    await store.startGame({ playerColor: 'w', level: club });
    const id = store.state.active.id;
    await store.playMove(id, 0, 'c2c4');
    await store.playMove(id, 1, 'e7e5');
    await store.playMove(id, 2, 'b1c3');
    const revision = store.state.revision;
    // Both commands see the same pre-reply position; IndexedDB commits the reply first.
    const replyFirst = await Promise.allSettled([store.playMove(id, 3, 'g8f6', revision), store.undoTurn()]);
    const firstLine = [...store.state.active.moves];
    await store.playMove(id, 2, 'g1f3');
    const secondRevision = store.state.revision;
    const undoFirst = await Promise.allSettled([store.undoTurn(), store.playMove(id, 3, 'g8f6', secondRevision), store.undoTurn()]);
    return { firstLine, finalLine: store.state.active.moves, replyFirst: replyFirst.map(r => r.status), undoFirst: undoFirst.map(r => r.status) };
  });
  assert.deepEqual(result.replyFirst, ['fulfilled', 'fulfilled']);
  assert.deepEqual(result.undoFirst, ['fulfilled', 'rejected', 'rejected']);
  assert.deepEqual(result.firstLine, ['c2c4', 'e7e5']);
  assert.deepEqual(result.finalLine, result.firstLine);
});
