// Use the production app, including the actual local engine and its persistence layer.
import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from '@playwright/test';
import { preview } from 'vite';
import { recordedHalfMoves, waitForHalfMoves } from './support.mjs';

test('move timing persists, delays the accepted reply and cancels a pending reply in Settings', async t => {
  const server = await preview({ logLevel: 'error', preview: { host: '127.0.0.1', port: 0 } });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true });
  await page.goto(server.resolvedUrls.local[0]);
  const openSettings = () => page.getByRole('button', { name: 'Settings', exact: true }).tap();
  const closeSettings = () => page.locator('#close-dialog').tap();
  const delay = page.getByLabel('Bot move delay', { exact: true });
  const motion = page.getByLabel('Move animation speed', { exact: true });
  const square = name => page.locator('#board [data-square="' + name + '"]');
  await square('e2').waitFor();
  await openSettings();
  assert.equal(await delay.inputValue(), '0');
  assert.equal(await motion.inputValue(), 'system');
  await delay.selectOption('1000');
  await motion.selectOption('450');
  await closeSettings();
  await page.reload();
  await openSettings();
  assert.equal(await delay.inputValue(), '1000');
  assert.equal(await motion.inputValue(), '450');
  await closeSettings();

  await page.evaluate(() => {
    // Note the moment the score sheet first shows each half-move.
    const sheet = document.querySelector('#moves');
    window.moveTimes = {};
    new MutationObserver(() => {
      const played = [...sheet.querySelectorAll('.move-row span:not(.number)')].filter(cell => cell.textContent !== '…').length;
      window.moveTimes[played] ??= performance.now();
    }).observe(sheet, { childList: true, subtree: true });
  });
  await square('e2').tap();
  await square('e4').tap();
  await waitForHalfMoves(page, 2);
  const elapsed = await page.evaluate(() => window.moveTimes[2] - window.moveTimes[1]);
  assert.ok(elapsed >= 970, 'bot played before its one-second delay: ' + elapsed);
  t.diagnostic('Beginner reply after a one-second delay: ' + Math.round(elapsed) + ' ms');

  await square('g1').tap();
  await square('f3').tap();
  await waitForHalfMoves(page, 3);
  await openSettings();
  await page.waitForTimeout(1100);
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
