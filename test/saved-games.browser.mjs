// Run with node --test test/saved-games.browser.mjs after npm run build and npx playwright install chromium.
// The Saved games setting in the production app: the Settings block, the question asked
// before removing moves from the existing archive, Game history, and backups.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { chromium } from '@playwright/test';
import { preview } from 'vite';
import { backupText, makeArchive } from './archive-fixture.js';
import { waitForHalfMoves } from './support.mjs';

const LIMIT = 'pocket-chess-saved-games-limit';

async function app(t, viewport = { width: 360, height: 720 }, mobile = true) {
  const server = await preview({ logLevel: 'error', preview: { host: '127.0.0.1', port: 0 } });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const url = server.resolvedUrls.local[0];
  async function newContext() {
    const context = await browser.newContext({ viewport, hasTouch: mobile, isMobile: mobile });
    // These journeys state the play preferences they rely on, whatever the defaults are.
    await context.addInitScript(() => {
      localStorage.setItem('pocket-chess-bot-move-delay', '0');
      localStorage.setItem('pocket-chess-move-animation-speed', '0');
      // Note every time the question about removing moves is shown.
      window.questionsShown = 0;
      new MutationObserver(records => {
        for (const record of records) for (const node of record.addedNodes) {
          if (node.nodeType === 1 && node.classList.contains('retention-question')) window.questionsShown++;
        }
      }).observe(document, { childList: true, subtree: true });
    });
    return context;
  }
  return { url, newContext, context: await newContext() };
}

/** Open the app with the saved-games limit as given: a choice, or null for never chosen. */
async function openWithLimit(page, url, limit, hash = '#stats') {
  await page.goto(url + hash);
  await page.evaluate(([key, value]) => {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  }, [LIMIT, limit]);
  await page.reload();
  await page.locator('#loading').waitFor({ state: 'hidden' });
}

async function importBackup(page, text) {
  await page.locator('#backup-file').setInputFiles({ name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(text) });
  await page.getByRole('heading', { name: 'Replace device record?' }).waitFor();
  const copy = await page.locator('#dialog-body .dialog-copy').first().textContent();
  await page.getByRole('dialog').getByRole('button', { name: 'Import backup' }).click();
  return copy;
}

/** The finished games as IndexedDB holds them, read apart from the app's own view. */
function stored(page) {
  return page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('pocket-chess');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const read = db.transaction('archive').objectStore('archive').getAll();
      read.onerror = () => reject(read.error);
      read.onsuccess = () => { db.close(); resolve(read.result); };
    };
  }));
}

async function storedWhen(page, condition, message) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const games = await stored(page);
    if (condition(games)) return games;
    await page.waitForTimeout(50);
  }
  assert.fail(message);
}

const withMoves = games => games.filter(game => Array.isArray(game.moves)).length;
const ids = games => games.map(game => game.id);
const question = page => page.locator('.retention-question');
const dialogClosed = page => page.locator('dialog').waitFor({ state: 'hidden' });
const openSettings = page => page.getByRole('button', { name: 'Settings', exact: true }).click();
const limit = page => page.evaluate(key => localStorage.getItem(key), LIMIT);
const sizeLine = page => page.locator('.saved-games-size');
// The browser reports a closed dialog a moment after it closes, so the notice follows.
const noticed = (page, text) => page.locator('#notice').filter({ hasText: text }).waitFor();
const measured = page => page.waitForFunction(() => /KB|MB/.test(document.querySelector('.saved-games-size')?.textContent ?? ''));
const analyzed = page => page.waitForFunction(() =>
  /^(\d+) \/ \1 of your moves analyzed/.test(document.querySelector('#stats-quality .pc-quality-coverage')?.textContent ?? ''), null, { timeout: 120000 });

test('a new install is never asked anything, and Settings shows the limit, the saved games and what a summary keeps', async t => {
  const { url, context } = await app(t, { width: 320, height: 640 });
  const page = await context.newPage();
  await page.goto(url);
  await page.locator('#board [data-square="e2"]').waitFor();
  assert.equal(await page.locator('dialog[open]').count(), 0);
  assert.equal(await limit(page), null);

  await openSettings(page);
  const block = page.getByRole('region', { name: 'Saved games' });
  const select = page.getByLabel('Keep moves for', { exact: true });
  assert.equal(await select.inputValue(), 'all');
  assert.deepEqual(await select.locator('option').allTextContents(), ['Newest 25 games', 'Newest 50 games', 'Newest 100 games',
    'Newest 250 games', 'Newest 500 games', 'Newest 1,000 games', 'All games']);
  assert.equal(await sizeLine(page).textContent(), 'No finished games saved yet.');
  assert.equal(await block.locator('#saved-games-explanation').textContent(),
    'Choose All games to keep every move for replay, export and future analysis. With a numbered limit, finishing a game at that limit '
      + 'removes the oldest saved move list. Its result, rating and review totals stay.');
  assert.equal(await select.getAttribute('aria-describedby'), 'saved-games-size saved-games-explanation');
  assert.equal(await block.locator('.saved-games-pending').isVisible(), false);

  // At 320 px nothing spills sideways, the control is a full touch target, and the longest
  // label stays clear of the single chevron's gutter.
  for (const choice of ['1000', '50']) {
    await select.selectOption(choice);
    const geometry = await select.evaluate(node => {
      const style = getComputedStyle(node);
      const ruler = document.createElement('span');
      ruler.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap;font:' + style.font;
      ruler.textContent = node.selectedOptions[0].textContent;
      document.body.append(ruler);
      const labelWidth = ruler.getBoundingClientRect().width;
      ruler.remove();
      const box = node.getBoundingClientRect();
      const dialog = node.closest('dialog');
      return {
        height: box.height, appearance: style.appearance, chevrons: style.backgroundImage.split('url(').length - 1,
        chevronSize: style.backgroundSize, chevronPosition: style.backgroundPosition, gutter: style.paddingRight,
        labelFits: labelWidth <= box.width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - 2,
        sideways: dialog.scrollWidth > dialog.clientWidth || document.documentElement.scrollWidth > innerWidth,
      };
    });
    assert.deepEqual(geometry, { height: 48, appearance: 'none', chevrons: 1, chevronSize: '12px 8px',
      chevronPosition: 'calc(100% - 12px) 50%', gutter: '36px', labelFits: true, sideways: false }, choice);
  }
  assert.equal(await limit(page), '50');
  await page.locator('#close-dialog').click();

  // Finishing games below the limit asks nothing and removes nothing.
  for (let game = 0; game < 2; game++) {
    if (game) {
      await page.locator('#new-game').click();
      await page.getByRole('button', { name: 'Start game' }).click();
    }
    await page.locator('#game-options').click();
    await page.locator('#resign').click();
    await page.getByRole('dialog').getByRole('button', { name: 'Resign game' }).click();
    await page.locator('dialog[data-kind="game-end"][open]').waitFor();
    await page.locator('#close-dialog').click();
    await dialogClosed(page);
  }
  assert.equal(withMoves(await stored(page)), 2);
  assert.equal(await page.evaluate(() => window.questionsShown), 0);
  await openSettings(page);
  await measured(page);
  assert.match(await sizeLine(page).textContent(), /^2 games with moves · (under 1 KB|about \d+ KB)$/);
});

test('the limit is chosen with the keyboard, survives a reload, and updates the readout as the record changes', async t => {
  const { url, context } = await app(t, { width: 900, height: 700 }, false);
  const page = await context.newPage();
  await openWithLimit(page, url, '50');
  const games = makeArchive(30, { maxPlies: 24 });
  await importBackup(page, backupText(games));
  await dialogClosed(page);
  await openSettings(page);
  const select = page.getByLabel('Keep moves for', { exact: true });
  await measured(page);
  assert.match(await sizeLine(page).textContent(), /^30 games with moves · about \d+ KB/);

  // Tab reaches the control, and typing picks a choice as in any native list. Raising the
  // limit needs no question.
  await page.locator('#close-dialog').focus();
  for (let presses = 0; presses < 8 && await page.evaluate(() => document.activeElement.id) !== 'saved-games-limit'; presses++) {
    await page.keyboard.press('Tab');
  }
  assert.equal(await page.evaluate(() => document.activeElement.id), 'saved-games-limit');
  await page.keyboard.type('All');
  assert.equal(await select.inputValue(), 'all');
  assert.equal(await limit(page), 'all');
  await page.reload();
  await page.locator('#loading').waitFor({ state: 'hidden' });
  await openSettings(page);
  assert.equal(await select.inputValue(), 'all');

  // The readout follows the record while Settings is open: another tab imports a longer one.
  await measured(page);
  const other = await context.newPage();
  await other.goto(url + '#stats');
  await other.locator('#loading').waitFor({ state: 'hidden' });
  await importBackup(other, backupText(makeArchive(34, { maxPlies: 24 })));
  await page.waitForFunction(() => document.querySelector('.saved-games-size').textContent.startsWith('34 games with moves'));
  assert.equal(await page.evaluate(() => window.questionsShown), 0);

  // Lowering the limit waits for a decision even when just one move list would be removed.
  await other.close();
  await select.selectOption('25');
  await question(page).waitFor();
  assert.equal(await limit(page), 'all');
  await page.keyboard.press('Escape');
  await dialogClosed(page);
  await noticed(page, 'Saved games limit unchanged.');
  await importBackup(page, backupText(makeArchive(26, { maxPlies: 24 })));
  await dialogClosed(page);
  await openSettings(page);
  await select.selectOption('25');
  await question(page).waitFor();
  assert.equal(await page.locator('#retention-lead').textContent(), '1 older game will lose its moves.');
  assert.equal(await limit(page), 'all');
  assert.equal(withMoves(await stored(page)), 26);
  await question(page).getByRole('button', { name: 'Remove moves from 1 game' }).click();
  const slimmed = await storedWhen(page, list => withMoves(list) === 25, 'one game over the limit was not slimmed');
  assert.equal(slimmed.length, 26);
  assert.equal(slimmed[0].moves, undefined);
  assert.equal(await limit(page), '25');
  await page.waitForFunction(() => document.querySelector('.saved-games-size').textContent.startsWith('25 games with moves, 1 summary · '));
  assert.equal(await page.evaluate(() => window.questionsShown), 2);
});

// On the smallest phone, upright or on its side, every choice in the question is a full touch
// target and on screen without scrolling.
async function choicesOnScreen(page) {
  for (const [width, height] of [[320, 640], [740, 360], [360, 720]]) {
    await page.setViewportSize({ width, height });
    // The dialog scrolls, so a choice must sit inside the dialog's own box as well as the screen.
    const frame = await page.locator('dialog').boundingBox();
    assert.ok(frame.y >= 0 && frame.y + frame.height <= height, 'dialog at ' + width + '×' + height + ': ' + JSON.stringify(frame));
    for (const control of await question(page).getByRole('button').all()) {
      const box = await control.boundingBox();
      assert.ok(box.height >= 48 && box.x >= frame.x && box.x + box.width <= frame.x + frame.width
        && box.y >= frame.y && box.y + box.height <= frame.y + frame.height,
        (await control.textContent()) + ' at ' + width + '×' + height + ': ' + JSON.stringify(box) + ' in ' + JSON.stringify(frame));
    }
  }
}

test('after an update, a record over the limit waits for an answer through reloads and across two tabs', async t => {
  const { url, context } = await app(t);
  const page = await context.newPage();
  const games = makeArchive(53, { maxPlies: 30 });
  // Offline Chess 1.3.0 kept every game. It had no limit to choose. The record is put in
  // place from the board, where no game is analyzed.
  await openWithLimit(page, url, 'all', '#board');
  await importBackup(page, backupText(games));
  await dialogClosed(page);
  await openWithLimit(page, url, null, '#board');

  // With no earlier choice, upgrading retains every list, including a record larger than 50.
  assert.equal(await page.locator('dialog[open]').count(), 0);
  assert.equal(await limit(page), null);
  assert.deepEqual(await stored(page), games);

  // An explicitly saved numeric limit survives upgrade and prompts on launch.
  await openWithLimit(page, url, '50', '#board');
  await question(page).waitFor();
  assert.equal(await page.locator('#dialog-title').textContent(), 'Saved games limit');
  assert.equal(await page.locator('#retention-lead').textContent(), '3 older games will lose their moves.');
  assert.equal(await page.locator('dialog').getAttribute('aria-describedby'), 'retention-lead');
  await question(page).locator('.dialog-copy').nth(2).waitFor();
  assert.deepEqual(await question(page).locator('.dialog-copy:visible').allTextContents(), [
    'Settings keeps moves for the newest 50 games. This device has 53 games with moves.',
    'Your rating, record and Trends stay the same. These games can no longer be replayed or exported as PGN, and this cannot be undone on this device.',
    '3 of them are not fully analyzed yet. To keep their review totals, close this and let Stats finish its analysis first.',
  ]);
  assert.deepEqual(await question(page).getByRole('button').allTextContents(),
    ['Export a backup first', 'Set limit to All games', 'Remove moves from 3 games']);
  // The choice that changes nothing has the focus, so Enter cannot remove moves by accident.
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Export a backup first');
  await choicesOnScreen(page);
  assert.equal(withMoves(await stored(page)), 53);

  // Export a backup first: the whole record, in the format 1.3.0 reads, and the question stays.
  const download = page.waitForEvent('download');
  await question(page).getByRole('button', { name: 'Export a backup first' }).click();
  const exported = JSON.parse(await readFile(await (await download).path(), 'utf8'));
  assert.equal(exported.version, 1);
  assert.deepEqual(exported.games, games);
  assert.equal(await question(page).getByRole('status').textContent(), 'Backup download started.');
  assert.equal(await question(page).isVisible(), true);

  // In the Android app the file goes through its document picker, which answers later.
  // The outcome shows inside the question, and the question waits either way.
  await page.evaluate(() => {
    window.PocketChessAndroid = { saveFile(filename, mime, text) { window.handed = { filename, mime, text }; } };
  });
  for (const [status, outcome] of [['cancelled', 'Export canceled.'], ['saved', 'Backup saved.']]) {
    await page.evaluate(() => { window.handed = null; });
    await question(page).getByRole('button', { name: 'Export a backup first' }).click();
    await page.waitForFunction(() => Boolean(window.handed));
    await page.evaluate(status => window.dispatchEvent(new CustomEvent('pocketchess-export', { detail: { status } })), status);
    assert.equal(await question(page).getByRole('status').textContent(), outcome);
    assert.equal(await question(page).isVisible(), true);
  }
  const handed = await page.evaluate(() => window.handed);
  assert.match(handed.filename, /^offline-chess-history-until-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z\.json$/);
  assert.deepEqual(JSON.parse(handed.text).games, games);
  assert.equal(withMoves(await stored(page)), 53);

  // Reloading without answering asks again, and a second tab asks too. Nothing has changed.
  await page.reload();
  await question(page).waitFor();
  const second = await context.newPage();
  await second.goto(url + '#board');
  await question(second).waitFor();
  assert.equal(withMoves(await stored(page)), 53);

  // Closing the question leaves every move in place and says where to find the choice again.
  await page.locator('#close-dialog').click();
  await dialogClosed(page);
  await noticed(page, 'No moves were removed. You can choose again in Settings.');
  await openSettings(page);
  assert.equal(await page.locator('.saved-games-pending p').textContent(), '3 games beyond this limit still have their moves.');
  await measured(page);
  assert.match(await sizeLine(page).textContent(), /^53 games with moves · about \d+ KB/);
  await page.getByRole('button', { name: 'Choose what to do' }).click();
  await question(page).waitFor();
  assert.equal(await question(page).locator('.dialog-copy').first().textContent(),
    'Settings keeps moves for the newest 50 games. This device has 53 games with moves.');
  assert.equal(withMoves(await stored(page)), 53);

  // Remove the moves in this tab. The other tab's question closes by itself.
  await question(page).getByRole('button', { name: 'Remove moves from 3 games' }).click();
  await page.locator('.saved-games-result').filter({ hasText: '3 games are now saved without moves.' }).waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'saved-games-limit');
  await measured(page);
  assert.match(await sizeLine(page).textContent(), /^50 games with moves, 3 summaries · about \d+ KB/);
  assert.equal(await page.locator('.saved-games-pending').isVisible(), false);
  await dialogClosed(second);
  for (const tab of [page, second]) {
    const now = await stored(tab);
    assert.deepEqual(ids(now), ids(games));
    assert.deepEqual(now.map(game => Array.isArray(game.moves)), games.map((_game, index) => index >= 3));
    assert.deepEqual(now.slice(3), games.slice(3));
  }
  assert.equal(await limit(page), '50');
  await page.reload();
  await page.locator('#board [data-square="e2"]').waitFor();
  assert.equal(await page.locator('dialog[open]').count(), 0);
});

test('an import one game over the limit keeps every move across two tabs and reload', async t => {
  const { url, context } = await app(t);
  const page = await context.newPage();
  await openWithLimit(page, url, '25');
  const other = await context.newPage();
  await other.goto(url + '#board');
  await other.locator('#loading').waitFor({ state: 'hidden' });
  const games = makeArchive(26, { maxPlies: 30 });
  await importBackup(page, backupText(games));
  await question(page).waitFor();
  assert.equal(await page.locator('#retention-lead').textContent(), '1 older game will lose its moves.');
  assert.equal(await question(page).locator('.dialog-copy').first().textContent(),
    'Settings keeps moves for the newest 25 games. The imported backup has 26 games with moves.');
  // The games were imported a moment ago, so none is analyzed and the question is at its longest.
  await question(page).locator('.dialog-copy:visible').nth(2).waitFor();
  await choicesOnScreen(page);
  assert.deepEqual(await stored(page), games);
  await openSettings(other);
  await measured(other);
  assert.equal(await other.locator('.saved-games-pending p').textContent(), '1 game beyond this limit still has its moves.');
  await page.reload();
  await question(page).waitFor();
  assert.deepEqual(await stored(page), games);

  await question(page).getByRole('button', { name: 'Set limit to All games' }).click();
  await dialogClosed(page);
  await noticed(page, 'Limit set to All games. No moves were removed.');
  assert.equal(await limit(page), 'all');
  assert.deepEqual(await stored(page), games);
  await openSettings(page);
  assert.equal(await page.getByLabel('Keep moves for', { exact: true }).inputValue(), 'all');
  assert.equal(await page.locator('.saved-games-pending').isVisible(), false);
  await page.reload();
  await page.locator('#loading').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('dialog[open]').count(), 0);
});

// What Stats shows, apart from the action beside each game.
function statsView(page) {
  return page.evaluate(async () => {
    const text = selector => document.querySelector(selector).innerText;
    const view = {
      rating: text('.rating-card'), numbers: text('.summary-card'),
      chart: document.querySelector('#stats-trend-preview').innerHTML,
      chartTitle: text('#stats-trend-title'),
      tables: [...document.querySelectorAll('.stat-rows')].map(table => table.innerText),
      quality: text('#stats-quality .pc-quality-metrics') + ' | ' + text('#stats-quality .pc-quality-coverage'),
      history: [],
    };
    while (document.querySelector('#prev-history:not(:disabled)')) document.querySelector('#prev-history').click();
    for (;;) {
      for (const row of document.querySelectorAll('.game-row')) view.history.push(row.querySelector('div').innerText);
      const next = document.querySelector('#next-history:not(:disabled)');
      if (!next) break;
      next.click();
    }
    return view;
  });
}

// Every Trends statistic over all time, without a filter and with one choice of each filter.
async function trendsView(page) {
  await page.locator('#open-trends').click();
  await page.locator('.pc-trends').waitFor();
  const view = await page.evaluate(() => {
    const root = document.querySelector('.pc-trends');
    const choose = (control, value) => { control.value = value; control.dispatchEvent(new Event('change')); };
    const originalAxis = root.querySelector('[aria-label="X-axis"] [aria-pressed="true"]');
    root.querySelector('[aria-label="X-axis"] button:last-child').click();
    root.querySelector('.pc-trend-filters').open = true;
    root.querySelector('.pc-trend-filters').dispatchEvent(new Event('toggle'));
    const [metric, ...filters] = root.querySelectorAll('select');
    const originalMetric = metric.value;
    const charts = {};
    const capture = name => {
      for (const option of metric.querySelectorAll('option')) {
        choose(metric, option.value);
        charts[option.value + ' · ' + name] = root.querySelector('.pc-trend-scope').textContent + ' ' + root.querySelector('.pc-trend-chart').innerHTML;
      }
    };
    capture('no filter');
    for (const filter of filters) {
      const option = filter.querySelectorAll('option')[1];
      choose(filter, option.value);
      capture(filter.getAttribute('aria-label') + ' ' + option.textContent);
      choose(filter, '');
    }
    choose(metric, originalMetric);
    originalAxis.click();
    return { statistics: metric.querySelectorAll('option').length, charts };
  });
  await page.locator('#close-dialog').click();
  await dialogClosed(page);
  return view;
}

test('lowering the limit asks first, then Stats, Trends and Game history show the same record with five games marked', async t => {
  const { url, context, newContext } = await app(t);
  const page = await context.newPage();
  await openWithLimit(page, url, 'all');
  const games = makeArchive(30, { maxPlies: 26 });
  await importBackup(page, backupText(games));
  await dialogClosed(page);
  await analyzed(page);
  const before = { stats: await statsView(page), trends: await trendsView(page) };
  assert.equal(before.trends.statistics, 25);
  assert.equal(Object.keys(before.trends.charts).length, 25 * 5);
  assert.equal(before.stats.history.length, 30);
  assert.equal(await page.getByRole('button', { name: 'Review' }).count() > 0, true);

  // Choose a lower limit, then back out: the setting and every move stay.
  await openSettings(page);
  const select = page.getByLabel('Keep moves for', { exact: true });
  await select.selectOption('25');
  await question(page).waitFor();
  assert.equal(await page.locator('#retention-lead').textContent(), '5 older games will lose their moves.');
  assert.deepEqual(await question(page).locator('.dialog-copy:visible').allTextContents(), [
    'You chose to keep moves for the newest 25 games. This device has 30 games with moves.',
    'Your rating, record and Trends stay the same. These games can no longer be replayed or exported as PGN, and this cannot be undone on this device.',
  ]);
  assert.equal(await question(page).locator('.field-note').last().textContent(), 'Close this to keep your earlier setting.');
  assert.equal(await limit(page), 'all');
  await page.locator('#close-dialog').click();
  await dialogClosed(page);
  await noticed(page, 'Saved games limit unchanged.');
  assert.equal(await limit(page), 'all');
  assert.deepEqual(await stored(page), games);
  await openSettings(page);
  assert.equal(await select.inputValue(), 'all');

  // Choose it again and remove the moves.
  await select.selectOption('25');
  await question(page).getByRole('button', { name: 'Remove moves from 5 games' }).click();
  await page.locator('.saved-games-result').filter({ hasText: '5 games are now saved without moves.' }).waitFor();
  assert.equal(await select.inputValue(), '25');
  assert.equal(await limit(page), '25');
  await measured(page);
  assert.match(await sizeLine(page).textContent(), /^25 games with moves, 5 summaries · about \d+ KB with move analysis$/);
  await page.locator('#close-dialog').click();
  await dialogClosed(page);
  const record = await stored(page);
  assert.deepEqual(ids(record), ids(games));
  assert.deepEqual(record.slice(5), games.slice(5));
  assert.equal(withMoves(record), 25);

  // Everything Stats and Trends show is unchanged.
  await analyzed(page);
  const after = { stats: await statsView(page), trends: await trendsView(page) };
  assert.deepEqual(after.stats, before.stats);
  assert.deepEqual(after.trends, before.trends);

  // Game history marks the five oldest games and offers Review for the rest only.
  const rows = await page.evaluate(() => {
    const seen = [];
    while (document.querySelector('#prev-history:not(:disabled)')) document.querySelector('#prev-history').click();
    for (;;) {
      for (const row of document.querySelectorAll('.game-row')) {
        seen.push([row.querySelector('.saved-summary')?.textContent ?? '', row.querySelector('button')?.textContent ?? '']);
      }
      const next = document.querySelector('#next-history:not(:disabled)');
      if (!next) break;
      next.click();
    }
    return seen;
  });
  assert.deepEqual(rows, [...Array(25).fill(['', 'Review']), ...Array(5).fill(['Moves not kept', ''])]);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

  // The split review counts in these summaries require version 4.
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export backup' }).click();
  const text = await readFile(await (await download).path(), 'utf8');
  const exported = JSON.parse(text);
  assert.equal(exported.version, 4);
  assert.deepEqual(exported.games, record);
  assert.deepEqual(Object.keys(exported.games[0]), ['id', 'playerColor', 'level', 'startedAt', 'plies', 'opening', 'result', 'reason', 'endedAt', 'review']);
  const reviewed = Object.values(exported.games[0].review).slice(1).reduce((sum, value) => sum + value, 0);
  assert.equal(reviewed, Math.floor((games[0].moves.length + (games[0].playerColor === 'w' ? 1 : 0)) / 2));

  // On another device it imports whole, with its summaries, and shows the same record.
  const device = await newContext();
  const fresh = await device.newPage();
  await openWithLimit(fresh, url, null);
  const copy = await importBackup(fresh, text);
  assert.match(copy, /^This file contains 30 finished games \(5 saved without moves\)\./);
  await dialogClosed(fresh);
  assert.deepEqual(await stored(fresh), record);
  await analyzed(fresh);
  assert.deepEqual(await statsView(fresh), before.stats);
  assert.deepEqual(await trendsView(fresh), before.trends);
  assert.equal(await fresh.evaluate(() => window.questionsShown), 0);
});

test('finishing a game over the limit turns the oldest game into a summary without a question, and play goes on', async t => {
  const { url, context } = await app(t);
  const page = await context.newPage();
  await openWithLimit(page, url, '25');
  const games = makeArchive(25, { maxPlies: 26 });
  await importBackup(page, backupText(games));
  await dialogClosed(page);
  assert.equal(await page.evaluate(() => window.questionsShown), 0);
  await page.getByRole('link', { name: 'Board', exact: true }).click();

  const square = name => page.locator('#board [data-square="' + name + '"]');
  const startGame = async () => {
    await page.locator('#new-game').click();
    await page.locator('#level').selectOption('beginner');
    await page.locator('.side-picker label', { hasText: 'White' }).click();
    await page.getByRole('button', { name: 'Start game' }).click();
    await dialogClosed(page);
  };
  for (let finished = 1; finished <= 2; finished++) {
    await startGame();
    // A move and its reply, so the live game is saved alongside the automatic step that follows.
    await square('e2').click();
    await square('e4').click();
    await waitForHalfMoves(page, 2);
    await page.locator('#game-options').click();
    await page.locator('#resign').click();
    await page.getByRole('dialog').getByRole('button', { name: 'Resign game' }).click();
    await page.locator('dialog[data-kind="game-end"][open]').waitFor();
    const record = await storedWhen(page, list => list.length === 25 + finished && withMoves(list) === 25,
      'the oldest game was not turned into a summary');
    assert.deepEqual(record.map(game => Array.isArray(game.moves)), record.map((_game, index) => index >= finished));
    assert.deepEqual(ids(record).slice(0, 25), ids(games));
    assert.equal(record.at(-1).moves.length, 2);
    // The result card is the only dialog the player sees.
    assert.equal(await page.locator('dialog').getAttribute('data-kind'), 'game-end');
    await page.locator('#close-dialog').click();
    await dialogClosed(page);
  }
  assert.equal(await page.evaluate(() => window.questionsShown), 0);

  // Undo and the bot still work in the next game.
  await startGame();
  await square('d2').click();
  await square('d4').click();
  await waitForHalfMoves(page, 2);
  await page.locator('#undo-turn').click();
  await waitForHalfMoves(page, 0);
  await square('g1').click();
  await square('f3').click();
  await waitForHalfMoves(page, 2);
  await page.getByRole('link', { name: 'Stats', exact: true }).click();
  await page.getByText('27 games', { exact: true }).waitFor();
  await openSettings(page);
  await measured(page);
  assert.match(await sizeLine(page).textContent(), /^25 games with moves, 2 summaries · /);
});
