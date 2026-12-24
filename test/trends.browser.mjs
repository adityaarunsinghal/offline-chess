import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { chromium } from '@playwright/test';
import { createServer, preview } from 'vite';

// Chromium drops focus from a disabled control when it next renders, not when it is disabled.
const nextFrames = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const focused = page => page.evaluate(() => {
  const node = document.activeElement;
  return node === document.body ? 'page body' : (node.getAttribute('aria-label') ?? node.textContent);
});

test('Trends opens from Stats, exposes dates, and fits archived names and controls on a phone', async t => {
  const server = await preview({ logLevel: 'error', preview: { host: '127.0.0.1', port: 0 } });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const level = { id: 'historical-club', name: 'Former Tournament Practice Opponent With An Extended Historical Display Name', rating: 1250 };
  const yesterday = new Date(); yesterday.setDate(yesterday.getDate() - 1);
  const earlier = new Date(); earlier.setDate(earlier.getDate() - 10);
  function make(id, endedAt, moves, playerColor = 'w') {
    return { id, endedAt: +endedAt, startedAt: +endedAt, level, moves, playerColor, result: 'loss', reason: 'resignation' };
  }
  const records = [make('first', earlier, ['e2e4']), make('second', yesterday, ['e2e4', 'c7c5'], 'b'), make('third', new Date(), ['e2e4'])];
  await page.goto(server.resolvedUrls.local[0] + '#stats');
  const trendsButton = page.getByRole('button', { name: 'Trends', exact: true });
  await trendsButton.tap();
  await page.getByText('No completed games yet', { exact: true }).waitFor();
  const statistic = page.getByLabel('Statistic', { exact: true });
  assert.equal(await statistic.locator('option[value="goodRate"]').count(), 0);
  for (const saved of ['good', 'goodRate']) {
    await page.evaluate(metric => localStorage.setItem('pocket-chess-trend-statistic', metric), saved);
    await page.reload();
    await trendsButton.tap();
    assert.equal(await statistic.inputValue(), saved);
    assert.match(await page.locator('.pc-trend-selected').first().textContent(), /Good.*\(older\)/);
  }
  await statistic.selectOption('greatRate');
  assert.equal(await statistic.locator('option[value="goodRate"]').count(), 0);
  await page.reload();
  await trendsButton.tap();
  assert.equal(await statistic.inputValue(), 'greatRate');
  await statistic.selectOption('rating');
  await page.locator('#close-dialog').tap();
  await page.locator('#backup-file').setInputFiles({
    name: 'trends-fixture.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ format: 'pocket-chess', version: 1, active: null, games: records })),
  });
  await page.getByRole('dialog').getByRole('button', { name: 'Import backup' }).tap();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await trendsButton.tap();
  assert.equal(await statistic.inputValue(), 'rating');
  await page.getByRole('button', { name: '7 days', exact: true }).tap();
  const plot = page.getByRole('slider');
  const readout = page.locator('.pc-trend-value');
  await plot.focus();
  await page.keyboard.press('Home');
  assert.equal(await plot.getAttribute('aria-valuenow'), '1');
  await page.keyboard.press('ArrowRight');
  assert.equal(await plot.getAttribute('aria-valuenow'), '2');
  await page.getByRole('button', { name: 'Next date' }).tap();
  assert.equal(await plot.getAttribute('aria-valuenow'), '3');
  await statistic.selectOption('losses');
  await page.getByRole('button', { name: 'All time', exact: true }).tap();
  assert.equal(await readout.textContent(), '1 loss');
  const plotRect = await plot.boundingBox();
  await page.touchscreen.tap(plotRect.x + 3, plotRect.y + 4);
  assert.equal(await plot.getAttribute('aria-valuenow'), '1');
  await page.getByText('Game filters', { exact: true }).tap();
  // Scroll the checkbox behind the sticky title, then reach it backwards from the plot.
  await plot.focus();
  const colors = page.getByRole('checkbox', { name: 'Show opponent colors' });
  await colors.evaluate(input => {
    const dialog = input.closest('dialog');
    const header = dialog.querySelector('.dialog-head').getBoundingClientRect();
    dialog.scrollTop += input.getBoundingClientRect().top - header.top - header.height / 2;
  });
  const checkboxVisible = () => colors.evaluate(input => {
    const box = input.getBoundingClientRect();
    const title = input.closest('dialog').querySelector('.dialog-head').getBoundingClientRect();
    return box.top >= title.bottom && document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) === input;
  });
  assert.equal(await checkboxVisible(), false);
  await page.keyboard.press('Shift+Tab');
  assert.equal(await colors.evaluate(input => input === document.activeElement), true);
  assert.equal(await checkboxVisible(), true);
  const filter = name => page.getByLabel(name, { exact: true });
  await filter('Your color').selectOption('b');
  await filter('Opening').selectOption('e2e4 c7c5');
  await filter('Opponent').selectOption(level.id);
  await filter('Weekday').selectOption(String(yesterday.getDay()));
  assert.equal(await page.locator('.pc-trend-scope').textContent(), 'Daily · 1 game');
  await statistic.selectOption('scoreRate');
  assert.equal(await readout.textContent(), '0%');
  await page.reload();
  await trendsButton.tap();
  assert.equal(await statistic.inputValue(), 'scoreRate');
  assert.equal(await page.getByRole('button', { name: 'All time' }).getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('.pc-trend-scope').textContent(), 'Daily · 1 game');
  assert.equal(await page.locator('.pc-trend-filters').evaluate(node => node.open), true);
  assert.equal(await filter('Your color').inputValue(), 'b');
  assert.equal(await filter('Opening').inputValue(), 'e2e4 c7c5');
  assert.equal(await filter('Opponent').inputValue(), level.id);
  assert.equal(await filter('Weekday').inputValue(), String(yesterday.getDay()));

  // Measure the wrapped display text, the control that owns the native popup,
  // and its actual arrow gutter under both Android system appearance settings.
  await page.getByRole('button', { name: 'Game number', exact: true }).tap();
  for (const viewport of [{ width: 320, height: 568 }, { width: 640, height: 320 }]) {
    await page.setViewportSize(viewport);
    for (const colorScheme of ['dark', 'light']) {
      await page.emulateMedia({ colorScheme });
      await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, colorScheme);
      for (const control of await page.locator('.pc-trends select').all()) {
        await control.evaluate(select => {
          const longest = [...select.options].sort((a, b) => b.text.length - a.text.length)[0];
          select.value = longest.value;
          select.dispatchEvent(new Event('change', { bubbles: true }));
        });
        const geometry = await control.evaluate(select => {
          const style = getComputedStyle(select);
          const label = select.nextElementSibling;
          const range = document.createRange(); range.selectNodeContents(label);
          const rect = select.getBoundingClientRect();
          return {
            height: rect.height, labelHeight: label.getBoundingClientRect().height, appearance: style.appearance,
            arrow: style.backgroundImage, position: style.backgroundPosition, size: style.backgroundSize,
            padding: style.paddingRight, gap: Math.min(...[...range.getClientRects()].map(r => rect.right - 24 - r.right)),
          };
        });
        assert.ok(geometry.height >= 44);
        assert.equal(geometry.height, geometry.labelHeight);
        assert.equal(geometry.appearance, 'none');
        assert.equal(geometry.padding, '36px');
        assert.equal(geometry.size, '12px 8px');
        assert.match(geometry.position, /100% - 12px\) 50%/);
        assert.equal((geometry.arrow.match(/url\(/g) ?? []).length, 1);
        assert.ok(geometry.gap >= 11.5, JSON.stringify(geometry));
        await control.tap();
        await page.keyboard.press('Enter');
        assert.equal(await page.locator('dialog[open]').count(), 1);
        if (await control.getAttribute('aria-label') === 'Statistic') await control.selectOption('scoreRate');
      }
      assert.equal(await page.locator('.pc-trends').evaluate(root => root.scrollWidth <= root.clientWidth + 1), true);
    }
  }
  await page.getByRole('button', { name: 'Date', exact: true }).tap();
  for (const name of ['Your color', 'Opening', 'Opponent', 'Weekday']) await filter(name).selectOption('');
  await statistic.selectOption('coverage');
  await page.getByText('Daily · 3 games · 3/3 moves analyzed', { exact: true }).waitFor();
  assert.equal(await readout.textContent(), '100%');
  await page.locator('#close-dialog').tap();
  await page.getByRole('button', { name: 'Activity', exact: true }).tap();
  assert.equal(await page.getByRole('button', { name: '7 days' }).getAttribute('aria-pressed'), 'true');
  await page.getByRole('button', { name: '30 days' }).tap();
  await page.reload();
  await page.getByRole('button', { name: 'Activity', exact: true }).tap();
  assert.equal(await page.getByRole('button', { name: '30 days' }).getAttribute('aria-pressed'), 'true');
  assert.deepEqual(errors, []);
});

test('game numbers distinguish same-day games, preserve filtered positions, and remember a separate range', async t => {
  const server = await preview({ logLevel: 'error', preview: { host: '127.0.0.1', port: 0 } });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, locale: 'en-US' });
  const button = name => page.getByRole('button', { name, exact: true });
  const plot = page.getByRole('slider');
  const label = page.locator('.pc-trend-date');
  const value = page.locator('.pc-trend-value');
  const endpoints = () => page.getByRole('dialog').locator('.pc-trend-dates span').allTextContents();
  const colorToggle = page.getByRole('checkbox', { name: 'Show opponent colors' });
  const key = page.getByRole('list', { name: 'Opponent colors' });
  const statistic = page.getByLabel('Statistic', { exact: true });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));

  // All 61 resignations occur on one date. Only games 1, 7 and 60 were played as Black.
  const noon = new Date(2025, 5, 4, 12).getTime();
  const beginner = { id: 'beginner', name: 'Beginner', rating: 450 };
  const club = { id: 'club', name: 'Club', rating: 1250 };
  const expert = { id: 'expert', name: 'Expert', rating: 1700 };
  const games = Array.from({ length: 61 }, (_, index) => ({
    id: 'game-' + (index + 1), startedAt: noon + index * 1000, endedAt: noon + index * 1000,
    level: index === 0 ? beginner : index % 2 ? club : expert, moves: [],
    playerColor: [1, 7, 60].includes(index + 1) ? 'b' : 'w', result: 'loss', reason: 'resignation',
  }));
  async function importGames(count) {
    await page.locator('#backup-file').setInputFiles({
      name: 'same-day.json', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ format: 'pocket-chess', version: 1, active: null, games: games.slice(0, count) })),
    });
    await page.getByRole('dialog').getByRole('button', { name: 'Import backup' }).click();
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    await button('Trends').click();
  }
  async function clickAtFraction(fraction) {
    const { width, height } = await plot.boundingBox();
    await plot.click({ position: { x: fraction * width, y: height / 2 } });
  }

  await page.goto(server.resolvedUrls.local[0] + '#stats');
  await button('Settings').click();
  await page.getByLabel('Keep moves for', { exact: true }).selectOption('all');
  await page.locator('#close-dialog').click();
  await importGames(60);
  assert.equal(await button('Date').getAttribute('aria-pressed'), 'true');
  await button('All time').click();
  await page.getByLabel('Statistic', { exact: true }).selectOption('games');
  assert.equal(await plot.getAttribute('aria-valuemax'), '1');
  assert.equal(await value.textContent(), '60 games');
  assert.equal(await colorToggle.isChecked(), true);
  const colors = await key.locator('li').evaluateAll(items => Object.fromEntries(
    items.map(item => [item.textContent, getComputedStyle(item.firstChild).backgroundColor])));
  assert.equal(new Set(Object.values(colors)).size, 3);
  assert.deepEqual(await plot.locator('rect').evaluateAll(bars => bars.map(bar => getComputedStyle(bar).fill)),
    [colors.Beginner, colors.Club, colors.Expert]);
  assert.match(await plot.getAttribute('aria-valuetext'), /Beginner \(1 game\).*Club \(30 games\).*Expert \(29 games\)/);
  await button('7 days').click();

  await button('Game number').click();
  assert.equal(await button('All games').getAttribute('aria-pressed'), 'true');
  assert.deepEqual(await endpoints(), ['Game 1', 'Game 60']);
  assert.equal(await label.textContent(), 'Game 60');
  assert.equal(await value.textContent(), '1 game');
  await button('Previous game').click();
  assert.equal(await label.textContent(), 'Game 59');
  await button('Next game').click();
  assert.equal(await button('Next game').isDisabled(), true);
  await nextFrames(page);
  assert.equal(await focused(page), 'Previous game');
  await plot.press('Home');
  assert.match(await plot.getAttribute('aria-valuetext'), /^Game 1, 1 game,/);
  await plot.press('ArrowRight');
  assert.equal(await label.textContent(), 'Game 2');
  await statistic.selectOption('rating');
  assert.match(await plot.getAttribute('aria-valuetext'), /vs Club/);
  assert.deepEqual(await plot.locator('line').evaluateAll(strokes => strokes.slice(0, 2).map(node => getComputedStyle(node).stroke)),
    [colors.Club, colors.Expert]);
  const recordedRating = await value.textContent();
  await colorToggle.uncheck();
  assert.equal(await label.textContent(), 'Game 2');
  assert.equal(await value.textContent(), recordedRating);
  assert.equal(await key.count(), 0);
  assert.equal(await colorToggle.evaluate(node => node === document.activeElement), true);
  assert.equal(await plot.locator('line').evaluateAll(strokes => new Set(strokes.map(node => getComputedStyle(node).stroke)).size), 1);
  await page.reload();
  await button('Trends').click();
  assert.equal(await colorToggle.isChecked(), false);
  assert.equal(await key.count(), 0);
  await colorToggle.check();
  assert.equal(await key.locator('li').count(), 3);
  await statistic.selectOption('games');

  await page.getByText('Game filters', { exact: true }).click();
  await page.getByLabel('Your color', { exact: true }).selectOption('b');
  const opponent = page.getByLabel('Opponent', { exact: true });
  await opponent.selectOption('club');
  assert.equal(await colorToggle.count(), 0);
  assert.equal(await key.count(), 0);
  await statistic.selectOption('rating');
  assert.equal(await colorToggle.isChecked(), true);
  assert.equal(await key.locator('li').count(), 3);
  await statistic.selectOption('games');
  assert.equal(await opponent.inputValue(), 'club');
  await opponent.selectOption('');
  assert.match(await page.locator('.pc-trend-scope').textContent(), /\b3 games\b/);
  assert.deepEqual(await endpoints(), ['Game 1', 'Game 60']);
  await clickAtFraction(6.5 / 60);
  assert.equal(await label.textContent(), 'Game 7');
  assert.equal(await value.textContent(), '1 game');
  assert.equal(await page.locator('.pc-trend-reading-note').textContent(), '1 matching game');
  await plot.press('ArrowRight');
  assert.equal(await label.textContent(), 'Game 8');
  assert.equal(await value.textContent(), '—');
  assert.match(await plot.getAttribute('aria-valuetext'), /No matching games/);
  await page.getByLabel('Statistic', { exact: true }).selectOption('rating');
  assert.match(await page.locator('.pc-trend-definition').textContent(), /Game filters do not apply\./);
  await page.getByLabel('Statistic', { exact: true }).selectOption('wins');
  await plot.press('ArrowLeft');
  assert.equal(await label.textContent(), 'Game 7');
  assert.equal(await value.textContent(), '0 wins');
  await page.getByLabel('Statistic', { exact: true }).selectOption('games');
  await page.getByLabel('Your color', { exact: true }).selectOption('');

  await button('Last 30').click();
  assert.deepEqual(await endpoints(), ['Game 31', 'Game 60']);
  await button('Last 10').click();
  assert.deepEqual(await endpoints(), ['Game 51', 'Game 60']);
  await page.locator('.pc-trend-toggle').press('Enter');
  await page.reload();
  await button('Trends').click();
  assert.equal(await page.locator('.pc-trend-filters').evaluate(node => node.open), false);
  assert.equal(await button('Game number').getAttribute('aria-pressed'), 'true');
  assert.equal(await button('Last 10').getAttribute('aria-pressed'), 'true');
  await button('Date').click();
  assert.equal(await button('7 days').getAttribute('aria-pressed'), 'true');
  await button('Game number').click();
  assert.deepEqual(await endpoints(), ['Game 51', 'Game 60']);

  await page.locator('#close-dialog').click();
  await importGames(61);
  await button('All games').click();
  assert.deepEqual(await endpoints(), ['Game 1', 'Game 61']);
  // The final group has one game, so game 60 still belongs to the previous group.
  await clickAtFraction(59.5 / 61);
  assert.equal(await label.textContent(), 'Games 59–60');
  assert.equal(await value.textContent(), '2 games');
  await button('Next game group').click();
  assert.equal(await label.textContent(), 'Game 61');
  assert.equal(await value.textContent(), '1 game');
  await button('Previous game group').click();
  assert.equal(await label.textContent(), 'Games 59–60');
  assert.deepEqual(errors, []);
});

// Three losses to Beginner on the last three days take the rating from 1200 to 1137, 1074 and 1012.
async function openTrendsAfterThreeLosses(t) {
  const server = await preview({ logLevel: 'error', preview: { host: '127.0.0.1', port: 0 } });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, locale: 'en-US' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const level = { id: 'beginner', name: 'Beginner', rating: 450 };
  const games = [2, 1, 0].map(daysAgo => {
    const finished = new Date();
    finished.setDate(finished.getDate() - daysAgo);
    return { id: 'loss-' + daysAgo, startedAt: +finished, endedAt: +finished, level, moves: ['e2e4', 'e7e5'], playerColor: 'w', result: 'loss', reason: 'resignation' };
  });
  await page.goto(server.resolvedUrls.local[0] + '#stats');
  await page.locator('#backup-file').setInputFiles({
    name: 'losses.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ format: 'pocket-chess', version: 1, active: null, games })),
  });
  await page.getByRole('dialog').getByRole('button', { name: 'Import backup' }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: 'Trends', exact: true }).click();
  await page.getByRole('button', { name: '7 days', exact: true }).click();
  return { page, errors };
}

test('a player who has only lost sees a peak of 1200 on Stats and in Trends, never a peak below the start', async t => {
  const { page, errors } = await openTrendsAfterThreeLosses(t);
  const plot = page.getByRole('slider');
  const readout = page.locator('.pc-trend-value');
  const values = async () => {
    const seen = [];
    await plot.focus();
    for (const key of ['Home', ...new Array(6).fill('ArrowRight')]) {
      await page.keyboard.press(key);
      seen.push(await readout.textContent());
    }
    return seen;
  };
  assert.deepEqual(await values(), ['—', '—', '—', '—', '1,137', '1,074', '1,012']);
  await page.getByLabel('Statistic', { exact: true }).selectOption('peak');
  assert.equal(await page.locator('.pc-trend-definition').textContent(),
    'The highest rating you have held up to each date, counting the 1200 you start with.');
  assert.deepEqual(await values(), ['—', '—', '—', '—', '1,200', '1,200', '1,200']);
  await page.locator('#close-dialog').click();
  assert.equal(await page.locator('.rating-value').textContent(), '1012');
  await page.getByText('Peak 1200 · Started at 1200', { exact: true }).waitFor();
  assert.deepEqual(errors, []);
});

test('the Trends date steppers pass keyboard focus to each other at the first and last date', async t => {
  const { page, errors } = await openTrendsAfterThreeLosses(t);
  const plot = page.getByRole('slider');
  const previous = page.getByRole('button', { name: 'Previous date' });
  assert.equal(await plot.getAttribute('aria-valuenow'), '7');
  await previous.focus();
  for (let step = 0; step < 6; step++) await page.keyboard.press('Enter');
  await nextFrames(page);
  assert.equal(await plot.getAttribute('aria-valuenow'), '1');
  assert.equal(await previous.isDisabled(), true);
  assert.equal(await focused(page), 'Next date');
  await page.keyboard.press('Enter');
  assert.equal(await plot.getAttribute('aria-valuenow'), '2');
  for (let step = 0; step < 5; step++) await page.keyboard.press('Enter');
  await nextFrames(page);
  assert.equal(await plot.getAttribute('aria-valuenow'), '7');
  assert.equal(await focused(page), 'Previous date');
  await page.keyboard.press(' ');
  assert.equal(await plot.getAttribute('aria-valuenow'), '6');
  assert.deepEqual(errors, []);
});

test('a stepper that a redrawn chart disables passes focus to the other stepper', async t => {
  const cache = await mkdtemp(path.join(tmpdir(), 'offline-chess-trends-'));
  t.after(() => rm(cache, { recursive: true, force: true }));
  const server = await createServer({
    configFile: false, cacheDir: cache, logLevel: 'error', server: { host: '127.0.0.1', port: 0 },
  });
  await server.listen();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/trends-fixture', route => route.fulfill({
    contentType: 'text/html',
    body: '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><main id="root"></main>',
  }));
  await page.goto(server.resolvedUrls.local[0] + 'trends-fixture');
  await page.evaluate(async () => {
    await import('/src/style.css');
    await import('/src/insights.css');
    await import('/src/trends.css');
    const { renderTrends } = await import('/src/trends.js');
    const level = { id: 'club', name: 'Club', rating: 1250 };
    const games = [3, 2, 1, 0].map(daysAgo => {
      const finished = new Date();
      finished.setDate(finished.getDate() - daysAgo);
      return { id: 'game-' + daysAgo, endedAt: +finished, level, moves: ['e2e4'], playerColor: 'w', result: 'loss', reason: 'resignation' };
    });
    const update = renderTrends(document.querySelector('#root'), { games });
    // Another tab replaces the archive with one that no longer holds the earliest game.
    window.dropEarliestGame = () => update({ games: games.slice(1) });
  });
  const plot = page.getByRole('slider');
  await page.getByRole('button', { name: 'All time', exact: true }).click();
  assert.equal(await plot.getAttribute('aria-valuemax'), '4');
  await page.getByRole('button', { name: 'Previous date' }).focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  assert.equal(await plot.getAttribute('aria-valuenow'), '2');
  assert.equal(await focused(page), 'Previous date');
  await page.evaluate(() => window.dropEarliestGame());
  await nextFrames(page);
  // The selected date is now the first of three, so Previous date has nowhere to go.
  assert.equal(await plot.getAttribute('aria-valuemax'), '3');
  assert.equal(await plot.getAttribute('aria-valuenow'), '1');
  assert.equal(await page.getByRole('button', { name: 'Previous date' }).isDisabled(), true);
  assert.equal(await focused(page), 'Next date');
  await page.keyboard.press('Enter');
  assert.equal(await plot.getAttribute('aria-valuenow'), '2');
  assert.deepEqual(errors, []);
});
