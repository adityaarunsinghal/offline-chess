// Run with node --test test/ui-backup.browser.mjs after installing Playwright Chromium.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';

test('a valid backup can immediately follow a corrupt file and round-trip through the device record', async t => {
  const cache = await mkdtemp(path.join(tmpdir(), 'offline-chess-backup-'));
  t.after(() => rm(cache, { recursive: true, force: true }));
  const server = await createServer({
    cacheDir: cache, logLevel: 'error', server: { host: '127.0.0.1', port: 0 },
  });
  await server.listen();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 568 }, hasTouch: true, isMobile: true });
  await page.goto(server.resolvedUrls.local[0] + '#stats');
  await page.getByRole('heading', { name: 'Your record' }).waitFor();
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
  await page.getByRole('dialog').getByRole('button', { name: 'Import backup' }).tap();
  await page.getByText('Loss vs Casual', { exact: true }).waitFor();
  const downloadEvent = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export backup' }).tap();
  const download = await downloadEvent;
  assert.deepEqual(JSON.parse(await readFile(await download.path(), 'utf8')), backup);

  const empty = { format: 'pocket-chess', version: 1, games: [], active: null };
  await page.locator('#backup-file').setInputFiles({
    name: 'empty.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(empty)),
  });
  await page.getByRole('dialog').getByRole('button', { name: 'Import backup' }).tap();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await page.getByRole('link', { name: 'Board', exact: true }).tap();
  await page.reload();
  await page.getByRole('heading', { name: 'Start a game' }).waitFor();
});
