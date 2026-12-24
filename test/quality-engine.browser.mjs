import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from '@playwright/test'
import { Chess } from 'chess.js'
import { createServer, preview } from 'vite'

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

test('Stockfish returns legal lines for promotions, castles, en passant and recorded repetition', async t => {
  const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, watch: null } })
  await server.listen()
  t.after(() => server.close())
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage()
  const stockfish = []
  page.on('worker', worker => {
    if (worker.url().endsWith('/stockfish-19-lite-single.js')) stockfish.push(worker)
  })
  await page.goto(server.resolvedUrls.local[0])
  const evaluate = (position, played) => page.evaluate(async ([position, played]) => {
    window.review ??= (await import('/src/quality-engine.js')).createQualityEngine()
    return window.review.evaluateChoice(position, played)
  }, [position, played])

  const promotion = { fen: '8/5P1k/5K2/8/8/8/8/8 w - - 0 1' }
  const stalemate = await evaluate(promotion, 'f7f8q')
  assert.equal(stalemate.kind, 'miss')
  assert.equal(stalemate.bestSan, 'f8=R')
  assert.deepEqual(stalemate.playedLine, ['f7f8q'])
  assert.equal((await evaluate(promotion, 'f7f8r')).kind, 'best')

  const special = { fen: 'r3kr2/8/8/3pP3/8/8/8/R3K2R w KQq d6 0 1' }
  for (const played of ['e1c1', 'e5d6']) {
    const result = await evaluate(special, played)
    assert.equal(new Chess(special.fen).moves({ verbose: true }).find(move => move.lan === result.bestMove)?.san, result.bestSan)
    for (const [line, first] of [[result.playedLine, played], [result.bestLine, result.bestMove]]) {
      if (!line) { assert.notEqual(result.kind, 'miss'); continue }
      const chess = new Chess(special.fen)
      assert.equal(line[0], first)
      assert.ok(line.length <= 6)
      for (const uci of line) {
        assert.equal(chess.isGameOver(), false)
        assert.equal(chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }).lan, uci)
      }
    }
  }

  const historyFen = '7k/8/8/8/8/8/8/R5K1 b - - 0 1'
  const chess = new Chess(historyFen)
  const historyMoves = ['Kh7', 'Kf1', 'Kh8', 'Kg1', 'Kh7', 'Kf1', 'Kh8'].map(san => chess.move(san).lan)
  const repeat = await evaluate({ fen: chess.fen(), historyFen, historyMoves }, 'f1g1')
  assert.equal(repeat.kind, 'miss')
  assert.deepEqual(repeat.playedLine, ['f1g1'])
  assert.equal(stockfish.length, 1)
  const terminated = page.waitForEvent('worker', { predicate: worker => worker.url().endsWith('/stockfish-19-lite-single.js') })
  const workerClosed = new Promise(resolve => stockfish[0].once('close', resolve))
  await page.evaluate(() => window.review.close())
  await workerClosed
  assert.deepEqual(await evaluate(promotion, 'f7f8q'), stalemate)
  await terminated
  assert.equal(stockfish.length, 2)
})
