// Renders docs/social-preview.png, the 1280x640 link preview card for the repository, from the built app's
// fonts and emblem and the store screenshots. Run npm run build and npm run store-assets first.
// GitHub has no API for this image: upload it under Settings, General, Social preview.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { preview } from 'vite';
const root = path.resolve(import.meta.dirname, '..');
const out = path.join(root, 'docs/social-preview.png');
const shots = path.join(root, 'fastlane/metadata/android/en-US/images/phoneScreenshots');
const data = async name => 'data:image/png;base64,' + (await readFile(path.join(shots, name))).toString('base64');
const server = await preview({ root, configFile: false, logLevel: 'error', preview: { host: '127.0.0.1', port: 0, strictPort: true } });
const origin = 'http://127.0.0.1:' + server.httpServer.address().port + '/';
const browser = await chromium.launch();
try {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 640 }, deviceScaleFactor: 1 })).newPage();
  await page.goto(origin + 'manifest.webmanifest');
  await page.setContent(`<!doctype html><style>
    @font-face { font-family: Head; src: url(/fonts/barlow-condensed-bold.woff2) format('woff2'); }
    @font-face { font-family: Body; src: url(/fonts/dm-sans.woff2) format('woff2'); }
    html, body { margin: 0; width: 1280px; height: 640px; overflow: hidden; background: #152438; color: #f3f5f6; }
    .glow { position: absolute; right: -180px; top: -220px; width: 900px; height: 900px; border-radius: 50%;
      background: radial-gradient(closest-side, rgba(35, 85, 198, .42), rgba(35, 85, 198, 0)); }
    .rule { position: absolute; left: 0; right: 0; bottom: 0; height: 12px; background: linear-gradient(90deg, #2355c6 0 62%, #f26743 62% 100%); }
    .copy { position: absolute; left: 84px; top: 74px; width: 580px; }
    .copy img { width: 88px; height: 88px; display: block; }
    h1 { font: 128px/0.9 Head, sans-serif; text-transform: uppercase; letter-spacing: 1px; margin: 26px 0 20px; }
    p { font: 27px/1.3 Body, sans-serif; margin: 0; color: #c9d3df; white-space: nowrap; }
    .chips { display: flex; gap: 12px; margin-top: 28px; }
    .chips span { font: 600 20px/1 Body, sans-serif; padding: 11px 17px; border: 1.5px solid #4a6384; border-radius: 999px; color: #e6ecf1; }
    .phone { position: absolute; width: 282px; border-radius: 28px; border: 8px solid #0c1523; overflow: hidden; background: #f3f5f6;
      box-shadow: 0 28px 70px rgba(0, 0, 0, .5); }
    .phone img { width: 100%; display: block; }
    .back { right: 84px; top: 96px; height: 600px; transform: rotate(4deg); }
    .front { right: 300px; top: 64px; height: 620px; transform: rotate(-3deg); }
  </style>
  <div class="glow"></div>
  <div class="copy"><img src="/icons/icon-512.png" alt=""><h1>Offline Chess</h1>
    <p>Chess for Android that never goes online.</p>
    <div class="chips"><span>No ads</span><span>No tracking</span><span>Open source</span></div></div>
  <div class="phone back"><img src="${await data('2.png')}" alt=""></div>
  <div class="phone front"><img src="${await data('1.png')}" alt=""></div>
  <div class="rule"></div>`);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(400);
  await page.screenshot({ path: out });
} finally { await browser.close(); await server.close(); }
