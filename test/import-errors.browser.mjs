// Run with node --test test/import-errors.browser.mjs after npm run build and npx playwright install chromium.
import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from '@playwright/test';
import { preview } from 'vite';

const club = { id: 'club', name: 'Club', rating: 1250 };

test('choosing a PGN, a cut-off file or an edited backup explains the problem in plain words', async t => {
  const server = await preview({ logLevel: 'error', preview: { host: '127.0.0.1', port: 0 } });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 568 } });
  await page.goto(server.resolvedUrls.local[0] + '#stats');
  await page.getByRole('heading', { name: 'Your record' }).waitFor();
  const backup = {
    format: 'pocket-chess', version: 1, active: null,
    games: [{ id: 'edited', playerColor: 'w', level: club, moves: ['e2e5'], startedAt: 1, endedAt: 2, result: 'loss', reason: 'resignation' }],
  };
  const notABackup = 'Could not import this backup. This is not an Offline Chess backup. Choose the .json file saved by Device backup → Export.';
  const files = [
    ['game.pgn', '[Event "Offline Chess practice"]\n[Site "Local"]\n\n1. e4 e5 *\n', notABackup],
    ['cut-off.json', JSON.stringify(backup).slice(0, 60), notABackup],
    ['edited.json', JSON.stringify(backup),
      'Could not import this backup. A game in this backup contains an illegal move. Choose a backup file that has not been edited.'],
  ];
  for (const [name, text, message] of files) {
    await page.locator('#backup-file').setInputFiles({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(text) });
    const alert = page.getByRole('alert').filter({ hasText: 'Could not import this backup.' });
    await alert.waitFor();
    assert.equal(await alert.textContent(), message);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.locator('#close-dialog').click();
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
  }
  assert.equal(await page.getByText('Finish a game to review its moves and result.').count(), 1);
});
