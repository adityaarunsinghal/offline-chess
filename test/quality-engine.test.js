import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import { Chess } from 'chess.js'
import { createQualityEngine } from '../src/quality-engine.js'

const engineFolder = new URL('../public/engine/', import.meta.url)
const vendor = readFileSync(new URL('garbochess.js', engineFolder), 'utf8')
const adapter = readFileSync(new URL('quality.js', engineFolder), 'utf8')
function reviewWorker() {
  const scope = vm.createContext({})
  scope.self = scope
  scope.importScripts = path => {
    assert.equal(path, './garbochess.js')
    vm.runInContext(vendor, scope)
  }
  vm.runInContext(adapter, scope)
  return scope
}

function review(worker, chess, san, history = []) {
  const fen = chess.fen()
  const choice = chess.moves({ verbose: true }).find(move => move.san === san)
  assert.ok(choice, 'Fixture move must be legal')
  const result = worker.evaluateChoice({ fen, history }, choice.lan, Chess)
  assert.equal(chess.moves({ verbose: true }).find(move => move.lan === result.bestMove)?.san, result.bestSan)
  return result
}

test('a quiet top-scoring move earns Best and another playable opening move earns Good', () => {
  const worker = reviewWorker()
  const chess = new Chess()
  assert.equal(review(worker, chess, 'Nc3').kind, 'best')
  const playable = review(worker, chess, 'Nf3')
  assert.equal(playable.kind, 'good')
  assert.ok(playable.lossCp > 0 && playable.lossCp <= 100)
  assert.equal(playable.depth, 3)
  assert.equal(chess.history().length, 0)
})

test('capture, mate, stalemate and underpromotion change the actual review', () => {
  const worker = reviewWorker()
  const poisonedRook = new Chess('6k1/8/3q4/3r4/8/8/3Q4/6K1 w - - 0 1')
  const capture = review(worker, poisonedRook, 'Qxd5+')
  assert.equal(capture.kind, 'miss')
  assert.ok(capture.lossCp > 400 && capture.lossCp < 1000)

  const mate = new Chess('6k1/5ppp/8/8/8/8/8/4R1K1 w - - 99 51')
  assert.equal(review(worker, mate, 'Re8#').kind, 'best')
  const missed = review(worker, mate, 'Re7')
  assert.equal(missed.bestSan, 'Re8#')
  assert.equal(missed.reason, 'missed-mate')
  assert.equal(missed.lossCp, null)

  const exposedKing = new Chess()
  exposedKing.move('f3')
  exposedKing.move('e5')
  assert.equal(review(worker, exposedKing, 'g4').reason, 'allows-mate')

  const promotion = new Chess('8/5P1k/5K2/8/8/8/8/8 w - - 0 1')
  const stalemate = review(worker, promotion, 'f8=Q')
  assert.equal(stalemate.kind, 'miss')
  assert.equal(stalemate.bestMove, 'f7f8r')
  assert.equal(stalemate.reason, 'missed-mate')
  assert.equal(review(worker, promotion, 'f8=R').kind, 'best')
})

test('legal castling and en passant survive probing a castle through check', () => {
  const worker = reviewWorker()
  const chess = new Chess('r3kr2/8/8/3pP3/8/8/8/R3K2R w KQq d6 0 1')
  assert.ok(!chess.moves().includes('O-O'))
  for (const san of ['O-O-O', 'exd6']) {
    const choice = review(worker, chess, san)
    assert.ok(['best', 'good', 'miss'].includes(choice.kind))
  }
  assert.equal(chess.fen().split(' ')[3], 'd6')
})

test('forced replies, equal scores and a one-pawn margin use distinct categories', () => {
  const worker = reviewWorker()
  const forced = review(worker, new Chess('7k/6Q1/8/8/8/8/8/K7 b - - 0 1'), 'Kxg7')
  assert.equal(forced.kind, 'forced')
  assert.equal(forced.lossCp, null)
  const draw = new Chess('7k/8/8/8/8/8/8/R5K1 w - - 99 50')
  for (const san of ['Ra2', 'Ra3']) {
    const choice = review(worker, draw, san)
    assert.equal(choice.kind, 'best')
    assert.equal(choice.bestSan, san)
    assert.equal(choice.lossCp, 0)
  }
  const pawn = worker.materialTable[worker.piecePawn]
  assert.equal(pawn, 800)
  const best = { uci: 'a1a2', san: 'Ra2', score: pawn }
  const classify = score => worker.classify(best, { score }, 3, 1)
  assert.equal(classify(1).kind, 'good')
  assert.equal(classify(0).kind, 'good')
  assert.equal(classify(0).lossCp, 100)
  assert.equal(classify(-1).kind, 'miss')
  assert.equal(classify(-1).lossCp, 100.125)
  assert.equal(worker.classify({ score: worker.maxEval - 1 }, { score: worker.maxEval - 3 }, 3, 1).reason, 'mate-distance')
})

test('a third historical occurrence scores as a draw and an already finished root is rejected', () => {
  const worker = reviewWorker()
  const chess = new Chess('7k/8/8/8/8/8/8/R5K1 b - - 0 1')
  const history = []
  for (const san of ['Kh7', 'Kf1', 'Kh8', 'Kg1', 'Kh7', 'Kf1', 'Kh8']) {
    history.push(chess.fen())
    chess.move(san)
  }
  const repeat = review(worker, chess, 'Kg1', history)
  assert.equal(repeat.kind, 'miss')
  assert.ok(repeat.lossCp > 400)
  assert.ok(review(worker, chess, 'Kg1').lossCp < 100)
  history.push(chess.fen())
  chess.move('Kg1')
  assert.equal(chess.isThreefoldRepetition(), true)
  assert.throws(() => worker.evaluateChoice({ fen: chess.fen(), history }, 'h8h7', Chess), /finished/)
  assert.throws(() => worker.evaluateChoice({ fen: new Chess().fen() }, 'e2e4q', Chess), /illegal/)
})

test('restarts the entire comparison after a node cutoff and returns no partial grade', () => {
  const worker = reviewWorker()
  const rank = worker.rankChoices
  const exhausted = vm.runInContext('nodeBudgetReached', worker)
  const passes = []
  worker.rankChoices = (candidates, depth, tactical, ...args) => {
    passes.push([candidates.length, depth, tactical])
    if (passes.length === 1) {
      candidates[0].score = worker.maxEval
      throw exhausted
    }
    return rank(candidates, depth, tactical, ...args)
  }
  const result = review(worker, new Chess(), 'e4')
  assert.deepEqual(passes, [[20, 3, 1], [20, 2, 1]])
  assert.equal(result.depth, 2)
  assert.notEqual(result.reason, 'missed-mate')
  worker.rankChoices = () => { throw exhausted }
  assert.throws(() => review(worker, new Chess(), 'e4'), /did not complete/)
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
  const position = { fen: new Chess().fen(), history: [] }
  const first = engine.evaluateChoice(position, 'e2e4')
  const result = { kind: 'good', bestMove: 'b1c3', bestSan: 'Nc3', lossCp: 20.5, depth: 3, tacticalPlies: 1, reason: 'score' }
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
