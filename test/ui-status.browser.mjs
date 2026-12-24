// Run after npm run build. What the board says: one announcement per reply, plain words,
// and stored values shown only as text and numbers.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium } from '@playwright/test';
import { preview } from 'vite';
import { waitForHalfMoves } from './support.mjs';

const beginner = { id: 'beginner', name: 'Beginner', rating: 450 };
const foolsMate = ['f2f3', 'e7e5', 'g2g4', 'd8h4'];

let browser, server;
before(async () => {
  server = await preview({ logLevel: 'error', preview: { host: '127.0.0.1', port: 0 } });
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  await server?.close();
});

async function openBoard(t, { delay = '0' } = {}) {
  const page = await browser.newPage({ viewport: { width: 412, height: 915 } });
  t.after(() => page.close());
  await page.addInitScript(delay => {
    localStorage.setItem('pocket-chess-bot-move-delay', delay);
    localStorage.setItem('pocket-chess-move-animation-speed', '0');
  }, delay);
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator('#board [data-square="e2"]').waitFor();
  return page;
}

async function importBackup(page, backup) {
  await page.locator('#stats-tab').click();
  await page.getByRole('heading', { name: 'Your record' }).waitFor();
  await page.locator('#backup-file').setInputFiles({
    name: 'games.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ format: 'pocket-chess', version: 1, active: null, games: [], ...backup })),
  });
  await page.getByRole('dialog').getByRole('button', { name: 'Import backup' }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
}

function lostGames(count) {
  return Array.from({ length: count }, (_, i) => ({
    id: 'lost-' + i, playerColor: 'w', level: beginner, moves: foolsMate,
    startedAt: 1_700_000_000_000 + i * 60_000, endedAt: 1_700_000_030_000 + i * 60_000, result: 'loss', reason: 'checkmate',
  }));
}

const square = (page, name) => page.locator('#board [data-square="' + name + '"]');

test('the bot’s reply is announced once together with the turn, and nothing else on the board is a live region', async t => {
  const page = await openBoard(t, { delay: '250' });
  assert.equal(await page.locator('#match-title').getAttribute('aria-live'), null);
  assert.deepEqual(await page.locator('#play [aria-live], #play [role=status], #play [role=alert]').evaluateAll(nodes =>
    nodes.map(node => [node.id, node.getAttribute('aria-live'), node.getAttribute('aria-atomic')])), [['match-announcer', 'polite', 'true']]);
  await page.evaluate(() => {
    window.announced = [];
    const region = document.querySelector('#match-announcer');
    new MutationObserver(() => window.announced.push(region.textContent)).observe(region, { childList: true, characterData: true, subtree: true });
  });
  assert.equal(await page.locator('#match-announcer').textContent(), 'Your move');

  await square(page, 'c1').click();
  assert.equal(await page.locator('#match-guidance').textContent(), 'This piece has no legal moves. Choose another.');
  const bishop = 'White bishop on c1 has no legal moves. Choose another piece.';
  assert.equal(await page.locator('#match-announcer').textContent(), bishop);
  await square(page, 'c1').press('Escape');
  await square(page, 'c1').press('Enter');
  assert.deepEqual(await page.evaluate(() => window.announced.filter(Boolean)), [bishop, bishop]);

  await square(page, 'e2').click();
  await square(page, 'e4').click();
  await waitForHalfMoves(page, 2);
  const reply = await page.locator('#moves .move-row span').nth(2).textContent();
  const turns = [bishop, bishop, 'Opponent to move', `Beginner played ${reply}. Your move.`];
  assert.deepEqual(await page.evaluate(() => window.announced.filter(Boolean)), turns);
  assert.equal(await page.locator('#match-guidance').textContent(), `Beginner played ${reply}.`);
  assert.equal(await page.locator('#match-title').textContent(), 'Your move');

  // Switching to a movable piece and clearing it do not replay the opponent's move.
  await square(page, 'a1').click();
  await page.locator('#match-guidance').filter({ hasText: 'no legal moves' }).waitFor();
  const rook = 'White rook on a1 has no legal moves. Choose another piece.';
  assert.equal(await page.locator('#match-announcer').textContent(), rook);
  await square(page, 'g1').click();
  await page.locator('#match-guidance').filter({ hasText: 'your knight' }).waitFor();
  await square(page, 'g1').press('Escape');
  assert.equal(await page.locator('#match-guidance').textContent(), `Beginner played ${reply}.`);
  assert.deepEqual(await page.evaluate(() => window.announced.filter(Boolean)), [...turns, rook]);

  // A checking reply is spoken with the check, even though the hint explains how to answer it.
  await importBackup(page, { active: { id: 'check', playerColor: 'w', level: beginner, moves: ['e2e4', 'e7e5', 'd2d3', 'f8b4'], startedAt: 1 } });
  await page.locator('#board-tab').click();
  await page.getByRole('heading', { name: 'You’re in check' }).waitFor();
  assert.equal(await page.locator('#match-announcer').textContent(), 'Beginner played Bb4+. You’re in check.');
  assert.equal(await page.locator('#match-guidance').textContent(), 'Move the king, block the check, or capture the attacker.');

  await importBackup(page, { active: { id: 'black', playerColor: 'b', level: beginner, moves: ['e2e4'], startedAt: 1 } });
  await page.locator('#board-tab').click();
  await square(page, 'c8').click();
  assert.equal(await page.locator('#match-announcer').textContent(), 'Black bishop on c8 has no legal moves. Choose another piece.');
});

test('the shell uses plain words, one minus sign, and install guidance that fits any browser', async t => {
  const page = await openBoard(t);
  await square(page, 'e2').click();
  await square(page, 'e4').click();
  await waitForHalfMoves(page, 2);
  assert.equal(await page.locator('#move-count').textContent(), '1 move');
  await square(page, 'd2').click();
  await square(page, 'd4').click();
  await waitForHalfMoves(page, 4);
  assert.equal(await page.locator('#move-count').textContent(), '2 moves');
  assert.doesNotMatch(await page.locator('#play').innerText(), /\bpl(y|ies)\b/i);

  await page.locator('#app-menu').click();
  const guidance = await page.locator('#install-controls .field-note').filter({ hasText: 'browser’s menu' }).textContent();
  assert.match(guidance, /browser’s menu/);
  assert.doesNotMatch(guidance, /Android|Chrome/);
  await page.locator('#close-dialog').click();

  // Two losses to Beginner from 1200: the first costs rating, written with a real minus sign.
  await importBackup(page, { games: lostGames(2) });
  const rows = await page.locator('.game-row small').allTextContents();
  assert.equal(rows.length, 2);
  for (const row of rows) assert.match(row, /Rating \d+ \(−\d+\)$/);
  const card = await page.locator('.stats-card').filter({ hasText: 'Device backup' }).innerText();
  assert.doesNotMatch(card, /JSON/);
  assert.match(card, /current game and all saved games, with all available moves, in a dated file/);
  await page.locator('#board-tab').click();
  await page.getByRole('heading', { name: 'You lost' }).waitFor();
  const shown = rows[0].match(/Rating (\d+ \(−\d+\))$/)[1];
  assert.equal(await page.locator('#match-guidance').textContent(), 'Checkmate. Your rating is ' + shown + '.');
});

test('a tampered saved game shows as text and numbers in the player strips, never as markup', async t => {
  const page = await openBoard(t, { delay: '5000' });
  await page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('pocket-chess');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise((resolve, reject) => {
      const tx = db.transaction('session', 'readwrite');
      tx.objectStore('session').put({
        revision: 50, archiveRevision: 0,
        active: {
          id: 'tampered', startedAt: 1, moves: [],
          playerColor: 'w"><img id="injected-side" src="x',
          level: { id: 'beginner', name: 'Beginner', rating: '<img id="injected-rating" src="x">' },
        },
      }, 'current');
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  });
  await page.reload();
  await page.locator('.seat img').first().waitFor();
  assert.equal(await page.locator('#injected-side, #injected-rating').count(), 0);
  const strips = await page.locator('.seat').evaluateAll(seats => seats.map(seat => ({
    side: seat.dataset.side,
    images: [...seat.querySelectorAll('img')].map(img => new URL(img.src).pathname),
    words: seat.querySelector('.identity').textContent,
  })));
  assert.deepEqual(strips, [
    { side: 'b', images: ['/pieces/classic/bn.svg'], words: 'BeginnerBot · ~NaN' },
    { side: 'w', images: ['/pieces/classic/wk.svg'], words: 'YouRating 1200' },
  ]);
});
