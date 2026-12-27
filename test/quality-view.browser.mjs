import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { chromium } from '@playwright/test';
import { Chess } from 'chess.js';
import { preview } from 'vite';
import { QUALITY_VERSION } from '../src/quality-engine.js';

const level = { id: 'casual', name: 'Casual', rating: 850 };
const mate = ['f2f3', 'e7e5', 'g2g4', 'd8h4'];
const games = [
  { id: 'mate-white', playerColor: 'w', level, moves: mate, startedAt: 10, endedAt: 15, result: 'loss', reason: 'checkmate' },
  { id: 'mate-black', playerColor: 'b', level, moves: mate, startedAt: 20, endedAt: 25, result: 'win', reason: 'checkmate' },
  { id: 'forced-g3', playerColor: 'w', level, moves: ['b1a3', 'e7e5', 'f2f3', 'd8h4', 'g2g3'],
    startedAt: 30, endedAt: 35, result: 'loss', reason: 'resignation' },
];

// Check every displayed piece against an independent replay, including the pieces
// that would be left in the wrong place if one choice were layered over the other.
async function assertPosition(board, sans) {
  const chess = new Chess();
  for (const san of sans) chess.move(san);
  const expected = chess.board().flat().filter(Boolean).map(p => p.square + ':' + p.color + p.type).sort();
  const visible = await board.locator('.pc-replay-square img').evaluateAll(images => images.map(image =>
    image.parentElement.dataset.square + ':' + new URL(image.src).pathname.split('/').at(-1).split('.')[0]).sort());
  assert.deepEqual(visible, expected);
}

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
        if (this.isReview) this.addEventListener('message', ({ data }) => {
          if (this.playedUci === 'g2g4') window.g4Analysis = data.result;
        });
      }
      postMessage(message, ...args) {
        if (!this.isReview) return super.postMessage(message, ...args);
        this.playedUci = message.playedUci;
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
  assert.deepEqual(await stats.locator('.pc-quality-label').allTextContents(), ['Best', 'Great', 'OK', 'Misses']);
  assert.deepEqual(await counts(stats), ['—', '—', '—', '—']);
  assert.deepEqual(await shares(), ['', '', '', '']);
  await page.locator('#backup-file').setInputFiles({
    name: 'review.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ format: 'pocket-chess', version: 1, active: null, games })),
  });
  await dialog.getByRole('button', { name: 'Import backup' }).click();
  await page.waitForFunction(() => Boolean(window.takeReview));
  assert.match(await coverage(stats).textContent(), /0 \/ 7 of your moves analyzed.*7 pending/);
  assert.deepEqual(await counts(stats), ['—', '—', '—', '—']);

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
  const choices = page.getByRole('group', { name: 'Compare moves' });
  assert.equal(await choices.isVisible(), false);
  await review.locator('summary').click();
  await review.getByText('Only your moves with at least two legal options count.').waitFor();
  await review.getByText(/Great gives up less than 3 percentage points.*OK gives up 3 to under 10 points/).waitFor();
  assert.equal(await review.getByText(/Good is a rating from before/).isVisible(), false);
  const originalScroll = await page.evaluate(() => {
    window.chosen = document.querySelector('[aria-current="step"]');
    window.reviewBoard = document.querySelector('.pc-replay-board');
    window.boardPaints = 0;
    window.paintObserver = new MutationObserver(() => window.boardPaints++);
    window.paintObserver.observe(window.reviewBoard, { childList: true, subtree: true });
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
  assert.match(selectedRating, /mate/i);
  assert.equal(await page.evaluate(() => {
    window.paintObserver.disconnect();
    return window.boardPaints;
  }), 0, 'rating a miss must leave the displayed pieces in place');
  const board = page.locator('.pc-replay-board');
  const { bestSan } = await page.evaluate(() => window.g4Analysis);
  const engine = choices.getByRole('button', { name: /^Suggested move\b/ }).filter({ hasText: bestSan });
  const yourMove = choices.getByRole('button', { name: /^Your move\b.*g4/ });
  const beforeG4 = ['f3', 'e5'];
  const rules = new Chess();
  beforeG4.forEach(san => rules.move(san));
  assert.ok(rules.moves().includes(bestSan));
  assert.notEqual(bestSan, 'g4');
  assert.equal(await page.evaluate(() => document.querySelector('[aria-current="step"]') === window.chosen), true);
  assert.equal(await page.evaluate(() => document.querySelector('.pc-replay-board') === window.reviewBoard), true);
  assert.equal(await dialog.evaluate(node => node.scrollTop), originalScroll);
  assert.equal(await review.locator('details').getAttribute('open'), '');

  await assertPosition(board, [...beforeG4, 'g4']);
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme });
    await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, colorScheme);
    const fits = await choices.evaluate(group => {
      const dialog = group.closest('dialog');
      const buttons = [...group.querySelectorAll('button')];
      return dialog.scrollWidth <= dialog.clientWidth && buttons.every(button => {
        const box = button.getBoundingClientRect();
        return box.width >= 44 && box.height >= 44 && box.left >= 0 && box.right <= innerWidth
          && button.scrollWidth <= button.clientWidth;
      });
    });
    assert.ok(fits, colorScheme + ' comparison controls at 320 px');
    await engine.tap();
    assert.equal(await engine.getAttribute('aria-pressed'), 'true');
    assert.match(await board.getAttribute('aria-label'), /suggested move/i);
    assert.equal(await page.locator('.pc-replay-caption strong').textContent(), 'Suggested move · 2. ' + bestSan);
    await assertPosition(board, [...beforeG4, bestSan]);
    await yourMove.focus();
    await page.keyboard.press('Space');
    assert.equal(await yourMove.getAttribute('aria-pressed'), 'true');
    await assertPosition(board, [...beforeG4, 'g4']);
  }

  // Follow the mating reply from the worker's real result. Each step is a
  // preview: the archive row still identifies g4, even on the checkmated board.
  const possibleLine = page.getByRole('group', { name: 'Possible line' });
  await action('Show why').tap();
  assert.match(await selected.textContent(), /mate/i);
  await possibleLine.getByRole('button', { name: '2… Qh4#', exact: true }).tap();
  await assertPosition(board, [...beforeG4, 'g4', 'Qh4#']);
  assert.equal(await action('White, move 2, g4').getAttribute('aria-current'), 'step');
  assert.equal(await page.locator('.pc-replay-caption strong').textContent(), 'Possible line · 2… Qh4#');

  // Export while the alternative is still on the board, then reselect the
  // same score-sheet row and navigate into the historical checkmate.
  await engine.tap();
  const download = page.waitForEvent('download');
  await action('Export PGN').click();
  const exported = new Chess();
  exported.loadPgn(await readFile(await (await download).path(), 'utf8'));
  assert.deepEqual(exported.history(), ['f3', 'e5', 'g4', 'Qh4#']);
  await action('White, move 2, g4').click();
  assert.equal(await possibleLine.isVisible(), false);
  await assertPosition(board, [...beforeG4, 'g4']);
  await engine.tap();
  await action('Next').click();
  await selected.filter({ hasText: 'Opponent’s move' }).waitFor();
  assert.equal(await choices.isVisible(), false);
  await assertPosition(board, exported.history());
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

test('Stats counts historical Good decisions alongside Great and OK and identifies their original rating', async t => {
  const server = await preview({ logLevel: 'error', preview: { host: '127.0.0.1', port: 0 } });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 640 }, locale: 'en-US' });
  await page.goto(server.resolvedUrls.local[0] + '#stats');
  const stats = page.locator('#stats-quality');
  const summary = { playerColor: 'w', level, opening: ['e2e4'], reason: 'resignation', result: 'loss' };
  const older = { ...summary, id: 'older', startedAt: 1000, endedAt: 2000, plies: 8,
    review: { method: 'garbo-review-3-adaptive4-lines-win10', best: 0, good: 2, miss: 1, forced: 1 } };
  const current = { ...summary, id: 'current', startedAt: 3000, endedAt: 4000, plies: 16,
    review: { method: QUALITY_VERSION, best: 1, great: 3, ok: 2, miss: 1, forced: 1 } };
  async function importGames(games) {
    await page.locator('#backup-file').setInputFiles({
      name: 'summaries.json', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ format: 'pocket-chess', version: 4, active: null, games })),
    });
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Import backup' }).click();
    await dialog.waitFor({ state: 'hidden' });
  }
  await importGames([older, current]);
  await stats.getByText(/12 \/ 12 of your moves analyzed · 2 forced moves excluded/).waitFor();
  assert.deepEqual(await stats.locator('.pc-quality-label').allTextContents(), ['Best', 'Great', 'OK', 'Misses', 'Good (older)']);
  assert.deepEqual(await stats.locator('.pc-quality-count').allTextContents(), ['1', '3', '2', '2', '2']);
  assert.deepEqual((await stats.locator('.pc-quality-share').allTextContents()).map(s => s.trim()), ['10%', '30%', '20%', '20%', '20%']);
  await stats.locator('summary').click();
  await stats.getByText('Good is a rating from before Great and OK were introduced.').waitFor();
  assert.ok(await stats.evaluate(node => node.scrollWidth <= node.clientWidth), 'the mixed summary fits at 320 px');

  await importGames([current]);
  await stats.getByText(/8 \/ 8 of your moves analyzed · 1 forced move excluded/).waitFor();
  assert.deepEqual(await stats.locator('.pc-quality-label').allTextContents(), ['Best', 'Great', 'OK', 'Misses']);
  assert.equal(await stats.getByText(/Good is a rating from before/).isVisible(), false);
});

test('Black can replay a missed checkmate from the last ply and return to the recorded game', async t => {
  const server = await preview({ logLevel: 'error', preview: { host: '127.0.0.1', port: 0 } });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const game = { ...games[1], id: 'missed-mate', moves: [...mate.slice(0, 3), 'b8c6'], result: 'loss', reason: 'resignation' };
  await page.goto(server.resolvedUrls.local[0] + '#stats');
  await page.locator('#backup-file').setInputFiles({
    name: 'missed-mate.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ format: 'pocket-chess', version: 1, active: null, games: [game] })),
  });
  await page.getByRole('dialog').getByRole('button', { name: 'Import backup' }).click();
  await page.locator('[data-review="0"]').click();
  const button = name => page.getByRole('button', { name, exact: true });
  const board = page.locator('.pc-replay-board');
  await button('End').click();
  const engine = page.getByRole('button', { name: /^Suggested move\b.*Qh4#/ });
  const played = page.getByRole('button', { name: /^Your move\b.*Nc6/ });
  await engine.waitFor();
  assert.equal(await board.locator('[data-square]').first().getAttribute('data-square'), 'h1');
  assert.match(await page.locator('.pc-selected-quality').textContent(), /mate/i);
  assert.equal(await button('Next').isDisabled(), true);
  await button('Show why').click();
  await engine.click();
  assert.equal(await button('Show why').isVisible(), false, 'the suggested move already shows checkmate');
  assert.equal(await button('Hide why').isVisible(), false);
  assert.equal(await page.getByRole('group', { name: 'Possible line' }).isVisible(), false);
  await played.click();
  assert.equal(await button('Show why').isVisible(), true);

  // Pause each real slide on its first frame so rapid choices and their
  // actual origin squares can be checked at any machine speed.
  await page.evaluate(() => {
    localStorage.setItem('pocket-chess-move-animation-speed', '450');
    const native = Element.prototype.animate;
    Element.prototype.animate = function (...args) {
      const effect = native.apply(this, args);
      if (this.closest('.pc-replay-board')) { effect.pause(); effect.currentTime = 0; }
      return effect;
    };
  });
  async function movingPath() {
    return board.evaluate(node => {
      const squares = [...node.querySelectorAll('[data-square]')];
      return [...node.querySelectorAll('img.pc-motion-traveler')].map(image => {
        const rect = image.getBoundingClientRect();
        const center = [rect.x + rect.width / 2, rect.y + rect.height / 2];
        const origin = squares.find(square => {
          const box = square.getBoundingClientRect();
          return center[0] > box.left && center[0] < box.right && center[1] > box.top && center[1] < box.bottom;
        });
        return origin.dataset.square + image.parentElement.dataset.square;
      });
    });
  }
  const prefix = ['f3', 'e5', 'g4'];
  for (const [choice, san, path] of [[engine, 'Qh4#', 'd8h4'], [played, 'Nc6', 'b8c6'], [engine, 'Qh4#', 'd8h4']]) {
    await choice.click();
    assert.deepEqual(await movingPath(), [path], 'each replay must start on its own original square');
    await assertPosition(board, [...prefix, san]);
  }
  assert.equal(await button('Next miss').isDisabled(), true);
  await button('Black, move 2, Nc6').click();
  await assertPosition(board, [...prefix, 'Nc6']);
  assert.equal(await page.locator('.pc-replay-caption strong').textContent(), '2… Nc6');
  assert.equal(await engine.getAttribute('aria-pressed'), 'false');

  for (const speed of ['system', '0']) {
    await page.evaluate(value => localStorage.setItem('pocket-chess-move-animation-speed', value), speed);
    await engine.click();
    assert.deepEqual(await movingPath(), []);
    await assertPosition(board, [...prefix, 'Qh4#']);
    await page.keyboard.press('ArrowLeft');
    await assertPosition(board, prefix);
    assert.equal(await engine.isVisible(), false);
    await button('Next').click();
    await assertPosition(board, [...prefix, 'Nc6']);
  }
  assert.deepEqual(errors, []);
});
