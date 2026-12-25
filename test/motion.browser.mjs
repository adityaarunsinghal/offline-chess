import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';
import { withoutBotDelay } from './support.mjs';

let browser, server, cache;
before(async () => {
  cache = await mkdtemp(path.join(tmpdir(), 'offline-chess-motion-'));
  server = await createServer({ cacheDir: cache, logLevel: 'error', server: { host: '127.0.0.1', port: 0 } });
  await server.listen();
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  await server?.close();
  if (cache) await rm(cache, { recursive: true, force: true });
});

async function openPage(t, route) {
  const page = await browser.newPage({ viewport: { width: 320, height: 640 }, hasTouch: true });
  t.after(() => page.close());
  await withoutBotDelay(page);
  await page.addInitScript(() => {
    localStorage.setItem('pocket-chess-move-animation-speed', '450');
    // Freeze the real browser effects so assertions sample an exact frame on any machine.
    const nativeAnimate = Element.prototype.animate;
    Element.prototype.animate = function (frames, timing) {
      const animation = nativeAnimate.call(this, frames, timing);
      if (this.closest('#board, .pc-replay-board')) {
        animation.pause();
        animation.currentTime = 0;
      }
      return animation;
    };
  });
  await page.goto(server.resolvedUrls.local[0] + route);
  return page;
}

async function travelers(board, fraction = 0) {
  return board.evaluate((node, fraction) => {
    const center = element => {
      const rect = element.getBoundingClientRect();
      return [rect.left + rect.width / 2, rect.top + rect.height / 2];
    };
    for (const animation of node.getAnimations({ subtree: true })) {
      animation.currentTime = animation.effect.getTiming().duration * fraction;
    }
    const squares = [...node.querySelectorAll('[data-square]')];
    return [...node.querySelectorAll('img.pc-motion-traveler')].map(piece => {
      const [x, y] = center(piece);
      const at = squares.find(square => {
        const [file, rank] = center(square);
        return Math.abs(x - file) < .5 && Math.abs(y - rank) < .5;
      });
      return { from: at?.dataset.square, to: piece.parentElement.dataset.square, x, y };
    });
  }, fraction);
}

async function paths(board) {
  return (await travelers(board)).map(({ from, to }) => from + to).sort();
}

test('live moves follow the grid, allow input during a rapid reply, and stop on navigation', async t => {
  const page = await openPage(t, '#board');
  const board = page.locator('#board');
  const cell = square => board.locator('[data-square="' + square + '"]');
  await page.getByRole('heading', { name: 'Your move' }).waitFor();
  const pawn = await cell('e2').locator('img').elementHandle();
  const badge = await page.locator('#bottom-seat .token img').elementHandle();
  assert.deepEqual(await paths(board), []);
  await cell('e2').tap();
  await cell('e4').tap();
  await page.waitForFunction(() => document.querySelectorAll('#board img.pc-motion-traveler').length === 2);
  const moving = await travelers(board);
  const white = moving.find(piece => piece.to === 'e4');
  const black = moving.find(piece => piece.to !== 'e4');
  assert.equal(white.from, 'e2');
  assert.equal(await cell('e4').locator('img').evaluate((image, before) => image === before, pawn), true);
  assert.equal(await page.locator('#bottom-seat .token img').evaluate((image, before) => image === before, badge), true);
  assert.equal(await cell(black.from).getAttribute('data-piece'), '');
  assert.match(await cell(black.to).getAttribute('data-piece'), /^b/);
  const halfway = (await travelers(board, .5)).find(piece => piece.to === 'e4');
  assert.ok(halfway.y < white.y && halfway.y > (await cell('e4').boundingBox()).y);

  await cell('d2').tap();
  assert.equal(await cell('d2').getAttribute('aria-pressed'), 'true');
  await page.locator('#game-options').tap();
  assert.deepEqual(await paths(board), []);
  await page.locator('#flip-board').tap();
  assert.equal(await board.locator('.square').first().getAttribute('data-square'), 'h1');
  await page.reload();
  await page.getByRole('heading', { name: 'Your move' }).waitFor();
  assert.deepEqual(await paths(board), []);
  await page.evaluate(() => localStorage.setItem('pocket-chess-bot-move-delay', '5000'));
  await cell('d2').tap();
  await cell('d4').tap();
  await cell('d4').locator('.pc-motion-traveler').waitFor();
  const [flippedStart] = await travelers(board);
  const [flippedMid] = await travelers(board, .5);
  assert.equal(flippedStart.from + flippedStart.to, 'd2d4');
  assert.ok(flippedMid.y > flippedStart.y);
  await page.locator('#stats-tab').tap();
  await page.getByRole('heading', { name: 'Your record' }).waitFor();
  assert.equal(await board.locator('.pc-motion-traveler, .pc-motion-ghost').count(), 0);
});

test('live Undo rewinds a recapture in order and accepts another Undo or a new move mid-rewind', async t => {
  const page = await openPage(t, '#stats');
  const active = {
    id: 'recapture', playerColor: 'w', level: { id: 'casual', name: 'Casual', rating: 850 },
    moves: ['g1f3', 'g8f6', 'e2e4', 'd7d5', 'e4d5', 'd8d5'], startedAt: 1,
  };
  await page.locator('#backup-file').setInputFiles({
    name: 'recapture.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ format: 'pocket-chess', version: 1, active, games: [] })),
  });
  await page.getByRole('dialog').getByRole('button', { name: 'Import backup' }).tap();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await page.locator('#board-tab').tap();
  const board = page.locator('#board');
  const cell = square => board.locator('[data-square="' + square + '"]');
  const finish = () => board.evaluate(node => node.getAnimations({ subtree: true }).forEach(animation => animation.finish()));
  const queen = await cell('d5').locator('img').elementHandle();
  await page.locator('#undo-turn').tap();
  await cell('d8').locator('.pc-motion-traveler').waitFor();
  assert.equal(await cell('d8').locator('img').evaluate((image, before) => image === before, queen), true);
  assert.deepEqual(await paths(board), ['d5d8']);
  assert.equal(await cell('d5').getAttribute('data-piece'), 'wp');
  assert.equal(await cell('d5').locator('img').evaluate(node => getComputedStyle(node).opacity), '0');
  assert.equal(await page.locator('#move-count').textContent(), '2 moves');
  await finish();
  await cell('e4').locator('.pc-motion-traveler').waitFor();
  assert.deepEqual(await paths(board), ['d5e4']);
  assert.equal(await cell('d5').getAttribute('data-piece'), 'bp');
  assert.equal(await cell('d5').locator('img').evaluate(node => getComputedStyle(node).opacity), '0');
  await finish();
  await board.locator('.pc-motion-traveler').waitFor({ state: 'detached' });
  assert.equal(await cell('d5').locator('img').evaluate(node => getComputedStyle(node).opacity), '1');

  await page.locator('#undo-turn').tap();
  await cell('d7').locator('.pc-motion-traveler').waitFor();
  assert.deepEqual(await paths(board), ['d5d7']);
  await page.locator('#undo-turn').tap();
  await cell('g8').locator('.pc-motion-traveler').waitFor();
  assert.deepEqual(await paths(board), ['f6g8']);
  await cell('g1').tap();
  assert.equal(await cell('g1').getAttribute('aria-pressed'), 'true');
  assert.equal(await cell('g1').getAttribute('data-piece'), 'wn');
  assert.deepEqual(await paths(board), []);
  await page.evaluate(() => localStorage.setItem('pocket-chess-bot-move-delay', '5000'));
  await cell('h3').tap();
  await cell('h3').locator('.pc-motion-traveler').waitFor();
  await page.locator('#undo-turn').tap();
  await cell('g1').locator('.pc-motion-traveler').waitFor();
  assert.deepEqual(await paths(board), ['h3g1']);
  await page.locator('#app-menu').tap();
  assert.deepEqual(await paths(board), []);
  await page.locator('#close-dialog').tap();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(() => localStorage.setItem('pocket-chess-move-animation-speed', 'system'));
  await cell('d2').tap();
  await cell('d4').tap();
  await cell('d4').locator('img').waitFor();
  await page.locator('#undo-turn').tap();
  await cell('d2').locator('img').waitFor();
  assert.deepEqual(await paths(board), []);
});

test('forward and backward replay handle castling, captures, en passant and the promotion picker', async t => {
  const page = await openPage(t, '#stats');
  const level = { id: 'casual', name: 'Casual', rating: 850 };
  const lines = [
    ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'g8f6', 'e1g1'],
    ['g2g3', 'd7d5', 'f1g2', 'b8c6', 'd2d3', 'c8f5', 'g1h3', 'd8d7', 'e2e3', 'e8c8'],
    ['e2e4', 'a7a6', 'e4e5', 'd7d5', 'e5d6'],
    ['a2a4', 'h7h5', 'a4a5', 'h5h4', 'a5a6', 'h4h3', 'a6b7', 'h3g2', 'b7a8n'],
  ];
  const games = lines.map((moves, i) => ({
    id: 'review-' + i, playerColor: i % 2 ? 'b' : 'w', level, moves,
    startedAt: 1, endedAt: 2, result: 'loss', reason: 'resignation',
  }));
  const active = { id: 'promotion', playerColor: 'w', level, moves: lines[3].slice(0, -1), startedAt: 3 };
  await page.locator('#backup-file').setInputFiles({
    name: 'motion.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ format: 'pocket-chess', version: 1, active, games })),
  });
  await page.getByRole('dialog').getByRole('button', { name: 'Import backup' }).tap();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  async function openReview(index) {
    const action = page.locator('[data-review="' + index + '"]');
    if (!await action.count()) {
      await page.getByRole('button', { name: index === 0 ? 'Older' : 'Newer', exact: true }).tap();
    }
    await action.tap();
  }
  const board = page.locator('.pc-replay-board');
  const expected = [['e1g1', 'h1f1'], ['a8d8', 'e8c8'], ['e5d6'], ['b7a8']];
  for (const [i, line] of lines.entries()) {
    await openReview(i);
    assert.deepEqual(await paths(board), []);
    // A direct jump replays a known miss. Read the rating at the time of the click,
    // since the review worker may still be grading this row in the background.
    const jumpedToMiss = await page.locator('.pc-move-choice').nth(line.length - 2).evaluate(button => {
      const miss = Boolean(button.querySelector('[data-rating="miss"]'));
      button.click();
      return miss;
    });
    assert.deepEqual(await paths(board), jumpedToMiss ? [line.at(-2).slice(0, 4)] : []);
    await page.getByRole('button', { name: 'Next', exact: true }).tap();
    assert.deepEqual(await paths(board), expected[i]);
    if (i >= 2) {
      const capture = board.locator('.pc-motion-ghost:not(.pc-motion-traveler)');
      const capturedOn = i === 2 ? 'd5' : 'a8';
      assert.equal(await capture.evaluate(node => node.parentElement.dataset.square), capturedOn);
      assert.equal(await capture.evaluate(node => getComputedStyle(node).opacity), '1');
      await travelers(board, .9);
      assert.equal(await capture.evaluate(node => getComputedStyle(node).opacity), '0');
    }
    await page.getByRole('button', { name: 'Previous', exact: true }).tap();
    assert.deepEqual(await paths(board), expected[i].map(path => path.slice(2) + path.slice(0, 2)).sort());
    if (i === 3) {
      const rook = board.locator('[data-square="a8"] img');
      assert.equal(await rook.evaluate(node => getComputedStyle(node).opacity), '0');
      await travelers(board, .75);
      assert.equal(await rook.evaluate(node => getComputedStyle(node).opacity), '1');
    }
    await board.evaluate(node => node.getAnimations({ subtree: true }).forEach(animation => animation.finish()));
    await board.locator('.pc-motion-traveler, .pc-motion-ghost').first().waitFor({ state: 'detached' });
    await page.locator('#close-dialog').tap();
  }

  // Resuming the imported board snaps to its position. Committing the underpromotion slides the pawn.
  const live = page.locator('#board');
  await page.evaluate(() => localStorage.setItem('pocket-chess-bot-move-delay', '5000'));
  await page.locator('#board-tab').tap();
  assert.deepEqual(await paths(live), []);
  await live.locator('[data-square="b7"]').tap();
  await live.locator('[data-square="a8"]').tap();
  await page.locator('[data-promote="n"]').tap();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  const knight = live.locator('[data-square="a8"] img');
  const pawn = live.locator('.pc-motion-ghost.pc-motion-traveler');
  assert.deepEqual(await paths(live), ['b7a8']);
  assert.match(await pawn.evaluate(node => node.style.backgroundImage), /wp\.svg/);
  assert.equal(await knight.evaluate(node => getComputedStyle(node).opacity), '0');
  await travelers(live, .92);
  assert.ok(Number(await knight.evaluate(node => getComputedStyle(node).opacity)) > .5);
  await live.evaluate(node => node.getAnimations({ subtree: true }).forEach(animation => animation.finish()));
  await pawn.waitFor({ state: 'detached' });
  assert.equal(await knight.evaluate(node => getComputedStyle(node).opacity), '1');
  assert.match(await knight.getAttribute('src'), /wn\.svg$/);

  await page.locator('#undo-turn').tap();
  await live.locator('[data-square="b7"] .pc-motion-traveler').first().waitFor();
  assert.deepEqual(await paths(live), ['a8b7']);
  assert.match(await live.locator('.pc-motion-ghost.pc-motion-traveler').evaluate(node => node.style.backgroundImage), /wn\.svg/);
  assert.match(await live.locator('[data-square="a8"] img').getAttribute('src'), /br\.svg$/);
  await live.evaluate(node => node.getAnimations({ subtree: true }).forEach(animation => animation.finish()));
  await live.locator('.pc-motion-traveler, .pc-motion-ghost').first().waitFor({ state: 'detached' });
  assert.match(await live.locator('[data-square="b7"] img').getAttribute('src'), /wp\.svg$/);

  await page.locator('#stats-tab').tap();
  await openReview(0);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(() => localStorage.setItem('pocket-chess-move-animation-speed', 'system'));
  await page.getByRole('button', { name: 'Next', exact: true }).tap();
  assert.deepEqual(await paths(board), []);
  await page.evaluate(() => localStorage.setItem('pocket-chess-move-animation-speed', '120'));
  await page.getByRole('button', { name: 'Next', exact: true }).tap();
  assert.deepEqual(await paths(board), ['e7e5']);
  assert.equal(await board.evaluate(node => node.getAnimations({ subtree: true })[0].effect.getTiming().duration), 120);
  await page.evaluate(() => localStorage.setItem('pocket-chess-move-animation-speed', '0'));
  await page.getByRole('button', { name: 'Next', exact: true }).tap();
  assert.deepEqual(await paths(board), []);
});
