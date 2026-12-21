import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from '@playwright/test';
import { preview } from 'vite';

test('Trends opens from Stats, exposes dates, and fits archived names and controls on a phone', async t => {
  const server = await preview({ logLevel: 'error', preview: { host: '127.0.0.1', port: 0 } });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const level = { id: 'historical-club', name: 'Former Tournament Practice Opponent With An Extended Historical Display Name', rating: 1250 };
  const yesterday = new Date(); yesterday.setDate(yesterday.getDate() - 1);
  const earlier = new Date(); earlier.setDate(earlier.getDate() - 10);
  function make(id, endedAt, moves, playerColor = 'w') {
    return { id, endedAt: +endedAt, startedAt: +endedAt, level, moves, playerColor, result: 'loss', reason: 'resignation' };
  }
  const records = [make('first', earlier, ['e2e4']), make('second', yesterday, ['e2e4', 'c7c5'], 'b'), make('third', new Date(), ['e2e4'])];
  await page.goto(server.resolvedUrls.local[0] + '#stats');
  const trendsButton = page.getByRole('button', { name: 'Trends', exact: true });
  await trendsButton.tap();
  await page.getByText('No completed games yet', { exact: true }).waitFor();
  await page.locator('#close-dialog').tap();
  await page.locator('#backup-file').setInputFiles({
    name: 'trends-fixture.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ format: 'pocket-chess', version: 1, active: null, games: records })),
  });
  await page.getByRole('dialog').getByRole('button', { name: 'Import backup' }).tap();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await trendsButton.tap();
  const statistic = page.getByLabel('Statistic', { exact: true });
  assert.equal(await statistic.inputValue(), 'rating');
  await page.getByRole('button', { name: '7 days', exact: true }).tap();
  const plot = page.getByRole('slider');
  const readout = page.locator('.pc-trend-value');
  await plot.focus();
  await page.keyboard.press('Home');
  assert.equal(await plot.getAttribute('aria-valuenow'), '1');
  await page.keyboard.press('ArrowRight');
  assert.equal(await plot.getAttribute('aria-valuenow'), '2');
  await page.getByRole('button', { name: 'Next date' }).tap();
  assert.equal(await plot.getAttribute('aria-valuenow'), '3');
  await statistic.selectOption('losses');
  await page.getByRole('button', { name: 'All time', exact: true }).tap();
  assert.equal(await readout.textContent(), '1 loss');
  const plotRect = await plot.boundingBox();
  await page.touchscreen.tap(plotRect.x + 3, plotRect.y + 4);
  assert.equal(await plot.getAttribute('aria-valuenow'), '1');
  await page.getByText('Game filters', { exact: true }).tap();
  const filter = name => page.getByLabel(name, { exact: true });
  await filter('Your color').selectOption('b');
  await filter('Opening').selectOption('e2e4 c7c5');
  await filter('Opponent').selectOption(level.id);
  await filter('Weekday').selectOption(String(yesterday.getDay()));
  assert.equal(await page.locator('.pc-trend-scope').textContent(), 'Daily · 1 game');
  await statistic.selectOption('scoreRate');
  assert.equal(await readout.textContent(), '0%');

  // Measure the wrapped display text, the control that owns the native popup,
  // and its actual arrow gutter under both Android system appearance settings.
  for (const viewport of [{ width: 320, height: 568 }, { width: 640, height: 320 }]) {
    await page.setViewportSize(viewport);
    for (const colorScheme of ['dark', 'light']) {
      await page.emulateMedia({ colorScheme });
      for (const control of await page.locator('.pc-trends select').all()) {
        await control.evaluate(select => {
          const longest = [...select.options].sort((a, b) => b.text.length - a.text.length)[0];
          select.value = longest.value;
          select.dispatchEvent(new Event('change', { bubbles: true }));
        });
        const geometry = await control.evaluate(select => {
          const style = getComputedStyle(select);
          const label = select.nextElementSibling;
          const range = document.createRange(); range.selectNodeContents(label);
          const rect = select.getBoundingClientRect();
          return {
            height: rect.height, labelHeight: label.getBoundingClientRect().height, appearance: style.appearance,
            arrow: style.backgroundImage, position: style.backgroundPosition, size: style.backgroundSize,
            padding: style.paddingRight, gap: Math.min(...[...range.getClientRects()].map(r => rect.right - 24 - r.right)),
          };
        });
        assert.ok(geometry.height >= 44);
        assert.equal(geometry.height, geometry.labelHeight);
        assert.equal(geometry.appearance, 'none');
        assert.equal(geometry.padding, '36px');
        assert.equal(geometry.size, '12px 8px');
        assert.match(geometry.position, /100% - 12px\) 50%/);
        assert.equal((geometry.arrow.match(/url\(/g) ?? []).length, 1);
        assert.ok(geometry.gap >= 11.5, JSON.stringify(geometry));
        await control.tap();
        await page.keyboard.press('Enter');
        assert.equal(await page.locator('dialog[open]').count(), 1);
        if (await control.getAttribute('aria-label') === 'Statistic') await control.selectOption('scoreRate');
      }
      assert.equal(await page.locator('.pc-trends').evaluate(root => root.scrollWidth <= root.clientWidth + 1), true);
    }
  }
  for (const name of ['Your color', 'Opening', 'Opponent', 'Weekday']) await filter(name).selectOption('');
  await statistic.selectOption('coverage');
  await page.getByText('Daily · 3 games · 3/3 moves analyzed', { exact: true }).waitFor();
  assert.equal(await readout.textContent(), '100%');
  assert.deepEqual(errors, []);
});
