// This classic worker loads from the app's own assets in both the PWA and the APK.
importScripts('./garbochess.js')

// GarboChess clears the en-passant square before it rejects a castle through an attacked square.
// Left alone, a position that offers both loses its en-passant capture and no longer matches the game.
const garboMakeMove = MakeMove
MakeMove = function (move) {
  const enPassant = g_enPassentSquare
  if (garboMakeMove(move)) return true
  g_enPassentSquare = enPassant
  return false
}

// A short search on a phone needs only a fraction of the upstream four million slots.
g_hashSize = 1 << 17
g_hashMask = g_hashSize - 1

function loadPosition({ fen, startFen, moves }) {
  ResetGame()
  if (InitializeFromFen(startFen)) return false

  // GarboChess records each resulting position. Seed the starting position as well.
  g_moveCount = 1
  g_repMoveStack[0] = g_hashKeyLow
  for (const coordinate of moves) {
    const move = GenerateValidMoves().find(candidate => FormatMove(candidate) === coordinate)
    if (!move || !MakeMove(move)) return false
  }
  // FEN producers differ on recording an uncapturable en-passant target.
  const current = GetFen().split(' ')
  const expected = fen.split(' ')
  return current[0] === expected[0] && current[1] === expected[1] && current[2] === expected[2]
    && (expected[3] === '-' || current[3] === expected[3])
}

function variedMove(temperature, lookForRecaptures) {
  const candidates = GenerateValidMoves().map(move => {
    MakeMove(move)
    const score = lookForRecaptures ? -QSearch(minEval, maxEval, 0) : -Evaluate()
    UnmakeMove(move)
    return { move, score }
  })
  if (!candidates.length) return null
  const best = Math.max(...candidates.map(candidate => candidate.score))
  const weights = candidates.map(candidate => Math.exp((candidate.score - best) / temperature))
  let roll = Math.random() * weights.reduce((sum, weight) => sum + weight, 0)
  for (let i = 0; i < weights.length; i++) {
    roll -= weights[i]
    if (roll < 0) return candidates[i].move
  }
  return candidates[weights.length - 1].move
}

self.onmessage = ({ data }) => {
  const { position, settings } = data
  const send = (move, done) => self.postMessage({ move: move ? FormatMove(move) : null, done })
  if (!loadPosition(position)) {
    // An unusual history can still be searched from the exact current board.
    if (!loadPosition({ fen: position.fen, startFen: position.fen, moves: [] })) {
      send(null, true)
      return
    }
  }
  if (settings.temperature) {
    send(variedMove(settings.temperature, settings.considerRecaptures), true)
    return
  }

  g_timeout = settings.thinkMs
  Search(move => send(move, true), settings.depth, move => send(move, false))
}
