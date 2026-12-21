// Run after npm run build. Castling shown on the board: a small ring on a king that may
// castle this turn, and a ringed, named square for each side once the king is chosen.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium } from '@playwright/test';
import { preview } from 'vite';
import { waitForHalfMoves } from './support.mjs';

const beginner = { id: 'beginner', name: 'Beginner', rating: 450 };
// White to move with both castles legal; one more move and Black has both as well.
const bothSides = ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'f8c5', 'd2d3', 'd7d6', 'c1e3', 'c8e6', 'b1c3', 'd8d7', 'd1d2', 'g8f6'];
const kingsideOnly = bothSides.slice(0, 6);
const whiteInCheck = ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'f8c5', 'd2d3', 'c5b4'];

let browser, server;
before(async () => {
  server = await preview({ logLevel: 'error', preview: { host: '127.0.0.1', port: 0 } });
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  await server?.close();
});

async function openGame(t, moves, { playerColor = 'w', viewport = { width: 360, height: 720 }, theme = 'light', wood = false } = {}) {
  const page = await browser.newPage({ viewport, hasTouch: true, isMobile: true, colorScheme: 'light' });
  t.after(() => page.close());
  await page.addInitScript(([theme, wood]) => {
    localStorage.setItem('pocket-chess-bot-move-delay', '0');
    localStorage.setItem('pocket-chess-move-animation-speed', '0');
    localStorage.setItem('pocket-chess-appearance', theme);
    if (wood) localStorage.setItem('pocket-chess-piece-style', 'wood');
  }, [theme, wood]);
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator('#board [data-square="e2"]').waitFor();
  await page.locator('#stats-tab').tap();
  await page.getByRole('heading', { name: 'Your record' }).waitFor();
  await page.locator('#backup-file').setInputFiles({
    name: 'games.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({
      format: 'pocket-chess', version: 1, games: [],
      active: { id: 'castling', playerColor, level: beginner, moves, startedAt: Date.now() - 60_000 },
    })),
  });
  await page.getByRole('dialog').getByRole('button', { name: 'Import backup' }).tap();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await page.locator('#notice').evaluate(notice => { notice.hidden = true; });
  await page.locator('#board-tab').tap();
  await page.locator('#play').waitFor();
  return page;
}

const square = (page, name) => page.locator('#board [data-square="' + name + '"]');
const marked = (page, name) => page.locator('#board .' + name).evaluateAll(cells => cells.map(cell => cell.dataset.square).sort());
const boardBox = page => page.locator('#board').evaluate(board => {
  const { x, y, width, height } = board.getBoundingClientRect();
  return { x, y, width, height };
});
/** The ring drawn on a square, measured against the square and the plain dot. */
const ring = (page, name) => square(page, name).evaluate(cell => {
  const style = getComputedStyle(cell, '::before');
  const dot = getComputedStyle(cell, '::after');
  const token = getComputedStyle(document.documentElement).getPropertyValue('--legal').trim();
  const probe = Object.assign(document.createElement('i'), { style: 'color:' + token });
  document.body.append(probe);
  const legal = getComputedStyle(probe).color;
  probe.remove();
  const side = cell.getBoundingClientRect().width;
  return {
    shown: style.content !== 'none', round: style.borderTopLeftRadius === '50%',
    share: (parseFloat(style.width) + 2 * parseFloat(style.borderTopWidth)) / side, stroke: parseFloat(style.borderTopWidth),
    color: style.borderTopColor === legal, dot: dot.content !== 'none' ? parseFloat(dot.width) / side : 0, side,
  };
});

for (const viewport of [{ width: 320, height: 640 }, { width: 412, height: 915 }, { width: 740, height: 360 }]) {
  test(`at ${viewport.width} by ${viewport.height} a king that may castle carries a ring, and choosing it rings and names both castling squares`, async t => {
    const page = await openGame(t, bothSides, { viewport });
    const guidance = page.locator('#match-guidance');
    assert.deepEqual(await marked(page, 'can-castle'), ['e1']);
    assert.deepEqual(await marked(page, 'castle'), []);
    assert.equal(await square(page, 'e1').getAttribute('aria-label'), 'e1, White king, can castle');
    const corner = await ring(page, 'e1');
    assert.ok(corner.shown && corner.round && corner.color, JSON.stringify(corner));
    // A corner mark: under a third of the square, with a line of two pixels or more.
    assert.ok(corner.share > .15 && corner.share < .34 && corner.stroke >= 2, JSON.stringify(corner));
    const resting = await boardBox(page);
    const restingGuidance = await guidance.evaluate(line => line.getBoundingClientRect().height);

    await square(page, 'e1').tap();
    assert.deepEqual(await marked(page, 'can-castle'), []);
    assert.deepEqual(await marked(page, 'castle'), ['c1', 'g1']);
    assert.deepEqual(await marked(page, 'legal'), ['c1', 'd1', 'e2', 'f1', 'g1']);
    assert.equal(await square(page, 'g1').getAttribute('aria-label'), 'g1, empty, legal move, castles kingside');
    assert.equal(await square(page, 'c1').getAttribute('aria-label'), 'c1, empty, legal move, castles queenside');
    assert.equal(await square(page, 'f1').getAttribute('aria-label'), 'f1, empty, legal move');
    assert.equal(await square(page, 'e1').getAttribute('aria-label'), 'e1, White king');
    assert.equal(await guidance.textContent(), 'Choose a highlighted square for your king. The ringed squares castle.');
    for (const name of ['g1', 'c1']) {
      const mark = await ring(page, name);
      assert.ok(mark.shown && mark.round && mark.color, JSON.stringify(mark));
      // A ring around the dot, clear of it, inside the square, with a line of two pixels or more.
      assert.ok(mark.dot > .2 && mark.share > mark.dot + .2 && mark.share <= .62 && mark.stroke >= 2, JSON.stringify(mark));
    }
    assert.equal((await ring(page, 'f1')).shown, false);
    // The longer guidance stays inside the room the status block keeps: the board has not moved.
    assert.deepEqual(await boardBox(page), resting);
    const lineHeight = await guidance.evaluate(line => parseFloat(getComputedStyle(line).lineHeight));
    assert.ok(await guidance.evaluate(line => line.getBoundingClientRect().height) <= lineHeight * 2 + 1);
    t.diagnostic(`guidance ${restingGuidance}px at rest, square ${Math.round(corner.side)}px`);

    // Another piece chosen: the king's mark is back, since castling is still on offer.
    await square(page, 'f3').tap();
    assert.deepEqual(await marked(page, 'can-castle'), ['e1']);
    assert.deepEqual(await marked(page, 'castle'), []);

    // Castling itself is unchanged: the king goes two squares and the rook crosses it.
    await square(page, 'e1').tap();
    await square(page, 'c1').tap();
    await waitForHalfMoves(page, 16);
    assert.equal(await page.locator('#moves .move-row').nth(7).locator('span:not(.number)').first().textContent(), 'O-O-O');
    assert.equal(await square(page, 'c1').getAttribute('data-piece'), 'wk');
    assert.equal(await square(page, 'd1').getAttribute('data-piece'), 'wr');
    assert.deepEqual(await marked(page, 'can-castle'), []);
    assert.deepEqual(await boardBox(page), resting);
  });
}

test('playing Black on the turned board, both castling squares are ringed beside the king on the bottom row', async t => {
  const page = await openGame(t, [...bothSides, 'h2h3'], { playerColor: 'b', viewport: { width: 320, height: 640 } });
  assert.deepEqual(await marked(page, 'can-castle'), ['e8']);
  assert.equal(await square(page, 'e8').getAttribute('aria-label'), 'e8, Black king, can castle');
  const resting = await boardBox(page);
  await square(page, 'e8').tap();
  assert.deepEqual(await marked(page, 'castle'), ['c8', 'g8']);
  assert.equal(await square(page, 'g8').getAttribute('aria-label'), 'g8, empty, legal move, castles kingside');
  assert.equal(await square(page, 'c8').getAttribute('aria-label'), 'c8, empty, legal move, castles queenside');
  assert.equal(await page.locator('#match-guidance').textContent(), 'Choose a highlighted square for your king. The ringed squares castle.');
  // From Black's seat the kingside is on the left.
  const boxes = await Promise.all(['g8', 'e8', 'c8'].map(name => square(page, name).boundingBox()));
  assert.ok(boxes[0].x < boxes[1].x && boxes[1].x < boxes[2].x);
  assert.ok(boxes.every(box => Math.abs(box.y - boxes[0].y) < 1 && box.y + box.height > resting.y + resting.height - 2));
  assert.deepEqual(await boardBox(page), resting);
  await square(page, 'g8').tap();
  await waitForHalfMoves(page, 17);
  assert.equal(await square(page, 'g8').getAttribute('data-piece'), 'bk');
  assert.equal(await square(page, 'f8').getAttribute('data-piece'), 'br');
});

test('with one side open only that square is ringed, in both themes and both piece sets', async t => {
  for (const [theme, wood] of [['light', false], ['dark', false], ['light', true], ['dark', true]]) {
    const page = await openGame(t, kingsideOnly, { theme, wood, viewport: { width: 320, height: 640 } });
    const label = theme + (wood ? ' wood' : ' classic');
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), theme, label);
    assert.equal(await square(page, 'e1').locator('img').getAttribute('src').then(src => /\.webp$/.test(src)), wood, label);
    assert.deepEqual(await marked(page, 'can-castle'), ['e1'], label);
    assert.ok((await ring(page, 'e1')).color, label);
    await square(page, 'e1').tap();
    assert.deepEqual(await marked(page, 'castle'), ['g1'], label);
    assert.deepEqual(await marked(page, 'legal'), ['e2', 'f1', 'g1'], label);
    assert.equal(await page.locator('#match-guidance').textContent(), 'Choose a highlighted square for your king. The ringed square castles.', label);
    const mark = await ring(page, 'g1');
    assert.ok(mark.shown && mark.color && mark.stroke >= 2, label + ' ' + JSON.stringify(mark));
  }
});

test('nothing is marked when castling is not legal: at the start, in check, and after the king has moved', async t => {
  const start = await openGame(t, []);
  assert.deepEqual(await marked(start, 'can-castle'), []);
  await square(start, 'e1').tap();
  assert.deepEqual(await marked(start, 'castle'), []);
  assert.equal(await start.locator('#match-guidance').textContent(), 'This piece has no legal moves. Choose another.');

  const checked = await openGame(t, whiteInCheck);
  assert.equal(await checked.locator('#match-title').textContent(), 'You’re in check');
  assert.deepEqual(await marked(checked, 'can-castle'), []);
  assert.equal(await square(checked, 'e1').getAttribute('aria-label'), 'e1, White king, in check');
  await square(checked, 'e1').tap();
  assert.deepEqual(await marked(checked, 'castle'), []);
  assert.equal(await checked.locator('#match-guidance').textContent(), 'Choose a highlighted square for your king.');

  // The king steps aside and back: the right to castle is gone for the rest of the game.
  const moved = await openGame(t, [...kingsideOnly, 'e1e2', 'a7a6', 'e2e1', 'a6a5']);
  assert.deepEqual(await marked(moved, 'can-castle'), []);
  await square(moved, 'e1').tap();
  assert.deepEqual(await marked(moved, 'castle'), []);
});
