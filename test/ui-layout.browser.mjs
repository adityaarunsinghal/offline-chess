// Run after npm run build. The phone layout of the board: nothing above it changes height,
// its squares and controls are large enough to tap, and nothing overflows.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium } from '@playwright/test';
import { preview } from 'vite';
import { waitForHalfMoves } from './support.mjs';

const beginner = { id: 'beginner', name: 'Beginner', rating: 450 };
const foolsMate = ['f2f3', 'e7e5', 'g2g4', 'd8h4'];
const phones = [[320, 640], [360, 800], [393, 852], [412, 915]];

let browser, server;
before(async () => {
  server = await preview({ logLevel: 'error', preview: { host: '127.0.0.1', port: 0 } });
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  await server?.close();
});

// Service workers are off so a test can stand in for a missing engine file.
async function openBoard(t, viewport, { delay = '0', touch = true } = {}) {
  const context = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch, serviceWorkers: 'block' });
  t.after(() => context.close());
  const page = await context.newPage();
  await page.addInitScript(delay => {
    localStorage.setItem('pocket-chess-bot-move-delay', delay);
    localStorage.setItem('pocket-chess-move-animation-speed', '0');
  }, delay);
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator('#board [data-square="e2"]').waitFor();
  await page.evaluate(() => document.fonts.ready);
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
  await page.locator('#board-tab').click();
  await page.locator('#play').waitFor();
}

const square = (page, name) => page.locator('#board [data-square="' + name + '"]');
const title = (page, name) => page.getByRole('heading', { name, level: 1 }).waitFor();

/** Where the board sits and whether the status block above it is whole. */
function measure(page) {
  return page.evaluate(() => {
    const box = id => document.getElementById(id).getBoundingClientRect();
    const heading = document.getElementById('match-title');
    const guidance = document.getElementById('match-guidance');
    return {
      title: heading.textContent,
      guidance: guidance.textContent,
      top: Math.round(box('board').top * 100) / 100,
      titleLines: Math.round(box('match-title').height / parseFloat(getComputedStyle(heading).lineHeight)),
      titleCut: heading.scrollWidth > heading.clientWidth,
      guidanceLines: Math.round(box('match-guidance').height / parseFloat(getComputedStyle(guidance).lineHeight)),
      pageWidth: document.documentElement.scrollWidth,
      screenWidth: innerWidth,
    };
  });
}

for (const [width, height] of phones) {
  test(`at ${width} px the board stays where it is through every game state`, async t => {
    const page = await openBoard(t, { width, height }, { delay: '1000' });
    const states = [];
    const record = async () => { states.push(await measure(page)); };

    await title(page, 'Your move');
    await record();
    await square(page, 'a1').click();
    await page.locator('#match-guidance').filter({ hasText: 'no legal moves' }).waitFor();
    await record();
    await square(page, 'g1').click();
    await page.locator('#match-guidance').filter({ hasText: 'your knight' }).waitFor();
    await record();
    await square(page, 'f3').click();
    await title(page, 'Opponent to move');
    await record();
    await title(page, 'Your move');
    await page.locator('#match-guidance').filter({ hasText: 'Beginner played' }).waitFor();
    await record();

    // The engine file goes missing: the reply fails and the retry control appears.
    await page.route('**/engine/search.js', route => route.abort());
    await square(page, 'f3').click();
    await square(page, 'g1').click();
    await title(page, 'Move interrupted');
    await record();
    const retry = page.getByRole('button', { name: 'Retry opponent move' });
    const retryBox = await retry.boundingBox();
    assert.ok(retryBox.height >= 48 && retryBox.x >= 0 && retryBox.x + retryBox.width <= width, 'retry control ' + JSON.stringify(retryBox));
    await page.unroute('**/engine/search.js');
    await retry.click();
    await waitForHalfMoves(page, 4);
    await title(page, 'Your move');
    await record();

    // Check, with and without a piece chosen.
    await importBackup(page, { active: { id: 'check', playerColor: 'w', level: beginner, moves: ['e2e4', 'e7e5', 'd2d3', 'f8b4'], startedAt: 1 } });
    await title(page, 'You’re in check');
    await record();
    await square(page, 'e1').click();
    await page.locator('#match-guidance').filter({ hasText: 'your king' }).waitFor();
    await record();

    // The longest title beside a three-figure move number.
    await page.evaluate(() => {
      document.querySelector('#match-title').textContent = 'Opponent to move';
      document.querySelector('#move-number span').textContent = 'Move 188';
    });
    await record();

    // A finished game, then no game at all.
    await importBackup(page, { games: [{ id: 'lost', playerColor: 'w', level: beginner, moves: foolsMate, startedAt: 1, endedAt: 9, result: 'loss', reason: 'checkmate' }] });
    await title(page, 'You lost');
    assert.equal(await page.locator('#move-number').textContent(), 'Final position');
    await record();
    await importBackup(page, {});
    await title(page, 'Start a game');
    await record();

    assert.deepEqual(states.map(state => state.title), ['Your move', 'Your move', 'Your move', 'Opponent to move', 'Your move',
      'Move interrupted', 'Your move', 'You’re in check', 'You’re in check', 'Opponent to move', 'You lost', 'Start a game']);
    for (const state of states) {
      const where = width + ' px, ' + state.title + ' / ' + state.guidance;
      assert.equal(state.top, states[0].top, 'the board moved: ' + where);
      assert.equal(state.titleLines, 1, 'the title wrapped: ' + where);
      assert.equal(state.titleCut, false, 'the title is cut off: ' + where);
      assert.ok(state.guidanceLines <= 2, 'the guidance needs more than two lines: ' + where);
      assert.equal(state.pageWidth, state.screenWidth, 'the page scrolls sideways: ' + where);
    }
    t.diagnostic(`${width} px: board top ${states[0].top} px in all ${states.length} states`);
  });
}

test('squares and controls on a phone are large enough to tap, with coordinates inside the board', async t => {
  for (const [width, height, least] of [[320, 640, 37], [360, 800, 42], [393, 852, 46]]) {
    const page = await openBoard(t, { width, height });
    const board = await page.locator('#board').boundingBox();
    const cell = await square(page, 'e4').boundingBox();
    assert.ok(cell.width >= least && Math.abs(cell.width - cell.height) < .5, width + ' px square: ' + JSON.stringify(cell));
    // Rank numbers and file letters are drawn inside the edge squares, under the pieces.
    const labels = await page.locator('#ranks span, #files span').evaluateAll(nodes => nodes.map(node => {
      const box = node.getBoundingClientRect();
      return { text: node.textContent, left: box.left, top: box.top, right: box.right, bottom: box.bottom };
    }));
    assert.equal(labels.map(label => label.text).join(''), '87654321abcdefgh');
    for (const label of labels) {
      assert.ok(label.left >= board.x && label.right <= board.x + board.width && label.top >= board.y && label.bottom <= board.y + board.height,
        'coordinate outside the board: ' + JSON.stringify(label));
    }
    assert.equal(await page.evaluate(() => document.elementFromPoint(...(() => {
      const box = document.querySelector('#board [data-square="a1"]').getBoundingClientRect();
      return [box.left + 4, box.bottom - 4];
    })()).closest('[data-square]')?.dataset.square), 'a1', 'a coordinate label takes the tap');

    const small = [];
    const check = async where => {
      const found = await page.evaluate(() => [...document.querySelectorAll(
        '.masthead a, .masthead button, .match-actions button, #dialog[open] .dialog-head button, #dialog[open] .button, '
        + '#dialog[open] select, #dialog[open] .side-picker label, #dialog[open] .promotions button, '
        + '.stats-header .button, .stats-card > .section-head .button, .game-row .button, .archive-pager .button, .backup-actions .button')]
        .filter(node => node.getClientRects().length)
        .map(node => { const box = node.getBoundingClientRect(); return [node.id || node.textContent.trim(), Math.round(box.width * 10) / 10, Math.round(box.height * 10) / 10]; })
        .filter(([, w, h]) => w < 48 || h < 48));
      small.push(...found.map(entry => where + ': ' + entry.join(' ')));
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width, where + ' scrolls sideways');
      assert.equal(await page.locator('#dialog').evaluate(dialog => dialog.open ? dialog.scrollWidth - dialog.clientWidth : 0), 0, where + ' dialog scrolls sideways');
    };
    await check('board');
    await page.locator('#new-game').click();
    await check('New game');
    await page.locator('#close-dialog').click();
    await page.locator('#game-options').click();
    await check('Game options');
    await page.locator('#resign').click();
    await check('Resign');
    await page.locator('#keep-current').click();
    await page.locator('#app-menu').click();
    await page.locator('#install-controls h3').waitFor();
    await check('Settings');
    await page.locator('#close-dialog').click();

    const games = Array.from({ length: 12 }, (_, i) => ({
      id: 'g' + i, playerColor: 'w', level: beginner, moves: foolsMate, startedAt: 1 + i * 20, endedAt: 9 + i * 20, result: 'loss', reason: 'checkmate',
    }));
    await importBackup(page, { games, active: { id: 'promote', playerColor: 'w', level: beginner, startedAt: 500,
      moves: ['h2h4', 'd7d5', 'h4h5', 'b8d7', 'h5h6', 'd7f6', 'h6g7', 'e8d7', 'h1h6', 'f6e8'] } });
    await square(page, 'g7').click();
    await square(page, 'f8').click();
    await page.getByRole('dialog', { name: 'Promote your pawn' }).waitFor();
    await check('Promotion');
    // The chooser shows no close control to a finger. A tap on the dimmed board cancels it.
    const away = await square(page, 'c3').boundingBox();
    await page.touchscreen.tap(away.x + away.width / 2, away.y + away.height / 2);
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    await page.locator('#stats-tab').click();
    await page.locator('.archive-pager').waitFor();
    await check('Stats');
    await page.locator('#backup-file').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('not a backup') });
    await page.getByRole('button', { name: 'Choose another file' }).waitFor();
    await check('Failed import');
    assert.deepEqual(small, [], width + ' px controls under 48 px');
    await page.context().close();
  }
});

test('each player strip names its side by its own colour, with no marker beside the name', async t => {
  const page = await openBoard(t, { width: 360, height: 800 });
  const strips = await page.locator('.seat').evaluateAll(seats => seats.map(seat => ({
    side: seat.dataset.side,
    name: seat.querySelector('.side-name').textContent,
    markers: seat.querySelectorAll('.side-name *, .stone').length,
    background: getComputedStyle(seat).backgroundColor,
    text: getComputedStyle(seat).color,
  })));
  assert.deepEqual(strips, [
    { side: 'b', name: 'Black', markers: 0, background: 'rgb(21, 36, 56)', text: 'rgb(255, 255, 255)' },
    { side: 'w', name: 'White', markers: 0, background: 'rgb(255, 255, 255)', text: 'rgb(21, 36, 56)' },
  ]);
  // New game still draws its filled and hollow squares beside White and Black.
  await page.locator('#new-game').click();
  assert.deepEqual(await page.locator('.side-picker .stone').evaluateAll(stones => stones.map(stone => getComputedStyle(stone).backgroundColor)),
    ['rgb(255, 255, 255)', 'rgb(21, 36, 56)']);
  await page.locator('#close-dialog').click();
  await page.locator('#game-options').click();
  await page.locator('#flip-board').click();
  assert.deepEqual(await page.locator('.seat').evaluateAll(seats => seats.map(seat => seat.dataset.side)), ['w', 'b']);
});

test('a long dialog keeps its title and close control in view while it scrolls', async t => {
  const page = await openBoard(t, { width: 360, height: 640 });
  const now = Date.now();
  const games = Array.from({ length: 12 }, (_, i) => ({
    id: 'recent-' + i, playerColor: i % 2 ? 'b' : 'w', level: beginner, moves: i % 2 ? ['e2e4'] : foolsMate,
    startedAt: now - (12 - i) * 3_600_000, endedAt: now - (12 - i) * 3_600_000 + 60_000,
    result: 'loss', reason: i % 2 ? 'resignation' : 'checkmate',
  }));
  await importBackup(page, { games });
  await page.locator('#stats-tab').click();
  const open = {
    'Game review': () => page.getByRole('button', { name: 'Review' }).first().click(),
    Trends: async () => {
      await page.locator('#open-trends').click();
      // Game and move statistics bring a block of filters that makes the dialog long.
      await page.locator('#dialog select').first().selectOption('wins');
      await page.locator('#dialog summary').filter({ hasText: 'Game filters' }).click();
    },
    Activity: () => page.locator('#activity').click(),
  };
  for (const [name, start] of Object.entries(open)) {
    await start();
    const dialog = page.getByRole('dialog', { name });
    await dialog.waitFor();
    const scrolled = await page.locator('#dialog').evaluate(node => {
      node.scrollTop = node.scrollHeight;
      const close = document.querySelector('#close-dialog').getBoundingClientRect();
      const frame = node.getBoundingClientRect();
      const hit = document.elementFromPoint(close.left + close.width / 2, close.top + close.height / 2);
      return {
        distance: node.scrollTop,
        closeInside: close.top >= frame.top && close.bottom <= frame.bottom,
        closeOnTop: Boolean(hit?.closest('#close-dialog')),
        titleTop: Math.round(document.querySelector('#dialog-title').getBoundingClientRect().top - frame.top),
      };
    });
    assert.ok(scrolled.distance > 60, name + ' should be long enough to scroll: ' + scrolled.distance);
    assert.deepEqual([scrolled.closeInside, scrolled.closeOnTop], [true, true], name + ' lost its close control');
    assert.ok(scrolled.titleTop >= 0 && scrolled.titleTop < 30, name + ' title at ' + scrolled.titleTop);
    await page.locator('#close-dialog').click();
    await dialog.waitFor({ state: 'hidden' });
  }
});

test('the promotion choices have their final size before their pictures arrive', async t => {
  const page = await openBoard(t, { width: 360, height: 800 });
  await importBackup(page, { active: { id: 'promote', playerColor: 'w', level: beginner, startedAt: 1,
    moves: ['h2h4', 'd7d5', 'h4h5', 'b8d7', 'h5h6', 'd7f6', 'h6g7', 'e8d7', 'h1h6', 'f6e8'] } });
  // Fetch the choices' pictures afresh, slowly, as a cold start would.
  const devtools = await page.context().newCDPSession(page);
  await devtools.send('Network.setCacheDisabled', { cacheDisabled: true });
  await page.route('**/pieces/**', async route => {
    await new Promise(resolve => setTimeout(resolve, 250));
    await route.continue();
  });
  await page.evaluate(() => {
    // Measure in the same task that fills the dialog, before any picture has loaded.
    window.promotionSizes = [];
    new MutationObserver(() => {
      const choice = document.querySelector('.promotions button');
      if (choice) window.promotionSizes.push({ width: choice.getBoundingClientRect().width, height: choice.getBoundingClientRect().height, loaded: choice.querySelector('img').complete });
    }).observe(document.querySelector('#dialog-body'), { childList: true });
  });
  await square(page, 'g7').click();
  await square(page, 'f8').click();
  const queen = page.getByRole('button', { name: 'Queen', exact: true });
  await queen.waitFor();
  await page.waitForFunction(() => [...document.querySelectorAll('.promotions img')].every(img => img.complete && img.naturalWidth));
  const [early] = await page.evaluate(() => window.promotionSizes);
  const settled = await queen.boundingBox();
  assert.equal(early.loaded, false, 'the first measurement should come before the pictures');
  // A choice is a square of the board with a line for its name, and at least 48 px each way.
  assert.ok(settled.width >= 48 && settled.height >= 48 && settled.height < 80, 'choice size ' + JSON.stringify(settled));
  assert.deepEqual([early.width, early.height], [settled.width, settled.height]);
});

test('landscape phones stand the player strips beside a board that uses the full height', async t => {
  for (const [width, height, least] of [[740, 360, 36], [844, 390, 40]]) {
    const page = await openBoard(t, { width, height });
    const layout = await page.evaluate(() => {
      const box = selector => document.querySelector(selector).getBoundingClientRect();
      const seats = ['#top-seat', '#bottom-seat'].map(id => {
        const seat = box(id);
        // Every word of a strip has to lie inside it: the strip clips what does not fit.
        const cut = [...document.querySelectorAll(id + ' strong, ' + id + ' .seat-sub, ' + id + ' .side-name')].filter(node => {
          const text = node.getBoundingClientRect();
          return text.left < seat.left - .5 || text.right > seat.right + .5 || text.top < seat.top - .5 || text.bottom > seat.bottom + .5
            || node.scrollWidth > node.clientWidth;
        }).map(node => node.textContent);
        return { left: seat.left, right: seat.right, top: seat.top, bottom: seat.bottom, cut };
      });
      return {
        page: [document.documentElement.scrollWidth, document.documentElement.scrollHeight],
        screen: [innerWidth, innerHeight],
        board: box('#board'), frame: box('.frame'), cell: box('#board [data-square="e4"]'), actions: box('.match-actions'), seats,
        small: [...document.querySelectorAll('.masthead a, .masthead button, .match-actions button')]
          .map(node => { const b = node.getBoundingClientRect(); return [node.id || node.textContent.trim(), Math.round(b.width), Math.round(b.height)]; })
          .filter(([, w, h]) => w < 48 || h < 48),
      };
    });
    assert.deepEqual(layout.page, layout.screen, width + ' px landscape scrolls');
    assert.ok(layout.board.bottom <= layout.screen[1] && layout.board.right <= layout.screen[0], 'board leaves the screen: ' + JSON.stringify(layout.board));
    assert.ok(layout.actions.bottom <= layout.screen[1], 'actions below the fold: ' + layout.actions.bottom);
    assert.ok(Math.abs(layout.cell.width - layout.cell.height) < .5, 'squares are not square');
    assert.ok(layout.cell.width >= least, `${width}x${height} squares are ${layout.cell.width} px, under ${least}`);
    assert.deepEqual(layout.small, [], width + ' px landscape controls under 48 px');
    const [top, bottom] = layout.seats;
    for (const seat of layout.seats) {
      assert.ok(seat.left >= layout.board.right, 'a player strip is not beside the board: ' + JSON.stringify(seat));
      assert.ok(seat.top >= layout.frame.top - .5 && seat.bottom <= layout.frame.bottom + .5, 'a player strip is taller than the board');
      assert.deepEqual(seat.cut, [], 'player strip text is cut off');
    }
    assert.ok(top.bottom <= bottom.top + .5, 'the player strips overlap');
    t.diagnostic(`${width}x${height}: ${Math.round(layout.cell.width * 10) / 10} px squares`);

    // The result sheet opens beside the board and both player strips, covering neither.
    await square(page, 'e2').tap();
    await square(page, 'e4').tap();
    await waitForHalfMoves(page, 2);
    await page.locator('#game-options').tap();
    await page.locator('#resign').tap();
    await page.getByRole('dialog').getByRole('button', { name: 'Resign game' }).tap();
    await page.getByRole('dialog', { name: 'You lost' }).waitFor();
    const sheet = await page.locator('#dialog').evaluate(dialog => {
      const box = dialog.getBoundingClientRect();
      return { left: box.left, right: box.right, bottom: box.bottom, scrolls: dialog.scrollHeight > dialog.clientHeight + 1 };
    });
    assert.ok(sheet.left >= bottom.right, `the result covers the player strips: ${sheet.left} < ${bottom.right}`);
    assert.ok(sheet.right <= width && sheet.bottom <= height && !sheet.scrolls, 'the result does not fit: ' + JSON.stringify(sheet));
    await page.context().close();
  }
});

test('a short landscape screen keeps the player strips above and below the board', async t => {
  const page = await openBoard(t, { width: 640, height: 360 });
  const layout = await page.evaluate(() => {
    const box = selector => document.querySelector(selector).getBoundingClientRect();
    return { page: [document.documentElement.scrollWidth, document.documentElement.scrollHeight], screen: [innerWidth, innerHeight],
      board: box('#board'), top: box('#top-seat'), bottom: box('#bottom-seat'), actions: box('.match-actions') };
  });
  assert.deepEqual(layout.page, layout.screen);
  assert.ok(layout.top.bottom <= layout.board.top && layout.bottom.top >= layout.board.bottom, 'the strips are not above and below the board');
  assert.ok(layout.bottom.bottom <= layout.screen[1] && layout.actions.bottom <= layout.screen[1], 'the board column leaves the screen');
});
