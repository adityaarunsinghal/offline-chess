import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from '@playwright/test';
import { preview } from 'vite';
import { QUALITY_VERSION } from '../src/quality-engine.js';

async function statsPage(t) {
  const server = await preview({ logLevel: 'error', preview: { host: '127.0.0.1', port: 0 } });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 568 }, locale: 'en-US' });
  await page.goto(server.resolvedUrls.local[0] + '#stats');
  return page;
}

async function importGames(page, games) {
  await page.locator('#backup-file').setInputFiles({
    name: 'history.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ format: 'pocket-chess', version: 4, active: null, games })),
  });
  await page.getByRole('dialog').getByRole('button', { name: 'Import backup' }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
}

const club = { id: 'club', name: 'Club', rating: 1250 };
const expert = { id: 'expert', name: 'Expert', rating: 1700 };

test('Stats renders the remembered Trends data as a line, including isolated observations and measured zero', async t => {
  const page = await statsPage(t);
  const card = page.locator('#stats-trend-preview');
  const heading = page.locator('#stats-trend-title');
  const dialog = page.getByRole('dialog');
  const open = () => page.getByRole('button', { name: 'Trends', exact: true }).click();
  const close = async () => {
    await page.locator('#close-dialog').click();
    await dialog.waitFor({ state: 'hidden' });
  };
  const statistic = dialog.getByLabel('Statistic', { exact: true });
  const button = name => dialog.getByRole('button', { name, exact: true });
  await heading.waitFor();
  assert.equal(await heading.textContent(), 'Rating history');
  assert.equal(await card.getByRole('img').count(), 0);
  await open();
  assert.equal(await dialog.getByLabel('Show opponent colors').isVisible(), false);
  assert.equal(await dialog.locator('.pc-trend-definition').isVisible(), false);
  await close();

  const noon = new Date();
  noon.setDate(noon.getDate() - 1);
  noon.setHours(12, 0, 0, 0);
  const games = Array.from({ length: 12 }, (_, i) => {
    const earlier = i === 5 || i === 7;
    const time = +noon + i * 1000;
    return {
      id: 'g' + i, startedAt: time, endedAt: time, level: i % 2 ? expert : club,
      playerColor: 'w', plies: 7, opening: ['e2e4'], reason: 'resignation', result: 'loss',
      review: earlier ? { method: 'garbo-review-3-adaptive4-lines-win10', best: 1, good: 1, miss: 0, forced: 2 }
        : { method: QUALITY_VERSION, best: i === 11 ? 2 : 1, great: i === 11 ? 0 : 1, ok: 1, miss: 0, forced: 1 },
    };
  });
  await importGames(page, games);
  await card.getByRole('img', { name: /Practice rating by date/ }).waitFor();
  await open();
  await statistic.selectOption('great');
  await button('Game number').click();
  await button('Last 10').click();
  assert.equal(await dialog.locator('.pc-trend-value').textContent(), '0 moves');
  await close();
  await card.getByRole('img', { name: /Great moves by game number, Game 12, 0 moves/ }).waitFor();
  assert.equal(await heading.textContent(), 'Great moves');
  assert.deepEqual(await card.locator('.pc-trend-dates span').allTextContents(), ['Game 3', 'Game 12']);
  assert.equal(await card.locator('.pc-trend-dot').count(), 8);
  assert.equal(await card.locator('line').count(), 5);
  assert.equal(await card.locator('rect').count(), 0);
  assert.deepEqual(await card.locator('.pc-trend-key li').allTextContents(), ['Club', 'Expert']);

  await open();
  await dialog.getByText('Game filters', { exact: true }).click();
  await dialog.getByLabel('Opponent', { exact: true }).selectOption('club');
  await close();
  await card.getByText('Game number · Last 10 · Club', { exact: true }).waitFor();
  assert.equal(await card.locator('.pc-trend-dot').count(), 5);
  assert.equal(await card.locator('line').count(), 0);
  assert.equal(await card.locator('.pc-trend-key').count(), 0);

  await page.reload();
  await card.getByText('Game number · Last 10 · Club', { exact: true }).waitFor();
  await open();
  assert.equal(await statistic.inputValue(), 'great');
  assert.equal(await button('Last 10').getAttribute('aria-pressed'), 'true');
  assert.equal(await dialog.getByLabel('Opponent', { exact: true }).inputValue(), 'club');
  await dialog.getByLabel('Opponent', { exact: true }).selectOption('');
  await button('Date').click();
  await button('All time').click();
  await statistic.selectOption('greatRate');
  await dialog.getByLabel('Show opponent colors').uncheck();
  assert.equal(await dialog.locator('.pc-trend-value').textContent(), '30%');
  await close();
  await card.getByRole('img', { name: /Great move rate by date, .*30%/ }).waitFor();
  assert.equal(await card.locator('.pc-trend-key').count(), 0);
  assert.equal(await heading.textContent(), 'Great move rate');
});

test('a visible Stats preview picks up newly analyzed moves without reopening Trends', async t => {
  const page = await statsPage(t);
  await page.getByRole('button', { name: 'Trends', exact: true }).click();
  await page.getByLabel('Statistic', { exact: true }).selectOption('coverage');
  await page.locator('#close-dialog').click();
  const time = Date.now();
  await importGames(page, [{
    id: 'fresh', startedAt: time, endedAt: time, level: club, playerColor: 'w',
    reason: 'resignation', result: 'loss', moves: ['e2e4', 'e7e5', 'g1f3'],
  }]);
  await page.locator('#stats-trend-preview').getByRole('img', { name: /Analysis coverage by date, .*100%/ }).waitFor();
});
