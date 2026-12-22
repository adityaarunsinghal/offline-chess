// Regenerates the phone screenshots and the store feature graphic from the production build.
// Usage: npm run build && npm run store-assets
// The images land in fastlane/metadata/android/en-US/images/, where the README and store tooling read them.
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { Chess } from 'chess.js';
import { preview } from 'vite';

const root = fileURLToPath(new URL('../', import.meta.url));
const images = path.join(root, 'fastlane/metadata/android/en-US/images');
const shots = path.join(images, 'phoneScreenshots');
await mkdir(shots, { recursive: true });

// The demo record holds real games between the app's own bots. Its dates move so the newest game ended an hour ago.
const demo = JSON.parse(await readFile(path.join(root, 'scripts/fixtures/demo-backup.json'), 'utf8'));
const shift = Date.now() - 3600000 - Math.max(...demo.games.map(game => game.endedAt));
const games = demo.games.map(game => ({ ...game, startedAt: game.startedAt + shift, endedAt: game.endedAt + shift }));
// The live game began a quarter of an hour ago, so its result card shows a believable duration.
const live = { ...demo.active, startedAt: Date.now() - 14.5 * 60000 };
const backup = active => Buffer.from(JSON.stringify({ format: demo.format, version: demo.version, active, games }));

// A middlegame position with the player to move, and a piece that has several legal destinations.
const middlegame = { ...live, moves: live.moves.slice(0, 24) };
const position = new Chess();
for (const uci of middlegame.moves) position.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
const options = new Map();
for (const move of position.moves({ verbose: true })) {
  if ('nbrq'.includes(move.piece)) options.set(move.from, (options.get(move.from) ?? 0) + 1);
}
const [pieceSquare] = [...options].sort((a, b) => b[1] - a[1])[0] ?? [];

const server = await preview({ root, configFile: false, logLevel: 'error', preview: { host: '127.0.0.1', port: 0, strictPort: true } });
const origin = 'http://127.0.0.1:' + server.httpServer.address().port + '/';
const browser = await chromium.launch();
try {
  // 360 x 720 CSS pixels at 2x gives 720 x 1440: inside the stores' size limits and their 2:1 shape limit.
  // Light whatever this machine is set to: the sixth screenshot chooses Dark in Settings itself.
  // Dates in the screenshots are in UTC, so they do not depend on where the script runs.
  const phone = { viewport: { width: 360, height: 720 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, colorScheme: 'light', timezoneId: 'UTC' };

  async function open(active) {
    const context = await browser.newContext(phone);
    const page = await context.newPage();
    await page.goto(origin);
    await page.locator('#board [data-square="e2"]').waitFor();
    await page.locator('#stats-tab').tap();
    await page.getByRole('heading', { name: 'Your record' }).waitFor();
    await page.locator('#backup-file').setInputFiles({ name: 'demo.json', mimeType: 'application/json', buffer: backup(active) });
    await page.getByRole('dialog').getByRole('button', { name: 'Import backup' }).tap();
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    // The confirmation notice would otherwise sit over the first screenshot.
    await page.locator('#notice').evaluate(notice => { notice.hidden = true; });
    return page;
  }
  const settle = page => page.waitForTimeout(600);
  const save = (page, name) => page.screenshot({ path: path.join(shots, name) });

  // 1. The board in the middle of a game, with legal destinations showing.
  let page = await open(middlegame);
  await page.locator('#board-tab').tap();
  if (pieceSquare) await page.locator('#board [data-square="' + pieceSquare + '"]').tap();
  await settle(page);
  await save(page, '1.png');
  await page.context().close();

  // 2. The result card, reached by playing the mating move.
  page = await open(live);
  await page.locator('#board-tab').tap();
  const final = new Chess();
  for (const uci of live.moves) final.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
  const mate = final.moves({ verbose: true }).find(move => move.san.endsWith('#')).lan;
  await page.locator('#board [data-square="' + mate.slice(0, 2) + '"]').tap();
  await page.locator('#board [data-square="' + mate.slice(2, 4) + '"]').tap();
  await page.getByRole('dialog').getByRole('button', { name: 'Play again' }).waitFor({ timeout: 15000 });
  await settle(page);
  await save(page, '2.png');
  await page.getByRole('dialog').getByRole('button', { name: /close/i }).first().tap();

  // 3. Stats, once the offline move review has worked through the record.
  await page.locator('#stats-tab').tap();
  const quality = page.locator('#stats-quality');
  await quality.waitFor();
  let previous = '';
  for (let quiet = 0, waited = 0; quiet < 3 && waited < 180; waited++) {
    await page.waitForTimeout(1000);
    const text = await quality.innerText();
    quiet = text === previous ? quiet + 1 : 0;
    previous = text;
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  await save(page, '3.png');

  // 4. Reviewing a finished game move by move.
  await page.getByRole('button', { name: /review/i }).first().tap();
  const review = page.getByRole('dialog');
  await review.waitFor();
  const next = review.getByRole('button', { name: /next/i }).first();
  for (let step = 0; step < 14 && await next.isEnabled(); step++) await next.tap();
  await settle(page);
  await save(page, '4.png');
  await review.getByRole('button', { name: /close/i }).first().tap();

  // 5. Trends.
  await page.locator('#open-trends').tap();
  await page.getByRole('dialog').waitFor();
  // The dialog focuses its first control; a focus ring would look like a selection in the image.
  await page.evaluate(() => document.activeElement?.blur());
  await settle(page);
  await save(page, '5.png');
  await page.context().close();

  // 6. The same board at night, with Dark chosen in Settings the way a player chooses it.
  page = await open(middlegame);
  await page.locator('#app-menu').tap();
  await page.getByLabel('Appearance', { exact: true }).selectOption('dark');
  await page.locator('#close-dialog').tap();
  await page.locator('#board-tab').tap();
  if (pieceSquare) await page.locator('#board [data-square="' + pieceSquare + '"]').tap();
  await settle(page);
  await save(page, '6.png');
  await page.context().close();

  // The feature graphic borrows the app's own fonts, emblem and first screenshot.
  const context = await browser.newContext({ viewport: { width: 1024, height: 500 }, deviceScaleFactor: 1 });
  page = await context.newPage();
  await page.goto(origin + 'manifest.webmanifest');
  const board = 'data:image/png;base64,' + (await readFile(path.join(shots, '1.png'))).toString('base64');
  await page.setContent(`<!doctype html><style>
    @font-face { font-family: Head; src: url(/fonts/barlow-condensed-bold.woff2) format('woff2'); }
    @font-face { font-family: Body; src: url(/fonts/dm-sans.woff2) format('woff2'); }
    html, body { margin: 0; width: 1024px; height: 500px; overflow: hidden; background: #152438; color: #f3f5f6; }
    .rule { position: absolute; left: 0; right: 0; bottom: 0; height: 10px; background: linear-gradient(90deg, #2355c6 0 62%, #f26743 62% 100%); }
    .copy { position: absolute; left: 64px; top: 104px; width: 520px; }
    .copy img { width: 112px; height: 112px; display: block; }
    h1 { font: 92px/0.95 Head, sans-serif; text-transform: uppercase; letter-spacing: 1px; margin: 28px 0 16px; }
    p { font: 27px/1.35 Body, sans-serif; margin: 0; color: #c9d3df; }
    .phone { position: absolute; right: 78px; top: 44px; width: 300px; border-radius: 26px; border: 8px solid #0c1523;
      box-shadow: 0 24px 60px rgba(0, 0, 0, .45); overflow: hidden; height: 520px; }
    .phone img { width: 100%; display: block; }
  </style>
  <div class="copy"><img src="/icons/icon-512.png" alt=""><h1>Offline Chess</h1><p>Four bots, move review and progress stats. Works with no connection.</p></div>
  <div class="phone"><img src="${board}" alt=""></div><div class="rule"></div>`);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(images, 'featureGraphic.png') });
  await context.close();
} finally {
  await browser.close();
  await server.close();
}
console.log('Wrote 6 phone screenshots and the feature graphic to ' + path.relative(root, images));
