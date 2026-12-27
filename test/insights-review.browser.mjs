// Run with node --test test/insights-review.browser.mjs after npm run build and npx playwright install chromium.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { chromium } from '@playwright/test';
import { Chess } from 'chess.js';
import { createServer, preview } from 'vite';

const club = { id: 'club', name: 'Club', rating: 1250 };
const line = 'e4 e5 Nf3 Nc6 Bc4 Nf6 Ng5 d5 exd5 Nxd5 Nxf7 Kxf7 Qf3+ Ke6 Nc3 Nb4 O-O c6';
function uciMoves(sans) {
  const chess = new Chess();
  return sans.split(' ').map(san => chess.move(san).lan);
}

// Chromium drops focus from a disabled control when it next renders, not when it is disabled.
const nextFrames = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const focused = page => page.evaluate(() => {
  const node = document.activeElement;
  return node === document.body ? 'page body' : (node.getAttribute('aria-label') ?? node.textContent);
});

// Renders Game review on its own, with a stand-in for the analysis store. The test decides
// which rating each move has and when it arrives, so it does not depend on the engine.
async function reviewFixture(t, viewport) {
  const cache = await mkdtemp(path.join(tmpdir(), 'offline-chess-review-'));
  t.after(() => rm(cache, { recursive: true, force: true }));
  const server = await createServer({
    configFile: false, cacheDir: cache, logLevel: 'error', server: { host: '127.0.0.1', port: 0 },
  });
  await server.listen();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/review-fixture', route => route.fulfill({
    contentType: 'text/html',
    body: '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><main id="root"></main>',
  }));
  await page.goto(server.resolvedUrls.local[0] + 'review-fixture');
  await page.evaluate(async ({ level, moves }) => {
    await import('/src/style.css');
    await import('/src/insights.css');
    await import('/src/quality.css');
    const { renderReplay } = await import('/src/insights.js');
    window.openReview = (playerColor, plies = moves.length) => {
      window.refreshReview?.setVisible(false);
      const record = {
        id: 'review', playerColor, level, moves: moves.slice(0, plies),
        startedAt: 1, endedAt: 2, result: 'loss', reason: 'resignation',
      };
      const offset = playerColor === 'w' ? 0 : 1;
      const total = Math.floor((record.moves.length + 1 - offset) / 2);
      window.ratings = new Array(total).fill(null);
      const quality = {
        moveAt: (_, ply) => {
          const category = window.ratings[(ply - offset) / 2];
          if (category === 'miss' && playerColor === 'b' && ply === 1) {
            return { category, bestMove: 'c7c5', bestSan: 'c5', reason: 'score', lossCp: 120,
              playedLine: ['e7e5', 'g1f3', 'b8c6'], bestLine: ['c7c5', 'g1f3', 'd7d6'] };
          }
          return category ? { category, bestSan: ply === 2 ? 'Bc4' : 'Nf3' } : null;
        },
        summary() {
          const stats = { best: 0, great: 0, ok: 0, good: 0, miss: 0, forced: 0, total, warning: '', status: 'running' };
          for (const category of window.ratings) if (category) stats[category]++;
          stats.decisions = stats.best + stats.great + stats.ok + stats.miss;
          stats.analyzed = stats.decisions + stats.forced;
          stats.pending = total - stats.analyzed;
          return stats;
        },
        retry() {},
      };
      window.refreshReview = renderReplay(document.querySelector('#root'), record, undefined, quality);
    };
    // One or more results arrive, then the page is told, as the analysis store does.
    window.rate = ratings => {
      ratings.forEach((category, index) => { if (category) window.ratings[index] = category; });
      window.refreshReview();
    };
  }, { level: club, moves: uciMoves(line) });
  return { page, errors };
}

test('the Review score sheet marks each of your moves as its rating arrives and jumps between misses', async t => {
  const { page, errors } = await reviewFixture(t, { width: 320, height: 640 });
  const cdp = await page.context().newCDPSession(page);
  // What assistive technology is told about a move, from the browser's own accessibility tree.
  async function announced(label) {
    const expression = 'document.querySelector(' + JSON.stringify('.pc-move-choice[aria-label="' + label + '"]') + ')';
    const { result } = await cdp.send('Runtime.evaluate', { expression });
    const { nodes } = await cdp.send('Accessibility.getPartialAXTree', { objectId: result.objectId, fetchRelatives: false });
    return [nodes[0].name.value, nodes[0].description?.value ?? ''];
  }
  const action = name => page.getByRole('button', { name, exact: true });
  const marks = page.locator('.pc-move-rating');
  const caption = page.locator('.pc-replay-caption strong');
  const nextMiss = action('Next miss');
  const board = page.locator('.pc-replay-board');
  await page.evaluate(() => window.openReview('w'));

  // Nine moves by White, none analyzed yet. Black's nine moves carry no rating.
  assert.equal(await page.locator('.pc-move-choice').count(), 18);
  assert.deepEqual(await marks.allTextContents(), new Array(9).fill('···'));
  assert.equal(await page.locator('.pc-move-choice[aria-label^="Black"] .pc-move-rating').count(), 0);
  assert.deepEqual(await announced('White, move 1, e4'), ['White, move 1, e4', 'Not analyzed yet']);
  assert.deepEqual(await announced('Black, move 1, e5'), ['Black, move 1, e5', '']);
  assert.equal(await nextMiss.isDisabled(), true);

  // The player is looking at move 6 with the list scrolled when results start to arrive.
  await action('White, move 6, Nxf7').click();
  const before = await page.evaluate(() => {
    window.chosen = document.querySelector('[aria-current="step"]');
    window.reviewBoard = document.querySelector('.pc-replay-board');
    return document.querySelector('.pc-notation').scrollTop;
  });
  assert.ok(before > 0);
  const undisturbed = async () => {
    assert.equal(await caption.textContent(), '6. Nxf7');
    assert.equal(await page.evaluate(() => document.querySelector('[aria-current="step"]') === window.chosen
      && document.activeElement === window.chosen && document.querySelector('.pc-replay-board') === window.reviewBoard), true);
    assert.equal(await page.locator('.pc-notation').evaluate(node => node.scrollTop), before);
  };
  await page.evaluate(() => window.rate(['best']));
  assert.deepEqual(await marks.allTextContents(), ['Best', ...new Array(8).fill('···')]);
  await undisturbed();
  await page.evaluate(() => window.rate([null, 'great', 'miss', 'forced', 'miss', 'best', 'ok']));
  assert.deepEqual(await marks.allTextContents(), ['Best', 'Great', 'Miss', 'Forced', 'Miss', 'Best', 'OK', '···', '···']);
  assert.deepEqual(await marks.evaluateAll(nodes => nodes.map(node => node.dataset.rating)),
    ['best', 'great', 'miss', 'forced', 'miss', 'best', 'ok', 'pending', 'pending']);
  await undisturbed();
  assert.equal(await page.locator('.pc-selected-quality').textContent(), 'Best move');
  assert.deepEqual(await announced('White, move 2, Nf3'), ['White, move 2, Nf3', 'Great move']);
  assert.deepEqual(await announced('White, move 7, Qf3+'), ['White, move 7, Qf3+', 'OK move']);
  assert.deepEqual(await announced('White, move 3, Bc4'), ['White, move 3, Bc4', 'Miss']);
  assert.deepEqual(await announced('White, move 4, Ng5'), ['White, move 4, Ng5', 'Forced move']);
  assert.deepEqual(await announced('White, move 6, Nxf7'), ['White, move 6, Nxf7', 'Captured black pawn Best move']);
  assert.deepEqual(await announced('Black, move 6, Kxf7'), ['Black, move 6, Kxf7', 'Captured white knight']);
  assert.deepEqual(await announced('White, move 9, O-O'), ['White, move 9, O-O', 'Not analyzed yet']);

  // Each state has its own label, including when the board highlights the selected move.
  const drawn = await marks.evaluateAll(nodes => Object.fromEntries(nodes.map(node => {
    const style = getComputedStyle(node);
    const outlined = style.borderTopColor !== 'rgba(0, 0, 0, 0)';
    const filled = style.backgroundColor !== 'rgba(0, 0, 0, 0)';
    return [node.textContent, filled ? 'filled' : outlined ? style.borderTopStyle + ' outline' : 'plain'];
  })));
  assert.deepEqual(drawn, { Best: 'solid outline', Great: 'plain', OK: 'plain', Miss: 'filled', Forced: 'plain', '···': 'dashed outline' });
  await action('White, move 2, Nf3').click();
  assert.equal(await page.locator('.pc-selected-quality').textContent(), 'Great move · Consider Bc4');
  await action('White, move 7, Qf3+').click();
  assert.equal(await page.locator('.pc-selected-quality').textContent(), 'OK move · Consider Nf3');

  // Next miss only advances. A player past the last known miss can step back to reach it again.
  assert.equal(await nextMiss.isDisabled(), true);
  await action('Start').click();
  await nextMiss.click();
  assert.equal(await caption.textContent(), '3. Bc4');
  // The stand-in supplied Nf3, even though White's knight already occupies f3.
  // Keep the rating, but do not offer an unplayable alternative.
  assert.equal(await page.locator('.pc-selected-quality').textContent(), 'Miss');
  assert.equal(await page.getByRole('button', { name: /^Suggested move/ }).count(), 0);
  assert.equal(await focused(page), 'Next miss');
  await page.keyboard.press('Enter');
  assert.equal(await caption.textContent(), '5. exd5');
  assert.equal(await nextMiss.isDisabled(), true);
  assert.ok(await nextMiss.evaluate(button => Number(getComputedStyle(button).opacity) < 1));
  assert.equal(await board.evaluate(node => document.activeElement === node), true);
  await page.keyboard.press('Enter');
  assert.equal(await caption.textContent(), '5. exd5');
  await page.keyboard.press('ArrowLeft');
  assert.equal(await caption.textContent(), '4… d5');
  assert.equal(await nextMiss.isEnabled(), true);
  await nextMiss.click();
  assert.equal(await nextMiss.isDisabled(), true);
  // A later rating enables the button without stealing focus or advancing the board.
  await page.evaluate(() => window.rate([null, null, null, null, null, null, null, null, 'miss']));
  assert.equal(await caption.textContent(), '5. exd5');
  assert.equal(await nextMiss.isEnabled(), true);
  assert.equal(await board.evaluate(node => document.activeElement === node), true);
  await nextMiss.click();
  assert.equal(await caption.textContent(), '9. O-O');
  assert.equal(await nextMiss.isDisabled(), true);
  assert.equal(await action('First miss').count(), 0);
  assert.equal(await page.locator('[aria-current="step"] .pc-move-rating').textContent(), 'Miss');
  assert.equal(await page.evaluate(() => {
    const list = document.querySelector('.pc-notation').getBoundingClientRect();
    const row = document.querySelector('[aria-current="step"]').getBoundingClientRect();
    return row.top >= list.top - 1 && row.bottom <= list.bottom + 1;
  }), true);

  // At 320 px every rating sits inside its own move and nothing spills sideways.
  const fits = () => page.evaluate(() => {
    const inside = [...document.querySelectorAll('.pc-move-rating')].every(mark => {
      const box = mark.getBoundingClientRect(), move = mark.parentElement.getBoundingClientRect();
      return box.left >= move.left && box.right <= move.right + .5 && box.top >= move.top && box.bottom <= move.bottom + .5;
    });
    const list = document.querySelector('.pc-notation');
    return inside && list.scrollWidth <= list.clientWidth && document.documentElement.scrollWidth <= innerWidth;
  });
  assert.equal(await fits(), true);

  // Playing Black, the ratings belong to Black's column. With no move of your own there is nothing to jump to.
  await page.evaluate(() => { window.openReview('b'); window.rate(['miss', 'great']); });
  assert.deepEqual(await page.locator('.pc-move-choice[aria-label^="Black"] .pc-move-rating').allTextContents(),
    ['Miss', 'Great', ...new Array(7).fill('···')]);
  assert.equal(await page.locator('.pc-move-choice[aria-label^="White"] .pc-move-rating').count(), 0);
  await nextMiss.click();
  assert.equal(await caption.textContent(), '1… e5');
  assert.equal(await nextMiss.isDisabled(), true);
  const preview = page.getByRole('button', { name: /^Suggested move\b.*c5/ });
  await preview.click();
  const previewLabel = await page.locator('.pc-replay-board').getAttribute('aria-label');
  await page.evaluate(() => {
    window.previewSquare = document.querySelector('.pc-replay-square[data-square="c5"]');
    window.rate([null, null, 'ok']);
  });
  assert.equal(await caption.textContent(), 'Suggested move · 1… c5');
  assert.equal(await preview.getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('.pc-replay-board').getAttribute('aria-label'), previewLabel);
  assert.ok(await preview.evaluate(button => document.activeElement === button
    && document.querySelector('.pc-replay-square[data-square="c5"]') === window.previewSquare));
  assert.equal(await fits(), true);
  await page.evaluate(() => window.openReview('b', 1));
  assert.equal(await page.locator('.pc-move-choice').count(), 1);
  assert.equal(await page.locator('.pc-move-rating').count(), 0);
  assert.equal(await nextMiss.count(), 0);
  assert.deepEqual(errors, []);
});

test('Miss comparisons replay the selected move, hold its ending, and respect pause and visibility', async t => {
  const { page, errors } = await reviewFixture(t, { width: 320, height: 640 });
  const action = name => page.getByRole('button', { name, exact: true });
  const engine = page.getByRole('button', { name: /^Suggested move/ });
  const pause = action('Pause replay'), resume = action('Resume replay');
  const board = page.locator('.pc-replay-board');
  await page.evaluate(() => {
    localStorage.setItem('pocket-chess-move-animation-speed', '120');
    window.openReview('b');
    window.rate(['miss']);
    window.slides = [];
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (...args) {
      const animation = animate.apply(this, args);
      if (this.matches('img.pc-motion-traveler')) {
        const slide = { to: this.parentElement.dataset.square, start: performance.now() };
        window.slides.push(slide);
        animation.finished.then(() => { slide.end = performance.now(); }, () => {});
      }
      return animation;
    };
  });
  await action('Next miss').click();
  await page.evaluate(() => {
    window.square = document.querySelector('.pc-replay-board [data-square="e5"]');
    window.captionChanges = 0;
    new MutationObserver(() => window.captionChanges++).observe(document.querySelector('.pc-replay-caption'),
      { childList: true, subtree: true, characterData: true });
  });
  await page.waitForFunction(() => window.slides.length >= 2);
  const slides = await page.evaluate(() => window.slides.slice(0, 2));
  assert.deepEqual(slides.map(slide => slide.to), ['e5', 'e5']);
  assert.ok(slides[1].start - slides[0].end >= 990, JSON.stringify(slides));
  assert.equal(await page.evaluate(() => window.square.isConnected && window.captionChanges === 0), true);
  assert.equal(await action('Next miss').isDisabled(), true);
  assert.equal(await board.evaluate(node => document.activeElement === node), true);

  await engine.click();
  await page.evaluate(() => window.rate([null, 'ok']));
  await page.waitForFunction(() => window.slides.filter(slide => slide.to === 'c5').length >= 2);
  const branches = await page.evaluate(() => window.slides.map(slide => slide.to));
  assert.ok(branches.slice(branches.indexOf('c5')).every(square => square === 'c5'));
  assert.equal(await page.locator('.pc-replay-caption strong').textContent(), 'Suggested move · 1… c5');
  assert.equal(await action('Black, move 1, e5').getAttribute('aria-current'), 'step');
  assert.equal(await board.locator('[data-square="e7"] img').count(), 1);
  assert.equal(await pause.evaluate(button => {
    const box = button.getBoundingClientRect();
    const next = document.querySelector('.pc-miss-control').getBoundingClientRect();
    return box.width >= 44 && box.height >= 44 && box.right <= next.left && next.right <= innerWidth;
  }), true);

  await pause.click();
  const afterPause = await page.evaluate(() => window.slides.length);
  await page.evaluate(() => { window.refreshReview.setVisible(false); window.refreshReview.setVisible(true); });
  await page.waitForTimeout(1300);
  assert.equal(await page.evaluate(() => window.slides.length), afterPause);
  await resume.click();
  assert.equal(await page.evaluate(() => window.slides.at(-1).to), 'c5');
  await page.evaluate(() => window.refreshReview.setVisible(false));
  assert.equal(await board.locator('.pc-motion-traveler').count(), 0);
  const hiddenCount = await page.evaluate(() => window.slides.length);
  await page.waitForTimeout(1300);
  assert.equal(await page.evaluate(() => window.slides.length), hiddenCount);
  await page.evaluate(() => window.refreshReview.setVisible(true));
  assert.equal(await page.evaluate(() => window.slides.length), hiddenCount + 1);
  await action('Black, move 1, e5').click();
  assert.equal(await page.evaluate(() => window.slides.at(-1).to), 'e5');
  await action('Next').click();
  assert.equal(await page.locator('.pc-replay-caption strong').textContent(), '2. Nf3');
  const leftMiss = await page.evaluate(() => window.slides.length);
  await page.waitForTimeout(1300);
  assert.equal(await page.evaluate(() => window.slides.length), leftMiss);

  // Disabled motion keeps the selected branch available as a still position.
  await page.evaluate(() => localStorage.setItem('pocket-chess-move-animation-speed', '0'));
  await action('Black, move 1, e5').click();
  assert.equal(await pause.isVisible(), false);
  await engine.click();
  assert.equal(await board.locator('[data-square="c5"] img').count(), 1);
  assert.equal(await page.evaluate(() => window.slides.length), leftMiss);
  await page.evaluate(() => localStorage.setItem('pocket-chess-move-animation-speed', 'system'));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await action('Black, move 1, e5').click();
  assert.equal(await pause.isVisible(), false);
  assert.equal(await page.evaluate(() => window.slides.length), leftMiss);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await pause.waitFor();
  await page.waitForFunction(count => window.slides.length > count, leftMiss);
  assert.deepEqual(errors, []);
});

test('Show why loops a possible line while the game cursor stays on the Miss and offers still steps', async t => {
  const { page, errors } = await reviewFixture(t, { width: 320, height: 640 });
  const action = name => page.getByRole('button', { name, exact: true });
  const caption = page.locator('.pc-replay-caption strong');
  const steps = page.getByRole('group', { name: 'Possible line' });
  const played = action('Black, move 1, e5');
  const suggested = page.getByRole('button', { name: /^Suggested move/ });
  const selectedStep = () => steps.locator('[aria-pressed="true"]').textContent();
  await page.evaluate(() => {
    localStorage.setItem('pocket-chess-move-animation-speed', '120');
    window.openReview('b');
    window.rate(['miss']);
  });
  await action('Next miss').click();
  assert.equal(await steps.isVisible(), false);
  await action('Show why').click();
  assert.deepEqual(await steps.getByRole('button').allTextContents(), ['1… e5', '2. Nf3', '2… Nc6']);
  assert.equal(await action('Hide why').getAttribute('aria-expanded'), 'true');
  await caption.filter({ hasText: 'Possible line · 2… Nc6' }).waitFor();
  assert.equal(await played.getAttribute('aria-current'), 'step');
  assert.equal(await selectedStep(), '2… Nc6');
  await caption.filter({ hasText: '1… e5' }).waitFor();
  assert.equal(await selectedStep(), '1… e5');

  await action('Pause replay').click();
  await suggested.click();
  assert.deepEqual(await steps.getByRole('button').allTextContents(), ['1… c5', '2. Nf3', '2… d6']);
  await action('2… d6').focus();
  await page.keyboard.press('Space');
  const board = page.locator('.pc-replay-board');
  assert.equal(await selectedStep(), '2… d6');
  for (const square of ['c5', 'f3', 'd6']) assert.equal(await board.locator('[data-square="' + square + '"] img').count(), 1);
  const selectedBoard = await board.getAttribute('aria-label');
  await page.evaluate(() => {
    window.rate([null, 'ok']);
    window.refreshReview.setVisible(false);
    window.refreshReview.setVisible(true);
  });
  await page.waitForTimeout(1250);
  assert.equal(await board.getAttribute('aria-label'), selectedBoard);
  assert.equal(await focused(page), '2… d6');
  assert.equal(await played.getAttribute('aria-current'), 'step');
  await action('Resume replay').click();
  await page.evaluate(() => window.refreshReview.setVisible(false));
  await page.waitForTimeout(1250);
  assert.equal(await selectedStep(), '2… d6');
  await page.evaluate(() => window.refreshReview.setVisible(true));
  await caption.filter({ hasText: 'Suggested move · 1… c5' }).waitFor();
  await action('Hide why').click();
  assert.equal(await steps.isVisible(), false);
  assert.equal(await suggested.getAttribute('aria-pressed'), 'true');
  assert.equal(await caption.textContent(), 'Suggested move · 1… c5');

  // Still line playback works both with the user's Off setting and System default
  // on a reduced-motion device. Historical transport always follows the game.
  for (const speed of ['0', 'system']) {
    await page.evaluate(value => localStorage.setItem('pocket-chess-move-animation-speed', value), speed);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await played.click();
    await action('Show why').click();
    assert.equal(await action('Pause replay').isVisible(), false);
    await action('2… Nc6').click();
    assert.equal(await board.locator('.pc-motion-traveler').count(), 0);
    assert.equal(await caption.textContent(), 'Possible line · 2… Nc6');
    await page.keyboard.press('ArrowRight');
    assert.equal(await caption.textContent(), '2. Nf3');
    assert.equal(await steps.isVisible(), false);
    assert.equal(await action('White, move 2, Nf3').getAttribute('aria-current'), 'step');
  }

  await played.click();
  await action('Show why').click();
  await action('2… Nc6').click();
  await page.evaluate(() => window.rate(['great']));
  assert.equal(await steps.isVisible(), false);
  assert.equal(await action('Show why').isVisible(), false);
  assert.equal(await caption.textContent(), '1… e5');
  assert.equal(await board.evaluate(node => node === document.activeElement), true);
  assert.equal(await played.getAttribute('aria-current'), 'step');
  assert.deepEqual(errors, []);
});

test('Review keeps keyboard focus on a working control when Start, End, Previous or Next runs out', async t => {
  const { page, errors } = await reviewFixture(t, { width: 390, height: 844 });
  const action = name => page.getByRole('button', { name, exact: true });
  const caption = page.locator('.pc-replay-caption strong');
  await page.evaluate(() => window.openReview('w'));
  const press = async (name, key = 'Enter') => {
    await action(name).focus();
    await page.keyboard.press(key);
    await nextFrames(page);
  };

  await press('End');
  assert.equal(await caption.textContent(), '9… c6');
  assert.equal(await focused(page), 'Previous');
  await page.keyboard.press('ArrowLeft');
  assert.equal(await caption.textContent(), '9. O-O');
  await page.keyboard.press('Enter');
  assert.equal(await caption.textContent(), '8… Nb4');

  await press('Start', ' ');
  assert.equal(await caption.textContent(), 'Starting position');
  assert.equal(await focused(page), 'Next');
  await page.keyboard.press('ArrowRight');
  assert.equal(await caption.textContent(), '1. e4');

  // Stepping onto either end with Previous or Next hands focus to the other one.
  await press('Previous');
  assert.equal(await caption.textContent(), 'Starting position');
  assert.equal(await focused(page), 'Next');
  await action('Black, move 9, c6').click();
  await press('Previous');
  await press('Next');
  assert.equal(await caption.textContent(), '9… c6');
  assert.equal(await focused(page), 'Previous');

  // A pointer leaves focus on the control it pressed, so the same hand-off applies.
  await action('Start').click();
  await nextFrames(page);
  assert.equal(await focused(page), 'Next');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  assert.equal(await caption.textContent(), '1… e5');
  assert.deepEqual(errors, []);
});

// For each coordinate that shares a square with a piece: how large it is beside the square,
// and how much of its box lies over the opaque pixels of that piece's artwork.
async function coordinateLabels() {
  const found = [];
  for (const cell of document.querySelectorAll('.pc-replay-square')) {
    const image = cell.querySelector('img');
    const labels = cell.querySelectorAll('.pc-rank, .pc-file');
    if (!image || !labels.length) continue;
    await image.decode();
    const size = 360;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0, size, size);
    const { data } = context.getImageData(0, 0, size, size);
    const art = image.getBoundingClientRect();
    const square = cell.getBoundingClientRect();
    const scale = size / art.width;
    for (const label of labels) {
      const range = document.createRange();
      range.selectNodeContents(label);
      const text = range.getBoundingClientRect();
      const from = (edge, origin) => Math.max(0, Math.floor((edge - origin) * scale));
      const to = (edge, origin) => Math.min(size, Math.ceil((edge - origin) * scale));
      let covered = 0;
      for (let y = from(text.top, art.top); y < to(text.bottom, art.top); y++) {
        for (let x = from(text.left, art.left); x < to(text.right, art.left); x++) {
          if (data[4 * (y * size + x) + 3] >= 40) covered++;
        }
      }
      found.push({
        label: cell.dataset.square + ' ' + label.textContent,
        coveredPercent: Math.round(1000 * covered / (text.width * text.height * scale * scale)) / 10,
        fontPercent: Math.round(1000 * parseFloat(getComputedStyle(label).fontSize) / square.width) / 10,
        // The rank sits in the top left quarter of its square and the file in the bottom right.
        corner: (text.left + text.width / 2 < square.left + square.width / 2 ? 'left' : 'right')
          + ' ' + (text.top + text.height / 2 < square.top + square.height / 2 ? 'top' : 'bottom'),
        rank: label.classList.contains('pc-rank'),
      });
    }
  }
  return found;
}

test('en passant and capture-promotion show the taken piece on the board score sheet and in the saved review', async t => {
  const server = await preview({ logLevel: 'error', preview: { host: '127.0.0.1', port: 0 } });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true, colorScheme: 'light' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const action = name => page.getByRole('button', { name, exact: true });
  const moves = uciMoves('e4 Nf6 e5 d5 exd6 exd6 h4 a5 h5 a4 h6 a3 hxg7 axb2');
  const active = { id: 'captures', playerColor: 'w', level: club, startedAt: 1, moves };
  await page.goto(server.resolvedUrls.local[0] + '#stats');
  await page.locator('#backup-file').setInputFiles({
    name: 'captures.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ format: 'pocket-chess', version: 1, active, games: [] })),
  });
  await page.getByRole('dialog').getByRole('button', { name: 'Import backup' }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await page.locator('#board-tab').click();
  const liveMove = (number, side) => page.locator('#moves .move-row').nth(number - 1).locator(':scope > *').nth(side === 'White' ? 1 : 2);
  const reviewMove = (number, side, san) => action(side + ', move ' + number + ', ' + san);
  const captures = [
    [3, 'White', 'exd6', 'bp', 'black pawn'], // En passant. The destination was empty.
    [3, 'Black', 'exd6', 'wp', 'white pawn'],
    [8, 'White', 'gxh8=Q', 'br', 'black rook'], // The victim is the rook, even as the pawn becomes a queen.
  ];
  async function checkPieces(findMove, set) {
    assert.equal(await findMove(1, 'White', 'e4').locator('img.capture-piece').count(), 0);
    for (const [number, side, san, piece, name] of captures) {
      const move = findMove(number, side, san);
      const icon = move.locator('img.capture-piece');
      await icon.waitFor();
      const filename = set === 'wood' ? piece + '.webp' : set + '/' + piece + '.svg';
      assert.ok((await icon.getAttribute('src')).endsWith('pieces/' + filename), san + ' should show the ' + name);
      await icon.evaluate(image => image.decode());
      if (findMove === liveMove) {
        assert.equal(await move.textContent(), san);
        assert.equal(await icon.getAttribute('alt'), 'Captured ' + name);
      }
      const fits = await move.evaluate((cell, san) => {
        const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
        let label = walker.nextNode();
        while (label && label.textContent.trim() !== san) label = walker.nextNode();
        if (!label) return false;
        const range = document.createRange();
        range.selectNodeContents(label);
        const text = range.getBoundingClientRect();
        const image = cell.querySelector('.capture-piece').getBoundingClientRect();
        const badge = cell.querySelector('.pc-move-rating')?.getBoundingClientRect();
        const button = cell.getBoundingClientRect();
        const boxes = badge ? [text, image, badge] : [text, image];
        const inside = boxes.every(box => box.width > 0 && box.height > 0 && box.left >= button.left - .5
          && box.right <= button.right + .5 && box.top >= button.top - .5 && box.bottom <= button.bottom + .5);
        const apart = (a, b) => a.left >= b.right - .5 || a.right <= b.left + .5 || a.top >= b.bottom - .5 || a.bottom <= b.top + .5;
        return inside && apart(text, image) && text.top < image.bottom && image.top < text.bottom
          && (!badge || (apart(image, badge) && apart(text, badge)));
      }, san);
      assert.ok(fits, side + ' ' + san + ' notation, capture icon and rating must fit together at 320 px');
    }
  }
  // Play the capture-promotion from the actual board and select the new piece.
  await page.locator('#board [data-square="g7"]').tap();
  await page.locator('#board [data-square="h8"]').tap();
  await action('Queen').tap();
  await checkPieces(liveMove, 'classic');
  const fills = selectors => Promise.all(selectors.map(selector =>
    page.locator(selector).first().evaluate(cell => getComputedStyle(cell).backgroundColor)));
  const liveSquares = ['#board .square:not(.dark):not(.last):not(.checked)', '#board .dark:not(.last):not(.checked)'];
  const woodFills = {};
  await page.locator('#game-options').click();
  await page.getByLabel('Piece set').selectOption('wood');
  await page.locator('#close-dialog').click();
  await checkPieces(liveMove, 'wood');
  woodFills.light = await fills(liveSquares);
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.reload();
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  await checkPieces(liveMove, 'wood');
  woodFills.dark = await fills(liveSquares);
  assert.notDeepEqual(woodFills.dark, woodFills.light);
  await page.locator('#game-options').click();
  await page.locator('#resign').click();
  await action('Resign game').click();
  await action('Review game').click();
  await reviewMove(8, 'White', 'gxh8=Q').click();
  assert.equal(await page.locator('.pc-replay-caption strong').textContent(), '8. gxh8=Q');
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme });
    await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, colorScheme);
    await checkPieces(reviewMove, 'wood');
    assert.deepEqual(await fills(['.pc-light-square:not(.pc-last-move)', '.pc-dark-square:not(.pc-last-move)']), woodFills[colorScheme]);
    const [highlight] = await fills(['.pc-replay-board .pc-last-move']);
    const [red, green, blue] = highlight.match(/\d+/g).map(Number);
    assert.ok(green > red && green > blue, 'wood highlights the recorded move in sage green');
    assert.equal(await reviewMove(8, 'White', 'gxh8=Q').locator('.pc-move-rating').count(), 1);
  }
  assert.deepEqual(errors, []);
});

test('Game review in the app: ratings agree with the summary, the list fills a desktop, and narrow or landscape screens stay tidy', async t => {
  const server = await preview({ logLevel: 'error', preview: { host: '127.0.0.1', port: 0 } });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  // The long game started at 01:07 on 21 December 2026 in India, which is still the 20th in UTC.
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: 'Asia/Kolkata', locale: 'en-US' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const startedAt = Date.UTC(2026, 11, 20, 19, 37);
  const games = [{
    id: 'night-game', playerColor: 'w', level: club, moves: uciMoves(line + ' d4 Qd6 a3 Na6 Re1 b5'),
    startedAt, endedAt: startedAt + 600_000, result: 'loss', reason: 'resignation',
  }];
  await page.goto(server.resolvedUrls.local[0] + '#stats');
  await page.locator('#backup-file').setInputFiles({
    name: 'review.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ format: 'pocket-chess', version: 1, active: null, games })),
  });
  await page.getByRole('dialog').getByRole('button', { name: 'Import backup' }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await page.locator('.game-row').getByText('Dec 21, 2026').waitFor();
  await page.locator('[data-review="0"]').click();
  const review = page.locator('.pc-replay-quality');
  await review.locator('.pc-quality-coverage').filter({ hasText: '12 / 12 of your moves analyzed' }).waitFor({ timeout: 60_000 });

  // Every analyzed move shows its rating, and the decisions add up to the summary.
  const marks = await page.locator('.pc-move-rating').allTextContents();
  assert.equal(marks.length, 12);
  assert.deepEqual(marks.filter(text => !['Best', 'Great', 'OK', 'Miss', 'Forced'].includes(text)), []);
  const tally = Object.fromEntries(['best', 'great', 'ok', 'miss'].map(kind => [kind, 0]));
  for (const text of marks) if (text !== 'Forced') tally[text.toLowerCase()]++;
  const summary = (await review.locator('.pc-quality-count').allTextContents()).map(Number);
  assert.deepEqual([tally.best, tally.great, tally.ok, tally.miss], summary);
  const nextMiss = page.getByRole('button', { name: 'Next miss', exact: true });
  assert.equal(await nextMiss.isDisabled(), tally.miss === 0);
  if (tally.miss) {
    await nextMiss.click();
    assert.equal(await page.locator('[aria-current="step"] .pc-move-rating').textContent(), 'Miss');
  }

  // On a desktop the list runs down the column beside the board and summary, inside the dialog.
  const desktop = await page.evaluate(() => {
    const rect = selector => document.querySelector(selector).getBoundingClientRect();
    const dialog = document.querySelector('#dialog');
    const list = rect('.pc-notation'), board = rect('.pc-replay-board'), quality = rect('.pc-replay-quality'), footer = rect('.pc-replay-footer');
    return {
      listHeight: Math.round(list.height), rows: Math.floor(list.height / rect('.pc-move-pair').height),
      besideBoardAndSummary: list.left > board.right && list.top < board.bottom && list.bottom > quality.top,
      footerUnderList: footer.top >= list.bottom && Math.abs(footer.left - list.left) < 1 && Math.abs(footer.bottom - quality.bottom) < 2,
      insideDialog: footer.bottom <= dialog.getBoundingClientRect().bottom && dialog.scrollHeight <= dialog.clientHeight,
    };
  });
  assert.ok(desktop.listHeight >= 320 && desktop.rows >= 7, JSON.stringify(desktop));
  assert.deepEqual([desktop.besideBoardAndSummary, desktop.footerUnderList, desktop.insideDialog], [true, true, true], JSON.stringify(desktop));

  // The exported PGN carries the local start date that Game history shows.
  const queued = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export PGN', exact: true }).click();
  const pgn = await readFile(await (await queued).path(), 'utf8');
  assert.match(pgn, /\[Date "2026\.12\.21"\]/);

  // On every screen the coordinates keep the same share of a square and stay clear of the
  // pieces. In landscape they used to be 11 px on a 27 px square, on top of rooks and knights.
  const tidy = () => page.evaluate(() => {
    const dialog = document.querySelector('#dialog');
    const inside = [...document.querySelectorAll('.pc-move-rating')].every(mark => {
      const box = mark.getBoundingClientRect(), move = mark.parentElement.getBoundingClientRect();
      return box.left >= move.left && box.right <= move.right + .5 && box.top >= move.top && box.bottom <= move.bottom + .5;
    });
    return inside && dialog.scrollWidth <= dialog.clientWidth && document.documentElement.scrollWidth <= innerWidth;
  });
  const startButton = page.getByRole('button', { name: 'Start', exact: true });
  if (!(await startButton.isDisabled())) await startButton.click();
  for (const viewport of [{ width: 740, height: 360 }, { width: 320, height: 640 }, { width: 1280, height: 900 }]) {
    await page.setViewportSize(viewport);
    assert.equal(await tidy(), true, JSON.stringify(viewport));
    const labels = await page.evaluate(coordinateLabels);
    // Ranks 1, 2, 7 and 8 on the a-file, and the eight files along the first rank.
    assert.equal(labels.length, 12, JSON.stringify(viewport));
    for (const label of labels) {
      const context = JSON.stringify({ viewport, ...label });
      assert.ok(label.coveredPercent < 5, context);
      assert.ok(label.fontPercent <= 23, context);
      assert.equal(label.corner, label.rank ? 'left top' : 'right bottom', context);
    }
  }
  assert.deepEqual(errors, []);
});
