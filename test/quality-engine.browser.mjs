import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from '@playwright/test'
import { preview } from 'vite'

// Run after npm run build. Exercise Vite's emitted chess.js asset and the
// production service worker by starting the move reviewer after going offline.
test('offline Stats grades an imported game and shows the actual mating move in replay', async t => {
  const server = await preview({
    configFile: false, logLevel: 'error', preview: { host: '127.0.0.1', port: 0, strictPort: true },
  })
  t.after(() => server.close())
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const context = await browser.newContext()
  const page = await context.newPage()
  await page.goto(server.resolvedUrls.local[0] + '#stats')
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null)
  await server.close()
  await context.setOffline(true)
  await page.reload()
  await page.getByRole('heading', { name: 'Your record' }).waitFor()

  const game = {
    id: 'black-mate', playerColor: 'b', level: { id: 'casual', name: 'Casual', rating: 850 },
    moves: ['f2f3', 'e7e5', 'g2g4', 'd8h4'], startedAt: 1, endedAt: 10, result: 'win', reason: 'checkmate',
  }
  await page.locator('#backup-file').setInputFiles({
    name: 'game.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ format: 'pocket-chess', version: 1, active: null, games: [game] })),
  })
  await page.getByRole('dialog').getByRole('button', { name: 'Import backup' }).click()
  const stats = page.locator('#stats-quality')
  await stats.getByText('2 / 2 of your moves analyzed', { exact: false }).waitFor()
  const counts = (await stats.locator('.pc-quality-count').allTextContents()).map(Number)
  assert.equal(counts.reduce((sum, count) => sum + count, 0), 2)
  await page.getByRole('button', { name: 'Review', exact: true }).click()
  await page.getByRole('button', { name: 'End', exact: true }).click()
  await page.locator('.pc-selected-quality[data-rating="best"]').waitFor()
  assert.equal(await page.getByRole('button', { name: 'Black, move 2, Qh4#' }).getAttribute('aria-current'), 'step')
})
