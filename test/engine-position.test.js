import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import { Chess } from 'chess.js'

const engineFolder = new URL('../public/engine/', import.meta.url)
const vendor = readFileSync(new URL('garbochess.js', engineFolder), 'utf8')
const workerSource = readFileSync(new URL('search.js', engineFolder), 'utf8')

function search(position, settings) {
  const replies = []
  const scope = vm.createContext({ postMessage: reply => replies.push(reply) })
  scope.self = scope
  scope.importScripts = () => vm.runInContext(vendor, scope)
  vm.runInContext(workerSource, scope)
  scope.onmessage({ data: { position, settings } })
  return replies.at(-1)
}

test('the bot keeps its engine when en passant is available and a castle crosses an attacked square', () => {
  // Black may capture e4 en passant, and Black's kingside castle is blocked by the bishop on a3.
  const line = 'b3 d5 Ba3 d4 Nf3 g6 g3 Bg7 Bg2 Nf6 O-O c6 h3 Qa5 Kh2 e6 e4'.split(' ')
  const chess = new Chess()
  const moves = []
  for (const san of line) moves.push(chess.move(san).lan)
  assert.ok(chess.moves().includes('dxe3'), 'the fixture offers an en-passant capture')
  const startFen = new Chess().fen()
  for (const position of [{ fen: chess.fen(), startFen, moves }, { fen: chess.fen(), startFen: chess.fen(), moves: [] }]) {
    const reply = search(position, { depth: 4, thinkMs: 220 })
    assert.equal(reply.done, true)
    assert.ok(reply.move, 'the worker returns a searched move instead of giving up')
    assert.ok(chess.moves({ verbose: true }).some(move => move.lan === reply.move), reply.move + ' is legal')
  }
})
