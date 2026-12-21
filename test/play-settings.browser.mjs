// Use the production app, including the actual local engine and its persistence layer.
import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from '@playwright/test';
import { preview } from 'vite';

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
    const count = document.querySelector('#ply-count');
    window.moveTimes = {};
    new MutationObserver(() => {
      if (count.textContent && !(count.textContent in window.moveTimes)) {
        window.moveTimes[count.textContent] = performance.now();
      }
    }).observe(count, { childList: true });
  });
  await square('e2').tap();
  await square('e4').tap();
  await page.getByText('2 plies', { exact: true }).waitFor();
  const elapsed = await page.evaluate(() => window.moveTimes['2 plies'] - window.moveTimes['1 ply']);
  assert.ok(elapsed >= 970, 'bot played before its one-second delay: ' + elapsed);
  t.diagnostic('Beginner reply after a one-second delay: ' + Math.round(elapsed) + ' ms');

  await square('g1').tap();
  await square('f3').tap();
  await page.getByText('3 plies', { exact: true }).waitFor();
  await openSettings();
  await page.waitForTimeout(1100);
  assert.equal(await page.locator('#ply-count').textContent(), '3 plies');
  await delay.selectOption('0');
  await motion.selectOption('0');
  await closeSettings();
  await page.getByText('4 plies', { exact: true }).waitFor();
  await page.reload();
  await page.getByText('4 plies', { exact: true }).waitFor();
  await openSettings();
  assert.equal(await delay.inputValue(), '0');
  assert.equal(await motion.inputValue(), '0');
});
