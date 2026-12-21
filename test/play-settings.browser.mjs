// Use the production app, including the actual local engine and its persistence layer.
import assert from 'node:assert/strict';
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
