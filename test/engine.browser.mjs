// Run after npm run build and npx playwright install chromium.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from '@playwright/test'
import { preview } from 'vite'
import { recordedHalfMoves, waitForHalfMoves, withoutBotDelay } from './support.mjs'

test('the built app plays its opening book and searches offline after the server is gone', async t => {
  const server = await preview({
    configFile: false,
    logLevel: 'error',
    preview: { host: '127.0.0.1', port: 0, strictPort: true },
  })
  t.after(() => server.close())
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const context = await browser.newContext()
  await withoutBotDelay(context)
  const page = await context.newPage()
  const address = server.httpServer.address()
  await page.goto('http://127.0.0.1:' + address.port + '/')
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null)
  await server.close()
  await context.setOffline(true)
  await page.reload()

  const searches = []
  page.on('worker', worker => {
    if (new URL(worker.url()).pathname.endsWith('/engine/search.js')) searches.push(worker)
  })

  await page.locator('#new-game').click()
  await page.locator('#level').selectOption('club')
  await page.getByRole('button', { name: 'Start game' }).click()
  const square = name => page.locator('#board [data-square="' + name + '"]')
  await square('e2').click()
  await square('e4').click()
  await waitForHalfMoves(page, 2)
  const reply = await page.locator('#moves .latest').textContent()
  assert.ok(['e5', 'c5', 'e6', 'c6'].includes(reply), reply)
  assert.equal(searches.length, 0)

  await page.reload()
  await waitForHalfMoves(page, 2)
  assert.equal(await page.locator('#moves .latest').textContent(), reply)
  await square('a2').click()
  await square('a3').click()
  await waitForHalfMoves(page, 4)
  assert.equal(searches.length, 1)

  await page.locator('#new-game').click()
  await page.locator('#level').selectOption('expert')
  await page.getByLabel('Black', { exact: true }).check()
  await page.getByRole('button', { name: 'Start game' }).click()
  await page.getByRole('button', { name: 'Replace game', exact: true }).click()
  await waitForHalfMoves(page, 1)
  const first = await page.locator('#moves .latest').textContent()
  assert.ok(['e4', 'd4', 'c4', 'Nf3'].includes(first), first)
  assert.equal(searches.length, 1)

  const best = await page.evaluate(() => new Promise((resolve, reject) => {
    const fen = '8/5P1k/5K2/8/8/8/8/8 w - - 0 1'
    const worker = new Worker('./engine/search.js')
    const deadline = setTimeout(() => {
      worker.terminate()
      reject(new Error('Offline engine did not finish'))
    }, 5000)
    worker.onerror = event => {
      clearTimeout(deadline)
      worker.terminate()
      reject(new Error(event.message))
    }
    worker.onmessage = ({ data }) => {
      if (!data.done) return
      clearTimeout(deadline)
      worker.terminate()
      resolve(data.move)
    }
    worker.postMessage({
      position: { fen, startFen: fen, moves: [] },
      settings: { depth: 4, thinkMs: 220 },
    })
  }))
  assert.equal(best, 'f7f8r')
})

test('an engine that cannot load or crashes leaves the game as it is and offers a retry that works', async t => {
  const server = await preview({ logLevel: 'error', preview: { host: '127.0.0.1', port: 0 } })
  t.after(() => server.close())
  const browser = await chromium.launch()
  t.after(() => browser.close())
  // Service workers are off so the engine file can be withheld after the page has loaded.
  const context = await browser.newContext({ viewport: { width: 360, height: 800 }, serviceWorkers: 'block' })
  await withoutBotDelay(context)
  const page = await context.newPage()
  await page.goto(server.resolvedUrls.local[0])
  const square = name => page.locator('#board [data-square="' + name + '"]')
  await square('e2').waitFor()
  const retry = page.getByRole('button', { name: 'Retry opponent move' })
  const savedMoves = () => page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('pocket-chess')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    try {
      return await new Promise((resolve, reject) => {
        const request = db.transaction('session').objectStore('session').get('current')
        request.onsuccess = () => resolve(request.result.active.moves)
        request.onerror = () => reject(request.error)
      })
    } finally {
      db.close()
    }
  })
  async function interrupted(moves) {
    await page.getByRole('heading', { name: 'Move interrupted' }).waitFor()
    assert.equal(await page.locator('#match-guidance').textContent(), 'Your opponent didn’t respond.')
    assert.equal(await page.locator('#match-announcer').textContent(), 'Move interrupted. Your opponent didn’t respond.')
    assert.equal(await retry.isVisible(), true)
    // No stand-in move is played for the opponent while the engine is missing.
    await page.waitForTimeout(400)
    assert.equal(await recordedHalfMoves(page), moves.length)
    assert.deepEqual(await savedMoves(), moves)
  }

  // The script fails to load.
  await page.route('**/engine/search.js', route => route.abort())
  await square('e2').click()
  await square('e4').click()
  await interrupted(['e2e4'])
  await retry.click()
  await interrupted(['e2e4'])

  // The script loads and throws before it offers any move.
  await page.unroute('**/engine/search.js')
  await page.route('**/engine/search.js', route => route.fulfill({ contentType: 'text/javascript', body: 'throw new Error("engine fault")' }))
  await retry.click()
  await interrupted(['e2e4'])

  // With the real engine back, the same control gets the reply.
  await page.unroute('**/engine/search.js')
  await retry.click()
  await waitForHalfMoves(page, 2)
  await page.getByRole('heading', { name: 'Your move' }).waitFor()
  assert.equal(await retry.isHidden(), true)
  const moves = await savedMoves()
  assert.deepEqual([moves.length, moves[0]], [2, 'e2e4'])
})
