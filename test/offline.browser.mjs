// Run after npm run build. Exercise the installed PWA with its original server stopped.
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { preview } from 'vite';
import { chromium } from '@playwright/test';
import { Chess } from 'chess.js';
import { waitForHalfMoves, withoutBotDelay } from './support.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const startingFen = new Chess().fen();

async function activeMoves(page) {
  return await page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open('pocket-chess');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      return await new Promise((resolve, reject) => {
        const request = db.transaction('session').objectStore('session').get('current');
        request.onsuccess = () => resolve(request.result?.active?.moves ?? []);
        request.onerror = () => reject(request.error);
      });
    } finally {
      db.close();
    }
  });
}

test('installed web app cold-starts from its complete cache and resumes an offline game', async t => {
  await readFile(path.join(root, 'dist/sw.js')); // Fail early if this build step was missed.
  const server = await preview({ root, logLevel: 'error', preview: { host: '127.0.0.1', port: 0 } });
  const origin = server.resolvedUrls.local[0];
  const profile = await mkdtemp(path.join(tmpdir(), 'chess-offline-profile-'));
  let context;
  const options = { viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true };
  t.after(async () => {
    await context?.close();
    if (server.httpServer.listening) await server.close();
    await rm(profile, { recursive: true, force: true });
  });

  context = await chromium.launchPersistentContext(profile, options);
  await withoutBotDelay(context);
  let page = await context.newPage();
  await page.goto(origin);
  await page.locator('#board button').first().waitFor();
  await page.locator('#app-menu').click();
  await page.getByText('Ready offline', { exact: true }).waitFor();
  await page.close();
  await context.close();
  context = null;
  await server.close();

  context = await chromium.launchPersistentContext(profile, { ...options, offline: true });
  await withoutBotDelay(context);
  page = await context.newPage();
  const response = await page.goto(origin);
  assert.equal(response.fromServiceWorker(), true);
  await page.locator('#board [data-square=e2]').click();
  await page.locator('#board [data-square=e4]').click();
  await waitForHalfMoves(page, 2);
  const firstLine = await activeMoves(page);
  assert.equal(firstLine[0], 'e2e4');
  assert.equal(firstLine.length, 2);
  const position = new Chess();
  for (const uci of firstLine) position.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
  assert.equal(position.turn(), 'w');
  const botReply = await page.evaluate(fen => new Promise((resolve, reject) => {
    const worker = new Worker('/engine/search.js');
    const deadline = setTimeout(() => { worker.terminate(); reject(Error('Worker timed out')); }, 4000);
    worker.onerror = e => { clearTimeout(deadline); worker.terminate(); reject(Error(e.message)); };
    worker.onmessage = e => {
      if (!e.data.done) return;
      clearTimeout(deadline); worker.terminate(); resolve(e.data.move);
    };
    worker.postMessage({ position: { fen, startFen: fen, moves: [] }, settings: { depth: 4, thinkMs: 200 } });
  }), startingFen);
  assert.ok(new Chess().moves({ verbose: true }).some(move => move.lan === botReply));
  await page.reload();
  await page.locator('#board [data-square=e4] img').waitFor();
  assert.deepEqual(await activeMoves(page), firstLine);
  const loaded = await page.locator('#board img').evaluateAll(images =>
    images.length >= 30 && images.every(img => img.complete && img.naturalWidth > 0));
  assert.ok(loaded, 'every piece survived cold, offline relaunch');
});

test('interrupted browser cache installation offers a working retry', async t => {
  let failEngine = true;
  const failurePlugin = {
    name: 'interrupted-download',
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => {
        if (failEngine && req.url === '/engine/garbochess.js') {
          res.writeHead(503);
          res.end('Download interrupted');
        } else next();
      });
    },
  };
  const server = await preview({ root, plugins: [failurePlugin], logLevel: 'error', preview: { host: '127.0.0.1', port: 0 } });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator('#app-menu').click();
  await page.getByText('Offline setup interrupted', { exact: true }).waitFor();
  const sizes = await page.evaluate(async () => {
    const names = await caches.keys();
    return Promise.all(names.map(async name => (await (await caches.open(name)).keys()).length));
  });
  assert.ok(sizes.every(count => count === 0));
  failEngine = false;
  await page.getByRole('button', { name: 'Retry offline setup' }).click();
  await page.getByText('Ready offline', { exact: true }).waitFor();
});

test('a browser that refuses offline setup is told so in plain words, with the retry still offered', async t => {
  const server = await preview({ root, logLevel: 'error', preview: { host: '127.0.0.1', port: 0 } });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const shown = async (options, refuse) => {
    const context = await browser.newContext(options);
    const page = await context.newPage();
    if (refuse) {
      await page.addInitScript(() => {
        navigator.serviceWorker.register = () => Promise.reject(new DOMException('The operation is insecure.', 'SecurityError'));
      });
    }
    await page.goto(server.resolvedUrls.local[0]);
    await page.locator('#app-menu').click();
    await page.getByText('Offline setup interrupted', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Retry offline setup' }).waitFor();
    const note = await page.locator('#install-controls .field-note').textContent();
    await context.close();
    return note;
  };
  // Registration that yields nothing, and one the browser rejects in its own words.
  assert.equal(await shown({ serviceWorkers: 'block' }), 'This browser did not allow offline setup.');
  assert.equal(await shown({}, true), 'Offline setup could not finish in this browser.');
});
