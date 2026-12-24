// Use the production app, including the actual local engine and its persistence layer.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { chromium } from '@playwright/test';
import { preview } from 'vite';
import { recordedHalfMoves, waitForHalfMoves } from './support.mjs';

// Notes when the score sheet first shows each half-move, and every effect the board plays.
const watchBoard = page => page.addInitScript(() => {
  window.moveTimes = {};
  window.boardEffects = [];
  const nativeAnimate = Element.prototype.animate;
  Element.prototype.animate = function (frames, timing) {
    if (this.closest('#board')) window.boardEffects.push(timing.duration);
    return nativeAnimate.call(this, frames, timing);
  };
  addEventListener('DOMContentLoaded', () => {
    const sheet = document.querySelector('#moves');
    new MutationObserver(() => {
      const played = [...sheet.querySelectorAll('.move-row span:not(.number)')].filter(cell => cell.textContent !== '…').length;
      window.moveTimes[played] ??= performance.now();
    }).observe(sheet, { childList: true, subtree: true });
  });
});

test('a first run replies after one second and animates at normal speed, even where the device prefers reduced motion', async t => {
  const server = await preview({ logLevel: 'error', preview: { host: '127.0.0.1', port: 0 } });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
  await watchBoard(page);
  await page.goto(server.resolvedUrls.local[0]);
  const square = name => page.locator('#board [data-square="' + name + '"]');
  const delay = page.getByLabel('Bot move delay', { exact: true });
  const motion = page.getByLabel('Move animation speed', { exact: true });
  await square('e2').waitFor();
  // Nothing is stored yet: these are the defaults themselves.
  assert.deepEqual(await page.evaluate(() => ['bot-move-delay', 'move-animation-speed'].map(key => localStorage.getItem('pocket-chess-' + key))), [null, null]);
  await page.getByRole('button', { name: 'Settings', exact: true }).tap();
  assert.equal(await delay.inputValue(), '1000');
  assert.equal(await delay.locator('option:checked').textContent(), '1 second');
  assert.equal(await motion.inputValue(), '240');
  assert.equal(await motion.locator('option:checked').textContent(), 'Normal');
  await page.locator('#close-dialog').tap();

  await square('e2').tap();
  await square('e4').tap();
  await waitForHalfMoves(page, 2);
  const elapsed = await page.evaluate(() => window.moveTimes[2] - window.moveTimes[1]);
  assert.ok(elapsed >= 970, 'the first reply came before its one-second delay: ' + elapsed);
  t.diagnostic('First-run Beginner reply: ' + Math.round(elapsed) + ' ms after the move');
  // Normal is a choice of its own, so both moves slid at 240 ms on a reduced-motion device.
  const effects = await page.evaluate(() => window.boardEffects);
  assert.ok(effects.length >= 2, 'the moves should have animated: ' + JSON.stringify(effects));
  assert.ok(effects.every(duration => duration === 240), JSON.stringify(effects));

  // "System default" is still offered and still follows the device.
  await page.getByRole('button', { name: 'Settings', exact: true }).tap();
  await motion.selectOption('system');
  await delay.selectOption('0');
  await page.locator('#close-dialog').tap();
  await page.evaluate(() => { window.boardEffects.length = 0; });
  await square('g1').tap();
  await square('f3').tap();
  await waitForHalfMoves(page, 4);
  assert.deepEqual(await page.evaluate(() => window.boardEffects), []);
});

test('move timing persists, delays the accepted reply and cancels a pending reply in Settings', async t => {
  const server = await preview({ logLevel: 'error', preview: { host: '127.0.0.1', port: 0 } });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true });
  await watchBoard(page);
  await page.goto(server.resolvedUrls.local[0]);
  const openSettings = () => page.getByRole('button', { name: 'Settings', exact: true }).tap();
  const closeSettings = () => page.locator('#close-dialog').tap();
  const delay = page.getByLabel('Bot move delay', { exact: true });
  const motion = page.getByLabel('Move animation speed', { exact: true });
  const square = name => page.locator('#board [data-square="' + name + '"]');
  await square('e2').waitFor();
  await openSettings();
  await delay.selectOption('2000');
  await motion.selectOption('450');
  await closeSettings();
  await page.reload();
  await openSettings();
  assert.equal(await delay.inputValue(), '2000');
  assert.equal(await motion.inputValue(), '450');
  await closeSettings();

  await square('e2').tap();
  await square('e4').tap();
  await waitForHalfMoves(page, 2);
  const elapsed = await page.evaluate(() => window.moveTimes[2] - window.moveTimes[1]);
  assert.ok(elapsed >= 1970, 'bot played before its two-second delay: ' + elapsed);
  t.diagnostic('Beginner reply after a two-second delay: ' + Math.round(elapsed) + ' ms');
  assert.ok((await page.evaluate(() => window.boardEffects)).every(duration => duration === 450));

  await square('g1').tap();
  await square('f3').tap();
  await waitForHalfMoves(page, 3);
  await openSettings();
  await page.waitForTimeout(2100);
  assert.equal(await recordedHalfMoves(page), 3);
  assert.equal(await page.locator('#move-count').textContent(), '2 moves');
  await delay.selectOption('0');
  await motion.selectOption('0');
  await closeSettings();
  await waitForHalfMoves(page, 4);
  await page.reload();
  await waitForHalfMoves(page, 4);
  await openSettings();
  assert.equal(await delay.inputValue(), '0');
  assert.equal(await motion.inputValue(), '0');
});

test('board and new game choices survive a relaunch, a backup import and two Random starts', async t => {
  const backup = JSON.parse(await readFile(new URL('./fixtures/pocket-chess-1.2.0-backup.json', import.meta.url), 'utf8'));
  backup.active.playerColor = 'b';
  const server = await preview({ logLevel: 'error', preview: { host: '127.0.0.1', port: 0 } });
  t.after(() => server.close());
  const profile = await mkdtemp(path.join(tmpdir(), 'offline-chess-preferences-'));
  let context, page;
  t.after(async () => { await context?.close(); await rm(profile, { recursive: true, force: true }); });
  async function launch() {
    context = await chromium.launchPersistentContext(profile, { viewport: { width: 320, height: 640 } });
    page = await context.newPage();
    await page.goto(server.resolvedUrls.local[0]);
    await page.locator('#board [data-square="a1"]').waitFor();
  }
  const close = () => page.locator('#close-dialog').click();
  const selectedSide = () => page.locator('input[name="side"]:checked').inputValue();
  async function restore() {
    await page.locator('#stats-tab').click();
    await page.locator('#backup-file').setInputFiles({
      name: 'old-games.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(backup)),
    });
    await page.getByRole('dialog').getByRole('button', { name: 'Import backup', exact: true }).click();
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    await page.locator('#board-tab').click();
  }
  await launch();
  // Material from an existing installation, including its open game's per-tab rotation.
  await page.evaluate(id => {
    localStorage.setItem('pocket-chess-piece-style', 'wood');
    sessionStorage.setItem('flipped-game', id);
    localStorage.setItem('pocket-chess-bot-move-delay', '5000');
  }, backup.active.id);
  await page.reload();
  await restore();
  assert.equal(await page.locator('#top-seat strong').textContent(), 'You');
  assert.equal(await page.locator('#top-seat .side-name').textContent(), 'Black');
  assert.match(await page.locator('[data-square="e1"] img').getAttribute('src'), /wk\.webp$/);
  await page.locator('#new-game').click();
  assert.equal(await page.locator('#level').inputValue(), 'club');
  assert.equal(await selectedSide(), 'b');
  await page.locator('#level').selectOption('expert');
  // Chromium 100–104 drops :has() selectors. Native radio state must still paint the tile.
  await page.evaluate(() => {
    for (const sheet of document.styleSheets) {
      for (let i = sheet.cssRules.length - 1; i >= 0; i--) {
        if (sheet.cssRules[i].selectorText?.includes(':has(')) sheet.deleteRule(i);
      }
    }
  });
  await page.locator('#level').focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('ArrowRight');
  assert.equal(await selectedSide(), 'random');
  const sides = await page.locator('.side-picker input').evaluateAll(inputs => inputs.map(input => {
    const tile = getComputedStyle(input.nextElementSibling);
    return [input.value, tile.boxShadow !== 'none', tile.outlineStyle === 'solid'];
  }));
  assert.deepEqual(sides, [['w', false, false], ['b', false, false], ['random', true, true]]);
  await page.getByLabel('White', { exact: true }).check();
  await page.getByLabel('Random', { exact: true }).check();
  await close();

  await page.locator('#app-menu').click();
  await page.locator('#appearance').selectOption('dark');
  await page.locator('#move-animation-speed').selectOption('0');
  await page.locator('#saved-games-limit').selectOption('all');
  await close();
  // Flip to the player's view and back to choose the opponent's view explicitly.
  for (const seat of ['#bottom-seat', '#top-seat']) {
    await page.locator('#game-options').click();
    assert.equal(await page.locator('#piece-style').inputValue(), 'wood');
    await page.locator('#flip-board').click();
    assert.equal(await page.locator(seat + ' strong').textContent(), 'You');
  }

  await context.close();
  await launch();
  await restore();
  assert.equal(await page.locator('#top-seat strong').textContent(), 'You');
  await page.locator('#app-menu').click();
  for (const [key, value] of [['bot-move-delay', '5000'], ['move-animation-speed', '0'], ['appearance', 'dark'], ['saved-games-limit', 'all']]) {
    assert.equal(await page.locator('#' + key).inputValue(), value);
  }
  await close();

  for (const [roll, color] of [[0.1, 'White'], [0.9, 'Black']]) {
    await page.locator('#new-game').click();
    assert.equal(await selectedSide(), 'random');
    assert.equal(await page.locator('#level').inputValue(), 'expert');
    await page.evaluate(value => { Math.random = () => value; }, roll);
    await page.getByRole('button', { name: 'Start game' }).click();
    if (color === 'White') await page.getByRole('button', { name: 'Replace game', exact: true }).click();
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('#top-seat strong').textContent(), 'You');
    assert.equal(await page.locator('#top-seat .side-name').textContent(), color);
    assert.equal(await page.locator('#bottom-seat strong').textContent(), 'Expert');
    assert.match(await page.locator('[data-square="e1"] img').getAttribute('src'), /wk\.webp$/);
  }
  await page.locator('#new-game').click();
  assert.equal(await selectedSide(), 'random');
});

test('Art Deco updates the board and seats, survives a reload and carries into Game review', async t => {
  const server = await preview({ logLevel: 'error', preview: { host: '127.0.0.1', port: 0 } });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 640 } });
  await page.goto(server.resolvedUrls.local[0]);

  const images = async selector => page.locator(selector).evaluateAll(async elements => {
    await Promise.all(elements.map(image => image.decode()));
    return elements.map(image => new URL(image.currentSrc).pathname);
  });
  const rank = (color, types) => [...types].map(type => `/pieces/deco/${color}${type}.svg`);
  const startingPieces = [...rank('b', 'rnbqkbnrpppppppp'), ...rank('w', 'pppppppprnbqkbnr')];

  await page.locator('#game-options').click();
  const set = page.getByLabel('Piece set', { exact: true });
  assert.equal(await set.inputValue(), 'classic');
  assert.deepEqual(await set.locator('option').allTextContents(), ['Classic silhouettes', 'Carved wood', 'Art Deco']);
  await set.selectOption({ label: 'Art Deco' });
  assert.equal(await set.inputValue(), 'deco');
  await page.locator('#close-dialog').click();
  assert.deepEqual(await images('#board img'), startingPieces);
  assert.deepEqual(await images('.seat img'), ['/pieces/deco/bn.svg', '/pieces/deco/wk.svg']);

  await page.reload();
  await page.locator('#board [data-square="e2"] img').waitFor();
  assert.deepEqual(await images('#board img'), startingPieces);
  await page.locator('#game-options').click();
  assert.equal(await set.inputValue(), 'deco');
  await page.locator('#resign').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Resign game' }).click();
  await page.getByRole('button', { name: 'Review game' }).click();
  await page.locator('.pc-replay-board').waitFor();
  assert.deepEqual(await images('.pc-replay-board img'), startingPieces);
});
