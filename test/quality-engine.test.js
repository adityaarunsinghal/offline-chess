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
  const top = review(worker, chess, 'e4')
  assert.equal(top.kind, 'best')
  assert.equal(top.bestSan, 'e4')
  assert.equal(top.lossCp, 0)
  const playable = review(worker, chess, 'Nf3')
  assert.equal(playable.kind, 'good')
  assert.ok(playable.lossCp > 0 && playable.lossCp <= 100)
  assert.equal(playable.depth, vm.runInContext('fullPlies', worker))
  assert.equal(chess.history().length, 0)
})

test('every legal move in a position is judged against the same best score', () => {
  const worker = reviewWorker()
  // Only the played move and moves that beat it are scored exactly. Whichever move was played,
  // the same moves must come out on top and every other move must lose a positive amount.
  // Level material with the bishop attacked: leaving it on b3 loses it.
  const chess = new Chess('8/5pk1/6p1/8/3n4/1B6/5PPK/8 w - - 0 1')
  const results = chess.moves().map(san => ({ san, ...review(worker, chess, san) }))
  assert.equal(results.length, 16)
  const top = results.filter(result => result.kind === 'best').map(result => result.san)
  assert.ok(top.length >= 1)
  for (const result of results) {
    if (top.includes(result.san)) assert.equal(result.bestSan, result.san)
    else {
      assert.ok(top.includes(result.bestSan), result.san + ' was compared with ' + result.bestSan)
      assert.ok(result.lossCp > 0)
    }
  }
  const abandoned = results.find(result => result.san === 'Kg1')
  assert.equal(abandoned.kind, 'miss')
  assert.ok(abandoned.lossCp > 250)
})

test('capture, mate, stalemate and underpromotion change the actual review', () => {
  const worker = reviewWorker()
  // Level material: taking the defended rook gives up the queen for it.
  const poisonedRook = new Chess('6k1/8/3q4/3r4/8/8/3Q4/R5K1 w - - 0 1')
  const capture = review(worker, poisonedRook, 'Qxd5+')
  assert.equal(capture.kind, 'miss')
  assert.ok(capture.lossCp > 400 && capture.lossCp < 1000)
  // The same capture a rook down costs as much material but little winning chance: the game was lost already.
  const alreadyLost = review(worker, new Chess('6k1/8/3q4/3r4/8/8/3Q4/6K1 w - - 0 1'), 'Qxd5+')
  assert.equal(alreadyLost.kind, 'good')
  assert.ok(alreadyLost.lossCp > 400 && alreadyLost.lossCp < 1000)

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

test('forced replies, equal scores and the winning-chance margin use distinct categories', () => {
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
  // Scores are in engine units, 800 to a pawn. The published conversion to a winning chance in
  // percent is written out again here so that a changed constant or threshold fails this test.
  const chance = score => 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * score * 100 / pawn)) - 1)
  const classify = (best, played) => worker.classify({ uci: 'a1a2', san: 'Ra2', score: best }, { score: played }, 3)
  // From a level position a Miss starts at ten points of winning chance, a little over 1.1 pawns.
  assert.ok(chance(0) - chance(-880) < 10 && chance(0) - chance(-881) >= 10)
  assert.equal(classify(0, -pawn).kind, 'good')
  assert.equal(classify(0, -pawn).lossCp, 100)
  assert.equal(classify(0, -880).kind, 'good')
  assert.equal(classify(0, -881).kind, 'miss')
  assert.equal(classify(0, -881).lossCp, 110.125)
  assert.equal(classify(0, -881).reason, 'score')
  // Three pawns decide a level game and change little in one already won or already lost.
  assert.equal(classify(0, -3 * pawn).kind, 'miss')
  assert.equal(classify(10 * pawn, 7 * pawn).kind, 'good')
  assert.equal(classify(10 * pawn, 7 * pawn).lossCp, 300)
  assert.equal(classify(-7 * pawn, -10 * pawn).kind, 'good')
  // Throwing away a won game is a Miss however the material is counted.
  assert.equal(classify(10 * pawn, 0).kind, 'miss')
  assert.equal(worker.classify({ score: worker.maxEval - 1 }, { score: worker.maxEval - 3 }, 3).reason, 'mate-distance')
  assert.equal(worker.classify({ score: worker.maxEval - 1 }, { score: 10 * pawn }, 3).reason, 'missed-mate')
  assert.equal(worker.classify({ score: -10 * pawn }, { score: -worker.maxEval + 2 }, 3).reason, 'allows-mate')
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

test('a repeat that began with an unusable en-passant square is not counted as a third occurrence', () => {
  const worker = reviewWorker()
  const chess = new Chess()
  let history = []
  const play = san => {
    // The archive replay hands over each earlier position with its en-passant square written out.
    const before = chess.fen({ forceEnpassantSquare: true })
    const move = chess.move(san)
    if (move.piece === 'p' || move.captured) history = []
    else history.push(before)
  }
  'h4 d5 Rh3 d4 Rg3 Kd7 Rg4 Kc6 Nh3 Kb5 Ng1 Ka4 e4'.split(' ').forEach(play)
  // The d4 pawn is pinned to its king along the fourth rank, so it cannot capture on e3.
  // chess.js still counts this position apart from the same placement without the square.
  assert.equal(chess.fen().split(' ')[3], '-')
  'Ka5 Nh3 Ka4 Ng1 Ka5 Nh3 Ka4 Ng1'.split(' ').forEach(play)
  assert.equal(history[0].split(' ')[3], 'e3')
  assert.equal(chess.isThreefoldRepetition(), false)
  assert.ok(['best', 'good', 'miss'].includes(review(worker, chess, 'Ka5', history).kind))
  // The usual FEN drops the square, which would make the same position look finished.
  const plain = [history[0].replace(' e3 ', ' - '), ...history.slice(1)]
  assert.throws(() => worker.evaluateChoice({ fen: chess.fen(), history: plain }, 'a4a5', Chess), /finished/)
  'Ka5 Nh3 Ka4 Ng1'.split(' ').forEach(play)
  assert.equal(chess.isThreefoldRepetition(), true)
  assert.throws(() => worker.evaluateChoice({ fen: chess.fen(), history }, 'a4a5', Chess), /finished/)
})

test('restarts the entire comparison after a node cutoff and returns no partial grade', () => {
  const worker = reviewWorker()
  const choose = worker.bestChoice
  const exhausted = vm.runInContext('nodeBudgetReached', worker)
  const fullPlies = vm.runInContext('fullPlies', worker)
  const passes = []
  worker.bestChoice = (candidates, played, depth, ...args) => {
    passes.push([candidates.length, depth])
    if (passes.length === 1) {
      // Scores left behind by the abandoned pass must not reach the grade.
      for (const candidate of candidates) candidate.score = worker.maxEval
      throw exhausted
    }
    return choose(candidates, played, depth, ...args)
  }
  const result = review(worker, new Chess(), 'Nf3')
  assert.deepEqual(passes, [[20, fullPlies], [20, 2]])
  assert.equal(result.depth, 2)
  assert.equal(result.reason, 'score')
  assert.ok(result.lossCp > 0)
  worker.bestChoice = () => { throw exhausted }
  assert.throws(() => review(worker, new Chess(), 'e4'), /did not complete/)
})

test('a real position that exceeds the node budget is graded at a shorter common depth', () => {
  const worker = reviewWorker()
  // From a bot game: with many captures and checks in the air, one choice needs more positions
  // than the budget allows at the full depth.
  const chess = new Chess('4r1k1/5p2/1qn1bn1p/1p2b1p1/r1p1P1P1/3p1P1N/PBNP1K1P/R2Q1B1R w - - 0 24')
  const result = review(worker, chess, 'Kg2')
  assert.equal(result.depth, 2)
  assert.ok(['best', 'good', 'miss'].includes(result.kind))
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
  const result = { kind: 'good', bestMove: 'b1c3', bestSan: 'Nc3', lossCp: 20.5, depth: 3, reason: 'score' }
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
