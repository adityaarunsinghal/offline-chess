// Run with node --test test/insights.browser.mjs after npx playwright install chromium.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { chromium } from '@playwright/test';
import { Chess } from 'chess.js';
import { createServer } from 'vite';

test('narrow-screen activity, legal replay positions, notation, and portable PGN', async t => {
  const cache = await mkdtemp(path.join(tmpdir(), 'offline-chess-insights-'));
  t.after(() => rm(cache, { recursive: true, force: true }));
  const server = await createServer({
    configFile: false, cacheDir: cache, logLevel: 'error',
    server: { host: '127.0.0.1', port: 0 },
  });
  await server.listen();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 640 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/insights-fixture', route => route.fulfill({
    contentType: 'text/html',
    body: '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><main id="root"></main>',
  }));
  await page.goto(server.resolvedUrls.local[0] + 'insights-fixture');
  await page.evaluate(async () => {
    await import('/src/insights.css');
    const { renderActivity, renderReplay } = await import('/src/insights.js');
    const level = { name: 'Casual', id: 'casual', rating: 850 };
    const make = (playerColor, moves, days = 0) => {
      const endedAt = Date.now() - days * 86_400_000;
      return {
        id: 'local-replay', playerColor, moves, level, startedAt: endedAt - 1000,
        endedAt, result: 'loss', reason: 'resignation',
      };
    };
    const games = [
      make('w', ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'g8f6', 'e1g1']),
      make('b', ['a2a4', 'h7h5', 'a4a5', 'h5h4', 'a5a6', 'h4h3', 'a6b7', 'h3g2', 'b7a8n']),
      make('w', ['e2e4', 'a7a6', 'e4e5', 'd7d5', 'e5d6'], 15),
    ];
    window.openReplay = index => {
      const woodPiece = (color, type) => '/pieces/' + color + type + '.webp';
      renderReplay(document.querySelector('#root'), games[index], index === 1 ? woodPiece : undefined);
    };
    const update = renderActivity(document.querySelector('#root'), { games });
    window.updateActivity = () => update({ games: [...games, make('w', [], 15)] });
  });
  const action = name => page.getByRole('button', { name, exact: true });
  const pieceAt = square => page.locator('[data-square="' + square + '"] img').getAttribute('src');
  const caption = page.locator('.pc-replay-caption strong');
  const total = page.locator('.pc-activity-metrics dd').first();
  assert.equal(await total.textContent(), '2');
  await action('30 days').click();
  assert.equal(await total.textContent(), '3');
  assert.equal(await page.locator('.pc-opening-list li').count(), 1);
  assert.equal(await page.locator('.pc-weekdays li').count(), 7);
  await page.evaluate(() => window.updateActivity());
  assert.equal(await action('30 days').getAttribute('aria-pressed'), 'true');
  assert.equal(await total.textContent(), '4');
  await action('All time').click();
  assert.equal(await total.textContent(), '4');

  await page.evaluate(() => window.openReplay(0));
  assert.equal(await page.locator('.pc-replay-square').count(), 64);
  assert.equal(await page.locator('.pc-replay-square').first().getAttribute('data-square'), 'a8');
  assert.equal(await action('Previous').isDisabled(), true);
  await action('Next').click();
  assert.equal(await caption.textContent(), '1. e4');
  await action('End').click();
  assert.equal(await caption.textContent(), '4. O-O');
  assert.match(await pieceAt('g1'), /classic\/wk.svg$/);
  assert.match(await pieceAt('f1'), /classic\/wr.svg$/);
  await action('Previous').click();
  assert.match(await pieceAt('e1'), /classic\/wk.svg$/);
  await action('White, move 1, e4').click();
  assert.equal(await page.locator('[aria-current="step"]').textContent(), 'e4');
  await page.keyboard.press('ArrowRight');
  assert.equal(await caption.textContent(), '1… e5');

  await page.evaluate(() => window.openReplay(1));
  assert.equal(await page.locator('.pc-replay-square').first().getAttribute('data-square'), 'h1');
  await action('End').click();
  assert.match(await pieceAt('a8'), /wn.webp$/);
  assert.equal(await caption.textContent(), '5. bxa8=N');
  const queued = page.waitForEvent('download');
  await action('Export PGN').click();
  const download = await queued;
  const roundtrip = new Chess();
  roundtrip.loadPgn(await readFile(await download.path(), 'utf8'));
  assert.equal(roundtrip.history().at(-1), 'bxa8=N');
  assert.equal(roundtrip.getHeaders().Result, '1-0');
  assert.equal(download.suggestedFilename(), 'offline-chess-local-replay.pgn');

  await page.evaluate(() => window.openReplay(2));
  await action('End').click();
  assert.match(await pieceAt('d6'), /classic\/wp.svg$/);
  assert.equal(await page.locator('[data-square="d5"] img').count(), 0);
  assert.equal(await caption.textContent(), '3. exd6');
  await page.evaluate(() => {
    window.PocketChessAndroid = {
      saveFile(filename, mime, text) {
        window.saved = { filename, mime, text };
        window.dispatchEvent(new CustomEvent('pocketchess-export', { detail: { status: 'saved' } }));
      },
    };
  });
  await action('Export PGN').click();
  assert.equal(await page.getByRole('status').textContent(), 'PGN saved.');
  assert.match((await page.evaluate(() => window.saved)).text, /exd6/);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.deepEqual(errors, []);
});
