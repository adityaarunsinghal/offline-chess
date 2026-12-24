// Run after npm run build. The About block in Settings and the texts it opens, in the
// production build with its content security policy, online and then offline.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { chromium } from '@playwright/test';
import { preview } from 'vite';

const read = file => readFile(new URL('../' + file, import.meta.url), 'utf8');
const squash = text => text.replace(/\s+/g, ' ').trim();

test('Settings shows the version, privacy terms, license and source, and opens every bundled text offline', async t => {
  const { version } = JSON.parse(await read('package.json'));
  const privacy = await read('PRIVACY.md');
  const license = await read('LICENSE');
  const notices = await Promise.all(['licenses/chess.js-BSD-2-Clause.txt', 'engine/garbochess-LICENSE.txt',
    'licenses/stockfish-SOURCE.txt', 'licenses/stockfish-GPL-3.0.txt', 'licenses/stockfish-network-CC0.txt',
    'licenses/stockfish-toolchain-LICENSES.txt', 'licenses/idb-ISC.txt', 'pieces/LICENSE.txt',
    'fonts/Barlow-Condensed-LICENSE.txt', 'fonts/DM-Sans-LICENSE.txt'].map(file => read('public/' + file)));

  const server = await preview({ logLevel: 'error', preview: { host: '127.0.0.1', port: 0 } });
  t.after(() => server.httpServer.listening && server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  const problems = [];
  page.on('console', message => { if (message.type() === 'error') problems.push(message.text()); });
  page.on('pageerror', error => problems.push(String(error)));
  const requests = [];
  page.on('request', request => requests.push(new URL(request.url())));
  const origin = server.resolvedUrls.local[0];
  // Hold the first registration until Settings is open so both setup states are visible.
  await page.addInitScript(() => {
    if (navigator.serviceWorker.controller) return;
    const register = navigator.serviceWorker.register.bind(navigator.serviceWorker);
    const gate = new Promise(resolve => { window.continueOfflineSetup = resolve; });
    navigator.serviceWorker.register = async (...args) => {
      await gate;
      return register(...args);
    };
  });
  await page.goto(origin);
  await page.locator('#board [data-square="e2"]').waitFor();
  assert.match(await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content'), /default-src 'self'/);

  const dialog = page.locator('#dialog');
  const fits = async where => {
    const layout = await dialog.evaluate(node => ({
      page: document.documentElement.scrollWidth,
      sideways: node.scrollWidth - node.clientWidth,
      spill: [...node.querySelectorAll('#dialog-body *')].filter(child => {
        const box = child.getBoundingClientRect();
        const frame = node.getBoundingClientRect();
        return box.width && (box.left < frame.left - .5 || box.right > frame.right + .5);
      }).map(child => child.className || child.tagName),
    }));
    assert.deepEqual(layout, { page: 320, sideways: 0, spill: [] }, where);
  };

  async function checkAbout() {
    await page.getByRole('button', { name: 'Settings', exact: true }).tap();
    const about = page.getByRole('region', { name: 'About' });
    await about.waitFor();
    assert.equal(await about.locator('.about-name').textContent(), 'Offline Chess Version ' + version);
    const lines = await about.locator('.field-note').allTextContents();
    assert.deepEqual(lines, [
      'Your games stay in this browser. The site hosting the app may log requests for its files.',
      'Free software under the GNU GPL, version 3 or later.',
      'Source code: github.com/adityaarunsinghal/offline-chess',
    ]);
    // The address is text to select and copy, not a link the installed app could not open.
    const source = about.locator('.about-source');
    assert.equal(await source.textContent(), 'github.com/adityaarunsinghal/offline-chess');
    assert.equal(await source.evaluate(node => getComputedStyle(node).userSelect), 'all');
    assert.equal(await about.locator('a').count(), 0);
    assert.deepEqual(await about.getByRole('button').allTextContents(), ['Privacy policy', 'License', 'Third-party notices']);
    await fits('Settings');
  }

  async function openText(name) {
    await page.getByRole('region', { name: 'About' }).getByRole('button', { name }).tap();
    await page.getByRole('dialog', { name }).waitFor();
    const text = page.locator('.about-text');
    await text.waitFor();
    await fits(name);
    return text;
  }
  const backToSettings = async () => {
    await page.getByRole('button', { name: 'Back to Settings' }).tap();
    await page.getByRole('region', { name: 'About' }).waitFor();
  };

  async function checkTexts() {
    // The privacy policy is Markdown: its headings become headings and no marker is left over.
    let text = await openText('Privacy policy');
    assert.deepEqual(await text.getByRole('heading').allTextContents(),
      [...privacy.matchAll(/^## (.+)$/gm)].map(match => match[1]));
    const shown = await text.innerText();
    assert.doesNotMatch(shown, /^#|\n#|<https?:/);
    for (const paragraph of privacy.split(/\n{2,}/).filter(block => !block.startsWith('#'))) {
      assert.ok(squash(shown).includes(squash(paragraph.replace(/<(https:[^>]+)>/g, '$1'))), 'missing: ' + paragraph.slice(0, 60));
    }
    assert.equal(await page.locator('#dialog-title').textContent(), 'Privacy policy');
    assert.equal(await text.locator('*').evaluateAll(nodes => nodes.every(node => ['H3', 'H4', 'P', 'UL', 'LI'].includes(node.tagName))), true);
    await backToSettings();

    text = await openText('License');
    assert.equal(squash(await text.textContent()), squash(license));
    await backToSettings();

    text = await openText('Third-party notices');
    assert.deepEqual(await text.getByRole('heading').allTextContents(), ['chess.js', 'GarboChess-JS', 'Stockfish.js 19 Lite',
      'Stockfish license', 'Stockfish network weights', 'Stockfish compiler runtime', 'idb', 'Chess pieces', 'Barlow Condensed', 'DM Sans']);
    assert.deepEqual((await text.locator('pre').allTextContents()).map(squash), notices.map(squash));
    // The long dialog still shows its title and close control after scrolling to the end.
    assert.equal(await dialog.evaluate(node => {
      node.scrollTop = node.scrollHeight;
      const close = document.querySelector('#close-dialog').getBoundingClientRect();
      return node.scrollTop > 200 && Boolean(document.elementFromPoint(close.left + 24, close.top + 24)?.closest('#close-dialog'));
    }), true);
    await page.locator('#close-dialog').tap();
    await dialog.waitFor({ state: 'hidden' });
  }

  await checkAbout();
  const connectionNote = page.getByText('Stay connected until this says Ready offline.', { exact: true });
  await page.getByRole('heading', { name: 'Preparing offline…' }).waitFor();
  assert.equal(await connectionNote.isVisible(), true);
  await page.evaluate(() => window.continueOfflineSetup());
  await page.getByText('Ready offline', { exact: true }).waitFor();
  assert.equal(await connectionNote.count(), 0);
  await page.locator('#close-dialog').tap();
  await page.getByRole('button', { name: 'Settings', exact: true }).tap();
  await checkTexts();
  // Everything was read from this site, and the page made no request anywhere else.
  assert.deepEqual([...new Set(requests.map(url => url.origin))], [new URL(origin).origin]);

  // With the server gone and the device offline, the same texts open from the installed copy.
  await server.close();
  await context.setOffline(true);
  assert.equal((await page.reload()).fromServiceWorker(), true);
  await page.locator('#board [data-square="e2"]').waitFor();
  await checkAbout();
  await checkTexts();
  assert.deepEqual(problems, []);
});

test('a text that cannot be read says so and can be tried again', async t => {
  const server = await preview({ logLevel: 'error', preview: { host: '127.0.0.1', port: 0 } });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 360, height: 800 }, serviceWorkers: 'block' });
  const page = await context.newPage();
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator('#board [data-square="e2"]').waitFor();
  await page.route('**/licenses/privacy.txt', route => route.fulfill({ status: 404, body: 'Not Found' }));
  await page.locator('#app-menu').click();
  await page.getByRole('heading', { name: 'Offline setup interrupted' }).waitFor();
  assert.equal(await page.getByText('Stay connected until this says Ready offline.', { exact: true }).count(), 0);
  await page.getByRole('button', { name: 'Privacy policy' }).click();
  await page.getByRole('status').filter({ hasText: 'could not be opened' }).waitFor();
  assert.equal(await page.locator('.about-text').isHidden(), true);
  await page.unroute('**/licenses/privacy.txt');
  await page.getByRole('button', { name: 'Try again' }).click();
  await page.locator('.about-text').getByRole('heading', { name: 'What stays on your device' }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Try again' }).count(), 0);
});
