// Run with node --test test/game-end.browser.mjs after npx playwright install chromium.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { chromium, expect } from '@playwright/test';
import { createServer } from 'vite';
import { getStats } from '../src/model.js';
import { waitForHalfMoves, withoutBotDelay } from './support.mjs';

const beginner = { id: 'beginner', name: 'Beginner', rating: 450 };
const casual = { id: 'casual', name: 'Casual', rating: 850 };
const club = { id: 'club', name: 'Club', rating: 1250 };
const expert = { id: 'expert', name: 'Expert', rating: 1700 };
const foolsMate = ['f2f3', 'e7e5', 'g2g4', 'd8h4'];
const scholarsMate = ['e2e4', 'e7e5', 'd1h5', 'b8c6', 'f1c4', 'g8f6', 'h5f7'];
// Sam Loyd's ten-move stalemate, and a six-move mate by promoting to a knight.
const stalemate = ['e2e3', 'a7a5', 'd1h5', 'a8a6', 'h5a5', 'h7h5', 'h2h4', 'a6h6', 'a5c7', 'f7f6',
  'c7d7', 'e8f7', 'd7b7', 'd8d3', 'b7b8', 'd3h7', 'b8c8', 'f7g6', 'c8e6'];
const knightMate = ['h2h4', 'd7d5', 'h4h5', 'b8d7', 'h5h6', 'd7f6', 'h6g7', 'e8d7', 'h1h6', 'f6e8', 'g7f8n'];
// The same script the Android activity runs for the system Back button.
const androidBack = `(() => { const d = document.querySelector('dialog[open]');
  if (!d) return false;
  if (d.dispatchEvent(new Event('cancel',{cancelable:true}))) d.close();
  return true; })()`;

let browser, server, cache;
before(async () => {
  cache = await mkdtemp(path.join(tmpdir(), 'offline-chess-game-end-'));
  server = await createServer({ cacheDir: cache, logLevel: 'error', server: { host: '127.0.0.1', port: 0 } });
  await server.listen();
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  await server?.close();
  if (cache) await rm(cache, { recursive: true, force: true });
});

function archive(count, level) {
  return Array.from({ length: count }, (_, i) => {
    const played = { id: 'past-' + level.id + '-' + i, level, startedAt: 1_700_000_000_000 + i * 9000, endedAt: 1_700_000_004_000 + i * 9000 };
    if (i % 3 === 2) return { ...played, playerColor: 'w', moves: ['e2e4'], result: 'loss', reason: 'resignation' };
    return { ...played, playerColor: i % 2 ? 'b' : 'w', moves: foolsMate, result: i % 2 ? 'win' : 'loss', reason: 'checkmate' };
  });
}

function unfinished(level, line, secondsAgo) {
  return { id: 'live', playerColor: 'w', level, moves: line.slice(0, -1), startedAt: Date.now() - secondsAgo * 1000 };
}

async function openPage(t, { viewport = { width: 360, height: 800 }, speed = '240', freeze = true, reducedMotion = 'no-preference', context } = {}) {
  const page = await (context ?? browser).newPage(context ? undefined : { viewport, hasTouch: true, isMobile: true, reducedMotion });
  t.after(() => page.close());
  await withoutBotDelay(page);
  await page.addInitScript(([speed, freeze]) => {
    if (speed) localStorage.setItem('pocket-chess-move-animation-speed', speed);
    window.boardEffects = 0;
    const nativeAnimate = Element.prototype.animate;
    Element.prototype.animate = function (frames, timing) {
      const animation = nativeAnimate.call(this, frames, timing);
      if (this.closest('#board')) {
        window.boardEffects++;
        // Hold the real effects at their first frame so every machine samples the same one.
        if (freeze) {
          animation.pause();
          animation.currentTime = 0;
        }
      }
      return animation;
    };
  }, [speed, freeze]);
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator('#board [data-square="e2"]').waitFor();
  return page;
}

async function importBackup(page, backup) {
  await page.locator('#stats-tab').tap();
  await page.getByRole('heading', { name: 'Your record' }).waitFor();
  await page.locator('#backup-file').setInputFiles({
    name: 'games.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ format: 'pocket-chess', version: 1, ...backup })),
  });
  await page.getByRole('dialog').getByRole('button', { name: 'Import backup' }).tap();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await page.locator('#board-tab').tap();
}

async function move(page, from, to) {
  await page.locator('#board [data-square="' + from + '"]').tap();
  await page.locator('#board [data-square="' + to + '"]').tap();
}

/** Move every frozen board effect to one moment of the sequence. Returns its length in ms. */
function scrub(page, fraction) {
  return page.locator('#board').evaluate((board, fraction) => {
    const effects = board.getAnimations({ subtree: true });
    const length = Math.max(...effects.map(effect => effect.effect.getComputedTiming().endTime));
    for (const effect of effects) effect.currentTime = length * fraction;
    return length;
  }, fraction);
}

function finishSequence(page) {
  return page.locator('#board').evaluate(board => board.getAnimations({ subtree: true }).forEach(effect => effect.finish()));
}

/** What one square shows right now: its color, its ring and how its piece is turned or lifted. */
function look(page, square) {
  return page.locator('#board [data-square="' + square + '"]').evaluate(cell => {
    const style = getComputedStyle(cell);
    const piece = cell.querySelector('img');
    const matrix = new DOMMatrix(piece ? getComputedStyle(piece).transform : 'none');
    return {
      color: style.backgroundColor.match(/\d+/g).slice(0, 3).map(Number),
      ring: style.boxShadow,
      turn: Math.round(Math.atan2(matrix.b, matrix.a) * 180 / Math.PI) || 0,
      lift: -matrix.f || 0,
    };
  });
}

function boardState(page) {
  return page.evaluate(() => ({
    sequence: document.querySelector('#board').dataset.gameEnd ?? null,
    running: document.querySelector('#board').getAnimations({ subtree: true }).length,
    created: window.boardEffects,
    modal: document.querySelector('#dialog').open,
  }));
}

async function storedGames(page) {
  return page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('pocket-chess');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise((resolve, reject) => {
        const request = db.transaction('archive').objectStore('archive').getAll();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    } finally {
      db.close();
    }
  });
}

/** The modal's figures, worked out again from the games the app saved. */
function expectedFigures(games) {
  const stats = getStats({ games });
  const last = games.at(-1);
  const rated = stats.ratingHistory.at(-1);
  const line = stats.byLevel[last.level.id];
  const seconds = Math.floor(last.activeMs / 1000);
  return {
    before: String(rated.ratingBefore),
    after: String(stats.rating),
    delta: rated.change > 0 ? '+' + rated.change : rated.change < 0 ? '−' + -rated.change : '±0',
    caption: 'Practice rating' + (games.length <= 10 ? ' · placement game ' + games.length + ' of 10' : ''),
    moves: String(Math.ceil(last.moves.length / 2)),
    elapsed: Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0'),
    record: line.wins + 'W ' + line.draws + 'D ' + line.losses + 'L',
    streak: String(stats.currentWinStreak),
  };
}

function shownFigures(page) {
  return page.locator('#dialog [data-end]').evaluateAll(nodes =>
    Object.fromEntries(nodes.map(node => [node.dataset.end, node.textContent])));
}

test('the result counts visible board and dialog time across Stats, Android pause and page lifecycle events', async t => {
  const context = await browser.newContext({ hasTouch: true, viewport: { width: 360, height: 800 } });
  t.after(() => context.close());
  await context.addInitScript(() => {
    window.boardTick = 0;
    Object.defineProperty(performance, 'now', { value: () => window.boardTick });
  });
  const page = await openPage(t, { context, speed: '0' });
  await page.getByRole('heading', { name: 'Your move' }).waitFor();
  const advance = ms => page.evaluate(ms => { window.boardTick += ms; }, ms);
  const androidForeground = visible => page.evaluate(visible => {
    window.dispatchEvent(new CustomEvent('pocketchess-foreground', { detail: visible }));
  }, visible);
  const visibility = hidden => page.evaluate(hidden => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: hidden ? 'hidden' : 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
  await advance(2_000);
  await page.locator('#app-menu').tap();
  await advance(1_500); // The settings dialog on the board counts.
  await page.locator('#close-dialog').tap();
  await advance(500);
  await page.locator('#stats-tab').tap();
  await page.getByRole('heading', { name: 'Your record' }).waitFor();
  await advance(1_800_000);
  await page.locator('#board-tab').tap();
  await page.getByRole('heading', { name: 'Your move' }).waitFor();
  await advance(1_250);
  await androidForeground(false);
  // WebView may signal visible earlier than Android returns to the foreground.
  await visibility(true);
  await advance(900_000);
  await visibility(false);
  await advance(3_000);
  await androidForeground(true);
  await advance(500);
  await visibility(true);
  await advance(2_000);
  await visibility(false);
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')));
  await advance(2_400_000);
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow')));
  await advance(750);
  await page.locator('#game-options').tap();
  await page.locator('#resign').tap();
  await advance(500); // Thinking with the resignation confirmation open counts too.
  await page.getByRole('dialog').getByRole('button', { name: 'Resign game' }).tap();
  await page.getByRole('dialog', { name: 'You lost' }).waitFor();
  const [game] = await storedGames(page);
  assert.equal(game.activeMs, 7_000);
  assert.equal(game.partialPlayTime, undefined);
  assert.equal(await page.locator('#dialog dt').nth(1).textContent(), 'Play time');
  assert.equal(await page.locator('[data-end="elapsed"]').textContent(), '0:07');
});

/** The modal and everything in it stay inside the screen, with no sideways or inner scrolling. */
async function assertFits(page) {
  const layout = await page.evaluate(async () => {
    const dialog = document.querySelector('#dialog');
    // Measure the modal where it comes to rest, after its short rise.
    await Promise.all(dialog.getAnimations().map(effect => effect.finished));
    const box = dialog.getBoundingClientRect();
    const spill = [...dialog.querySelectorAll('*')].filter(node => {
      if (node.closest('.pc-end-sr')) return false;
      const rect = node.getBoundingClientRect();
      return rect.width && (rect.left < box.left - .5 || rect.right > box.right + .5 || rect.bottom > box.bottom + .5);
    }).map(node => node.className || node.tagName);
    return {
      spill, box: [box.left, box.top, box.right, box.bottom], screen: [innerWidth, innerHeight],
      page: document.documentElement.scrollWidth, scroll: [dialog.scrollWidth - dialog.clientWidth, dialog.scrollHeight - dialog.clientHeight],
    };
  });
  assert.deepEqual(layout.spill, []);
  assert.deepEqual(layout.scroll, [0, 0]);
  assert.equal(layout.page, layout.screen[0]);
  assert.ok(layout.box[0] >= 0 && layout.box[1] >= 0 && layout.box[2] <= layout.screen[0] && layout.box[3] <= layout.screen[1],
    'modal leaves the screen: ' + layout.box);
}

test('a fullscreen checkmate opens the result and Review game returns to the regular Stats view', async t => {
  const page = await openPage(t, { speed: '0' });
  await page.evaluate(() => Object.defineProperty(Element.prototype, 'requestFullscreen', { value: undefined }));
  await importBackup(page, { active: unfinished(casual, scholarsMate, 192), games: [] });
  const cdp = await page.context().newCDPSession(page);
  const before = await cdp.send('Page.getNavigationHistory');
  await page.getByRole('button', { name: 'Fullscreen board', exact: true }).tap();
  await move(page, 'h5', 'f7');
  await page.getByRole('dialog').getByRole('heading', { name: 'You won' }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains('board-only')), true);
  await page.getByRole('button', { name: 'Review game' }).tap();
  await page.getByRole('dialog').getByRole('heading', { name: 'Game review' }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains('board-only')), false);
  assert.equal(await page.locator('#stats').isVisible(), true);
  const after = await cdp.send('Page.getNavigationHistory');
  assert.equal(after.currentIndex, before.currentIndex + 1, 'Stats replaces the fallback entry');
  assert.equal(after.currentIndex, after.entries.length - 1, 'there is no stale fullscreen entry in Forward history');
  await page.evaluate(() => history.back());
  await page.locator('#board-fullscreen').waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains('board-only')), false);
  await page.evaluate(() => history.forward());
  await page.locator('#stats').waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains('board-only')), false);
});

test('a win on a wood board uses its last-move highlight and returns the squares to their resting colors', async t => {
  const page = await openPage(t);
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.locator('#game-options').tap();
  await page.getByLabel('Piece set', { exact: true }).selectOption('wood');
  await page.locator('#close-dialog').tap();
  await importBackup(page, { active: unfinished(casual, scholarsMate, 192), games: [] });
  await page.getByRole('heading', { name: 'Your move' }).waitFor();
  const resting = (await look(page, 'e4')).color;
  await move(page, 'h5', 'f7');
  await page.locator('#board[data-game-end="win"]').waitFor();
  await scrub(page, .55);
  const wave = (await look(page, 'e4')).color;
  assert.ok(resting[0] > resting[1] && wave[1] > wave[0], 'the maple square turns sage during the win');
  await scrub(page, .995);
  assert.deepEqual((await look(page, 'e4')).color, resting);
});

test('a win spreads amber from the mated king, then opens a small labelled modal that matches the saved record', async t => {
  const page = await openPage(t);
  await importBackup(page, { active: unfinished(casual, scholarsMate, 192), games: archive(2, casual) });
  await page.getByRole('heading', { name: 'Your move' }).waitFor();
  assert.deepEqual(await boardState(page), { sequence: null, running: 0, created: 0, modal: false });
  const restingPawnSquare = (await look(page, 'e4')).color;

  await move(page, 'h5', 'f7');
  await page.locator('#board[data-game-end="win"]').waitFor();
  assert.equal((await boardState(page)).modal, false);
  // The modal will announce the result, so the board's own announcement stays quiet while it changes.
  assert.equal(await page.locator('#match-title').textContent(), 'You won');
  assert.equal(await page.locator('#match-announcer').textContent(), 'You won');
  assert.equal(await page.locator('#match-announcer').getAttribute('aria-live'), 'off');

  const length = await scrub(page, 0);
  assert.ok(length >= 240 * 2.5 && length <= 240 * 5, 'Normal speed should take about a second: ' + length);
  assert.deepEqual((await look(page, 'e8')).turn, 0);
  // Four rings out, the wave is passing under White's e-pawn while the black king is already down.
  await scrub(page, .55);
  const wave = await look(page, 'e4');
  assert.ok(wave.color[0] > restingPawnSquare[0] && wave.color[2] < restingPawnSquare[2] - 40, 'e4 should be amber: ' + wave.color);
  assert.ok(wave.lift > 2, 'the pawn should rise with the wave: ' + wave.lift);
  assert.ok(Math.abs((await look(page, 'e8')).turn) > 80);
  assert.equal((await look(page, 'e1')).turn, 0);
  await scrub(page, .995);
  assert.deepEqual((await look(page, 'e4')).color, restingPawnSquare);
  assert.equal((await look(page, 'e4')).lift, 0);

  await finishSequence(page);
  const modal = page.getByRole('dialog', { name: 'You won' });
  await modal.waitFor();
  assert.deepEqual(await boardState(page).then(({ sequence, running }) => [sequence, running]), [null, 0]);
  assert.equal((await look(page, 'e8')).turn, 0);
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Play again');
  assert.equal(await page.locator('#dialog').getAttribute('data-kind'), 'game-end');
  assert.equal(await page.locator('#dialog .pc-end').getAttribute('data-result'), 'win');

  const games = await storedGames(page);
  assert.equal(games.length, 3);
  assert.deepEqual([games[2].id, games[2].result, games[2].reason], ['live', 'win', 'checkmate']);
  const figures = expectedFigures(games);
  assert.deepEqual(await shownFigures(page), figures);
  assert.equal(figures.caption, 'Practice rating · placement game 3 of 10');
  assert.deepEqual([figures.moves, figures.record, figures.streak], ['4', '2W 0D 1L', '2']);
  const seconds = Math.floor(games[2].activeMs / 1000);
  assert.ok(seconds < 60, 'the 192 seconds before this legacy game was opened should be excluded');
  assert.equal(games[2].partialPlayTime, true);
  assert.equal(await page.locator('#dialog dt').nth(1).textContent(), 'Play time');
  assert.equal(await page.locator('#pc-end-reason').textContent(), 'Checkmate · White against Casual');
  assert.equal(await page.locator('#match-guidance').textContent(),
    `Checkmate. Your rating is ${figures.after} (${figures.delta}).`);
  await expect(modal).toHaveAccessibleDescription(
    `Checkmate · White against Casual ${figures.before} to ${figures.after} up ${figures.delta.slice(1)}. ${figures.caption}`);
  const playTime = page.locator('#dialog dd').nth(1);
  assert.equal(await playTime.locator('[aria-hidden=true]').textContent(), figures.elapsed + ' since update');
  assert.equal(await playTime.locator('.pc-end-sr').textContent(), seconds + (seconds === 1 ? ' second' : ' seconds') + ' since update');
  assert.equal(await page.locator('#dialog dd').nth(2).textContent(), '2W 0D 1L2 wins, 0 draws, 1 loss');
  assert.equal(await page.locator('#dialog dd').nth(3).textContent(), '2 your best');

  // Small, at the bottom of a phone, with most of the final position still in view.
  await assertFits(page);
  const sheet = await page.locator('#dialog').boundingBox();
  const position = await page.locator('#board').boundingBox();
  assert.ok(sheet.height < 800 * .5, 'modal height ' + sheet.height);
  assert.ok(sheet.y - position.y > position.height * .6, 'board left visible: ' + (sheet.y - position.y));

  await page.keyboard.press('Escape');
  await modal.waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.querySelector('#match-announcer').getAttribute('aria-live') === 'polite');

  // Coming back to the finished board, or reopening the app, shows the position and nothing more.
  const before = await boardState(page);
  await page.locator('#stats-tab').tap();
  await page.getByRole('heading', { name: 'Your record' }).waitFor();
  assert.equal(await page.locator('.rating-value').textContent(), figures.after);
  await page.locator('#board-tab').tap();
  await page.getByRole('heading', { name: 'You won' }).waitFor();
  await page.waitForTimeout(350);
  assert.deepEqual(await boardState(page), before);
  await page.reload();
  await page.getByRole('heading', { name: 'You won' }).waitFor();
  await page.waitForTimeout(350);
  assert.deepEqual(await boardState(page), { sequence: null, running: 0, created: 0, modal: false });
  assert.equal(await page.locator('#match-announcer').getAttribute('aria-live'), 'polite');
});

test('a loss to the bot’s mating move plays in about a second by itself and Android Back closes the modal', async t => {
  const page = await openPage(t, { viewport: { width: 320, height: 640 }, freeze: false });
  await importBackup(page, { active: unfinished(club, foolsMate.slice(0, 3), 754), games: archive(4, club) });
  await page.getByRole('heading', { name: 'Your move' }).waitFor();
  await page.evaluate(() => {
    const board = document.querySelector('#board');
    const dialog = document.querySelector('#dialog');
    window.sequence = {};
    new MutationObserver(() => {
      if (board.dataset.gameEnd) window.sequence.result ??= board.dataset.gameEnd;
      if (board.dataset.gameEnd) window.sequence.started ??= performance.now();
      if (dialog.open) window.sequence.opened ??= performance.now();
    }).observe(document.body, { attributes: true, subtree: true, attributeFilter: ['data-game-end', 'open'] });
  });
  await move(page, 'g2', 'g4');
  const modal = page.getByRole('dialog', { name: 'You lost' });
  await modal.waitFor();
  const { result, started, opened } = await page.evaluate(() => window.sequence);
  assert.equal(result, 'loss');
  assert.ok(opened - started > 700 && opened - started < 3000, 'sequence took ' + (opened - started) + ' ms');
  t.diagnostic('Loss sequence at Normal speed: ' + Math.round(opened - started) + ' ms before the modal');

  const games = await storedGames(page);
  assert.deepEqual([games.length, games[4].result, games[4].reason, games[4].moves.at(-1)], [5, 'loss', 'checkmate', 'd8h4']);
  const figures = expectedFigures(games);
  assert.deepEqual(await shownFigures(page), figures);
  assert.match(figures.delta, /^−\d+$/);
  assert.deepEqual([figures.caption, figures.moves, figures.record, figures.streak],
    ['Practice rating · placement game 5 of 10', '2', '2W 0D 3L', '0']);
  assert.equal(await page.locator('#pc-end-reason').textContent(), 'Checkmate · White against Club');
  assert.equal(await page.locator('.pc-end-delta').getAttribute('data-trend'), 'down');
  assert.equal(await page.locator('#dialog .pc-end').getAttribute('data-result'), 'loss');
  assert.equal(await page.locator('#dialog [data-end="streak"] + small').textContent(), 'best 1');
  await expect(modal).toHaveAccessibleDescription(
    `Checkmate · White against Club ${figures.before} to ${figures.after} down ${figures.delta.slice(1)}. ${figures.caption}`);
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Play again');
  assert.deepEqual(await boardState(page).then(({ sequence, running }) => [sequence, running]), [null, 0]);

  await assertFits(page);
  const sheet = await page.locator('#dialog').boundingBox();
  const position = await page.locator('#board').boundingBox();
  assert.ok(sheet.y - position.y > position.height * .25, 'board left visible: ' + (sheet.y - position.y));

  assert.equal(await page.evaluate(androidBack), true);
  await modal.waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(androidBack), false);
  // The shared dialog goes back to its usual place and labelling for the next thing it shows.
  await page.getByRole('button', { name: 'Settings', exact: true }).tap();
  await page.getByRole('dialog', { name: 'Settings' }).waitFor();
  assert.deepEqual(await page.locator('#dialog').evaluate(dialog =>
    [dialog.dataset.kind, dialog.getAttribute('aria-describedby'), dialog.classList.contains('pc-end-settling')]), ['app', null, false]);
  await page.locator('#close-dialog').tap();
  assert.equal(await page.locator('#undo-turn').isHidden(), true);
});

test('resigning tips your king, a tap skips to the modal, and Play again starts immediately with play, replies and Undo working', async t => {
  const page = await openPage(t, { speed: '120' });
  await page.getByRole('heading', { name: 'Your move' }).waitFor();
  const resting = (await look(page, 'a8')).color;
  await page.locator('#game-options').tap();
  await page.locator('#resign').tap();
  await page.getByRole('dialog').getByRole('button', { name: 'Resign game' }).tap();
  await page.locator('#board[data-game-end="loss"]').waitFor();
  assert.equal((await boardState(page)).modal, false);

  const length = await scrub(page, 0);
  assert.ok(length >= 120 * 2.5 && length <= 120 * 5, 'Fast speed should take about half a second: ' + length);
  await scrub(page, .95);
  assert.ok(Math.abs((await look(page, 'e1')).turn) > 80);
  assert.equal((await look(page, 'e8')).turn, 0);
  const drained = (await look(page, 'a8')).color;
  assert.ok(drained.every((channel, i) => channel < resting[i] - 20), 'a8 should dim: ' + drained);
  const [, green, blue] = (await look(page, 'e1')).color;
  assert.ok(green < 150 && blue < 130, 'the king’s square should turn vermilion');

  // The tap lands on a real control. It skips the animation and does not press that control.
  await page.locator('#new-game').tap();
  const modal = page.getByRole('dialog', { name: 'You lost' });
  await modal.waitFor();
  assert.equal(await page.locator('#dialog').getAttribute('data-kind'), 'game-end');
  assert.deepEqual(await boardState(page).then(({ sequence, running }) => [sequence, running]), [null, 0]);
  assert.equal((await look(page, 'e1')).turn, 0);
  assert.deepEqual((await look(page, 'a8')).color, resting);

  const games = await storedGames(page);
  assert.deepEqual([games.length, games[0].result, games[0].reason, games[0].level.id], [1, 'loss', 'resignation', 'beginner']);
  const figures = expectedFigures(games);
  assert.deepEqual(await shownFigures(page), figures);
  assert.deepEqual([figures.before, figures.caption, figures.moves, figures.record, figures.streak],
    ['1200', 'Practice rating · placement game 1 of 10', '0', '0W 0D 1L', '0']);
  assert.equal(await page.locator('#pc-end-reason').textContent(), 'Resignation · White against Beginner');
  assert.equal(await page.locator('#dialog [data-end="streak"] + small').count(), 0);
  await assertFits(page);

  await modal.getByRole('button', { name: 'Play again' }).tap();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await page.getByRole('heading', { name: 'Your move' }).waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.dataset.square), 'e2');
  await expect(page.locator('#match-announcer')).toHaveAttribute('aria-live', 'polite');
  await move(page, 'e2', 'e4');
  await waitForHalfMoves(page, 2);
  await page.getByRole('button', { name: 'Undo', exact: true }).tap();
  // This test freezes every board effect. Advance the reply, then the player's rewind.
  await waitForHalfMoves(page, 0);
  await page.locator('#board [data-piece^="b"] img.pc-motion-traveler').waitFor();
  await finishSequence(page);
  await page.locator('#board [data-square="e2"] img.pc-motion-traveler').waitFor();
  await finishSequence(page);
  await page.locator('#board .pc-motion-traveler').waitFor({ state: 'detached' });
  assert.equal(await page.locator('#move-count').textContent(), '');
  assert.deepEqual(await boardState(page).then(({ sequence, modal }) => [sequence, modal]), [null, false]);
});

test('a draw marks both kings quietly at Slow speed and Review game opens this game on Stats', async t => {
  const page = await openPage(t, { speed: '450' });
  await importBackup(page, { active: unfinished(expert, stalemate, 400), games: archive(12, expert) });
  await page.getByRole('heading', { name: 'Your move' }).waitFor();
  await move(page, 'c8', 'e6');
  await page.locator('#board[data-game-end="draw"]').waitFor();

  const length = await scrub(page, 0);
  assert.equal(length, 450 * 3);
  await scrub(page, .6);
  const effects = await page.locator('#board').evaluate(board => board.getAnimations({ subtree: true })
    .filter(effect => effect.effect.target !== board && !effect.effect.target.matches('.pc-motion-traveler'))
    .map(effect => effect.effect.target.dataset.square).sort());
  assert.deepEqual(effects, ['e1', 'g6']);
  for (const king of ['e1', 'g6']) {
    const marked = await look(page, king);
    assert.match(marked.ring, /rgb\(23, 62, 151\)/);
    assert.equal(marked.turn, 0);
  }
  assert.equal((await boardState(page)).modal, false);

  await finishSequence(page);
  const modal = page.getByRole('dialog', { name: 'Draw' });
  await modal.waitFor();
  const games = await storedGames(page);
  assert.deepEqual([games.length, games[12].result, games[12].reason], [13, 'draw', 'stalemate']);
  const figures = expectedFigures(games);
  assert.deepEqual(await shownFigures(page), figures);
  assert.deepEqual([figures.caption, figures.moves, figures.streak], ['Practice rating', '10', '0']);
  assert.match(figures.delta, /^\+\d+$/);
  assert.equal(await page.locator('#pc-end-reason').textContent(), 'Stalemate · White against Expert');
  assert.equal(await page.locator('#dialog .pc-end').getAttribute('data-result'), 'draw');
  await assertFits(page);

  await modal.getByRole('button', { name: 'Review game' }).tap();
  await page.getByRole('dialog', { name: 'Game review' }).waitFor();
  assert.equal(new URL(page.url()).hash, '#stats');
  assert.equal(await page.locator('.pc-replay-intro').textContent(), 'Draw · Stalemate · White against Expert');
  assert.equal(await page.locator('.pc-move-choice').count(), 19);
  assert.deepEqual(await page.locator('#dialog').evaluate(dialog => [dialog.dataset.kind, dialog.getAttribute('aria-describedby')]), ['replay', null]);
  await page.locator('#close-dialog').tap();
  await page.getByRole('heading', { name: 'Your record' }).waitFor();
  assert.equal(await page.locator('.rating-value').textContent(), figures.after);
});

test('Play again uses saved game choices, rolls Random again, and Game setup allows a change', async t => {
  const page = await openPage(t, { speed: '0' });
  await page.getByRole('heading', { name: 'Your move' }).waitFor();
  await page.locator('#new-game').tap();
  await page.locator('#level').selectOption('casual');
  await page.getByLabel('Random', { exact: true }).check();
  await page.locator('#close-dialog').tap();
  const resign = async () => {
    await page.locator('#game-options').tap();
    await page.locator('#resign').tap();
    await page.getByRole('dialog').getByRole('button', { name: 'Resign game' }).tap();
    await page.getByRole('dialog', { name: 'You lost' }).waitFor();
  };

  for (const [roll, side] of [[.9, 'Black'], [.1, 'White']]) {
    await resign();
    await page.evaluate(roll => { Math.random = () => roll; }, roll);
    await page.keyboard.press('Enter');
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('#bottom-seat .side-name').textContent(), side);
    assert.equal(await page.locator('#top-seat strong').textContent(), 'Casual');
  }
  await resign();
  const games = await storedGames(page);
  assert.deepEqual(games.map(game => [game.playerColor, game.level.id]),
    [['w', 'beginner'], ['b', 'casual'], ['w', 'casual']]);
  await page.getByRole('dialog').getByRole('button', { name: 'Game setup' }).tap();
  await page.getByRole('dialog', { name: 'New game' }).waitFor();
  assert.equal(await page.locator('#level').inputValue(), 'casual');
  assert.equal(await page.getByLabel('Random', { exact: true }).isChecked(), true);
  await page.locator('#level').selectOption('club');
  await page.getByLabel('White', { exact: true }).check();
  await page.getByRole('dialog').getByRole('button', { name: 'Start game' }).tap();
  await page.getByRole('heading', { name: 'Your move' }).waitFor();
  assert.equal(await page.locator('#top-seat strong').textContent(), 'Club');
  assert.deepEqual(await storedGames(page), games);
});

test('with animation Off a promotion mate opens the modal at once, beside the board in landscape', async t => {
  const page = await openPage(t, { viewport: { width: 640, height: 360 }, speed: '0' });
  await importBackup(page, { active: unfinished(casual, knightMate, 95), games: [] });
  await page.getByRole('heading', { name: 'Your move' }).waitFor();
  await page.evaluate(() => {
    new MutationObserver(() => { window.sawSequence = true; })
      .observe(document.querySelector('#board'), { attributes: true, attributeFilter: ['data-game-end'] });
  });
  await move(page, 'g7', 'f8');
  await page.getByRole('dialog', { name: 'Promote your pawn' }).waitFor();
  await page.locator('[data-promote="n"]').tap();
  const modal = page.getByRole('dialog', { name: 'You won' });
  await modal.waitFor();
  assert.deepEqual(await boardState(page), { sequence: null, running: 0, created: 0, modal: true });
  assert.equal(await page.evaluate(() => window.sawSequence), undefined);
  assert.equal(await page.locator('#dialog').evaluate(dialog => dialog.getAnimations().length), 0);
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Play again');

  const games = await storedGames(page);
  assert.deepEqual([games.length, games[0].moves.at(-1), games[0].result], [1, 'g7f8n', 'win']);
  const figures = expectedFigures(games);
  assert.deepEqual(await shownFigures(page), figures);
  assert.deepEqual([figures.before, figures.caption, figures.moves, figures.record, figures.streak],
    ['1200', 'Practice rating · placement game 1 of 10', '6', '1W 0D 0L', '1']);

  await assertFits(page);
  const sheet = await page.locator('#dialog').boundingBox();
  const position = await page.locator('#board').boundingBox();
  assert.ok(sheet.x >= position.x + position.width, 'the whole board stays visible beside the modal');
  await page.locator('#close-dialog').tap();
  await modal.waitFor({ state: 'hidden' });
  await page.getByRole('heading', { name: 'You won' }).waitFor();
});

test('a first run plays the sequence at Normal speed, even where the device prefers reduced motion', async t => {
  // Nothing is stored, so this is the default: Normal, which no longer defers to the device.
  const page = await openPage(t, { speed: null, reducedMotion: 'reduce' });
  await page.getByRole('heading', { name: 'Your move' }).waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem('pocket-chess-move-animation-speed')), null);
  await page.locator('#game-options').tap();
  await page.locator('#resign').tap();
  await page.getByRole('dialog').getByRole('button', { name: 'Resign game' }).tap();
  await page.locator('#board[data-game-end="loss"]').waitFor();
  const length = await scrub(page, 0);
  assert.ok(length >= 240 * 2.5 && length <= 240 * 5, 'the default should be Normal speed: ' + length);
  assert.equal((await boardState(page)).modal, false);
  await finishSequence(page);
  await page.getByRole('dialog', { name: 'You lost' }).waitFor();
  assert.deepEqual(await boardState(page).then(({ sequence, running }) => [sequence, running]), [null, 0]);
});

test('System default follows reduced motion, and Escape skips a sequence that does play', async t => {
  const page = await openPage(t, { speed: 'system', reducedMotion: 'reduce' });
  const resign = async () => {
    await page.locator('#game-options').tap();
    await page.locator('#resign').tap();
    await page.getByRole('dialog').getByRole('button', { name: 'Resign game' }).tap();
  };
  await page.getByRole('heading', { name: 'Your move' }).waitFor();
  await resign();
  const modal = page.getByRole('dialog', { name: 'You lost' });
  await modal.waitFor();
  assert.deepEqual(await boardState(page), { sequence: null, running: 0, created: 0, modal: true });
  assert.equal(await page.locator('#dialog').evaluate(dialog => dialog.getAnimations().length), 0);
  assert.equal(await page.locator('#pc-end-reason').textContent(), 'Resignation · White against Beginner');

  // The same setting animates once the device no longer asks for reduced motion.
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await modal.getByRole('button', { name: 'Play again' }).tap();
  await page.getByRole('heading', { name: 'Your move' }).waitFor();
  await resign();
  await page.locator('#board[data-game-end="loss"]').waitFor();
  const length = await scrub(page, 0);
  assert.ok(length >= 240 * 2.5 && length <= 240 * 5, 'System default should use Normal speed: ' + length);
  assert.equal((await boardState(page)).modal, false);
  await page.keyboard.press('Escape');
  await modal.waitFor();
  assert.deepEqual(await boardState(page).then(({ sequence, running }) => [sequence, running]), [null, 0]);
  const games = await storedGames(page);
  assert.equal(games.length, 2);
  assert.deepEqual(await shownFigures(page), expectedFigures(games));
  assert.equal(await page.locator('[data-end="caption"]').textContent(), 'Practice rating · placement game 2 of 10');
  await page.keyboard.press('Escape');
  await modal.waitFor({ state: 'hidden' });
});

test('importing a backup never plays the sequence, even when it finishes the game on the board', async t => {
  const page = await openPage(t);
  await importBackup(page, { active: unfinished(casual, scholarsMate, 60), games: archive(1, casual) });
  await page.getByRole('heading', { name: 'Your move' }).waitFor();

  const finished = { ...unfinished(casual, scholarsMate, 60), moves: scholarsMate, result: 'win', reason: 'checkmate' };
  finished.endedAt = finished.startedAt + 60_000;
  await importBackup(page, { active: null, games: [...archive(3, casual), finished] });
  await page.getByRole('heading', { name: 'You won' }).waitFor();
  assert.equal(await page.locator('#move-number').textContent(), 'Final position');
  await page.waitForTimeout(450);
  assert.deepEqual(await boardState(page), { sequence: null, running: 0, created: 0, modal: false });
  await page.reload();
  await page.getByRole('heading', { name: 'You won' }).waitFor();
  await page.waitForTimeout(450);
  assert.deepEqual(await boardState(page), { sequence: null, running: 0, created: 0, modal: false });
});

test('switching apps mid-sequence still shows the modal once, leaving the board drops it, and another tab stays quiet', async t => {
  const context = await browser.newContext({ viewport: { width: 360, height: 800 }, hasTouch: true, isMobile: true });
  t.after(() => context.close());
  const page = await openPage(t, { context });
  const other = await openPage(t, { context });
  const resign = async () => {
    await page.locator('#game-options').tap();
    await page.locator('#resign').tap();
    await page.getByRole('dialog').getByRole('button', { name: 'Resign game' }).tap();
    await page.locator('#board[data-game-end="loss"]').waitFor();
  };
  const setHidden = hidden => page.evaluate(hidden => {
    if (hidden) {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    } else {
      delete document.hidden;
      delete document.visibilityState;
    }
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);

  // The app goes to the background while the king is falling.
  await resign();
  await setHidden(true);
  const modal = page.getByRole('dialog', { name: 'You lost' });
  await modal.waitFor();
  assert.deepEqual(await boardState(page).then(({ sequence, running }) => [sequence, running]), [null, 0]);
  assert.equal(await page.locator('#dialog').evaluate(dialog => dialog.getAnimations().length), 0);
  const shown = await boardState(page);
  await setHidden(false);
  await page.waitForTimeout(350);
  assert.deepEqual(await boardState(page), shown);
  assert.equal(await page.locator('#pc-end-reason').textContent(), 'Resignation · White against Beginner');

  // The second tab learns the result from storage. It did not end the game, so it only shows it.
  await other.getByRole('heading', { name: 'You lost' }).waitFor();
  await other.waitForTimeout(350);
  assert.deepEqual(await boardState(other), { sequence: null, running: 0, created: 0, modal: false });

  // Browser Back or Forward moves to Stats during the next sequence.
  await modal.getByRole('button', { name: 'Play again' }).tap();
  await page.getByRole('heading', { name: 'Your move' }).waitFor();
  await resign();
  await page.evaluate(() => { location.hash = 'stats'; });
  await page.getByRole('heading', { name: 'Your record' }).waitFor();
  await page.waitForTimeout(350);
  assert.deepEqual(await boardState(page).then(({ sequence, running, modal }) => [sequence, running, modal]), [null, 0, false]);
  assert.equal(await page.getByText('Loss vs Beginner', { exact: true }).count(), 2);
  await page.locator('#board-tab').tap();
  await page.getByRole('heading', { name: 'You lost' }).waitFor();
  await page.waitForTimeout(350);
  assert.deepEqual(await boardState(page).then(({ sequence, running, modal }) => [sequence, running, modal]), [null, 0, false]);
  assert.equal(await page.locator('#match-announcer').getAttribute('aria-live'), 'polite');
});

test('a board that cannot play the sequence still gets its result modal and is left clean', async t => {
  const page = await openPage(t, { freeze: false });
  await page.getByRole('heading', { name: 'Your move' }).waitFor();
  // The squares start to drain, then the king's image refuses to animate.
  await page.evaluate(() => {
    HTMLImageElement.prototype.animate = () => { throw new Error('This image cannot animate'); };
    window.reported = [];
    console.error = error => window.reported.push(error.message);
  });
  await page.locator('#game-options').tap();
  await page.locator('#resign').tap();
  await page.getByRole('dialog').getByRole('button', { name: 'Resign game' }).tap();
  const modal = page.getByRole('dialog', { name: 'You lost' });
  await modal.waitFor();
  const state = await boardState(page);
  assert.deepEqual([state.sequence, state.running, state.modal], [null, 0, true]);
  assert.equal(state.created, 64);
  assert.deepEqual(await page.evaluate(() => window.reported), ['This image cannot animate']);
  assert.equal(await page.locator('#dialog').evaluate(dialog => dialog.getAnimations().length), 0);
  assert.deepEqual(await shownFigures(page), expectedFigures(await storedGames(page)));
  await page.waitForFunction(() => document.querySelector('#match-announcer').getAttribute('aria-live') === 'polite');
});
