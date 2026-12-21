import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import { Chess } from 'chess.js'
import { cancelBotMove, getBotMove, LEVELS } from '../src/engine.js'

const engineFolder = new URL('../public/engine/', import.meta.url)
const vendor = readFileSync(new URL('garbochess.js', engineFolder), 'utf8')
const workerSource = readFileSync(new URL('search.js', engineFolder), 'utf8')

function makeWorker(postMessage) {
  const scope = vm.createContext({ postMessage })
  scope.self = scope
  scope.importScripts = path => {
    assert.equal(path, './garbochess.js')
    vm.runInContext(vendor, scope)
  }
  vm.runInContext(workerSource, scope)
  vm.runInContext('Math.random = () => 0.5', scope)
  return scope
}

function installWorker(t, respond) {
  const requests = []
  let terminated = 0
  class TestWorker {
    constructor(url) {
      assert.equal(url.pathname, '/game/engine/search.js')
    }
    postMessage(request) {
      requests.push(request)
      queueMicrotask(() => respond.call(this, request, data => this.onmessage({ data })))
    }
    terminate() { terminated++ }
  }
  for (const [name, value] of Object.entries({
    Worker: TestWorker,
    document: { baseURI: 'https://example.invalid/game/index.html' },
  })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { value, configurable: true })
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original)
      else delete globalThis[name]
    })
  }
  return { requests, get terminated() { return terminated } }
}

function runRealWorker(request, send) {
  makeWorker(send).onmessage({ data: request })
}

test('every bot returns a chess.js coordinate move and preserves the caller’s game', async t => {
  const observed = installWorker(t, runRealWorker)
  const chess = new Chess()
  chess.move('e4')
  const before = chess.pgn()
  for (const level of LEVELS) {
    const suggestion = await getBotMove(chess, level.id)
    const replay = new Chess(chess.fen())
    assert.equal(replay.move(suggestion).color, 'b')
    assert.equal(chess.pgn(), before)
  }
  assert.equal(observed.terminated, LEVELS.length)
})

test('beginner takes the poisoned rook and casual sees the recapture at the same random draw', async t => {
  installWorker(t, runRealWorker)
  const chess = new Chess('6k1/8/3q4/3r4/8/8/3Q4/6K1 w - - 0 1')
  const beginner = await getBotMove(chess, 'beginner')
  const casual = await getBotMove(chess, 'casual')
  assert.equal(new Chess(chess.fen()).move(beginner).san, 'Qxd5+')
  assert.notDeepEqual(casual, beginner)
})

test('expert converts a back-rank mate and underpromotes to avoid stalemate', async t => {
  installWorker(t, runRealWorker)
  const mate = new Chess('6k1/5ppp/8/8/8/8/8/4R1K1 w - - 0 1')
  assert.equal(mate.move(await getBotMove(mate, 'expert')).san, 'Re8#')
  assert.equal(mate.isCheckmate(), true)
  const pawn = new Chess('8/5P1k/5K2/8/8/8/8/8 w - - 0 1')
  const queenLine = new Chess(pawn.fen())
  queenLine.move('f8=Q')
  assert.equal(queenLine.isStalemate(), true)
  assert.equal(pawn.move(await getBotMove(pawn, 'expert')).san, 'f8=R')
  assert.equal(pawn.isGameOver(), false)
})

test('replays reversible positions, castle, en passant and promotion in the worker', () => {
  const worker = makeWorker(() => {})
  const positions = [
    [new Chess(), ['Nf3', 'Nf6', 'Ng1', 'Ng8']],
    [new Chess('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1'), ['O-O', 'O-O-O']],
    [new Chess('8/8/8/kpP4R/8/1K6/8/8 w - b6 0 1'), ['cxb6+']],
    [new Chess('8/5P1k/5K2/8/8/8/8/8 w - - 0 1'), ['f8=N+']],
  ]
  for (const [chess, sequence] of positions) {
    const startFen = chess.fen()
    const moves = sequence.map(san => chess.move(san).lan)
    assert.equal(worker.loadPosition({ fen: chess.fen(), startFen, moves }), true)
    assert.equal(worker.GetFen(), chess.fen().split(' ').slice(0, 4).join(' '))
    if (sequence[0] === 'Nf3') assert.equal(worker.IsRepDraw(), true)
  }
})

test('supplies the available history and respects draws including threefold and fifty moves', async t => {
  const observed = installWorker(t, (_, send) => send({ done: true }))
  const chess = new Chess()
  for (const san of ['e4', 'e5', 'Nf3', 'Nf6', 'Ng1', 'Ng8']) chess.move(san)
  await getBotMove(chess, 'club')
  assert.deepEqual(observed.requests[0].position.moves, ['g1f3', 'g8f6', 'f3g1', 'f6g8'])
  for (const san of ['Nf3', 'Nf6', 'Ng1', 'Ng8']) chess.move(san)
  const finished = [
    chess,
    new Chess('6k1/5ppp/8/8/8/8/8/4R1K1 w - - 100 51'),
    new Chess('7k/5K2/8/8/8/8/8/8 w - - 0 1'),
    new Chess('5Q2/7k/5K2/8/8/8/8/8 b - - 0 1'),
  ]
  for (const position of finished) assert.equal(await getBotMove(position, 'expert'), null)
  assert.equal(observed.requests.length, 1)
})

test('superseding a search releases its worker and ignores a late reply', async t => {
  const replies = []
  const observed = installWorker(t, (_, send) => replies.push(send))
  const chess = new Chess()
  const first = getBotMove(chess, 'expert')
  const rejected = assert.rejects(first, { name: 'AbortError' })
  const second = getBotMove(chess, 'club')
  await rejected
  replies[0]({ move: 'h2h4', done: true })
  replies[1]({ move: 'e2e4', done: true })
  assert.deepEqual(await second, { from: 'e2', to: 'e4' })
  assert.equal(observed.terminated, 2)
  cancelBotMove()
  assert.equal(observed.terminated, 2)
})

test('canceling explicitly and changing the board both suppress stale moves', async t => {
  const replies = []
  const observed = installWorker(t, (_, send) => replies.push(send))
  const chess = new Chess()
  const first = getBotMove(chess, 'expert')
  cancelBotMove()
  await assert.rejects(first, { name: 'AbortError' })
  const second = getBotMove(chess, 'club')
  chess.move('d4')
  await Promise.resolve()
  replies[1]({ move: 'e2e4', done: true })
  await assert.rejects(second, { name: 'AbortError' })
  assert.equal(observed.terminated, 2)
})

test('invalid answers fall back to a legal move while preserving a valid partial result', async t => {
  let round = 0
  installWorker(t, (_, send) => {
    if (round++ === 0) send({ move: 'a7a8q', done: false })
    else send({ move: 'e2e4', done: false })
    send({ move: 'e2e8', done: true })
  })
  const first = await getBotMove(new Chess(), 'club')
  assert.equal(new Chess().move(first).color, 'w')
  assert.deepEqual(await getBotMove(new Chess(), 'club'), { from: 'e2', to: 'e4' })
})

test('a stalled worker releases the latest completed iteration at the deadline', async t => {
  const observed = installWorker(t, (_, send) => send({ move: 'b1c3', done: false }))
  const move = await getBotMove(new Chess(), 'beginner')
  assert.deepEqual(move, { from: 'b1', to: 'c3' })
  assert.equal(observed.terminated, 1)
})

test('a worker that crashes after a legal candidate still plays that candidate', async t => {
  const observed = installWorker(t, function (_, send) {
    send({ move: 'g1f3', done: false })
    this.onerror({ preventDefault() {} })
  })
  assert.deepEqual(await getBotMove(new Chess(), 'expert'), { from: 'g1', to: 'f3' })
  assert.equal(observed.terminated, 1)
})

test('an engine that never answers is reported, and no weaker move is played for it', async t => {
  const unavailable = { name: 'EngineUnavailableError' }
  const chess = new Chess()
  // No Worker at all: the script cannot start.
  await assert.rejects(getBotMove(chess, 'club'), unavailable)

  const stages = [
    // The worker script fails to load, or throws before its first candidate.
    function () { this.onerror({ preventDefault() {} }) },
    // It crashes after an answer the rules reject.
    function (_, send) { send({ move: 'e2e5', done: false }); this.onerror({ preventDefault() {} }) },
    // Its reply cannot be read.
    function () { this.onmessageerror() },
    // It stays silent until the deadline.
    () => {},
  ]
  const observed = installWorker(t, function (request, send) { stages.shift().call(this, request, send) })
  for (let stage = stages.length; stage > 0; stage--) {
    await assert.rejects(getBotMove(chess, 'beginner'), unavailable)
  }
  assert.equal(observed.terminated, 4)
  assert.equal(chess.history().length, 0)

  // The next request starts a fresh worker, so a retry can succeed.
  stages.push((_, send) => send({ move: 'e2e4', done: true }))
  assert.deepEqual(await getBotMove(chess, 'beginner'), { from: 'e2', to: 'e4' })
})
