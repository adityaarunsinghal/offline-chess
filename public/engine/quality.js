// Offline archive reviewer. This classic worker owns its board and never changes the play engine's state.
importScripts('./garbochess.js')

// Our fixed-depth search uses GarboChess's move generator and evaluation, without its
// adaptive cutoffs, twofold-repetition shortcut, or large live-play transposition table.
g_hashSize = 1
g_hashMask = 0
ResetGame()

const fullPlies = 3
const extraTacticalPlies = 1
const nodesPerCandidate = 2500
const nodeBudgetReached = Symbol('node budget reached')
const mateScore = maxEval
let rules
let nodes

function repetitionKey(fen) {
  return fen.split(' ').slice(0, 4).join(' ')
}

function repeatedPositions(history, fen) {
  const seen = new Set()
  const repeated = new Set()
  for (const position of [...history, fen]) {
    const key = repetitionKey(position)
    if (seen.has(key)) repeated.add(key)
    seen.add(key)
  }
  // The search reaches at most four plies. Each descendant can match a given
  // position at most once during these plies, since repetitions need four moves.
  return repeated
}

function changesMaterialOrPawns(move) {
  return (g_board[move & 255] & 7) === piecePawn || g_board[(move >> 8) & 255] !== pieceEmpty
}

function legalMove(move) {
  // Garbo's rejected castle clears the en-passant square before its early return.
  const ep = g_enPassentSquare
  if (MakeMove(move)) return true
  g_enPassentSquare = ep
  return false
}

function orderedMoves() {
  const moves = []
  GenerateCaptureMoves(moves)
  moves.sort((a, b) => ScoreMove(b) - ScoreMove(a))
  GenerateAllMoves(moves)
  return moves
}

function hasLegalMove(moves) {
  for (const move of moves) {
    if (legalMove(move)) {
      UnmakeMove(move)
      return true
    }
  }
  return false
}

function hasMajorPieceOrPawn() {
  return g_pieceCount[piecePawn] || g_pieceCount[colorWhite | piecePawn]
    || g_pieceCount[pieceQueen] || g_pieceCount[colorWhite | pieceQueen]
    || g_pieceCount[pieceRook] || g_pieceCount[colorWhite | pieceRook]
}

function drawnPosition(halfMoves, ply, repeated, Chess) {
  if (halfMoves >= 100) return true
  // Any pawn move or capture since the root makes earlier positions unreachable.
  if (halfMoves >= ply && repeated.size && repeated.has(GetFen())) return true
  // Only a small class of minor-piece endings needs the full chess.js material rule.
  if (!hasMajorPieceOrPawn()) return new Chess(GetFen() + ' ' + halfMoves + ' 1').isInsufficientMaterial()
  return false
}

function search(fullRemaining, tacticalRemaining, ply, alpha, beta, halfMoves, repeated, Chess) {
  if (++nodes > nodesPerCandidate) throw nodeBudgetReached
  const moves = orderedMoves()
  const mateOrStalemate = g_inCheck ? -mateScore + ply : 0
  const atHorizon = fullRemaining === 0 && tacticalRemaining === 0
  const tacticalOnly = fullRemaining === 0 && !g_inCheck

  const isDraw = drawnPosition(halfMoves, ply, repeated, Chess)
  if (atHorizon || isDraw || tacticalOnly) {
    if (!hasLegalMove(moves)) return mateOrStalemate
    if (isDraw) return 0
    if (atHorizon) return Evaluate()
  }

  let best = tacticalOnly ? Evaluate() : -Infinity
  if (best >= beta) return best
  alpha = Math.max(alpha, best)
  for (const move of moves) {
    const capture = g_board[(move >> 8) & 255] !== pieceEmpty || Boolean(move & moveflagEPC)
    if (tacticalOnly && !capture && !(move & moveflagPromotion)) continue
    const nextClock = changesMaterialOrPawns(move) ? 0 : halfMoves + 1
    if (!legalMove(move)) continue
    let score
    try {
      const nextFull = Math.max(0, fullRemaining - 1)
      const nextTactical = fullRemaining ? tacticalRemaining : tacticalRemaining - 1
      score = -search(nextFull, nextTactical, ply + 1, -beta, -alpha, nextClock, repeated, Chess)
    } finally {
      UnmakeMove(move)
    }
    best = Math.max(best, score)
    if (best >= beta) break
    alpha = Math.max(alpha, best)
  }
  return best === -Infinity ? mateOrStalemate : best
}

function classify(best, played, depth, tacticalPlies) {
  const result = {
    bestMove: best.uci, bestSan: best.san, lossCp: null,
    depth, tacticalPlies, reason: 'score',
  }
  const bestMate = Math.abs(best.score) >= mateScore - 4
  const playedMate = Math.abs(played.score) >= mateScore - 4
  if (!bestMate && !playedMate) {
    // Garbo uses 800 internal units per pawn. Compare before rounding for display.
    result.lossCp = (best.score - played.score) * 100 / materialTable[piecePawn]
  }
  if (played.score === best.score) return { ...result, kind: 'best' }
  if (result.lossCp !== null) return { ...result, kind: result.lossCp <= 100 ? 'good' : 'miss' }
  if (bestMate && playedMate && Math.sign(best.score) === Math.sign(played.score)) {
    return { ...result, kind: 'good', reason: 'mate-distance' }
  }
  return { ...result, kind: 'miss', reason: best.score >= mateScore - 4 ? 'missed-mate' : 'allows-mate' }
}

function rankChoices(candidates, depth, tacticalPlies, halfMoves, repeated, Chess) {
  for (const candidate of candidates) {
    const move = candidate.move
    const nextClock = changesMaterialOrPawns(move) ? 0 : halfMoves + 1
    if (!legalMove(move)) throw new Error('The engines disagree about a legal move.')
    nodes = 0
    try {
      // A fresh full window gives each legal root an exact score, including tied choices.
      candidate.score = -search(depth - 1, tacticalPlies, 1, -Infinity, Infinity, nextClock, repeated, Chess)
    } finally {
      UnmakeMove(move)
    }
  }
}

function evaluateChoice({ fen, history = [] }, playedUci, Chess) {
  const chess = new Chess(fen)
  const current = repetitionKey(chess.fen())
  if (chess.isGameOver() || history.filter(previous => repetitionKey(previous) === current).length >= 2) {
    throw new Error('This position was already finished.')
  }
  const legal = chess.moves({ verbose: true })
  const playedRuleMove = legal.find(move => move.lan === playedUci)
  if (!playedRuleMove) throw new Error('The recorded move is illegal in this position.')
  if (legal.length === 1) return {
    kind: 'forced', bestMove: playedUci, bestSan: playedRuleMove.san,
    lossCp: null, reason: 'forced', depth: 0, tacticalPlies: 0,
  }

  if (InitializeFromFen(fen)) throw new Error('The engine could not load this position.')
  // Its setup also probes possible castles. Reload the original en-passant right.
  const fields = fen.split(' ')
  const ep = fields[3]
  g_enPassentSquare = ep === '-' ? -1 : MakeSquare(8 - Number(ep[1]), ep.charCodeAt(0) - 97)
  const engineLegal = new Map()
  for (const move of orderedMoves()) {
    if (!legalMove(move)) continue
    UnmakeMove(move)
    engineLegal.set(FormatMove(move), move)
  }
  const candidates = legal.map(choice => ({ uci: choice.lan, san: choice.san, move: engineLegal.get(choice.lan) }))
  if (engineLegal.size !== legal.length || candidates.some(candidate => !candidate.move)) {
    throw new Error('The engines disagree about the legal choices.')
  }

  const halfMoves = Number(fields[4])
  const repeated = repeatedPositions(history, fen)
  // If a candidate needs too many nodes, discard the whole pass and compare EVERY
  // candidate at the same shorter horizon. The final two-ply pass always fits.
  for (const [depth, tacticalPlies] of [[fullPlies, extraTacticalPlies], [2, 1], [2, 0]]) {
    try {
      rankChoices(candidates, depth, tacticalPlies, halfMoves, repeated, Chess)
      const played = candidates.find(candidate => candidate.uci === playedUci)
      // Prefer the actual move among exact ties. Otherwise preserve chess.js legal order.
      const best = candidates.reduce((top, candidate) => candidate.score > top.score ? candidate : top, played)
      return classify(best, played, depth, tacticalPlies)
    } catch (error) {
      if (error !== nodeBudgetReached) throw error
    }
  }
  throw new Error('Move review did not complete for every legal choice.')
}

self.onmessage = async ({ data }) => {
  try {
    rules ??= import(data.rulesUrl)
    const { Chess } = await rules
    self.postMessage({ result: evaluateChoice(data.position, data.playedUci, Chess) })
  } catch (error) {
    self.postMessage({ error: error.message || 'The engine could not review this move.' })
  }
}
