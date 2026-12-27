// Run after npm run build. The promotion chooser: four pieces on the file the pawn arrives
// on, the queen on its square, over a quietened board that does not move.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium } from '@playwright/test';
import { preview } from 'vite';
import { waitForHalfMoves } from './support.mjs';

const beginner = { id: 'beginner', name: 'Beginner', rating: 450 };
// White pawns one step from the last rank: on b7 beside the a8 rook, on g7 beside the h8 rook,
// on g7 with f8 and h8 to take, and on a7 with a8 empty in front of it.
const takesA8 = ['a2a4', 'h7h5', 'a4a5', 'h5h4', 'a5a6', 'h4h3', 'a6b7', 'h3g2'];
const takesH8 = ['h2h4', 'a7a5', 'h4h5', 'a5a4', 'h5h6', 'a4a3', 'h6g7', 'a3b2'];
const takesF8 = ['h2h4', 'd7d5', 'h4h5', 'b8d7', 'h5h6', 'd7f6', 'h6g7', 'e8d7', 'h1h6', 'f6e8'];
const pushesA8 = ['a2a4', 'b7b5', 'a4b5', 'a7a6', 'b5a6', 'b8c6', 'a6a7', 'a8b8'];
// A black pawn on b2 with a1 and c1 to take. Black sees the first rank at the top.
const blackTakesA1 = ['g1f3', 'a7a5', 'f3g1', 'a5a4', 'g1f3', 'a4a3', 'f3g1', 'a3b2', 'g1f3'];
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

async function importGame(page, moves, playerColor = 'w') {
  await page.locator('#stats-tab').click();
  await page.getByRole('heading', { name: 'Your record' }).waitFor();
  await page.locator('#backup-file').setInputFiles({
    name: 'games.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({
      format: 'pocket-chess', version: 1, games: [],
      active: { id: 'promotion', playerColor, level: beginner, moves, startedAt: Date.now() - 60_000 },
    })),
  });
  await page.getByRole('dialog').getByRole('button', { name: 'Import backup' }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await page.locator('#notice').evaluate(notice => { notice.hidden = true; });
  await page.locator('#board-tab').click();
  await page.getByRole('heading', { name: 'Your move' }).waitFor();
}

async function openGame(t, moves, { playerColor = 'w', viewport = { width: 412, height: 915 }, theme = 'light', wood = false,
  speed = '0', touch = true, context: settings = {} } = {}) {
  const context = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch, colorScheme: 'light', ...settings });
  t.after(() => context.close());
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, [], 'the page reported an error'));
  await context.addInitScript(([theme, wood, speed]) => {
    localStorage.setItem('pocket-chess-bot-move-delay', '0');
    localStorage.setItem('pocket-chess-move-animation-speed', speed);
    localStorage.setItem('pocket-chess-appearance', theme);
    if (wood) localStorage.setItem('pocket-chess-piece-style', 'wood');
  }, [theme, wood, speed]);
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator('#board [data-square="e2"]').waitFor();
  await importGame(page, moves, playerColor);
  await page.evaluate(() => document.fonts.ready);
  page.touch = touch;
  return page;
}

const square = (page, name) => page.locator('#board [data-square="' + name + '"]');
const chooser = page => page.getByRole('dialog', { name: 'Promote your pawn' });
const choice = (page, type) => page.locator('[data-promote="' + type + '"]');
const press = (page, target) => page.touch ? target.tap() : target.click();

// Choosing the pawn changes the guidance line, which can rewrap beside the board in landscape.
// A test that compares the page before and after the chooser measures it in between, with `measure`.
async function openChooser(page, from, to, measure) {
  await press(page, square(page, from));
  const chosen = measure ? await measure() : undefined;
  await press(page, square(page, to));
  await chooser(page).waitFor();
  return chosen;
}

/** Boxes of everything the chooser must line up with, in viewport pixels. */
function geometry(page, target) {
  return page.evaluate(target => {
    const box = node => {
      const { left, top, right, bottom, width, height } = node.getBoundingClientRect();
      return { left, top, right, bottom, width, height };
    };
    const choices = [...document.querySelectorAll('.promotions [data-promote]')].map(button => {
      const rect = box(button);
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return { type: button.dataset.promote, name: button.textContent, ...rect, tappable: hit?.closest('[data-promote]') === button };
    });
    return {
      board: box(document.querySelector('#board')),
      square: box(document.querySelector('#board [data-square="' + target + '"]')),
      dialog: box(document.querySelector('#dialog')),
      strip: box(document.querySelector('.promotions')),
      edge: document.querySelector('.promotions').dataset.edge,
      choices,
      screen: { width: innerWidth, height: innerHeight },
      page: { width: document.documentElement.scrollWidth, scroll: [scrollX, scrollY] },
    };
  }, target);
}

/** Where the page's own blocks sit. None of them may move for the chooser. */
function layout(page) {
  return page.evaluate(() => Object.fromEntries(['#board', '.table', '.match-header', '.match-actions', '.scoresheet'].map(selector => {
    const { left, top, width, height } = document.querySelector(selector).getBoundingClientRect();
    return [selector, [left, top, width, height]];
  }).concat([['scroll', [scrollX, scrollY, document.documentElement.scrollWidth, document.documentElement.scrollHeight]]])));
}

const near = (a, b, slack = .5) => Math.abs(a - b) <= slack;

const scenes = [
  { name: 'a8, taken from b7', moves: takesA8, from: 'b7', to: 'a8', side: 'left' },
  { name: 'a8, reached from a7', moves: pushesA8, from: 'a7', to: 'a8', side: 'left' },
  { name: 'h8, taken from g7', moves: takesH8, from: 'g7', to: 'h8', side: 'right' },
  { name: 'f8, taken from g7', moves: takesF8, from: 'g7', to: 'f8' },
  { name: 'a1 for Black on the turned board', moves: blackTakesA1, color: 'b', from: 'b2', to: 'a1', side: 'right' },
  { name: 'c1 for Black on the turned board', moves: blackTakesA1, color: 'b', from: 'b2', to: 'c1' },
];

for (const viewport of [{ width: 320, height: 640 }, { width: 412, height: 915 }, { width: 740, height: 360 }, { width: 1280, height: 900 }]) {
  test(`at ${viewport.width} by ${viewport.height} the chooser stands on the pawn's file at the top of the board, on screen, with choices of 48 px or more`, async t => {
    for (const scene of scenes) {
      const page = await openGame(t, scene.moves, { viewport, playerColor: scene.color, touch: viewport.width < 900 });
      const resting = await openChooser(page, scene.from, scene.to, () => layout(page));
      const where = `${viewport.width} px, ${scene.name}: `;
      const { board, square: target, dialog, strip, edge, choices, screen, page: sheet } = await geometry(page, scene.to);

      // The dialog is the board's own box, and the page under it has not moved.
      for (const side of ['left', 'top', 'width', 'height']) assert.ok(near(dialog[side], board[side]), where + 'dialog ' + side + ' ' + dialog[side] + ' against board ' + board[side]);
      assert.deepEqual(await layout(page), resting, where + 'the page moved when the chooser opened');
      assert.equal(sheet.width, screen.width, where + 'the page scrolls sideways');

      // The strip starts on the top rank and stays inside the board and the screen.
      assert.equal(edge, 'top', where + 'edge');
      assert.ok(near(target.top, board.top), where + 'the promotion square is not on the top rank as the player sees it');
      assert.ok(near(strip.top, board.top), where + 'strip top ' + strip.top + ' against board top ' + board.top);
      assert.ok(strip.left >= board.left - .5 && strip.right <= board.right + .5 && strip.bottom <= board.bottom + .5,
        where + 'strip leaves the board: ' + JSON.stringify(strip));
      assert.ok(strip.left >= 0 && strip.right <= screen.width && strip.top >= 0 && strip.bottom <= screen.height, where + 'strip leaves the screen: ' + JSON.stringify(strip));

      // It is centred on the file. Where a choice is wider than a square, a strip on the a-file
      // or the h-file stops at the board's edge instead of hanging over it.
      const centre = target.left + target.width / 2;
      const spare = Math.max(0, (strip.width - target.width) / 2);
      if (scene.side === 'left') assert.ok(near(strip.left, board.left), where + 'strip left ' + strip.left);
      else if (scene.side === 'right') assert.ok(near(strip.right, board.right), where + 'strip right ' + strip.right);
      else assert.ok(near(strip.left + strip.width / 2, centre), where + 'strip is off its file: ' + (strip.left + strip.width / 2) + ' against ' + centre);
      assert.ok(Math.abs(strip.left + strip.width / 2 - centre) <= spare + .5, where + 'strip is more than its overhang away from the file');
      assert.ok(near(strip.width, Math.max(48, target.width)), where + 'strip width ' + strip.width + ' for a ' + target.width + ' px square');

      // Queen first, on the promotion square itself, then rook, bishop and knight below her.
      assert.deepEqual(choices.map(item => item.type + ' ' + item.name), ['q Queen', 'r Rook', 'b Bishop', 'n Knight'], where + 'order');
      const [queen] = choices;
      assert.ok(queen.left <= centre && queen.right >= centre && queen.top <= target.top + .5 && queen.bottom >= target.bottom - .5,
        where + 'the queen does not cover the promotion square: ' + JSON.stringify(queen));
      choices.forEach((item, index) => {
        assert.ok(item.width >= 48 && item.height >= 48, where + item.name + ' is ' + item.width + ' by ' + item.height);
        assert.ok(item.left >= 0 && item.right <= screen.width && item.top >= 0 && item.bottom <= screen.height, where + item.name + ' leaves the screen');
        assert.ok(item.tappable, where + item.name + ' is covered');
        if (index) assert.ok(near(item.top, choices[index - 1].bottom), where + item.name + ' does not follow the choice above it');
      });
      assert.match(await choice(page, 'q').locator('img').getAttribute('src'), scene.color === 'b' ? /\/bq\.svg$/ : /\/wq\.svg$/, where + 'piece colour');

      await page.keyboard.press('Escape');
      await chooser(page).waitFor({ state: 'hidden' });
      assert.deepEqual(await layout(page), resting, where + 'the page moved when the chooser closed');
      if (scene === scenes[0]) t.diagnostic(`${viewport.width}x${viewport.height}: ${Math.round(target.width * 10) / 10} px squares, choices ${queen.width} by ${queen.height} px`);
      await page.context().close();
    }
  });
}

test('a promotion in fullscreen stays on its square and returns to the board after the choice', async t => {
  const page = await openGame(t, takesH8, { viewport: { width: 740, height: 360 }, speed: '0' });
  await page.getByRole('button', { name: 'Fullscreen board', exact: true }).tap();
  await page.waitForFunction(() => document.fullscreenElement === document.documentElement);
  await page.locator('#board [data-square="g7"]').tap();
  await page.locator('#board [data-square="h8"]').tap();
  const chooser = page.getByRole('dialog');
  assert.deepEqual(await chooser.boundingBox(), await page.locator('#board').boundingBox());
  assert.equal(await chooser.getByRole('button', { name: 'Knight' }).isVisible(), true);
  await chooser.getByRole('button', { name: 'Knight' }).tap();
  await chooser.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#board [data-square="h8"]').getAttribute('data-piece'), 'wn');
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains('board-only')), true);
});

test('a tap on the quietened board or beside it cancels like Escape and Android Back, and the pawn has not moved', async t => {
  const page = await openGame(t, takesF8);
  const state = () => page.evaluate(() => ({
    g7: document.querySelector('#board [data-square="g7"]').dataset.piece,
    f8: document.querySelector('#board [data-square="f8"]').dataset.piece,
    selected: [...document.querySelectorAll('#board .selected')].map(cell => cell.dataset.square),
    targets: [...document.querySelectorAll('#board .legal')].map(cell => cell.dataset.square).sort(),
    moves: document.querySelectorAll('#moves .move-row span:not(.number)').length,
    focus: document.activeElement.dataset.square ?? document.activeElement.tagName,
    open: document.querySelector('#dialog').open,
    placement: document.querySelector('#dialog').getAttribute('style') || '',
  }));
  const untouched = { g7: 'wp', f8: 'bb', selected: ['g7'], targets: ['f8', 'h8'], moves: 10, focus: 'f8', open: false, placement: '' };

  await openChooser(page, 'g7', 'f8');
  assert.equal(await page.locator('#dialog').getAttribute('aria-describedby'), 'promote-note');
  assert.equal(await page.locator('#promote-note').textContent(), 'Choose a piece for f8.');
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Queen');

  // On the dimmed board, over one of the player's own pawns. The tap must not reach that pawn.
  const cancels = [
    ['a tap on the board', async () => { const box = await square(page, 'b2').boundingBox(); await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2); }],
    // A fingertip this far from the strip is not aiming at it. (Nearer than that, a phone
    // gives the tap to the choice beside it, as it does for any button.)
    ['a tap a square away from the strip', async () => { const box = await page.locator('.promotions').boundingBox(); await page.touchscreen.tap(box.x - 48, box.y + box.height / 2); }],
    ['a tap above the board', async () => { const box = await page.locator('.masthead').boundingBox(); await page.touchscreen.tap(box.x + 30, box.y + box.height / 2); }],
    ['a tap below the board', async () => { const box = await page.locator('#new-game').boundingBox(); await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2); }],
    ['Escape', () => page.keyboard.press('Escape')],
    ['Android Back', async () => assert.equal(await page.evaluate(androidBack), true)],
  ];
  for (const [name, cancel] of cancels) {
    await cancel();
    await chooser(page).waitFor({ state: 'hidden' });
    // The close event that tidies up arrives a frame after the dialog shuts.
    await page.waitForFunction(() => !document.querySelector('#dialog').getAttribute('style'));
    assert.deepEqual(await state(), untouched, name);
    assert.equal(await page.locator('#match-title').textContent(), 'Your move', name);
    assert.equal(new URL(page.url()).hash, '#board', name);
    // The same square opens it again.
    await square(page, 'f8').tap();
    await chooser(page).waitFor();
  }
  assert.equal(await page.evaluate(androidBack), true);
  await chooser(page).waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(androidBack), false);

  // The other target is still on offer after a cancel, and a choice there is played.
  await square(page, 'h8').tap();
  await chooser(page).waitFor();
  assert.equal(await page.locator('#promote-note').textContent(), 'Choose a piece for h8.');
  await choice(page, 'r').tap();
  await chooser(page).waitFor({ state: 'hidden' });
  assert.equal(await square(page, 'h8').getAttribute('data-piece'), 'wr');
  assert.equal(await square(page, 'g7').getAttribute('data-piece'), '');
  await waitForHalfMoves(page, 12);
  assert.equal(await page.locator('#moves .move-row').nth(5).locator('span').nth(1).textContent(), 'gxh8=R');

  // The next dialog is an ordinary one again: centred, with its title bar and close control.
  await page.locator('#new-game').tap();
  await page.getByRole('dialog', { name: 'New game' }).waitFor();
  const ordinary = await page.evaluate(() => {
    const box = document.querySelector('#dialog').getBoundingClientRect();
    const close = document.querySelector('#close-dialog');
    return { centred: Math.abs(box.left + box.width / 2 - innerWidth / 2) < 1, width: box.width,
      head: getComputedStyle(document.querySelector('.dialog-head')).display, close: getComputedStyle(close).opacity,
      style: document.querySelector('#dialog').getAttribute('style') || '' };
  });
  assert.deepEqual(ordinary, { centred: true, width: ordinary.width, head: 'flex', close: '1', style: '' });
  assert.ok(ordinary.width > 300, 'New game dialog is ' + ordinary.width + ' px wide');
});

test('the chooser keeps to the board while the page scrolls or the screen turns', async t => {
  const page = await openGame(t, takesF8, { viewport: { width: 320, height: 640 } });
  await page.evaluate(() => window.scrollTo(0, 140));
  const scrolled = await layout(page);
  assert.equal(scrolled.scroll[1], 140);
  await openChooser(page, 'g7', 'f8');
  // Opening it does not scroll the page to meet it.
  assert.deepEqual(await layout(page), scrolled);
  const fits = async where => {
    const { board, square: target, dialog, strip, choices, screen, page: sheet } = await geometry(page, 'f8');
    for (const side of ['left', 'top', 'width', 'height']) assert.ok(near(dialog[side], board[side]), where + ': dialog ' + side + ' ' + dialog[side] + ' against board ' + board[side]);
    assert.ok(near(strip.top, board.top) && near(strip.left + strip.width / 2, target.left + target.width / 2), where + ': strip ' + JSON.stringify(strip));
    assert.ok(choices.every(item => item.width >= 48 && item.height >= 48), where + ': ' + JSON.stringify(choices));
    assert.equal(sheet.width, screen.width, where + ': the page scrolls sideways');
  };
  await fits('opened on a scrolled page');
  await page.evaluate(() => window.scrollTo(0, 40));
  await fits('after scrolling');
  // The phone is turned on its side. The board is laid out again and the chooser follows it.
  await page.setViewportSize({ width: 640, height: 320 });
  await page.waitForFunction(() => {
    const board = document.querySelector('#board').getBoundingClientRect();
    const dialog = document.querySelector('#dialog').getBoundingClientRect();
    return Math.abs(board.left - dialog.left) < .5 && Math.abs(board.top - dialog.top) < .5 && Math.abs(board.width - dialog.width) < .5;
  });
  await fits('after turning the phone');
  // On a board this short the four choices share its height and still fit inside it.
  const { board, strip } = await geometry(page, 'f8');
  assert.ok(strip.bottom <= board.bottom + .5, 'strip ' + strip.bottom + ' runs past the board at ' + board.bottom);
  await choice(page, 'q').tap();
  await chooser(page).waitFor({ state: 'hidden' });
  assert.equal(await square(page, 'f8').getAttribute('data-piece'), 'wq');
});

test('on a board the player has turned round, the strip runs up from the bottom rank with the queen on the square', async t => {
  const page = await openGame(t, takesF8, { viewport: { width: 360, height: 720 } });
  await page.locator('#game-options').tap();
  await page.locator('#flip-board').tap();
  await openChooser(page, 'g7', 'f8');
  const { board, square: target, strip, edge, choices, screen } = await geometry(page, 'f8');
  assert.equal(edge, 'bottom');
  assert.ok(near(target.bottom, board.bottom) && near(strip.bottom, board.bottom) && strip.top >= board.top - .5, JSON.stringify({ target, strip, board }));
  assert.ok(near(strip.left + strip.width / 2, target.left + target.width / 2));
  const [queen, rook, bishop, knight] = choices;
  assert.ok(near(queen.bottom, board.bottom) && queen.top <= target.top + .5, 'the queen is not on the promotion square');
  assert.ok(near(rook.bottom, queen.top) && near(bishop.bottom, rook.top) && near(knight.bottom, bishop.top), 'the others do not stand above her');
  assert.ok(choices.every(item => item.width >= 48 && item.height >= 48 && item.tappable && item.bottom <= screen.height), JSON.stringify(choices));
  // Up is toward the rook here, and the keyboard still starts on the queen.
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Queen');
  await page.keyboard.press('ArrowUp');
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Rook');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await chooser(page).waitFor({ state: 'hidden' });
  assert.equal(await square(page, 'f8').getAttribute('data-piece'), 'wq');
});

test('the keyboard starts on the queen, walks the strip, reaches a close control it can see, and returns to the square', async t => {
  const page = await openGame(t, takesF8, { viewport: { width: 1280, height: 900 }, touch: false });
  const focused = () => page.evaluate(() => {
    const node = document.activeElement;
    return node.dataset.square ?? (node.id || node.textContent.trim());
  });
  await square(page, 'g7').focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowLeft');
  assert.equal(await focused(), 'f8');
  await page.keyboard.press('Enter');
  await chooser(page).waitFor();
  assert.equal(await focused(), 'Queen');
  // The queen carries the board's dashed keyboard ring, not the page's solid one.
  assert.deepEqual(await choice(page, 'q').evaluate(button => {
    const style = getComputedStyle(button);
    return [button.matches(':focus-visible'), style.outlineStyle, style.outlineWidth];
  }), [true, 'dashed', '3px']);
  const walk = async (key, expected) => { await page.keyboard.press(key); assert.equal(await focused(), expected, key); };
  await walk('ArrowUp', 'Queen');
  await walk('ArrowDown', 'Rook');
  await walk('ArrowDown', 'Bishop');
  await walk('ArrowDown', 'Knight');
  await walk('ArrowDown', 'Knight');
  await walk('ArrowUp', 'Bishop');
  await walk('Shift+Tab', 'Rook');
  await walk('Tab', 'Bishop');

  // The close control is unseen until the keyboard reaches it, then stands clear under the strip.
  const close = page.locator('#close-dialog');
  assert.equal(await close.evaluate(button => getComputedStyle(button).opacity), '0');
  for (let presses = 0; presses < 4 && await focused() !== 'close-dialog'; presses++) await page.keyboard.press('Tab');
  assert.equal(await focused(), 'close-dialog');
  const shown = await page.evaluate(() => {
    const box = selector => document.querySelector(selector).getBoundingClientRect();
    const [button, strip, board] = [box('#close-dialog'), box('.promotions'), box('#board')];
    return { opacity: getComputedStyle(document.querySelector('#close-dialog')).opacity, name: document.querySelector('#close-dialog').getAttribute('aria-label'),
      size: [button.width, button.height], below: button.top >= strip.bottom, inside: button.bottom <= board.bottom && button.left >= board.left && button.right <= board.right,
      centred: Math.abs(button.left + button.width / 2 - strip.left - strip.width / 2) < .5 };
  });
  assert.deepEqual(shown, { opacity: '1', name: 'Close dialog', size: [48, 48], below: true, inside: true, centred: true });
  await page.keyboard.press('Enter');
  await chooser(page).waitFor({ state: 'hidden' });
  assert.equal(await focused(), 'f8');
  assert.equal(await square(page, 'g7').getAttribute('data-piece'), 'wp');

  // Escape cancels and returns to the square too. Enter there opens the chooser again.
  await page.keyboard.press('Enter');
  await chooser(page).waitFor();
  await page.keyboard.press('Escape');
  await chooser(page).waitFor({ state: 'hidden' });
  assert.equal(await focused(), 'f8');
  await page.keyboard.press('Enter');
  await chooser(page).waitFor();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await chooser(page).waitFor({ state: 'hidden' });
  assert.equal(await square(page, 'f8').getAttribute('data-piece'), 'wb');
  assert.equal(await focused(), 'f8');
});

/** WCAG contrast between two opaque colours given as rgb() strings. */
function contrast(first, second) {
  const light = color => {
    const [r, g, b] = color.match(/[\d.]+/g).slice(0, 3).map(value => {
      const channel = Number(value) / 255;
      return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
    });
    return .2126 * r + .7152 * g + .0722 * b;
  };
  const [high, low] = [light(first), light(second)].sort((a, b) => b - a);
  return (high + .05) / (low + .05);
}

test('both themes draw the chooser from their own board colours, in both piece sets, with every piece named', async t => {
  const seen = {};
  for (const theme of ['light', 'dark']) for (const wood of [false, true]) {
    const page = await openGame(t, takesF8, { viewport: { width: 320, height: 640 }, theme, wood });
    await openChooser(page, 'g7', 'f8');
    await page.waitForFunction(() => [...document.querySelectorAll('.promotions img')].every(img => img.complete && img.naturalWidth));
    const drawn = await page.evaluate(() => {
      const probe = document.body.appendChild(document.createElement('i'));
      const token = name => {
        probe.style.color = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
        return getComputedStyle(probe).color;
      };
      const style = selector => getComputedStyle(document.querySelector(selector));
      const result = {
        theme: document.documentElement.dataset.theme,
        strip: [style('.promotions').backgroundColor, token('--piece-well')],
        queen: [style('[data-promote="q"]').backgroundColor, token('--selected')],
        queenRing: [style('[data-promote="q"]').boxShadow.includes(token('--board-ring')), true],
        rook: [style('[data-promote="r"]').backgroundColor, 'rgba(0, 0, 0, 0)'],
        ink: [style('[data-promote="r"]').color, token('--piece-well-ink')],
        scrim: [style('#dialog-body').backgroundColor, token('--backdrop-soft')],
        backdrop: [getComputedStyle(document.querySelector('#dialog'), '::backdrop').backgroundColor, 'rgba(0, 0, 0, 0)'],
        pictures: [...document.querySelectorAll('.promotions img')].map(img => new URL(img.src).pathname),
        names: [...document.querySelectorAll('.promotions [data-promote]')].map(button => {
          // The name is real text under the picture, inside its choice and not cut off. Its
          // line box may reach a pixel or two over the picture's edge, where no ink is.
          const range = document.createRange();
          range.selectNodeContents(button.lastChild);
          const [text, picture, box] = [range.getBoundingClientRect(), button.querySelector('img').getBoundingClientRect(), button.getBoundingClientRect()];
          return { name: button.textContent, size: parseFloat(getComputedStyle(button).fontSize),
            placed: text.top >= picture.bottom - 2 && text.bottom <= box.bottom && text.left >= box.left && text.right <= box.right && text.height > 8,
            picture: picture.height };
        }),
      };
      probe.remove();
      return result;
    });
    const where = theme + (wood ? ' wood' : ' classic');
    assert.equal(drawn.theme, theme, where);
    for (const part of ['strip', 'queen', 'queenRing', 'rook', 'ink', 'scrim', 'backdrop']) assert.equal(drawn[part][0], drawn[part][1], where + ' ' + part);
    assert.deepEqual(drawn.pictures, ['q', 'r', 'b', 'n'].map(type => wood ? '/pieces/w' + type + '.webp' : '/pieces/classic/w' + type + '.svg'), where);
    assert.deepEqual(drawn.names.map(item => item.name), ['Queen', 'Rook', 'Bishop', 'Knight'], where);
    // At this size a square is about 37 px, and the picture in a choice is no smaller than that.
    for (const item of drawn.names) assert.ok(item.placed && item.size >= 11 && item.picture >= 36, where + ' ' + JSON.stringify(item));
    const figures = [contrast(drawn.ink[0], drawn.strip[0]), contrast(drawn.ink[0], drawn.queen[0])].map(value => Math.round(value * 10) / 10);
    assert.ok(figures.every(value => value >= 7), where + ' names contrast ' + figures);
    seen[theme] = { ...drawn, figures };
    await page.context().close();
  }
  for (const part of ['strip', 'queen', 'ink', 'scrim']) assert.notEqual(seen.light[part][0], seen.dark[part][0], part + ' is the same in both themes');
  for (const theme of ['light', 'dark']) t.diagnostic(`${theme}: names ${seen[theme].figures[0]}:1 on the strip, ${seen[theme].figures[1]}:1 on the queen`);
});

test('a system that forces its own colours leaves the chooser the board’s colours', async t => {
  for (const theme of ['light', 'dark']) {
    const page = await openGame(t, takesF8, { theme, context: { forcedColors: 'active' } });
    await openChooser(page, 'g7', 'f8');
    const colors = await page.evaluate(() => {
      const probe = document.body.appendChild(document.createElement('i'));
      probe.style.forcedColorAdjust = 'none';
      const token = name => {
        probe.style.color = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
        return getComputedStyle(probe).color;
      };
      const fill = selector => getComputedStyle(document.querySelector(selector)).backgroundColor;
      const result = {
        forced: matchMedia('(forced-colors: active)').matches,
        drawn: [fill('.promotions'), fill('[data-promote="q"]'), getComputedStyle(document.querySelector('[data-promote="r"]')).color, fill('#dialog-body')],
        expected: [token('--piece-well'), token('--selected'), token('--piece-well-ink'), token('--backdrop-soft')],
      };
      probe.remove();
      return result;
    });
    assert.equal(colors.forced, true);
    assert.deepEqual(colors.drawn, colors.expected, theme);
    await choice(page, 'b').tap();
    await chooser(page).waitFor({ state: 'hidden' });
    assert.equal(await square(page, 'f8').getAttribute('data-piece'), 'wb');
    await page.context().close();
  }
});

test('the entrance follows the move animation setting, is short, moves nothing on the page, and Off shows the chooser at once', async t => {
  const motion = page => page.evaluate(() => ({
    chooser: document.querySelector('#dialog').getAnimations({ subtree: true }).map(animation => ({
      on: animation.effect.target.id || animation.effect.target.className, duration: animation.effect.getTiming().duration,
      moves: animation.effect.getKeyframes().flatMap(frame => Object.keys(frame)).filter(key => !['offset', 'easing', 'composite', 'computedOffset'].includes(key)),
    })),
    board: document.querySelector('#board').getAnimations({ subtree: true }).length,
  }));
  for (const [speed, least, most] of [['240', 100, 160], ['120', 40, 100], ['450', 100, 160]]) {
    const page = await openGame(t, takesF8, { speed });
    const resting = await layout(page);
    await page.evaluate(() => {
      // Hold the entrance at its first frame so that it can be looked at.
      const animate = Element.prototype.animate;
      Element.prototype.animate = function (...frames) { const animation = animate.apply(this, frames); if (this.closest('#dialog')) animation.pause(); return animation; };
    });
    await openChooser(page, 'g7', 'f8');
    const running = await motion(page);
    assert.deepEqual(running.chooser.map(item => item.on).sort(), ['dialog-body', 'promotions'], speed);
    // Only color and a clip: nothing that could change the size or place of anything.
    assert.deepEqual([...new Set(running.chooser.flatMap(item => item.moves))].sort(), ['backgroundColor', 'clipPath'], speed);
    for (const item of running.chooser) assert.ok(item.duration >= least && item.duration <= most, speed + ': ' + JSON.stringify(item));
    assert.equal(running.board, 0, speed);
    // The queen is whole from the first frame, and the choices already have their final boxes.
    // (The three still rolled up cannot be tapped yet, so that part is left out of the comparison.)
    const boxes = async () => {
      const measured = await geometry(page, 'f8');
      return { ...measured, choices: measured.choices.map(({ tappable, ...box }) => box) };
    };
    const first = await boxes();
    assert.equal(await page.evaluate(() => {
      const strip = document.querySelector('.promotions');
      const queen = document.querySelector('[data-promote="q"]').getBoundingClientRect();
      const clip = getComputedStyle(strip).clipPath.match(/inset\((-?[\d.]+)px (-?[\d.]+)px ([\d.]+)%/);
      return clip && Number(clip[1]) < 0 && Math.abs(strip.getBoundingClientRect().height * (1 - Number(clip[3]) / 100) - queen.height) < 1;
    }), true, speed + ': the queen is clipped at the start');
    assert.deepEqual(await layout(page), resting, speed + ': the page moved at the start of the entrance');
    await page.evaluate(() => { for (const animation of document.querySelector('#dialog').getAnimations({ subtree: true })) animation.finish(); });
    await page.waitForFunction(() => !document.querySelector('#dialog').getAnimations({ subtree: true }).length);
    assert.deepEqual(await boxes(), first, speed + ': the chooser changed shape during its entrance');
    assert.ok((await geometry(page, 'f8')).choices.every(item => item.tappable), speed + ': a choice cannot be tapped after the entrance');
    assert.deepEqual(await layout(page), resting, speed + ': the page moved by the end of the entrance');
    assert.equal(await page.locator('.promotions').evaluate(strip => getComputedStyle(strip).clipPath), 'none', speed);
    await page.context().close();
  }

  // Off, and System default on a device that asks for less motion: nothing animates.
  for (const [speed, settings] of [['0', {}], ['system', { reducedMotion: 'reduce' }]]) {
    const page = await openGame(t, takesF8, { speed, context: settings });
    await page.evaluate(() => {
      window.animated = 0;
      const animate = Element.prototype.animate;
      Element.prototype.animate = function (...frames) { window.animated++; return animate.apply(this, frames); };
    });
    await openChooser(page, 'g7', 'f8');
    assert.deepEqual([await page.evaluate(() => window.animated), (await motion(page)).chooser.length], [0, 0], speed);
    await choice(page, 'q').tap();
    await chooser(page).waitFor({ state: 'hidden' });
    assert.equal(await square(page, 'f8').getAttribute('data-piece'), 'wq');
    assert.equal(await page.evaluate(() => window.animated), 0, speed);
    await page.context().close();
  }
});

test('a choice that can no longer be played closes the chooser and says why, and the pawn can be promoted afresh', async t => {
  const page = await openGame(t, takesF8, { viewport: { width: 320, height: 640 } });
  await openChooser(page, 'g7', 'f8');
  // Undo in a second tab changes the revision while keeping the promotion square available.
  const other = await page.context().newPage();
  await other.goto(server.resolvedUrls.local[0]);
  await other.getByRole('heading', { name: 'Your move' }).waitFor();
  await other.getByRole('button', { name: 'Undo', exact: true }).tap();
  await waitForHalfMoves(other, 8);
  await other.close();
  await waitForHalfMoves(page, 8);
  assert.equal(await chooser(page).isVisible(), true);

  await choice(page, 'q').tap();
  await chooser(page).waitFor({ state: 'hidden' });
  const notice = page.locator('#notice');
  await notice.waitFor();
  assert.match(await notice.textContent(), /^(The position changed since you opened it|This turn has already changed)/);
  assert.equal(await page.locator('.dialog-error').count(), 0);
  assert.deepEqual([await square(page, 'g7').getAttribute('data-piece'), await square(page, 'f8').getAttribute('data-piece')], ['wp', 'bb']);
  await waitForHalfMoves(page, 8);

  await openChooser(page, 'g7', 'f8');
  await choice(page, 'q').tap();
  await chooser(page).waitFor({ state: 'hidden' });
  await waitForHalfMoves(page, 10);
  // The bot can immediately recapture on f8. The score sheet retains the promotion.
  assert.match(await page.locator('#moves .move-row').last().locator('.score-move').first().textContent(), /^gxf8=Q/);
});
