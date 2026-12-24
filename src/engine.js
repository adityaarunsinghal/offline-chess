import { getLevel } from './levels.js'
import { chooseOpeningMove } from './opening-book.js'

export { LEVELS, getLevel } from './levels.js'

const settingsByLevel = {
  beginner: { temperature: 750, considerRecaptures: false, thinkMs: 80 },
  casual: { temperature: 290, considerRecaptures: true, thinkMs: 180 },
  club: { depth: 4, thinkMs: 220 },
  expert: { depth: 12, thinkMs: 850 },
}
const pieceValue = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 }
let pendingSearch = null

function coordinates(move) {
  const result = { from: move.from, to: move.to }
  if (move.promotion) result.promotion = move.promotion
  return result
}

function positionForSearch(chess) {
  const fen = chess.fen()
  // Positions before a pawn move or capture cannot repeat. Send only the replayable suffix.
  const halfMoves = Number(fen.split(' ')[4])
  const recent = halfMoves > 0 ? chess.history({ verbose: true }).slice(-halfMoves) : []
  return { fen, startFen: recent[0]?.before ?? fen, moves: recent.map(move => move.lan) }
}

function fallbackMove(legalMoves) {
  // Keep play moving when the engine finishes its search without a move the rules accept.
  // The rules library supplies all candidates.
  let best = legalMoves[0]
  let bestScore = -Infinity
  for (const move of legalMoves) {
    let score = Math.random()
    if (move.san.endsWith('#')) score += 100
    if (move.promotion) score += pieceValue[move.promotion]
    if (move.captured) score += pieceValue[move.captured] - 0.1 * pieceValue[move.piece]
    if (move.isKingsideCastle() || move.isQueensideCastle()) score += 1
    if ('cdef'.includes(move.to[0]) && '3456'.includes(move.to[1])) score += 0.5
    if (score > bestScore) {
      best = move
      bestScore = score
    }
  }
  return best
}

// The engine never answered: its script did not load, it crashed, or it stayed silent
// until the deadline. A weaker mover must not stand in for the opponent the game is rated
// against, so the caller offers a retry instead.
function engineUnavailable() {
  const error = new Error('Your opponent didn’t respond.')
  error.name = 'EngineUnavailableError'
  return error
}

export function cancelBotMove() {
  pendingSearch?.cancel()
}

export async function getBotMove(chess, levelId) {
  cancelBotMove()
  if (chess.isGameOver()) return null
  const legalMoves = chess.moves({ verbose: true })
  if (legalMoves.length === 1) return coordinates(legalMoves[0])
  const level = getLevel(levelId).id
  if (level === 'club' || level === 'expert') {
    const opening = chooseOpeningMove(chess, legalMoves)
    if (opening) return coordinates(opening)
  }
  const position = positionForSearch(chess)
  const settings = settingsByLevel[level]

  return new Promise((resolve, reject) => {
    let worker
    let timer
    let candidate
    let settled = false

    function release() {
      settled = true
      clearTimeout(timer)
      worker?.terminate()
      pendingSearch = null
    }

    function cancel() {
      if (settled) return
      release()
      reject(new DOMException('Bot search canceled', 'AbortError'))
    }

    // `searched` is true only when the worker reports that its search is complete.
    function finish(searched = false) {
      if (settled) return
      if (chess.fen() !== position.fen) {
        cancel()
        return
      }
      release()
      if (candidate) resolve(coordinates(candidate))
      else if (searched) resolve(coordinates(fallbackMove(legalMoves)))
      else reject(engineUnavailable())
    }

    pendingSearch = { cancel }
    try {
      worker = new Worker(new URL('engine/search.js', document.baseURI))
      worker.onmessage = ({ data }) => {
        if (settled) return
        // Verify every engine line against the original chess.js position, including underpromotions.
        const legal = legalMoves.find(move => move.lan === data?.move)
        if (legal) candidate = legal
        if (data?.done) finish(true)
      }
      worker.onerror = event => {
        event.preventDefault()
        finish()
      }
      worker.onmessageerror = () => finish()
      timer = setTimeout(finish, settings.thinkMs + 1000)
      worker.postMessage({ position, settings })
    } catch {
      // Yield once so a synchronous new game can still cancel this request.
      queueMicrotask(finish)
    }
  })
}
