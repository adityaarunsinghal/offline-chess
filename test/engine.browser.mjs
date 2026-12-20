// Run after npm run build and npx playwright install chromium.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from '@playwright/test'
import { preview } from 'vite'

test('the offline-ready web app starts a real chess worker after the server is gone', async t => {
  const server = await preview({
    configFile: false,
    logLevel: 'error',
    preview: { host: '127.0.0.1', port: 0, strictPort: true },
  })
  t.after(() => server.close())
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const context = await browser.newContext()
  const page = await context.newPage()
  const address = server.httpServer.address()
  await page.goto('http://127.0.0.1:' + address.port + '/')
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null)
  await server.close()
  await context.setOffline(true)
  await page.reload()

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
