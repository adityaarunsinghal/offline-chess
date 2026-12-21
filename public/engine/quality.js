// Offline archive reviewer. This classic worker owns its board and never changes the play engine's state.
importScripts('./garbochess.js')

// Our fixed-depth search uses GarboChess's move generator, evaluation and quiescence search,
// without its adaptive cutoffs, twofold-repetition shortcut, or large live-play transposition table.
g_hashSize = 1
g_hashMask = 0
ResetGame()

const fullPlies = 3
// Counts full-width and quiescence positions together.
const nodesPerCandidate = 5000
const nodeBudgetReached = Symbol('node budget reached')
const mateScore = maxEval
// A move is a Miss when it gives up at least this many points of winning chance.
const missWinDrop = 10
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
  // The full-width search reaches at most three plies. Each descendant can match a given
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

// GarboChess's quiescence search follows captures, and every reply to a check, until the
// position is quiet. It reports a forced mate inside those lines as one fixed score.
function quiescence(alpha, beta, ply) {
  const score = QSearch(alpha, beta, 0)
  if (score <= minEval + 1) return -mateScore + ply + 2
  if (score >= maxEval - 1) return mateScore - ply - 1
  return score
}

function search(fullRemaining, ply, alpha, beta, halfMoves, repeated, Chess) {
  if (++nodes + g_qNodeCount > nodesPerCandidate) throw nodeBudgetReached
  const moves = orderedMoves()
  const mateOrStalemate = g_inCheck ? -mateScore + ply : 0
  const atHorizon = fullRemaining === 0

  const isDraw = drawnPosition(halfMoves, ply, repeated, Chess)
  if (atHorizon || isDraw) {
    if (!hasLegalMove(moves)) return mateOrStalemate
    if (isDraw) return 0
    return quiescence(alpha, beta, ply)
  }

  let best = -Infinity
  for (const move of moves) {
    const nextClock = changesMaterialOrPawns(move) ? 0 : halfMoves + 1
    if (!legalMove(move)) continue
    let score
    try {
      score = -search(fullRemaining - 1, ply + 1, -beta, -alpha, nextClock, repeated, Chess)
    } finally {
      UnmakeMove(move)
    }
    best = Math.max(best, score)
    if (best >= beta) break
    alpha = Math.max(alpha, best)
  }
  return best === -Infinity ? mateOrStalemate : best
}

function isMateScore(score) {
  return Math.abs(score) >= maxMateBuffer
}

// Lichess publishes this conversion from a centipawn evaluation to a winning chance in percent.
// Its constant was fitted to Stockfish evaluations, so GarboChess scores make it an approximation.
function winPercent(score) {
  // Garbo uses 800 internal units per pawn.
  const centipawns = score * 100 / materialTable[piecePawn]
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * centipawns)) - 1)
}

function classify(best, played, depth) {
  const result = { bestMove: best.uci, bestSan: best.san, lossCp: null, depth, reason: 'score' }
  const bestMate = isMateScore(best.score)
  const playedMate = isMateScore(played.score)
  if (!bestMate && !playedMate) {
    // Compare before rounding for display.
    result.lossCp = (best.score - played.score) * 100 / materialTable[piecePawn]
  }
  if (played.score === best.score) return { ...result, kind: 'best' }
  if (result.lossCp !== null) {
    const winDrop = winPercent(best.score) - winPercent(played.score)
    return { ...result, kind: winDrop >= missWinDrop ? 'miss' : 'good' }
  }
  if (bestMate && playedMate && Math.sign(best.score) === Math.sign(played.score)) {
    return { ...result, kind: 'good', reason: 'mate-distance' }
  }
  return { ...result, kind: 'miss', reason: best.score >= maxMateBuffer ? 'missed-mate' : 'allows-mate' }
}

// The played move receives an exact score first. Every other choice then only has to show
// whether it beats the best score so far, so most of them stop early. Ties keep the earlier
// choice, which leaves the played move first and otherwise preserves chess.js legal order.
function bestChoice(candidates, played, depth, halfMoves, repeated, Chess) {
  let best = played
  for (const candidate of [played, ...candidates.filter(other => other !== played)]) {
    const move = candidate.move
    const nextClock = changesMaterialOrPawns(move) ? 0 : halfMoves + 1
    if (!legalMove(move)) throw new Error('The engines disagree about a legal move.')
    nodes = 0
    g_qNodeCount = 0
    try {
      const floor = candidate === played ? -Infinity : best.score
      candidate.score = -search(depth - 1, 1, -Infinity, -floor, nextClock, repeated, Chess)
    } finally {
      UnmakeMove(move)
    }
    if (candidate.score > best.score) best = candidate
  }
  return best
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
    lossCp: null, reason: 'forced', depth: 0,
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
  // candidate at the same shorter horizon. The final pass asks for one quiescence
  // search per candidate, which cannot be interrupted and therefore always completes.
  const played = candidates.find(candidate => candidate.uci === playedUci)
  for (const depth of [fullPlies, 2, 1]) {
    try {
      return classify(bestChoice(candidates, played, depth, halfMoves, repeated, Chess), played, depth)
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
