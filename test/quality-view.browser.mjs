import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from '@playwright/test';
import { Chess } from 'chess.js';
import { preview } from 'vite';

const level = { id: 'casual', name: 'Casual', rating: 850 };
const mate = ['f2f3', 'e7e5', 'g2g4', 'd8h4'];
const games = [
  { id: 'mate-white', playerColor: 'w', level, moves: mate, startedAt: 10, endedAt: 15, result: 'loss', reason: 'checkmate' },
  { id: 'mate-black', playerColor: 'b', level, moves: mate, startedAt: 20, endedAt: 25, result: 'win', reason: 'checkmate' },
  { id: 'forced-g3', playerColor: 'w', level, moves: ['b1a3', 'e7e5', 'f2f3', 'd8h4', 'g2g3'],
    startedAt: 30, endedAt: 35, result: 'loss', reason: 'resignation' },
];

test('Stats and Game review rate archived player choices, retain replay during updates, and recover from a worker interruption', async t => {
  const server = await preview({ logLevel: 'error', preview: { host: '127.0.0.1', port: 0 } });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true, locale: 'en-US' });
  // Hold individual messages so the user can navigate in-flight. The actual
  // bundled worker produces every score, including the result after Retry.
  await page.addInitScript(() => {
    window.reviewMode = 'hold';
    window.reviewRequests = 0;
    window.reviewFailures = 0;
    window.takeReview = null;
    window.Worker = class extends Worker {
      constructor(url, options) {
        super(url, options);
        this.isReview = String(url).endsWith('/engine/quality.js');
      }
      postMessage(message, ...args) {
        if (!this.isReview) return super.postMessage(message, ...args);
        window.reviewRequests++;
        if (window.reviewMode === 'fail') {
          window.reviewFailures++;
          queueMicrotask(() => this.dispatchEvent(new ErrorEvent('error', { cancelable: true })));
        } else if (window.reviewMode === 'hold') {
          window.heldMove = message.playedUci;
          this.resume = () => {
            window.takeReview = null;
            window.heldMove = '';
            super.postMessage(message, ...args);
          };
          window.takeReview = this.resume;
        } else super.postMessage(message, ...args);
      }
      terminate() {
        if (this.resume && window.takeReview === this.resume) {
          window.takeReview = null;
          window.heldMove = '';
        }
        super.terminate();
      }
    };
  });
  const url = server.resolvedUrls.local[0];
  await page.goto(url + '#stats');
  const stats = page.locator('#stats-quality');
  const review = page.locator('.pc-replay-quality');
  const dialog = page.getByRole('dialog');
  const counts = node => node.locator('.pc-quality-count').allTextContents();
  const shares = () => stats.locator('.pc-quality-share').allTextContents();
  const coverage = node => node.locator('.pc-quality-coverage');
  const action = name => page.getByRole('button', { name, exact: true });
  await stats.getByText('Finish a game with a move of your own to see your results.').waitFor();
  assert.deepEqual(await counts(stats), ['—', '—', '—']);
  assert.deepEqual(await shares(), ['', '', '']);
  await page.locator('#backup-file').setInputFiles({
    name: 'review.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ format: 'pocket-chess', version: 1, active: null, games })),
  });
  await dialog.getByRole('button', { name: 'Import backup' }).click();
  await page.waitForFunction(() => Boolean(window.takeReview));
  assert.match(await coverage(stats).textContent(), /0 \/ 7 of your moves analyzed.*7 pending/);
  assert.deepEqual(await counts(stats), ['—', '—', '—']);

  await page.locator('#board-tab').click();
  await page.waitForFunction(() => !window.takeReview);
  const started = await page.evaluate(() => window.reviewRequests);
  await page.waitForTimeout(150);
  assert.equal(await page.evaluate(() => window.reviewRequests), started);
  await page.evaluate(() => { window.reviewMode = 'fail'; });
  await page.locator('#stats-tab').click();
  await page.waitForFunction(() => window.reviewFailures === 3);
  await stats.getByRole('button', { name: 'Retry analysis' }).waitFor();
  assert.match(await stats.locator('.pc-quality-warning').textContent(), /could not be analyzed/);
  await page.evaluate(() => { window.reviewMode = 'hold'; });
  await stats.getByRole('button', { name: 'Retry analysis' }).click();
  await page.waitForFunction(() => Boolean(window.takeReview));

  await page.locator('[data-review="0"]').click();
  await page.waitForFunction(() => window.heldMove === 'f2f3');
  await action('White, move 2, g4').click();
  await page.getByText('Your move · Analysis pending').waitFor();
  await review.locator('summary').click();
  await review.getByText('Only your moves with at least two legal options count.').waitFor();
  const originalScroll = await page.evaluate(() => {
    window.chosen = document.querySelector('[aria-current="step"]');
    window.reviewBoard = document.querySelector('.pc-replay-board');
    document.querySelector('#dialog').scrollTop = 64;
    return document.querySelector('#dialog').scrollTop;
  });
  await page.evaluate(() => window.takeReview());
  await coverage(review).filter({ hasText: '1 / 2 of your moves analyzed' }).waitFor();
  assert.match(await coverage(review).textContent(), /1 pending/);
  await page.evaluate(() => { window.reviewMode = 'run'; window.takeReview(); });
  await review.locator('.pc-quality-coverage').filter({ hasText: '2 / 2' }).waitFor();
  const selected = page.locator('.pc-selected-quality');
  assert.equal(await selected.getAttribute('data-rating'), 'miss');
  const selectedRating = await selected.textContent();
  assert.match(selectedRating, /^Miss · Best was /);
  const beforeG4 = new Chess();
  beforeG4.move('f3'); beforeG4.move('e5');
  const bestSan = selectedRating.slice('Miss · Best was '.length);
  assert.ok(beforeG4.moves().includes(bestSan));
  assert.notEqual(bestSan, 'g4');
  assert.equal(await page.evaluate(() => document.querySelector('[aria-current="step"]') === window.chosen), true);
  assert.equal(await page.evaluate(() => document.querySelector('.pc-replay-board') === window.reviewBoard), true);
  assert.equal(await dialog.evaluate(node => node.scrollTop), originalScroll);
  assert.equal(await review.locator('details').getAttribute('open'), '');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await action('Next').click();
  await selected.filter({ hasText: 'Opponent’s move' }).waitFor();
  await action('Close dialog').click();
  await coverage(stats).filter({ hasText: '7 / 7 of your moves analyzed' }).waitFor();
  assert.match(await coverage(stats).textContent(), /1 forced move excluded/);
  const totals = (await counts(stats)).map(Number);
  assert.equal(totals.reduce((sum, n) => sum + n, 0), 6);
  const percentage = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1 });
  assert.deepEqual((await shares()).map(text => text.trim()), totals.map(n => percentage.format(n / 6)));

  await page.locator('[data-review="2"]').click();
  await action('End').click();
  await selected.filter({ hasText: 'Forced move · Only legal move' }).waitFor();
  assert.equal((await counts(review)).map(Number).reduce((sum, n) => sum + n, 0), 2);
  await action('Close dialog').click();
  await page.locator('[data-review="1"]').click();
  await action('End').click();
  await selected.filter({ hasText: 'Best move' }).waitFor();
  assert.equal(await page.locator('.pc-replay-caption strong').textContent(), '2… Qh4#');
  assert.equal((await counts(review)).map(Number).reduce((sum, n) => sum + n, 0), 2);
  await page.reload();
  await coverage(stats).filter({ hasText: '7 / 7 of your moves analyzed' }).waitFor();
  assert.deepEqual((await counts(stats)).map(Number), totals);
  assert.equal(await page.evaluate(() => window.reviewRequests), 0);
  t.diagnostic('Selected 2. g4 was a miss. The local engine preferred ' + bestSan + '. Six decisions contributed to the percentages.');
});
