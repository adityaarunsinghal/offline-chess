import assert from 'node:assert/strict'
import test from 'node:test'
import { Chess } from 'chess.js'
import { createQualityEngine, QUALITY_VERSION } from '../src/quality-engine.js'
import { createStockfishSearch, evaluateChoice, grade, REVIEW_DEPTH } from '../public/engine/stockfish-review.js'

const currentFen = chess => chess.fen({ forceEnpassantSquare: true })
const noSearch = () => assert.fail('This position has an exact rules outcome')
const score = (type, value, ...line) => ({ type, value, line })

test('reviews exact centipawn and mate scores on the established winning-chance scale', () => {
  const legal = new Map([['d2d4', { san: 'd4' }], ['e2e4', { san: 'e4' }]])
  const review = (left, right) => grade(
    { ...left, line: ['d2d4'] }, { ...right, line: ['e2e4'] }, legal, 10)
  const classify = (left, right) => review(score('cp', left), score('cp', right))
  assert.equal(classify(0, 0).bestSan, 'e4')
  assert.equal(classify(0, 30).kind, 'best')
  assert.equal(classify(0, -32).kind, 'great')
  assert.equal(classify(0, -33).kind, 'ok')
  assert.equal(classify(0, -110).kind, 'ok')
  const miss = classify(0, -111)
  assert.equal(miss.kind, 'miss')
  assert.equal(miss.lossCp, 111)
  assert.equal(classify(-700, -1000).kind, 'ok')
  assert.equal(classify(1000, 700).kind, 'ok')
  assert.equal(review(score('mate', 2), score('mate', 3)).reason, 'mate-distance')
  assert.equal(review(score('mate', -3), score('mate', -2)).kind, 'great')
  assert.equal(review(score('mate', -3), score('mate', -4)).kind, 'best')
  assert.equal(review(score('mate', 2), score('cp', 2000)).reason, 'missed-mate')
  assert.equal(review(score('cp', -2000), score('mate', -2)).reason, 'allows-mate')
  assert.equal(review(score('mate', 2), score('mate', -3)).lossCp, null)
})

test('root mate, draw, only legal reply and illegal recorded promotion use chess.js rules', async () => {
  const mate = { fen: '6k1/5ppp/8/8/8/8/8/4R1K1 w - - 99 51' }
  const miss = await evaluateChoice(mate, 'e1e7', Chess, noSearch)
  assert.equal(miss.reason, 'missed-mate')
  assert.equal(miss.bestSan, 'Re8#')
  assert.deepEqual(miss.bestLine, ['e1e8'])
  assert.deepEqual(miss.playedLine, ['e1e7'])
  assert.equal((await evaluateChoice(mate, 'e1e8', Chess, noSearch)).kind, 'best')
  const draws = { fen: '7k/8/8/8/8/8/8/R5K1 w - - 99 50' }
  for (const move of ['a1a2', 'a1a3']) {
    const result = await evaluateChoice(draws, move, Chess, noSearch)
    assert.equal(result.kind, 'best')
    assert.equal(result.bestMove, move)
  }
  const forced = await evaluateChoice({ fen: '7k/6Q1/8/8/8/8/8/K7 b - - 0 1' }, 'h8g7', Chess, noSearch)
  assert.equal(forced.kind, 'forced')
  assert.equal(forced.depth, 0)
  await assert.rejects(evaluateChoice({ fen: new Chess().fen() }, 'e2e4q', Chess, noSearch), /illegal/)
})

test('a history-dependent draw is adjudicated immediately and excluded from the alternative search', async () => {
  const historyFen = '7k/8/8/8/8/8/8/R5K1 b - - 0 1'
  const chess = new Chess(historyFen)
  const historyMoves = ['Kh7', 'Kf1', 'Kh8', 'Kg1', 'Kh7', 'Kf1', 'Kh8'].map(move => chess.move(move).lan)
  const position = { historyFen, historyMoves, fen: currentFen(chess) }
  const repeat = await evaluateChoice(position, 'f1g1', Chess, (command, ongoing) => {
    assert.equal(command, 'position fen ' + historyFen + ' moves ' + historyMoves.join(' '))
    assert.ok(ongoing.includes('a1a2'))
    assert.ok(!ongoing.includes('f1g1'))
    return score('cp', 650, 'a1a2')
  })
  assert.equal(repeat.kind, 'miss')
  assert.equal(repeat.lossCp, 650)
  assert.deepEqual(repeat.playedLine, ['f1g1'])
  historyMoves.push(chess.move('Kg1').lan)
  assert.ok(chess.isThreefoldRepetition())
  await assert.rejects(evaluateChoice({ ...position, fen: currentFen(chess) }, 'h8h7', Chess, noSearch), /finished/)
  await assert.rejects(evaluateChoice({ ...position, historyMoves: [] }, 'f1g1', Chess, noSearch), /does not match/)
})

test('a pinned en-passant right stays distinct from later occurrences without that right', async () => {
  const chess = new Chess()
  for (const san of 'h4 d5 Rh3 d4 Rg3 Kd7 Rg4 Kc6 Nh3 Kb5 Ng1 Ka4 e4'.split(' ')) chess.move(san)
  const historyFen = currentFen(chess)
  assert.equal(historyFen.split(' ')[3], 'e3')
  assert.equal(chess.fen().split(' ')[3], '-')
  const historyMoves = 'Ka5 Nh3 Ka4 Ng1 Ka5 Nh3 Ka4 Ng1'.split(' ').map(san => chess.move(san).lan)
  assert.ok(!chess.isThreefoldRepetition())
  const result = await evaluateChoice({ fen: currentFen(chess), historyFen, historyMoves }, 'a4a5', Chess,
    (command, ongoing) => {
      assert.ok(!command.includes(' e3 '))
      assert.ok(command.endsWith(' moves ' + historyMoves.slice(1).join(' ')))
      return score('cp', 7, ongoing[0])
    })
  assert.ok(result.lossCp >= 0)
  await assert.rejects(evaluateChoice({ fen: currentFen(chess), historyMoves, historyFen: historyFen.replace(' e3 ', ' - ') },
    'a4a5', Chess, noSearch), /finished/)
})

test('compares every nonterminal archive choice at the same completed search depth and checks previews', async () => {
  const position = { fen: new Chess().fen() }
  assert.ok(QUALITY_VERSION.includes('-d' + REVIEW_DEPTH + '-'), 'Stored ratings identify the shipped depth')
  const passes = []
  const search = async (command, moves, depth) => {
    passes.push({ command, moves, depth })
    return moves.length
      ? score('cp', -150, 'a2a3', 'e7e5', 'e2e4', 'g8f6', 'b1c3', 'f8c5', 'f1c4')
      : score('cp', 5, 'e2e4', 'c7c5', 'g1f3', 'd7d6', 'd2d4', 'c5d4', 'f3d4')
  }
  const result = await evaluateChoice(position, 'a2a3', Chess, search)
  assert.deepEqual(passes.map(p => [p.moves, p.depth]), [[[], REVIEW_DEPTH], [['a2a3'], REVIEW_DEPTH]])
  assert.equal(passes[0].command, passes[1].command)
  assert.equal(result.lossCp, 155)
  assert.equal(result.kind, 'miss')
  assert.equal(result.bestLine.length, 6)
  assert.equal(result.playedLine.length, 6)
  await assert.rejects(evaluateChoice(position, 'a2a3', Chess, () => score('cp', 5, 'e2e4', 'e7e2')), /Invalid move/)
  await assert.rejects(evaluateChoice(position, 'a2a3', Chess, () => score('cp', 5, 'e2e4')), /different root move/)
})

test('UCI accepts the completed requested depth and rejects a bound, missing PV or different best move', async () => {
  const success = ['info depth 9 score cp 25 pv d2d4', 'info depth 10 score cp 30 lowerbound pv e2e4',
    'info depth 10 score cp 24 nodes 100 pv e2e4 e7e5', 'bestmove e2e4 ponder e7e5']
  for (const messages of [success,
    ['info depth 9 score cp 25 pv e2e4', 'bestmove e2e4'],
    ['info depth 10 score cp 15 upperbound pv e2e4', 'bestmove e2e4'],
    ['info depth 10 score cp 15 pv e2e4', 'info depth 10 score cp 15 lowerbound pv e2e4', 'bestmove e2e4'],
    ['info depth 10 score cp 15', 'bestmove e2e4'],
    ['info depth 10 score cp 15 pv d2d4', 'bestmove e2e4'],
  ]) {
    const commands = []
    const worker = { postMessage(command) {
      commands.push(command)
      if (command === 'uci') this.onmessage({ data: 'uciok' })
      if (command === 'isready') this.onmessage({ data: 'readyok' })
      if (command.startsWith('go ')) for (const data of messages) this.onmessage({ data })
    } }
    const search = createStockfishSearch(worker)
    const choice = () => search('position startpos', ['e2e4'], 10)
    if (messages === success) {
      assert.deepEqual(await choice(), score('cp', 24, 'e2e4', 'e7e5'))
      await choice()
      assert.equal(commands.filter(command => command === 'uci').length, 1)
      assert.equal(commands.filter(command => command === 'ucinewgame').length, 2)
      assert.ok(commands.includes('go depth 10 searchmoves e2e4'))
    } else await assert.rejects(choice(), /did not finish/)
  }
})

test('client reuses its worker and abort discards late messages before a fresh review', async t => {
  const workers = []
  class TestWorker {
    constructor(url) {
      assert.equal(url.pathname, '/offline/engine/quality.js')
      workers.push(this)
    }
    postMessage(request) { this.request = request }
    terminate() { this.terminated = true }
  }
  for (const [name, value] of Object.entries({ Worker: TestWorker, document: { baseURI: 'https://example.invalid/offline/' } })) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { value, configurable: true })
    t.after(() => {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else delete globalThis[name]
    })
  }
  const engine = createQualityEngine()
  t.after(() => engine.close())
  const position = { fen: new Chess().fen() }
  const first = engine.evaluateChoice(position, 'e2e4')
  const result = { kind: 'great', bestMove: 'b1c3', bestSan: 'Nc3', lossCp: 20.5, depth: 3, reason: 'score' }
  workers[0].onmessage({ data: { result } })
  assert.deepEqual(await first, result)
  const controller = new AbortController()
  const paused = engine.evaluateChoice(position, 'e2e4', controller.signal)
  await assert.rejects(engine.evaluateChoice(position, 'b1c3'), /already running/)
  controller.abort()
  await assert.rejects(paused, { name: 'AbortError' })
  assert.equal(workers.length, 1)
  assert.equal(workers[0].terminated, true)
  const next = engine.evaluateChoice(position, 'b1c3')
  workers[0].onmessage({ data: { result } })
  workers[1].onmessage({ data: { error: 'Incomplete comparison.' } })
  await assert.rejects(next, /Incomplete comparison/)
  assert.equal(workers[1].terminated, true)
})
