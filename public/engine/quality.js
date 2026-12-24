// Offline archive reviewer. This classic worker owns its board and never changes the play engine's state.
importScripts('./garbochess.js')

// Use the bundled move generator and evaluation. The reviewer owns the search so
// that its limits, drawn positions and reported variations apply at every ply.
g_hashSize = 1
g_hashMask = 0
ResetGame()

const fullPlies = 3
const nodesPerCandidate = 5000
const deeperNodes = 20000
const deeperMs = 350
const linePlies = 6
const nodeBudgetReached = Symbol('node budget reached')
const mateScore = maxEval
const okWinDrop = 3
const missWinDrop = 10
const reviewWinDrop = 6
let rules

// A move-order hint only. A collision cannot supply a score or an illegal move.
const preferredMoves = new Int32Array(8192)
const variation = Array.from({ length: linePlies }, () => new Int32Array(linePlies))
let passNodes, candidateNodes, passLimit, candidateLimit, deadline

function repetitionKey(fen) {
  return fen.split(' ').slice(0, 4).join(' ')
}

function historyCounts(history) {
  const seen = new Set()
  const twice = new Set()
  for (const position of history) {
    const key = repetitionKey(position)
    if (seen.has(key)) twice.add(key)
    seen.add(key)
  }
  return { seen, twice }
}

function changesMaterialOrPawns(move) {
  return (g_board[move & 255] & 7) === piecePawn || g_board[(move >> 8) & 255] !== pieceEmpty
}

function legalMove(move) {
  // Garbo's rejected castle clears the en-passant square before its early return.
  const ep = g_enPassentSquare
  if (!MakeMove(move)) {
    g_enPassentSquare = ep
    return false
  }
  // chess.js counts a double push with an adjacent enemy pawn (even one pinned
  // to its king) separately from the same placement without the en-passant right.
  if (g_enPassentSquare !== -1) {
    const to = (move >> 8) & 255
    const pawn = (g_toMove === colorWhite ? colorWhite : colorBlack) | piecePawn
    if (g_board[to - 1] !== pawn && g_board[to + 1] !== pawn) g_enPassentSquare = -1
  }
  return true
}

function orderedMoves(capturesOnly = false) {
  const moves = []
  GenerateCaptureMoves(moves)
  moves.sort((a, b) => ScoreMove(b) - ScoreMove(a))
  if (!capturesOnly) {
    GenerateAllMoves(moves)
    const hint = preferredMoves[g_hashKeyLow & (preferredMoves.length - 1)]
    const index = hint ? moves.indexOf(hint) : -1
    if (index > 0) {
      moves.splice(index, 1)
      moves.unshift(hint)
    }
  }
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

function insufficientMaterial() {
  for (const piece of [piecePawn, pieceQueen, pieceRook]) {
    if (g_pieceCount[piece] || g_pieceCount[colorWhite | piece]) return false
  }
  const knights = g_pieceCount[pieceKnight] + g_pieceCount[colorWhite | pieceKnight]
  const bishops = g_pieceCount[pieceBishop] + g_pieceCount[colorWhite | pieceBishop]
  if (knights + bishops <= 1) return true
  if (knights) return false
  // Only kings and bishops remain. A mate is possible if both square colours are occupied by bishops.
  let bishopColour = -1
  for (const piece of [pieceBishop, colorWhite | pieceBishop]) {
    for (let index = 0; index < g_pieceCount[piece]; index++) {
      const square = g_pieceList[(piece << 4) + index]
      const colour = ((square >> 4) ^ square) & 1
      if (bishopColour >= 0 && colour !== bishopColour) return false
      bishopColour = colour
    }
  }
  return true
}

function isThirdOccurrence(halfMoves, ply, history) {
  if (halfMoves < 8) return false
  const reachesHistory = halfMoves >= ply
  if (reachesHistory && history.twice.size && history.twice.has(GetFen())) return true
  // Returning to the same placement needs at least four reversible plies. Count
  // ancestors on this branch as well as positions before the recorded move.
  const earliest = g_moveCount - Math.min(halfMoves, ply)
  let matches = 0
  for (let index = g_moveCount - 4; index >= earliest; index -= 2) {
    const prior = g_moveUndoStack[index]
    if (prior.hashKeyLow === g_hashKeyLow && prior.hashKeyHigh === g_hashKeyHigh &&
        prior.castleRights === g_castleRights && prior.ep === g_enPassentSquare) matches++
  }
  return matches >= 2 || matches === 1 && reachesHistory && history.seen.has(GetFen())
}

function drawnPosition(halfMoves, ply, history) {
  return halfMoves >= 100 || isThirdOccurrence(halfMoves, ply, history) || insufficientMaterial()
}

function saveVariation(ply, move) {
  if (ply >= linePlies) return
  const line = variation[ply]
  line[ply] = move
  if (ply + 1 < linePlies) {
    for (let next = ply + 1; next < linePlies; next++) {
      line[next] = variation[ply + 1][next]
      if (!line[next]) break
    }
  }
}

function search(remaining, ply, alpha, beta, halfMoves, history) {
  passNodes++
  candidateNodes++
  if (passNodes > passLimit || candidateNodes > candidateLimit ||
      (passNodes & 63) === 0 && performance.now() >= deadline) throw nodeBudgetReached
  if (ply < linePlies) variation[ply][ply] = 0
  const mateOrStalemate = g_inCheck ? -mateScore + ply : 0
  if (drawnPosition(halfMoves, ply, history)) {
    return g_inCheck && !hasLegalMove(orderedMoves()) ? mateOrStalemate : 0
  }

  // At the horizon, follow sound captures. A checked king must try every escape.
  const capturesOnly = remaining <= 0 && !g_inCheck
  const moves = orderedMoves(capturesOnly)
  let best = -Infinity
  if (capturesOnly) {
    if (!hasLegalMove(moves)) {
      const quiet = []
      GenerateAllMoves(quiet)
      if (!hasLegalMove(quiet)) return 0 // stalemate, including within a capture sequence
    }
    best = Evaluate()
    if (best >= beta) return best
    alpha = Math.max(alpha, best)
  }

  let bestMove = 0
  for (const move of moves) {
    if (capturesOnly && !See(move)) continue
    const nextClock = changesMaterialOrPawns(move) ? 0 : halfMoves + 1
    if (!legalMove(move)) continue
    let score
    try {
      score = -search(remaining - 1, ply + 1, -beta, -alpha, nextClock, history)
    } finally {
      UnmakeMove(move)
    }
    if (score > best) {
      best = score
      bestMove = move
      saveVariation(ply, move)
    }
    if (best >= beta) break
    alpha = Math.max(alpha, best)
  }
  if (bestMove && remaining > 0) preferredMoves[g_hashKeyLow & (preferredMoves.length - 1)] = bestMove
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
    if (winDrop >= missWinDrop) return { ...result, kind: 'miss' }
    return { ...result, kind: winDrop >= okWinDrop ? 'ok' : 'great' }
  }
  if (bestMate && playedMate && Math.sign(best.score) === Math.sign(played.score)) {
    return { ...result, kind: 'great', reason: 'mate-distance' }
  }
  return { ...result, kind: 'miss', reason: best.score >= maxMateBuffer ? 'missed-mate' : 'allows-mate' }
}

function staticScore(halfMoves, history) {
  if (!hasLegalMove(orderedMoves())) return g_inCheck ? -mateScore + 1 : 0
  if (drawnPosition(halfMoves, 1, history)) return 0
  return Evaluate()
}

// The played move receives an exact score first. Every other choice then only has to show
// whether it beats the best score so far, so most of them stop early. The played move
// wins ties. On the deeper pass the previous best goes next to improve pruning.
function bestChoice(candidates, played, depth, halfMoves, history, previousBest = played, staticOnly = false) {
  let best = played
  const others = candidates.filter(candidate => candidate !== played && candidate !== previousBest)
  const choices = previousBest === played ? [played, ...others] : [played, previousBest, ...others]
  for (const candidate of choices) {
    const move = candidate.move
    const nextClock = changesMaterialOrPawns(move) ? 0 : halfMoves + 1
    if (!legalMove(move)) throw new Error('The engines disagree about a legal move.')
    candidateNodes = 0
    try {
      const floor = candidate === played ? -Infinity : best.score
      candidate.score = staticOnly ? -staticScore(nextClock, history)
        : -search(depth - 1, 1, -Infinity, -floor, nextClock, history)
    } finally {
      UnmakeMove(move)
    }
    if (candidate === played || candidate.score > best.score) {
      best = candidate
      best.line = [candidate.uci]
      if (!staticOnly) {
        for (let ply = 1; ply < linePlies && variation[1][ply]; ply++) best.line.push(FormatMove(variation[1][ply]))
      }
    }
  }
  return best
}

function gradeChoice(best, played, depth) {
  const result = classify(best, played, depth)
  if (result.kind === 'miss') {
    result.playedLine = played.line
    result.bestLine = best.line
  }
  return result
}

function evaluateChoice({ fen, history = [] }, playedUci, Chess) {
  const chess = new Chess(fen)
  const prior = historyCounts(history)
  if (chess.isGameOver() || prior.twice.has(repetitionKey(fen))) {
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
  preferredMoves.fill(0)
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
  const played = candidates.find(candidate => candidate.uci === playedUci)
  for (const depth of [fullPlies, 2, 1]) {
    passNodes = 0
    passLimit = nodesPerCandidate * candidates.length
    candidateLimit = nodesPerCandidate
    deadline = Infinity
    let best
    try {
      best = bestChoice(candidates, played, depth, halfMoves, prior)
    } catch (error) {
      if (error !== nodeBudgetReached) throw error
      continue
    }

    const result = gradeChoice(best, played, depth)
    const nearMiss = result.kind === 'ok' && winPercent(best.score) - winPercent(played.score) >= reviewWinDrop
    if (result.kind !== 'miss' && !nearMiss && depth === fullPlies) return result

    // Give uncertain or shallow grades one extra ply. Only a complete comparison
    // can replace the saved grade and its lines, even if the played move or leading
    // alternative has already finished when the shared budget expires.
    passNodes = 0
    passLimit = deeperNodes
    candidateLimit = deeperNodes
    deadline = performance.now() + deeperMs
    try {
      return gradeChoice(bestChoice(candidates, played, depth + 1, halfMoves, prior, best), played, depth + 1)
    } catch (error) {
      if (error !== nodeBudgetReached) throw error
      return result
    }
  }
  // Even a one-ply search can run out of nodes in a long succession of captures
  // and checks. Finish every legal choice at one ply without capture extensions.
  const best = bestChoice(candidates, played, 1, halfMoves, prior, played, true)
  return { ...gradeChoice(best, played, 1), quiescence: false }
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
