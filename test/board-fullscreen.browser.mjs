import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium } from '@playwright/test';
import { preview } from 'vite';
import { recordedHalfMoves, waitForHalfMoves } from './support.mjs';

let browser, server;
before(async () => {
  server = await preview({ logLevel: 'error', preview: { host: '127.0.0.1', port: 0 } });
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); await server?.close(); });

async function openBoard(t, viewport, platform) {
  const page = await browser.newPage({ viewport, hasTouch: true, isMobile: true, reducedMotion: 'reduce', serviceWorkers: 'block' });
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  await page.addInitScript(platform => {
    localStorage.setItem('pocket-chess-move-animation-speed', '0');
    if (platform === 'unsupported' || platform === 'no-storage') Object.defineProperty(Element.prototype, 'requestFullscreen', { value: undefined });
    if (platform === 'denied') Object.defineProperty(Element.prototype, 'requestFullscreen', {
      value: () => Promise.reject(new TypeError('Fullscreen is disabled in this frame')),
    });
    if (platform === 'no-storage') Object.defineProperty(window, 'indexedDB', { value: undefined });
    if (platform === 'android') {
      window.immersiveCalls = [];
      window.PocketChessAndroid = { setImmersive: on => window.immersiveCalls.push(on) };
    }
  }, platform);
  await page.goto(server.resolvedUrls.local[0]);
  await page.getByRole('button', { name: 'Fullscreen board', exact: true }).waitFor();
  return page;
}

const expand = page => page.getByRole('button', { name: 'Fullscreen board', exact: true });
const square = (page, name) => page.locator('#board [data-square="' + name + '"]');
const active = page => page.evaluate(() => document.documentElement.classList.contains('board-only'));

async function checkFocusAfterBack(page, control) {
  await page.waitForFunction(() => !history.state?.chessBoardOnly);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await control.evaluate(button => document.activeElement === button), true);
}

async function checkBoard(page) {
  const { x, y, width, height } = await page.locator('#board').boundingBox();
  const view = page.viewportSize(), side = Math.min(view.width, view.height);
  assert.ok(Math.abs(width - side) <= 1 && Math.abs(height - side) <= 1, JSON.stringify({ width, height, view }));
  assert.ok(Math.abs(x - (view.width - side) / 2) <= 1 && Math.abs(y - (view.height - side) / 2) <= 1);
  const boxes = await page.locator('#board [data-square]').evaluateAll(cells =>
    cells.map(cell => [cell.getBoundingClientRect().width, cell.getBoundingClientRect().height]));
  assert.equal(boxes.length, 64);
  assert.ok(boxes.every(([w, h]) => Math.abs(w - side / 8) <= 1 && Math.abs(h - side / 8) <= 1));
  for (const selector of ['.masthead', '#top-seat', '#bottom-seat', '.match-heading', '.match-actions', '.scoresheet']) {
    assert.equal(await page.locator(selector).isVisible(), false, selector);
  }
}

test('browser fullscreen keeps the selected piece, the reply in flight and the original board on exit', async t => {
  const page = await openBoard(t, { width: 360, height: 740 }, 'browser');
  assert.equal(await expand(page).innerText(), '');
  const target = await expand(page).boundingBox();
  assert.ok(target.width >= 44 && target.height >= 44);
  assert.equal(await expand(page).evaluate(button => button.closest('.seat').querySelector('strong').textContent), 'You');
  await square(page, 'e2').tap();
  await page.evaluate(() => { window.originalBoard = document.querySelector('#board'); });
  await expand(page).tap();
  await page.waitForFunction(() => document.fullscreenElement === document.documentElement);
  await checkBoard(page);
  assert.equal(await square(page, 'e2').getAttribute('aria-pressed'), 'true');
  await square(page, 'e4').tap();
  await waitForHalfMoves(page, 1);
  await page.evaluate(() => document.exitFullscreen());
  await page.waitForFunction(() => !document.documentElement.classList.contains('board-only'));
  assert.equal(await page.evaluate(() => window.originalBoard === document.querySelector('#board')), true);
  assert.equal(await expand(page).evaluate(button => button === document.activeElement), true);
  await waitForHalfMoves(page, 2);
  assert.equal(await square(page, 'e4').getAttribute('data-piece'), 'wp');
});

test('unsupported browsers keep a square centered after rotation, with margin, keyboard and two-finger exits', async t => {
  const page = await openBoard(t, { width: 740, height: 360 }, 'unsupported');
  await expand(page).tap();
  await checkBoard(page);
  await page.touchscreen.tap(8, 180);
  assert.equal(await active(page), false);
  await checkFocusAfterBack(page, expand(page));
  await expand(page).focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.evaluate(() => document.activeElement.dataset.square), 'f2');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'exit-fullscreen');
  await page.keyboard.press('Enter');
  assert.equal(await active(page), false);
  await expand(page).tap();
  await page.keyboard.press('Escape');
  assert.equal(await active(page), false);
  await expand(page).tap();
  await page.setViewportSize({ width: 480, height: 480 });
  await checkBoard(page);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ id: 1, x: 160, y: 380 }, { id: 2, x: 250, y: 370 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForFunction(() => !document.documentElement.classList.contains('board-only'));
  assert.equal(await recordedHalfMoves(page), 0);
});

test('native Back restores the board and leaving for Stats clears immersive mode', async t => {
  const page = await openBoard(t, { width: 320, height: 640 }, 'android');
  await page.locator('#game-options').tap();
  await page.locator('#flip-board').tap();
  assert.equal(await expand(page).evaluate(button => button.closest('.seat').id), 'top-seat');
  await expand(page).tap();
  assert.equal(await page.evaluate(() => document.fullscreenElement), null);
  await checkBoard(page);
  await page.evaluate(() => window.dispatchEvent(new Event('pocketchess-exit-immersive')));
  assert.equal(await active(page), false);
  await expand(page).tap();
  await page.evaluate(() => { location.hash = '#stats'; });
  await page.locator('#stats').waitFor();
  assert.equal(await active(page), false);
  assert.deepEqual(await page.evaluate(() => window.immersiveCalls), [true, false, true, false]);
});

test('browser Back dismisses the fallback after a reload and Forward restores it without duplicating history', async t => {
  const page = await openBoard(t, { width: 360, height: 740 }, 'denied');
  const length = await page.evaluate(() => history.length);
  await expand(page).tap();
  assert.equal(await page.evaluate(() => history.length), length + 1);
  await page.reload();
  await square(page, 'e2').waitFor();
  await checkBoard(page);
  assert.equal(await page.evaluate(() => history.length), length + 1);
  await page.evaluate(() => history.back());
  await expand(page).waitFor();
  await checkFocusAfterBack(page, expand(page));
  await page.evaluate(() => history.forward());
  await page.waitForFunction(() => document.documentElement.classList.contains('board-only'));
  assert.equal(await page.evaluate(() => history.length), length + 1);
});

test('a genuine storage warning remains above the entire fullscreen board and a bot failure reveals Retry', async t => {
  const page = await openBoard(t, { width: 740, height: 360 }, 'no-storage');
  const warning = page.getByRole('alert').filter({ hasText: 'Device storage is unavailable' });
  await warning.waitFor();
  await expand(page).tap();
  const banner = await warning.boundingBox(), board = await page.locator('#board').boundingBox();
  assert.ok(board.y >= banner.y + banner.height - 1 && board.y + board.height <= 361);
  assert.ok(Math.abs(board.width - board.height) <= 1 && Math.abs(board.height + banner.height - 360) <= 1);
  await page.route('**/engine/search.js', route => route.abort());
  await square(page, 'e2').tap();
  await square(page, 'e4').tap();
  const retry = page.getByRole('button', { name: 'Retry opponent move' });
  await retry.waitFor();
  assert.equal(await active(page), false);
  await checkFocusAfterBack(page, retry);
  await page.unroute('**/engine/search.js');
  await retry.tap();
  await waitForHalfMoves(page, 2);
});
