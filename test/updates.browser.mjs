// Run after npm run build. Check for updates in Settings, driven by a stand-in for the bridge that
// GitHubUpdater.java adds in the APK from GitHub. The emulator check covers the native side.
import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from '@playwright/test';
import { preview } from 'vite';

const phone = { viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true };

async function serve(t) {
  const server = await preview({ logLevel: 'error', preview: { host: '127.0.0.1', port: 0 } });
  t.after(() => server.httpServer.listening && server.close());
  return server.resolvedUrls.local[0];
}

// The Android shell, with or without the updater. `initial` is what the updater reports before any tap.
function android(context, { updater = true, initial } = {}) {
  return context.addInitScript(([withUpdater, start]) => {
    window.PocketChessAndroid = { setTheme() {}, setDialogOpen() {} };
    if (!withUpdater) return;
    window.updateCalls = [];
    window.nativeUpdateState = start || { state: 'idle' };
    const record = name => () => window.updateCalls.push(name);
    window.OfflineChessUpdates = {
      state: () => JSON.stringify(window.nativeUpdateState),
      check: record('check'),
      install: record('install'),
      allowInstalls: record('allowInstalls'),
      openReleasePage: record('openReleasePage'),
    };
  }, [updater, initial]);
}

// What GitHubUpdater does when its state changes.
const report = (page, detail) => page.evaluate(next => {
  window.nativeUpdateState = next;
  window.dispatchEvent(new CustomEvent('offlinechess-update', { detail: next }));
}, detail);

async function openSettings(page) {
  await page.getByRole('button', { name: 'Settings', exact: true }).tap();
  const about = page.getByRole('region', { name: 'About' });
  await about.waitFor();
  return about;
}

async function shown(about) {
  const main = about.locator('[data-updates="main"]');
  const notes = about.locator('[data-updates="notes"]');
  return {
    status: await about.locator('.updates-status').textContent(),
    button: await main.textContent(),
    enabled: await main.getAttribute('aria-disabled') !== 'true',
    primary: await main.evaluate(node => node.classList.contains('primary')),
    notes: await notes.isVisible(),
  };
}

async function fits(page, where) {
  const layout = await page.locator('#dialog').evaluate(node => ({
    page: document.documentElement.scrollWidth,
    sideways: node.scrollWidth - node.clientWidth,
    spill: [...node.querySelectorAll('#dialog-body *')].filter(child => {
      const box = child.getBoundingClientRect();
      const frame = node.getBoundingClientRect();
      return box.width && (box.left < frame.left - .5 || box.right > frame.right + .5);
    }).map(child => child.className || child.tagName),
  }));
  assert.deepEqual(layout, { page: 320, sideways: 0, spill: [] }, where);
}

test('Check for updates follows every state the Android updater reports and keeps focus on its button', async t => {
  const origin = await serve(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext(phone);
  await android(context);
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', error => problems.push(String(error)));
  page.on('console', message => { if (message.type() === 'error') problems.push(message.text()); });
  await page.goto(origin);
  await page.locator('#board [data-square="e2"]').waitFor();
  const calls = () => page.evaluate(() => window.updateCalls);

  const about = await openSettings(page);
  assert.equal(await page.locator('#install-controls').count(), 0);
  const main = about.locator('[data-updates="main"]');
  const notes = about.locator('[data-updates="notes"]');
  assert.equal(await about.locator(':scope > .field-note').first().textContent(),
    'Your games stay on this device. Only Check for updates goes online, to ask GitHub for the newest version.');
  assert.equal(await about.locator('.updates-status').getAttribute('role'), 'status');
  assert.deepEqual(await shown(about), { status: '', button: 'Check for updates', enabled: true, primary: false, notes: false });
  // Nothing goes to GitHub until the button is tapped.
  assert.deepEqual(await calls(), []);

  await main.tap();
  assert.deepEqual(await calls(), ['check']);
  const focused = () => main.evaluate(node => node === document.activeElement);
  assert.equal(await focused(), true);

  const steps = [
    [{ state: 'checking' },
      { status: 'Checking GitHub for a newer version…', button: 'Check for updates', enabled: false, primary: false, notes: false }],
    [{ state: 'current', version: '1.5.0' },
      { status: 'You have the newest version.', button: 'Check for updates', enabled: true, primary: false, notes: false }],
    [{ state: 'available', version: '1.5.1', size: 528261 },
      { status: 'Version 1.5.1 is available (0.5 MB).', button: 'Download and install', enabled: true, primary: true, notes: true }],
    [{ state: 'downloading', version: '1.5.1', size: 528261, received: 264131 },
      { status: 'Downloading version 1.5.1… 50%', button: 'Download and install', enabled: false, primary: true, notes: false }],
    [{ state: 'verifying', version: '1.5.1' },
      { status: 'Checking the download…', button: 'Download and install', enabled: false, primary: true, notes: false }],
    [{ state: 'permission', version: '1.5.1' },
      { status: 'Android asks you once to let Offline Chess install its updates. Turn on Allow from this source, then come back here.',
        button: 'Open Android settings', enabled: true, primary: true, notes: false }],
    [{ state: 'permission', version: '1.5.1', denied: true },
      { status: 'Offline Chess is still not allowed to install apps, so nothing was installed.',
        button: 'Open Android settings', enabled: true, primary: true, notes: false }],
    [{ state: 'confirming', version: '1.5.1' },
      { status: 'Confirm the update in Android’s window. Offline Chess closes while it updates, so open it again afterwards. Your games are kept.',
        button: 'Install update', enabled: true, primary: true, notes: false }],
    [{ state: 'cancelled', version: '1.5.1' },
      { status: 'The update was not installed.', button: 'Install update', enabled: true, primary: true, notes: true }],
    [{ state: 'failed', during: 'check', reason: 'offline' },
      { status: 'Could not reach GitHub. Check your internet connection and try again.', button: 'Try again', enabled: true, primary: false, notes: false }],
    [{ state: 'failed', during: 'check', reason: 'server' },
      { status: 'GitHub did not answer as expected. Try again later.', button: 'Try again', enabled: true, primary: false, notes: false }],
    [{ state: 'failed', during: 'check', reason: 'install' },
      { status: 'Could not check for updates. Try again later.', button: 'Try again', enabled: true, primary: false, notes: false }],
    [{ state: 'failed', during: 'install', reason: 'mismatch' },
      { status: 'The download did not match the published release, so nothing was installed.', button: 'Try again', enabled: true, primary: false, notes: false }],
    [{ state: 'failed', during: 'install', reason: 'storage' },
      { status: 'There is not enough free space on this device for the update.', button: 'Try again', enabled: true, primary: false, notes: false }],
    [{ state: 'failed', during: 'install', reason: 'something new' },
      { status: 'The update could not be installed.', button: 'Try again', enabled: true, primary: false, notes: false }],
    [{ state: 'installed', version: '1.5.1' },
      { status: 'Version 1.5.1 is installed.', button: 'Check for updates', enabled: true, primary: false, notes: false }],
    [null, { status: '', button: 'Check for updates', enabled: true, primary: false, notes: false }],
  ];
  for (const [state, expected] of steps) {
    await report(page, state);
    assert.deepEqual(await shown(about), expected, JSON.stringify(state));
    // The button is updated in place, so a screen reader stays on it.
    assert.equal(await focused(), true, JSON.stringify(state));
    await fits(page, JSON.stringify(state));
  }

  // Each enabled state's button asks for its own next step; a busy one asks for nothing.
  const tapIn = async state => {
    await report(page, state);
    const before = (await calls()).length;
    // Forced, because a busy button is aria-disabled and the point is that tapping it does nothing.
    await main.tap({ force: true });
    return (await calls()).slice(before);
  };
  assert.deepEqual(await tapIn({ state: 'checking' }), []);
  assert.deepEqual(await tapIn({ state: 'downloading', version: '1.5.1', size: 10, received: 4 }), []);
  assert.deepEqual(await tapIn({ state: 'verifying', version: '1.5.1' }), []);
  assert.deepEqual(await tapIn({ state: 'current', version: '1.5.0' }), ['check']);
  assert.deepEqual(await tapIn({ state: 'available', version: '1.5.1', size: 10 }), ['install']);
  assert.deepEqual(await tapIn({ state: 'permission', version: '1.5.1' }), ['allowInstalls']);
  assert.deepEqual(await tapIn({ state: 'confirming', version: '1.5.1' }), ['install']);
  assert.deepEqual(await tapIn({ state: 'cancelled', version: '1.5.1' }), ['install']);
  assert.deepEqual(await tapIn({ state: 'failed', during: 'check', reason: 'offline' }), ['check']);
  assert.deepEqual(await tapIn({ state: 'failed', during: 'install', reason: 'mismatch' }), ['install']);
  await report(page, { state: 'available', version: '1.5.1', size: 10 });
  const before = (await calls()).length;
  await notes.tap();
  assert.deepEqual((await calls()).slice(before), ['openReleasePage']);

  // Closing and reopening Settings shows where the update stands.
  await report(page, { state: 'cancelled', version: '1.5.1' });
  await page.locator('#close-dialog').tap();
  const again = await openSettings(page);
  assert.equal(await again.locator('.updates-status').textContent(), 'The update was not installed.');
  assert.deepEqual(problems, []);
});

test('Settings shows what the updater was doing when the page loaded', async t => {
  const origin = await serve(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext(phone);
  await android(context, { initial: { state: 'available', version: '1.6.0', size: 1572864 } });
  const page = await context.newPage();
  await page.goto(origin);
  await page.locator('#board [data-square="e2"]').waitFor();
  const about = await openSettings(page);
  assert.deepEqual(await shown(about),
    { status: 'Version 1.6.0 is available (1.5 MB).', button: 'Download and install', enabled: true, primary: true, notes: true });
});

test('the page has no WebRTC, which the WebView would not block', async t => {
  const origin = await serve(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const shell of [null, {}]) {
    const context = await browser.newContext(phone);
    if (shell) await android(context, shell);
    const page = await context.newPage();
    await page.goto(origin);
    await page.locator('#board [data-square="e2"]').waitFor();
    assert.deepEqual(await page.evaluate(() => ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel']
      .map(name => typeof window[name])), ['undefined', 'undefined', 'undefined']);
    await context.close();
  }
});

test('the browser edition and an Android build without the updater show no Check for updates', async t => {
  const origin = await serve(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const cases = [
    ['browser', null, 'Your games stay in this browser. The site hosting the app may log requests for its files.'],
    ['Android without the updater', { updater: false }, 'Your games stay on this device. The app has no network access.'],
  ];
  for (const [where, shell, privacy] of cases) {
    const context = await browser.newContext(phone);
    if (shell) await android(context, shell);
    const page = await context.newPage();
    await page.goto(origin);
    await page.locator('#board [data-square="e2"]').waitFor();
    const about = await openSettings(page);
    assert.equal(await page.locator('#install-controls').count(), shell ? 0 : 1, where);
    assert.equal(await about.locator('.updates').count(), 0, where);
    assert.equal(await page.getByRole('button', { name: 'Check for updates' }).count(), 0, where);
    assert.equal(await about.locator(':scope > .field-note').first().textContent(), privacy, where);
    await context.close();
  }
});
