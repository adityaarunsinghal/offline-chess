// Run after npm run build. The appearance setting in the production app: applied before the
// first frame, changed without a reload, and reported to the Android shell.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { chromium } from '@playwright/test';
import { preview } from 'vite';
import { waitForHalfMoves } from './support.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const phone = { viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true };
const policy = "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; worker-src 'self'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'self'";

async function serve(t) {
  await readFile(path.join(root, 'dist/sw.js')); // Fail early if the build step was missed.
  const server = await preview({ root, logLevel: 'error', preview: { host: '127.0.0.1', port: 0 } });
  t.after(async () => { if (server.httpServer.listening) await server.close(); });
  return server;
}

/**
 * Notes what the document looked like at three moments the app cannot influence: when <body>
 * first existed (nothing can be drawn before that), at each of the first frames the browser
 * rendered, and whether the app had drawn its board by then. Runs before any page script.
 */
const watchFirstFrames = target => target.addInitScript(() => {
  const log = window.themeLog = { frames: [], violations: [] };
  const state = () => ({
    theme: document.documentElement.dataset.theme ?? null,
    ground: getComputedStyle(document.documentElement).backgroundColor,
    appStarted: Boolean(document.querySelector('#board')?.childElementCount),
  });
  new MutationObserver((records, observer) => {
    if (!document.body) return;
    // The stylesheet may still be on its way, and nothing is drawn until it arrives.
    log.atBody = { theme: state().theme, appStarted: state().appStarted };
    observer.disconnect();
  }).observe(document, { childList: true, subtree: true });
  requestAnimationFrame(function frame() {
    log.frames.push(state());
    if (log.frames.length < 4) requestAnimationFrame(frame);
  });
  document.addEventListener('securitypolicyviolation', event => log.violations.push(event.violatedDirective + ' ' + event.blockedURI));
});
const store = (target, choice) => target.addInitScript(value => {
  if (localStorage.getItem('pocket-chess-appearance') === null) localStorage.setItem('pocket-chess-appearance', value);
}, choice);
const firstFrames = async page => {
  await page.waitForFunction(() => window.themeLog.frames.length >= 4);
  return page.evaluate(() => window.themeLog);
};
const shown = page => page.evaluate(() => ({
  theme: document.documentElement.dataset.theme,
  ground: getComputedStyle(document.documentElement).backgroundColor,
  scheme: getComputedStyle(document.documentElement).colorScheme,
  bar: document.querySelector('meta[name="theme-color"]').content,
  band: getComputedStyle(document.querySelector('.masthead')).backgroundColor,
  stored: localStorage.getItem('pocket-chess-appearance'),
}));
const rgb = hex => 'rgb(' + [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16)).join(', ') + ')';
const tokens = Object.fromEntries(['light', 'dark'].map(name => [name, null]));
{
  const css = await readFile(path.join(root, 'src/style.css'), 'utf8');
  const block = selector => css.slice(css.indexOf('\n' + selector + ' {'), css.indexOf('\n}', css.indexOf('\n' + selector + ' {')));
  const read = (text, name) => new RegExp('--' + name + ': (#[0-9a-f]{6});').exec(text)[1];
  for (const [name, selector] of [['light', ':root'], ['dark', ':root[data-theme="dark"]']]) {
    tokens[name] = { ground: read(block(selector), 'ground'), band: read(block(selector), 'band') };
  }
}
const light = { theme: 'light', ground: rgb(tokens.light.ground), scheme: 'light', bar: tokens.light.band, band: rgb(tokens.light.band) };
const dark = { theme: 'dark', ground: rgb(tokens.dark.ground), scheme: 'dark', bar: tokens.dark.band, band: rgb(tokens.dark.band) };

/** The color of one pixel of a PNG, read on a blank page's canvas. */
async function pixel(browser, png, x, y) {
  const page = await browser.newPage();
  try {
    return await page.evaluate(async ([data, left, top]) => {
      const image = new Image();
      image.src = 'data:image/png;base64,' + data;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext('2d');
      context.drawImage(image, 0, 0);
      const [red, green, blue] = context.getImageData(left, top, 1, 1).data;
      return `rgb(${red}, ${green}, ${blue})`;
    }, [png.toString('base64'), x, y]);
  } finally {
    await page.close();
  }
}

test('a stored Dark choice is drawn in the first frame, before the app module has even arrived', async t => {
  const server = await serve(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  // The device asks for light, so only the stored choice can make this page dark.
  const context = await browser.newContext({ ...phone, colorScheme: 'light' });
  await watchFirstFrames(context);
  await store(context, 'dark');
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', error => problems.push(String(error)));
  page.on('console', message => { if (message.type() === 'error') problems.push(message.text()); });

  // Hold the app back: whatever is on screen now was put there by the page and its styles alone.
  let release;
  const held = new Promise(resolve => { release = resolve; });
  let heldModule = '';
  await page.route(/\/assets\/[^/]+\.js$/, async route => {
    heldModule = new URL(route.request().url()).pathname;
    await held;
    await route.continue();
  });
  await page.goto(server.resolvedUrls.local[0], { waitUntil: 'commit' });
  await page.waitForFunction(() => window.themeLog?.frames.length >= 4 && document.querySelector('.masthead'));
  assert.match(heldModule, /^\/assets\/index-/);
  assert.equal(await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content'), policy);
  const early = await page.evaluate(() => window.themeLog);
  assert.deepEqual(early.atBody, { theme: 'dark', appStarted: false });
  assert.deepEqual(early.frames[0], { theme: 'dark', ground: dark.ground, appStarted: false });
  assert.deepEqual(early.violations, []);
  assert.deepEqual({ ...await shown(page), stored: undefined }, { ...dark, stored: undefined });
  // The frame itself: the page behind the header is the dark ground, and the header the dark band.
  const frame = await page.screenshot();
  assert.equal(await pixel(browser, frame, 4, 700), dark.ground);
  assert.equal(await pixel(browser, frame, 356, 4), dark.band);
  assert.equal(await page.locator('#board').evaluate(board => board.childElementCount), 0);

  release();
  await page.locator('#board [data-square="e2"]').waitFor();
  assert.deepEqual(await shown(page), { ...dark, stored: 'dark' });
  assert.deepEqual(problems, []);
});

test('the first frame follows a dark device by default and a stored Light choice over it', async t => {
  const server = await serve(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const [device, choice, expected] of [['dark', null, dark], ['dark', 'light', light], ['light', null, light], ['light', 'dark', dark]]) {
    const context = await browser.newContext({ ...phone, colorScheme: device });
    await watchFirstFrames(context);
    if (choice) await store(context, choice);
    const page = await context.newPage();
    await page.goto(server.resolvedUrls.local[0]);
    const log = await firstFrames(page);
    const label = `${device} device, ${choice ?? 'nothing'} stored`;
    assert.deepEqual(log.atBody, { theme: expected.theme, appStarted: false }, label);
    assert.deepEqual(log.frames.map(frame => frame.theme), Array(4).fill(expected.theme), label);
    assert.deepEqual(log.frames.map(frame => frame.ground), Array(4).fill(expected.ground), label);
    assert.deepEqual(log.violations, [], label);
    await page.locator('#board [data-square="e2"]').waitFor();
    assert.deepEqual(await shown(page), { ...expected, stored: choice }, label);
    await context.close();
  }
});

test('offline, the cached app starts dark in its first frame', async t => {
  const server = await serve(t);
  const origin = server.resolvedUrls.local[0];
  const profile = await mkdtemp(path.join(tmpdir(), 'chess-theme-profile-'));
  let context;
  t.after(async () => {
    await context?.close();
    await rm(profile, { recursive: true, force: true });
  });
  context = await chromium.launchPersistentContext(profile, { ...phone, colorScheme: 'light' });
  let page = await context.newPage();
  await page.goto(origin);
  await page.locator('#app-menu').click();
  await page.getByText('Ready offline', { exact: true }).waitFor();
  await page.getByLabel('Appearance', { exact: true }).selectOption('dark');
  await context.close();
  context = null;
  await server.close();

  context = await chromium.launchPersistentContext(profile, { ...phone, colorScheme: 'light', offline: true });
  await watchFirstFrames(context);
  page = await context.newPage();
  const response = await page.goto(origin);
  assert.equal(response.fromServiceWorker(), true);
  const log = await firstFrames(page);
  assert.deepEqual(log.atBody, { theme: 'dark', appStarted: false });
  assert.deepEqual(log.frames.map(frame => frame.theme + ' ' + frame.ground), Array(4).fill('dark ' + dark.ground));
  assert.deepEqual(log.violations, []);
  await page.locator('#board [data-square="e2"]').waitFor();
  assert.deepEqual(await shown(page), { ...dark, stored: 'dark' });
  // The script that set it came from the cache: the server is gone.
  assert.equal(await page.evaluate(async () => (await fetch('/theme-boot.js')).ok), true);
});

test('Settings offers System default, Light and Dark, applies the choice at once and keeps it', async t => {
  const server = await serve(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ ...phone, colorScheme: 'light' });
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator('#board [data-square="e2"]').waitFor();
  await page.evaluate(() => { window.sameDocument = true; });
  const choice = page.getByLabel('Appearance', { exact: true });
  const openSettings = () => page.getByRole('button', { name: 'Settings', exact: true }).tap();

  await openSettings();
  assert.equal(await choice.inputValue(), 'system');
  assert.deepEqual(await choice.locator('option').allTextContents(), ['System default', 'Light', 'Dark']);
  assert.deepEqual(await shown(page), { ...light, stored: null });

  await choice.selectOption('dark');
  assert.deepEqual(await shown(page), { ...dark, stored: 'dark' });
  // Controls the browser draws itself, such as a select's list, follow the theme too.
  assert.equal(await choice.evaluate(control => getComputedStyle(control).colorScheme), 'dark');
  assert.equal(await page.evaluate(() => window.sameDocument), true, 'the page did not reload');

  await page.reload();
  await page.locator('#board [data-square="e2"]').waitFor();
  assert.deepEqual(await shown(page), { ...dark, stored: 'dark' });
  await openSettings();
  assert.equal(await choice.inputValue(), 'dark');
  assert.equal(await choice.locator('option:checked').textContent(), 'Dark');

  // Light holds on a dark device; System default then follows the device as it changes.
  await page.emulateMedia({ colorScheme: 'dark' });
  await choice.selectOption('light');
  assert.deepEqual(await shown(page), { ...light, stored: 'light' });
  await choice.selectOption('system');
  assert.deepEqual(await shown(page), { ...dark, stored: 'system' });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
  assert.deepEqual(await shown(page), { ...light, stored: 'system' });
  await page.locator('#close-dialog').tap();
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  assert.deepEqual(await shown(page), { ...dark, stored: 'system' });
});

test('a choice made in one tab reaches the other', async t => {
  const server = await serve(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ ...phone, colorScheme: 'light' });
  const first = await context.newPage();
  const second = await context.newPage();
  for (const page of [first, second]) {
    await page.goto(server.resolvedUrls.local[0]);
    await page.locator('#board [data-square="e2"]').waitFor();
  }
  await second.getByRole('button', { name: 'Settings', exact: true }).tap();
  await second.getByLabel('Appearance', { exact: true }).selectOption('dark');
  await first.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  assert.deepEqual(await shown(first), { ...dark, stored: 'dark' });
});

test('the Android shell hears the theme once at startup and once per change, and cannot break the page', async t => {
  const server = await serve(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const bridge = (context, fails) => context.addInitScript(broken => {
    window.themeCalls = [];
    window.PocketChessAndroid = {
      setTheme(...values) {
        window.themeCalls.push(values);
        if (broken) throw new Error('The shell is not listening');
      },
    };
  }, fails);

  for (const fails of [false, true]) {
    const context = await browser.newContext({ ...phone, colorScheme: 'dark' });
    await bridge(context, fails);
    await watchFirstFrames(context);
    const page = await context.newPage();
    const problems = [];
    page.on('pageerror', error => problems.push(String(error)));
    await page.goto(server.resolvedUrls.local[0]);
    await page.locator('#board [data-square="e2"]').waitFor();
    const calls = () => page.evaluate(() => window.themeCalls);
    // Told before the first frame, and not told again when the app module starts.
    assert.deepEqual(await calls(), [['dark']]);
    assert.equal((await firstFrames(page)).atBody.theme, 'dark');

    await page.getByRole('button', { name: 'Settings', exact: true }).tap();
    const choice = page.getByLabel('Appearance', { exact: true });
    await choice.selectOption('light');
    assert.deepEqual(await calls(), [['dark'], ['light']]);
    await choice.selectOption('dark');
    await choice.selectOption('system'); // Still dark on this device: nothing to report.
    assert.deepEqual(await calls(), [['dark'], ['light'], ['dark']]);
    await page.emulateMedia({ colorScheme: 'light' });
    await page.waitForFunction(() => window.themeCalls.length === 4);
    assert.deepEqual(await calls(), [['dark'], ['light'], ['dark'], ['light']]);
    assert.deepEqual(await shown(page), { ...light, stored: 'system' });

    // The game is unaffected either way.
    await page.locator('#close-dialog').tap();
    await page.locator('#board [data-square="e2"]').tap();
    await page.locator('#board [data-square="e4"]').tap();
    await waitForHalfMoves(page, 1);
    assert.deepEqual(problems, []);
    await context.close();
  }

  // A shell from before this release has no setTheme at all.
  const context = await browser.newContext({ ...phone, colorScheme: 'dark' });
  await context.addInitScript(() => { window.PocketChessAndroid = { exportBackup() {} }; });
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', error => problems.push(String(error)));
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator('#board [data-square="e2"]').waitFor();
  assert.equal((await shown(page)).theme, 'dark');
  assert.deepEqual(problems, []);
});

test('black pieces of all three sets and wood move markers stand clear of the dark squares in both themes', async t => {
  const server = await serve(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const theme of ['light', 'dark']) {
    const context = await browser.newContext({ ...phone, colorScheme: theme });
    const page = await context.newPage();
    await page.goto(server.resolvedUrls.local[0]);
    await page.locator('#board [data-square="e2"]').tap();
    await page.locator('#game-options').tap();
    const palettes = {};
    for (const set of ['classic', 'wood', 'deco']) {
      await page.getByLabel('Piece set', { exact: true }).selectOption(set);
      // Sample the actual pieces and squares drawn by this choice.
      const { colors, ratios, dotContrast, coordinateContrast } = await page.evaluate(async () => {
        const fill = selector => getComputedStyle(document.querySelector(selector)).backgroundColor;
        const colors = [fill('#board .square:not(.dark)'), fill('#board .square.dark')];
        const linear = value => { const unit = value / 255; return unit <= .04045 ? unit / 12.92 : ((unit + .055) / 1.055) ** 2.4; };
        const luminance = (red, green, blue) => .2126 * linear(red) + .7152 * linear(green) + .0722 * linear(blue);
        const darkRGB = colors[1].match(/\d+/g).map(Number);
        const square = luminance(...darkRGB);
        const contrast = sample => Number(((Math.max(sample, square) + .05) / (Math.min(sample, square) + .05)).toFixed(2));
        const dot = getComputedStyle(document.querySelector('#board .dark.legal'), '::after').backgroundColor;
        const [red, green, blue, alpha = 1] = dot.match(/[\d.]+/g).map(Number);
        const dotContrast = contrast(luminance(...[red, green, blue].map((channel, i) => alpha * channel + (1 - alpha) * darkRGB[i])));
        const ink = getComputedStyle(document.querySelector('#ranks')).color;
        const coordinateContrast = contrast(luminance(...ink.match(/\d+/g).map(Number)));
        const ratios = {};
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 120;
        const context = canvas.getContext('2d');
        for (const type of 'kqrbnp') {
          const image = document.querySelector('#board [data-piece="b' + type + '"] img');
          await image.decode();
          context.clearRect(0, 0, 120, 120);
          context.drawImage(image, 0, 0, 120, 120);
          const pixels = context.getImageData(0, 0, 120, 120).data;
          const values = [];
          for (let at = 0; at < pixels.length; at += 4) if (pixels[at + 3] >= 250) values.push(luminance(pixels[at], pixels[at + 1], pixels[at + 2]));
          const piece = values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
          ratios[type] = contrast(piece);
        }
        return { colors, ratios, dotContrast, coordinateContrast };
      });
      palettes[set] = colors;
      t.diagnostic(theme + ' ' + set + ': ' + JSON.stringify(ratios));
      assert.deepEqual(Object.entries(ratios).filter(([, ratio]) => ratio < 3), [], theme + ' ' + set);
      if (set === 'wood') {
        assert.ok(dotContrast >= 3 && coordinateContrast >= 4.5, theme + ' wood dot ' + dotContrast + ', coordinates ' + coordinateContrast);
        t.diagnostic(theme + ' wood dark square: legal dot ' + dotContrast + ':1, coordinates ' + coordinateContrast + ':1');
      }
    }
    assert.deepEqual(palettes.deco, palettes.classic);
    for (const index of [0, 1]) assert.notEqual(palettes.wood[index], palettes.classic[index]);
    await context.close();
  }
});

test('a system that forces its own colors still gets a two-colored board with its marks', async t => {
  const server = await serve(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const theme of ['light', 'dark']) {
    const context = await browser.newContext({ ...phone, colorScheme: theme, forcedColors: 'active' });
    const page = await context.newPage();
    await page.goto(server.resolvedUrls.local[0]);
    await page.locator('#board [data-square="e2"]').tap();
    const colors = await page.evaluate(() => {
      const token = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
      const rgb = hex => 'rgb(' + [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16)).join(', ') + ')';
      const fill = square => getComputedStyle(document.querySelector('#board [data-square="' + square + '"]')).backgroundColor;
      return {
        forced: matchMedia('(forced-colors: active)').matches,
        squares: [fill('a1'), fill('a2'), fill('e2')],
        expected: [rgb(token('--board-dark')), rgb(token('--board-light')), rgb(token('--selected'))],
      };
    });
    assert.equal(colors.forced, true);
    assert.deepEqual(colors.squares, colors.expected, theme);
    await context.close();
  }
});

test('every select in Settings and New game keeps one centered arrow in the dark theme, down to 320 pixels', async t => {
  const server = await serve(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const viewport of [{ width: 320, height: 640 }, { width: 740, height: 360 }]) {
    const context = await browser.newContext({ viewport, hasTouch: true, isMobile: true, colorScheme: 'light' });
    await store(context, 'dark');
    const page = await context.newPage();
    await page.goto(server.resolvedUrls.local[0]);
    await page.locator('#board [data-square="e2"]').waitFor();
    for (const [opener, count] of [['#app-menu', 4], ['#new-game', 1]]) {
      await page.locator(opener).tap();
      const controls = await page.locator('#dialog[open] select').all();
      assert.equal(controls.length, count, opener);
      for (const control of controls) {
        const geometry = await control.evaluate(select => {
          const longest = [...select.options].sort((a, b) => b.text.length - a.text.length)[0];
          select.value = longest.value;
          const style = getComputedStyle(select);
          const rect = select.getBoundingClientRect();
          const dialog = select.closest('dialog').getBoundingClientRect();
          return {
            height: rect.height, inside: rect.left >= dialog.left && rect.right <= dialog.right, appearance: style.appearance,
            arrow: style.backgroundImage, position: style.backgroundPosition, size: style.backgroundSize, repeat: style.backgroundRepeat,
            padding: style.paddingRight, scheme: style.colorScheme, fits: select.scrollWidth <= select.clientWidth,
          };
        });
        const label = opener + ' at ' + viewport.width + ': ' + JSON.stringify(geometry);
        assert.ok(geometry.height >= 48 && geometry.inside && geometry.fits, label);
        assert.equal(geometry.appearance, 'none', label);
        assert.equal(geometry.padding, '36px', label);
        assert.equal(geometry.size, '12px 8px', label);
        assert.equal(geometry.repeat, 'no-repeat', label);
        assert.match(geometry.position, /100% - 12px\) 50%/, label);
        assert.equal((geometry.arrow.match(/url\(/g) ?? []).length, 1, label);
        assert.match(geometry.arrow, /stroke='%23c3d0df'/, label); // The light arrow drawn for dark surfaces.
        assert.equal(geometry.scheme, 'dark', label);
      }
      await page.locator('#close-dialog').tap();
    }
    await context.close();
  }
});
