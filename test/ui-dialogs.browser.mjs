// Run after npm run build. Dialog focus, Back and history, and recovery from a failed import.
import assert from 'node:assert/strict';
import { mkdtemp, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { chromium } from '@playwright/test';
import { preview } from 'vite';
import { MAX_BACKUP_BYTES } from '../src/model.js';
import { waitForHalfMoves } from './support.mjs';

const beginner = { id: 'beginner', name: 'Beginner', rating: 450 };
const foolsMate = ['f2f3', 'e7e5', 'g2g4', 'd8h4'];
const beforePromotion = ['h2h4', 'd7d5', 'h4h5', 'b8d7', 'h5h6', 'd7f6', 'h6g7', 'e8d7', 'h1h6', 'f6e8'];
// The same script the Android activity runs for the system Back button.
const androidBack = `(() => { const d = document.querySelector('dialog[open]');
  if (!d) return false;
  if (d.dispatchEvent(new Event('cancel',{cancelable:true}))) d.close();
  return true; })()`;

let browser, server;
before(async () => {
  server = await preview({ logLevel: 'error', preview: { host: '127.0.0.1', port: 0 } });
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  await server?.close();
});

async function openBoard(t, { viewport = { width: 412, height: 915 }, delay = '0' } = {}) {
  const page = await browser.newPage({ viewport });
  t.after(() => page.close());
  await page.addInitScript(delay => {
    localStorage.setItem('pocket-chess-bot-move-delay', delay);
    localStorage.setItem('pocket-chess-move-animation-speed', '0');
    // Count every time a chosen file's contents are read.
    window.fileReads = 0;
    const read = Blob.prototype.text;
    Blob.prototype.text = function () { window.fileReads++; return read.call(this); };
  }, delay);
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator('#board [data-square="e2"]').waitFor();
  return page;
}

function backupFile(backup, name = 'games.json') {
  return {
    name, mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ format: 'pocket-chess', version: 1, active: null, games: [], ...backup })),
  };
}

async function importBackup(page, backup) {
  await page.locator('#stats-tab').click();
  await page.getByRole('heading', { name: 'Your record' }).waitFor();
  await page.locator('#backup-file').setInputFiles(backupFile(backup));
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
/** What has the keyboard: an id, or the control's own words. */
const focused = page => page.evaluate(() => {
  const node = document.activeElement;
  return node.id || node.textContent.trim() || node.tagName;
});

test('every dialog opens on its first choice, Enter promotes to a queen, and Escape or Android Back still close it', async t => {
  const page = await openBoard(t);
  const dialog = page.locator('#dialog');
  const opens = async (name, start, expected) => {
    await start();
    await page.getByRole('dialog', { name }).waitFor();
    assert.equal(await focused(page), expected, name);
    assert.equal(await page.evaluate(() => Boolean(document.activeElement.closest('#dialog-body'))), true, name + ' starts on the close control');
  };

  await opens('New game', () => page.locator('#new-game').click(), 'level');
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  await opens('Game options', () => page.locator('#game-options').click(), 'piece-style');
  // A question that ends or replaces a game starts on Cancel, so Enter cannot lose anything.
  await opens('Resign this game?', () => page.locator('#resign').click(), 'keep-current');
  assert.equal(await page.evaluate(androidBack), true);
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(androidBack), false);
  await opens('Settings', () => page.locator('#app-menu').click(), 'bot-move-delay');
  await opens('Privacy policy', () => page.getByRole('button', { name: 'Privacy policy' }).click(), 'Back to Settings');
  await page.keyboard.press('Enter');
  await page.getByRole('dialog', { name: 'Settings' }).waitFor();
  assert.equal(await focused(page), 'Privacy policy');
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });

  // Enter on the promotion picker takes the queen instead of cancelling.
  await importBackup(page, { active: { id: 'promote', playerColor: 'w', level: beginner, moves: beforePromotion, startedAt: Date.now() - 4000 }, games: lostGames(2) });
  await page.locator('#board-tab').click();
  await square(page, 'g7').click();
  await opens('Promote your pawn', () => square(page, 'f8').click(), 'Queen');
  await page.keyboard.press('Enter');
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await square(page, 'f8').getAttribute('data-piece'), 'wq');
  await waitForHalfMoves(page, 12);

  // The result modal starts on its main action.
  await page.locator('#game-options').click();
  await page.locator('#resign').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Resign game' }).click();
  await page.getByRole('dialog', { name: 'You lost' }).waitFor();
  assert.equal(await focused(page), 'Play again');
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });

  // Dialogs that Stats fills in start inside their own content too.
  await page.locator('#stats-tab').click();
  await opens('Game review', () => page.getByRole('button', { name: 'Review' }).first().click(), 'Next');
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  for (const [name, control] of [['Activity', '#activity'], ['Trends', '#open-trends']]) {
    await page.locator(control).click();
    await page.getByRole('dialog', { name }).waitFor();
    assert.equal(await page.evaluate(() => Boolean(document.activeElement.closest('#dialog-body'))), true, name + ' starts on the close control');
    assert.equal(await page.evaluate(androidBack), true);
    await dialog.waitFor({ state: 'hidden' });
  }
});

test('switching between Board and Stats leaves one step of history, so one Back leaves the app', async t => {
  const page = await openBoard(t);
  const start = await page.evaluate(() => history.length);
  for (let trip = 0; trip < 4; trip++) {
    await page.locator('#stats-tab').click();
    await page.getByRole('heading', { name: 'Your record' }).waitFor();
    assert.equal(await page.locator('#stats-tab').getAttribute('aria-current'), 'page');
    await page.locator('#board-tab').click();
    await page.locator('#board').waitFor();
    assert.equal(await page.locator('#board-tab').getAttribute('aria-current'), 'page');
  }
  await page.locator('#stats-tab').click();
  await page.getByRole('heading', { name: 'Your record' }).waitFor();
  await page.locator('.brand').click();
  await page.locator('#board').waitFor();
  assert.equal(new URL(page.url()).hash, '#board');
  await page.locator('#stats-tab').click();
  await page.getByRole('heading', { name: 'Your record' }).waitFor();
  assert.equal(await page.evaluate(() => history.length), start);

  // Android Back closes an open dialog first and leaves the page where it is.
  await page.locator('#app-menu').click();
  await page.getByRole('dialog', { name: 'Settings' }).waitFor();
  assert.equal(await page.evaluate(androidBack), true);
  await page.locator('#dialog').waitFor({ state: 'hidden' });
  assert.equal(new URL(page.url()).hash, '#stats');
  assert.equal(await page.evaluate(androidBack), false);
  // With nothing open, a single Back goes to whatever came before the app.
  await page.goBack();
  assert.equal(page.url(), 'about:blank');
});

test('game history shows three games per page, newest first, and keeps the keyboard on the pager', async t => {
  const page = await openBoard(t);
  const games = lostGames(8).map((game, index) => ({
    ...game, level: { ...game.level, name: 'Opponent ' + (index + 1) },
  }));
  await importBackup(page, { games });
  const newestFirst = games.map(game => 'Loss vs ' + game.level.name).reverse();
  const visibleGames = () => page.locator('.game-row strong').allTextContents();
  const position = () => page.locator('.archive-pager span').textContent();
  assert.deepEqual(await visibleGames(), newestFirst.slice(0, 3));
  const method = page.locator('#stats-quality .pc-quality-method');
  await method.locator('summary').click();
  await page.locator('#next-history').focus();
  await page.keyboard.press('Enter');
  assert.deepEqual([await position(), await focused(page)], ['2 / 3', 'next-history']);
  assert.deepEqual(await visibleGames(), newestFirst.slice(3, 6));
  assert.equal(await method.evaluate(node => node.open), true);
  // Older runs out on the last page, so the keyboard moves to Newer instead of the page body.
  await page.keyboard.press('Enter');
  assert.deepEqual([await position(), await focused(page)], ['3 / 3', 'prev-history']);
  assert.deepEqual(await visibleGames(), newestFirst.slice(6));
  assert.equal(await page.locator('#next-history').isDisabled(), true);
  await page.keyboard.press('Enter');
  assert.deepEqual([await position(), await focused(page)], ['2 / 3', 'prev-history']);
  await page.keyboard.press('Enter');
  assert.deepEqual([await position(), await focused(page)], ['1 / 3', 'next-history']);
  assert.equal(await page.locator('#prev-history').isDisabled(), true);

  await page.keyboard.press('Enter');
  await importBackup(page, { games: games.slice(0, 3) });
  assert.deepEqual(await visibleGames(), newestFirst.slice(-3));
  assert.equal(await page.locator('.archive-pager').count(), 0);
});

test('a file that is not a backup can be swapped for another or dismissed, and its reason is shown as text', async t => {
  const page = await openBoard(t, { viewport: { width: 320, height: 640 } });
  await page.locator('#stats-tab').click();
  await page.getByRole('heading', { name: 'Your record' }).waitFor();
  const problem = page.getByRole('alert');
  const another = page.getByRole('button', { name: 'Choose another file' });

  await page.locator('#backup-file').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('shopping list') });
  await problem.filter({ hasText: /^Could not import/ }).waitFor();
  assert.equal(await focused(page), 'choose-another');
  assert.deepEqual(await page.locator('#dialog-body button').allTextContents(), ['Close', 'Choose another file']);
  assert.equal(await page.locator('.dialog-error').count(), 0);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);

  // Whatever the reason says is text, never markup.
  await page.evaluate(() => {
    const file = new File(['{}'], 'odd.json', { type: 'application/json' });
    file.text = async () => { throw new Error('Could not import this backup. <img id="injected" src="x"><b>bold</b>'); };
    const selection = new DataTransfer();
    selection.items.add(file);
    const input = document.querySelector('#backup-file');
    input.files = selection.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await problem.filter({ hasText: '<b>bold</b>' }).waitFor();
  assert.equal(await problem.textContent(), 'Could not import this backup. <img id="injected" src="x"><b>bold</b>');
  assert.equal(await page.locator('#injected, [role=alert] *').count(), 0);

  // Choose another file opens the picker again, and a good file carries on from there.
  const picker = page.waitForEvent('filechooser');
  await another.click();
  await (await picker).setFiles(backupFile({ games: lostGames(1) }));
  await page.getByRole('dialog', { name: 'Replace device record?' }).waitFor();
  assert.equal(await focused(page), 'keep-current');
  await page.keyboard.press('Enter');
  await page.locator('#dialog').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('.game-row').count(), 0);

  await page.locator('#backup-file').setInputFiles({ name: 'broken.json', mimeType: 'application/json', buffer: Buffer.from('{') });
  await problem.filter({ hasText: /^Could not import/ }).waitFor();
  await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();
  await page.locator('#dialog').waitFor({ state: 'hidden' });
});

test('a file over the size limit is refused before any of it is read', async t => {
  const folder = await mkdtemp(path.join(tmpdir(), 'offline-chess-oversize-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const tooBig = path.join(folder, 'too-big.json');
  const atLimit = path.join(folder, 'at-limit.json');
  for (const [file, size] of [[tooBig, MAX_BACKUP_BYTES + 1], [atLimit, MAX_BACKUP_BYTES]]) {
    await writeFile(file, '');
    await truncate(file, size);
  }
  const page = await openBoard(t);
  await page.locator('#stats-tab').click();
  await page.getByRole('heading', { name: 'Your record' }).waitFor();
  const problem = page.getByRole('alert');

  await page.locator('#backup-file').setInputFiles(tooBig);
  await problem.filter({ hasText: /^Could not import/ }).waitFor();
  assert.match(await problem.textContent(), /larger than 50 MB/);
  assert.equal(await page.evaluate(() => window.fileReads), 0);
  await page.getByRole('button', { name: 'Choose another file' }).waitFor();

  // One byte less is within the limit, so that file is read and judged by its contents.
  await page.locator('#backup-file').setInputFiles(atLimit);
  await page.waitForFunction(() => window.fileReads === 1);
  await problem.filter({ hasText: /^Could not import/ }).waitFor();
  assert.doesNotMatch(await problem.textContent(), /larger than/);
});
