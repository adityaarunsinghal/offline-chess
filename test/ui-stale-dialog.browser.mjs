// Run after npm run build. Resign and New game must act on the position as it stands when
// their button is pressed, even if it changed after the dialog opened.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium } from '@playwright/test';
import { preview } from 'vite';
import { waitForHalfMoves, withoutBotDelay } from './support.mjs';

let browser, server;
before(async () => {
  server = await preview({ logLevel: 'error', preview: { host: '127.0.0.1', port: 0 } });
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  await server?.close();
});

async function openBoard(t, context) {
  const page = await (context ?? browser).newPage(context ? undefined : { viewport: { width: 360, height: 800 }, hasTouch: true, isMobile: true });
  t.after(() => page.close());
  await withoutBotDelay(page);
  await page.addInitScript(() => {
    localStorage.setItem('pocket-chess-move-animation-speed', '0');
    // Press a control at the moment the bot's reply is being written, as a tap during the
    // save would. The dialog it opens sees the position from before that reply.
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, key) {
      const tap = window.tapDuringSave;
      if (tap && this.name === 'session' && value.active?.moves.length === tap.moves) {
        window.tapDuringSave = null;
        document.querySelector(tap.control).click();
      }
      return put.call(this, value, key);
    };
  });
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator('#board [data-square="e2"]').waitFor();
  return page;
}

async function move(page, from, to) {
  await page.locator('#board [data-square="' + from + '"]').click();
  await page.locator('#board [data-square="' + to + '"]').click();
}

function saved(page) {
  return page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('pocket-chess');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      const read = (store, method, key) => new Promise((resolve, reject) => {
        const request = db.transaction(store).objectStore(store)[method](key);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const session = await read('session', 'get', 'current');
      const games = await read('archive', 'getAll');
      return { active: session.active, games };
    } finally {
      db.close();
    }
  });
}

test('Resign opened during the bot’s save resigns the position the reply produced', async t => {
  const page = await openBoard(t);
  await page.evaluate(() => { window.tapDuringSave = { control: '#game-options', moves: 2 }; });
  await move(page, 'e2', 'e4');
  await page.getByRole('dialog', { name: 'Game options' }).waitFor();
  // The reply landed after the dialog opened.
  await waitForHalfMoves(page, 2);
  const before = await saved(page);
  assert.equal(before.active.moves.length, 2);

  await page.locator('#resign').click();
  await page.getByRole('dialog', { name: 'Resign this game?' }).getByRole('button', { name: 'Resign game' }).click();
  await page.getByRole('dialog', { name: 'You lost' }).waitFor();
  assert.equal(await page.locator('.dialog-error').count(), 0);
  const { active, games } = await saved(page);
  assert.equal(active, null);
  assert.deepEqual([games.length, games[0].id, games[0].reason, games[0].moves.length],
    [1, before.active.id, 'resignation', 2]);
});

test('New game opened during the bot’s save replaces the game on the first press', async t => {
  const page = await openBoard(t);
  await page.evaluate(() => { window.tapDuringSave = { control: '#new-game', moves: 2 }; });
  await move(page, 'd2', 'd4');
  const dialog = page.getByRole('dialog');
  await page.getByRole('dialog', { name: 'New game' }).waitFor();
  await waitForHalfMoves(page, 2);
  const before = await saved(page);
  assert.equal(before.active.moves.length, 2);

  await dialog.getByRole('button', { name: 'Start game' }).click();
  await page.getByRole('dialog', { name: 'Replace this game?' }).getByRole('button', { name: 'Replace game' }).click();
  await dialog.waitFor({ state: 'hidden' });
  const { active, games } = await saved(page);
  assert.notEqual(active.id, before.active.id);
  assert.deepEqual([active.moves.length, games.length], [0, 0]);
  assert.equal(await page.locator('#move-count').textContent(), '');
  assert.equal(await page.locator('#match-title').textContent(), 'Your move');
});

test('a game that another tab moved on, ended or replaced is resigned as it stands or left alone', async t => {
  const context = await browser.newContext({ viewport: { width: 360, height: 800 } });
  t.after(() => context.close());
  const first = await openBoard(t, context);
  await move(first, 'e2', 'e4');
  await waitForHalfMoves(first, 2);
  await first.locator('#game-options').click();
  await first.locator('#resign').click();
  const question = first.getByRole('dialog', { name: 'Resign this game?' });
  await question.waitFor();

  // The second tab plays on in the same game while the question waits.
  const second = await openBoard(t, context);
  await move(second, 'd2', 'd4');
  await waitForHalfMoves(second, 4);
  const moved = await saved(second);
  assert.equal(moved.active.moves.length, 4);
  await waitForHalfMoves(first, 4);
  await question.getByRole('button', { name: 'Resign game' }).click();
  await first.getByRole('dialog', { name: 'You lost' }).waitFor();
  let record = await saved(first);
  assert.deepEqual([record.active, record.games.length, record.games[0].moves.length], [null, 1, 4]);
  await first.getByRole('dialog').getByRole('button', { name: 'Play again' }).click();
  await first.getByRole('dialog').waitFor({ state: 'hidden' });

  // A question about a game that is gone closes itself and changes nothing.
  await move(first, 'g1', 'f3');
  await waitForHalfMoves(first, 2);
  const doomed = (await saved(first)).active.id;
  await first.locator('#new-game').click();
  await first.getByRole('dialog').getByRole('button', { name: 'Start game' }).click();
  const replace = first.getByRole('dialog', { name: 'Replace this game?' });
  await replace.waitFor();
  await second.locator('#new-game').click();
  await second.getByRole('dialog').getByRole('button', { name: 'Start game' }).click();
  await second.getByRole('dialog', { name: 'Replace this game?' }).getByRole('button', { name: 'Replace game' }).click();
  await second.getByRole('dialog').waitFor({ state: 'hidden' });
  await move(second, 'c2', 'c4');
  await waitForHalfMoves(second, 2);
  const theirs = (await saved(second)).active;
  assert.notEqual(theirs.id, doomed);
  await first.waitForFunction(() => document.querySelector('#moves .move-row span:nth-child(2)')?.textContent === 'c4');
  await replace.getByRole('button', { name: 'Replace game' }).click();
  await first.getByRole('dialog').waitFor({ state: 'hidden' });
  await first.locator('#notice').filter({ hasText: 'changed' }).waitFor();
  record = await saved(first);
  assert.deepEqual([record.active.id, record.active.moves.length], [theirs.id, 2]);
});

test('Play again from an old result card keeps a new game another tab has already started', async t => {
  const context = await browser.newContext();
  t.after(() => context.close());
  const first = await openBoard(t, context);
  const second = await openBoard(t, context);
  await first.locator('#game-options').click();
  await first.locator('#resign').click();
  await first.getByRole('dialog').getByRole('button', { name: 'Resign game' }).click();
  const result = first.getByRole('dialog', { name: 'You lost' });
  await result.waitFor();
  await second.getByRole('heading', { name: 'You lost' }).waitFor();
  await second.locator('#new-game').click();
  await second.getByRole('button', { name: 'Start game' }).click();
  await second.getByRole('heading', { name: 'Your move' }).waitFor();
  await move(second, 'e2', 'e4');
  await waitForHalfMoves(second, 2);
  await waitForHalfMoves(first, 2);
  const before = await saved(second);

  await result.getByRole('button', { name: 'Play again' }).click();
  await result.waitFor({ state: 'hidden' });
  await first.locator('#notice').filter({ hasText: 'game on the board changed' }).waitFor();
  assert.deepEqual(await saved(first), before);
});
