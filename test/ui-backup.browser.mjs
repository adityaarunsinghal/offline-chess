// Run with node --test test/ui-backup.browser.mjs after installing Playwright Chromium.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';
import { summarizeGame } from '../src/model.js';
import { backupText, makeArchive, makeReviews } from './archive-fixture.js';
import { waitForHalfMoves } from './support.mjs';

const historyName = /^offline-chess-history-until-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z\.json$/;

async function openStats(t, setup) {
  const cache = await mkdtemp(path.join(tmpdir(), 'offline-chess-backup-'));
  t.after(() => rm(cache, { recursive: true, force: true }));
  const server = await createServer({
    cacheDir: cache, logLevel: 'error', server: { host: '127.0.0.1', port: 0 },
  });
  await server.listen();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 320, height: 568 }, hasTouch: true, isMobile: true });
  if (setup) await context.addInitScript(setup);
  const page = await context.newPage();
  await page.goto(server.resolvedUrls.local[0] + '#stats');
  await page.getByRole('heading', { name: 'Your record' }).waitFor();
  return { page, context, server };
}

async function checkBackupRow(page, labels) {
  const buttons = page.locator('.device-backup-actions button');
  assert.deepEqual((await buttons.allTextContents()).map(label => label.trim()), labels);
  const boxes = await buttons.evaluateAll(nodes => nodes.map(node => {
    const { top, left, right, width, height } = node.getBoundingClientRect();
    const text = document.createRange();
    text.selectNodeContents(node.lastChild);
    const label = text.getBoundingClientRect();
    return { top, left, right, width, height, fits: label.left >= left && label.right <= right };
  }));
  for (const box of boxes) {
    assert.equal(box.top, boxes[0].top, 'Every backup action is on the same row');
    assert.ok(box.width >= 48 && box.height >= 48 && box.fits, 'Each button is readable and tappable');
  }
  assert.ok(boxes.at(-1).right <= page.viewportSize().width, 'The row fits the phone');
}

test('a valid backup can immediately follow a corrupt file and round-trip through the device record', async t => {
  const { page, context, server } = await openStats(t, () => {
    Object.defineProperty(navigator, 'canShare', { value: () => false });
  });
  assert.equal(await page.getByRole('button', { name: 'Share history' }).count(), 0);
  const history = page.locator('.stats-card').filter({ has: page.getByRole('heading', { name: 'Game history' }) });
  assert.equal(await history.locator('.section-head span').count(), 0);
  await history.getByText('Finish a game to review its moves and result.').waitFor();
  await checkBackupRow(page, ['Export', 'Import']);
  await page.getByText(/For Google Drive, upload the exported file/).waitFor();
  await page.locator('#backup-file').setInputFiles({
    name: 'broken.json', mimeType: 'application/json', buffer: Buffer.from('{'),
  });
  await page.getByRole('alert').filter({ hasText: /^Could not import/ }).waitFor();

  const level = { id: 'casual', name: 'Casual', rating: 850 };
  const backup = {
    format: 'pocket-chess', version: 1,
    active: { id: 'restored-game', playerColor: 'w', level, moves: ['e2e4', 'e7e5'], startedAt: 100 },
    games: [{
      id: 'finished-game', playerColor: 'w', level, moves: ['d2d4', 'd7d5'],
      startedAt: 1, endedAt: 9, result: 'loss', reason: 'resignation',
    }],
  };
  await page.evaluate(json => {
    // A mobile picker can return while the previous dialog's close event is queued.
    // Wait for that real event before returning the file text to make the race deterministic.
    const oldClose = new Promise(resolve => document.querySelector('dialog').addEventListener('close', resolve, { once: true }));
    const validFile = new File([json], 'valid.json', { type: 'application/json' });
    validFile.text = async () => { await oldClose; return json; };
    const selection = new DataTransfer();
    selection.items.add(validFile);
    const input = document.querySelector('#backup-file');
    document.querySelector('#close-dialog').click();
    input.files = selection.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, JSON.stringify(backup));

  await page.getByRole('heading', { name: 'Replace device record?' }).waitFor({ timeout: 4000 });
  const copy = page.locator('#dialog-body .dialog-copy').first();
  const advice = ' Your practice rating will be recalculated from the imported games. To keep your current games, cancel and export a backup first.';
  assert.equal(await copy.textContent(), 'This file contains 1 finished game and one unfinished game. Importing it replaces your current game.' + advice);
  await page.getByRole('dialog').getByRole('button', { name: 'Import backup' }).tap();
  await page.getByText('Loss vs Casual', { exact: true }).waitFor();
  const downloadEvent = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export backup' }).tap();
  const download = await downloadEvent;
  assert.match(download.suggestedFilename(), historyName);
  assert.deepEqual(JSON.parse(await readFile(await download.path(), 'utf8')), backup);

  const empty = { format: 'pocket-chess', version: 1, games: [], active: null };
  const chooseEmpty = () => page.locator('#backup-file').setInputFiles({
    name: 'empty.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(empty)),
  });
  await chooseEmpty();
  await page.getByRole('heading', { name: 'Replace device record?' }).waitFor();
  assert.equal(await copy.textContent(), 'This file contains 0 finished games. Importing it replaces 1 finished game and your current game on this device.' + advice);
  const other = await context.newPage();
  await other.goto(server.resolvedUrls.local[0] + '#board');
  await other.locator('[data-square="g1"]').click();
  await other.locator('[data-square="f3"]').click();
  await waitForHalfMoves(other, 4);
  await page.getByRole('dialog').getByRole('button', { name: 'Import backup' }).tap();
  const conflict = page.getByRole('alert').filter({ hasText: 'Your games changed' });
  await conflict.waitFor();
  assert.equal(await conflict.textContent(), 'Your games changed after you chose this file. Nothing was imported. Cancel, then choose the file again.');
  await page.getByRole('button', { name: 'Cancel' }).tap();
  await waitForHalfMoves(other, 4);

  await other.locator('#game-options').click();
  await other.locator('#resign').click();
  await other.getByRole('dialog').getByRole('button', { name: 'Resign game' }).click();
  await other.locator('dialog[data-kind="game-end"][open]').waitFor();
  await page.getByText('2 games', { exact: true }).waitFor();
  await chooseEmpty();
  await page.getByRole('heading', { name: 'Replace device record?' }).waitFor();
  assert.equal(await copy.textContent(), 'This file contains 0 finished games. Importing it replaces 2 finished games on this device.' + advice);
  await page.getByRole('dialog').getByRole('button', { name: 'Import backup' }).tap();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await page.getByRole('link', { name: 'Board', exact: true }).tap();
  await page.reload();
  await page.getByRole('heading', { name: 'Start a game' }).waitFor();
  await chooseEmpty();
  await page.getByRole('heading', { name: 'Replace device record?' }).waitFor();
  assert.equal(await copy.textContent(), 'This file contains 0 finished games.');
});

// More games than fit on the first page, an unfinished position, time samples, and a
// summary made on an earlier device all travel through the same file.
async function importHistory(page) {
  const games = makeArchive(8, { maxPlies: 16 });
  games[0] = summarizeGame(games[0], makeReviews(games).get(games[0].id));
  games[1].activeMs = 1250;
  const active = { id: 'unfinished', playerColor: 'w', level: games[0].level, moves: ['e2e4', 'e7e5'], startedAt: 17, activeMs: 970 };
  const text = backupText(games, active);
  await page.locator('#backup-file').setInputFiles({
    name: 'earlier-device.json', mimeType: 'application/json', buffer: Buffer.from(text),
  });
  await page.getByRole('dialog').getByRole('button', { name: 'Import backup' }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  return JSON.parse(text);
}

test('Android shares the entire history offline, reports the handoff, and can save the same file after a chooser error', async t => {
  const { page, context } = await openStats(t, () => {
    window.handoffs = [];
    window.PocketChessAndroid = {
      shareHistory(filename, text) { window.handoffs.push({ filename, text }); },
      saveFile(filename, mime, text) { window.handoffs.push({ filename, mime, text }); },
    };
  });
  await checkBackupRow(page, ['Export', 'Share', 'Import']);
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  await checkBackupRow(page, ['Export', 'Share', 'Import']);
  await page.evaluate(() => { document.documentElement.style.removeProperty('font-size'); });
  const expected = await importHistory(page);
  await context.setOffline(true);
  const share = page.getByRole('button', { name: 'Share history' });
  const save = page.getByRole('button', { name: 'Export backup' });
  const result = (name, status) => page.evaluate(([name, status]) => {
    window.dispatchEvent(new CustomEvent('pocketchess-' + name, { detail: { status } }));
  }, [name, status]);
  await page.getByText(/tap Share, then choose Drive/).waitFor();
  await share.tap();
  await page.waitForFunction(() => window.handoffs.length === 1);
  assert.equal(await save.isDisabled(), true);
  assert.equal(await share.isDisabled(), true);
  await page.evaluate(() => document.getElementById('share-history').click());
  assert.equal(await page.evaluate(() => window.handoffs.length), 1);
  const shared = await page.evaluate(() => window.handoffs[0]);
  assert.match(shared.filename, historyName);
  assert.deepEqual(JSON.parse(shared.text), expected);
  await result('share', 'opened');
  await page.getByText('Share menu opened. Finish saving in the app you choose.').waitFor();
  await share.tap();
  await page.waitForFunction(() => window.handoffs.length === 2);
  await result('share', 'error');
  await page.getByText('Could not share your history. Use Export backup to save the file.').waitFor();

  await save.tap();
  await page.waitForFunction(() => window.handoffs.length === 3);
  await result('export', 'cancelled');
  await page.getByText('Export canceled.').waitFor();
  await save.tap();
  await page.waitForFunction(() => window.handoffs.length === 4);
  await result('export', 'saved');
  await page.getByText('Backup saved.').waitFor();
  const saved = await page.evaluate(() => window.handoffs.at(-1));
  assert.match(saved.filename, historyName);
  assert.notEqual(saved.filename, shared.filename);
  assert.equal(saved.mime, 'application/json');
  assert.equal(saved.text, shared.text);
});

test('browser file sharing supports cancellation, retry and download when the receiving app is unavailable', async t => {
  const { page } = await openStats(t, () => {
    Object.defineProperty(navigator, 'canShare', { value: ({ files }) => files?.length === 1 && files[0].type === 'application/json' });
    Object.defineProperty(navigator, 'share', { value: async ({ files }) => {
      if (!navigator.userActivation.isActive) throw new DOMException('User activation required', 'NotAllowedError');
      if (window.shareError) throw new DOMException('Share interrupted', window.shareError);
      window.sharedFile = { name: files[0].name, text: await files[0].text() };
    } });
  });
  const expected = await importHistory(page);
  const share = page.getByRole('button', { name: 'Share history' });
  await page.evaluate(() => { window.shareError = 'AbortError'; });
  await share.tap();
  await page.getByText('Sharing canceled.').waitFor();
  await page.evaluate(() => { window.shareError = 'NotAllowedError'; });
  await share.tap();
  await page.getByText('Could not share your history. Use Export backup to save the file.').waitFor();
  await page.evaluate(() => { window.shareError = null; });
  await share.tap();
  await page.getByText('History shared. Check the receiving app for your file.').waitFor();
  const shared = await page.evaluate(() => window.sharedFile);
  assert.match(shared.name, historyName);
  assert.deepEqual(JSON.parse(shared.text), expected);
  const downloadEvent = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export backup' }).tap();
  const download = await downloadEvent;
  assert.match(download.suggestedFilename(), historyName);
  assert.notEqual(download.suggestedFilename(), shared.name);
  assert.equal(await readFile(await download.path(), 'utf8'), shared.text);
});
