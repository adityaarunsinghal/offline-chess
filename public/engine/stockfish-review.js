// One thread searches each recorded choice at a fixed depth. The page's deadline
// terminates the worker on a failure. A partial iteration never becomes a rating.
export const REVIEW_DEPTH = 12
const uciMove = /^[a-h][1-8][a-h][1-8][qrbn]?$/
const linePlies = 6

export function createStockfishSearch(worker) {
  let pending
  let failure
  let initialized = false

  function fail(error) {
    failure = error
    pending?.reject(error)
    pending = undefined
  }

  worker.onerror = event => {
    event.preventDefault?.()
    fail(new Error('The offline Stockfish engine could not run.'))
  }
  worker.onmessageerror = () => fail(new Error('The offline engine returned an unreadable answer.'))
  worker.onmessage = ({ data }) => {
    if (typeof data === 'string') pending?.read(data.trim())
  }

  // Set the listener before sending the command. This also handles synchronous
  // test transports and the first buffered commands while WASM is loading.
  function command(text, answer) {
    if (failure) return Promise.reject(failure)
    return new Promise((resolve, reject) => {
      pending = { reject, read(line) {
        try {
          const value = answer(line)
          if (value === undefined) return
          pending = undefined
          resolve(value)
        } catch (error) { fail(error) }
      } }
      worker.postMessage(text)
    })
  }

  return async function search(positionCommand, moves, depth) {
    if (!initialized) {
      await command('uci', line => line === 'uciok' ? true : undefined)
      worker.postMessage('setoption name Hash value 16')
      initialized = true
    }
    // A new game clears the hash and move-order history. A choice receives the
    // same analysis after resuming a saved prefix or reviewing another archive.
    worker.postMessage('ucinewgame')
    await command('isready', line => line === 'readyok' ? true : undefined)
    worker.postMessage(positionCommand)
    let exact
    const limit = moves.length ? ' searchmoves ' + moves.join(' ') : ''
    return command('go depth ' + depth + limit, line => {
      if (line.startsWith('info depth ' + depth + ' ')) {
        const score = line.match(/\bscore (cp|mate) (-?\d+)\b/)
        const pv = line.match(/\bpv (.+)$/)
        if (score) {
          exact = pv && !/\b(upperbound|lowerbound)\b/.test(line)
            ? { type: score[1], value: Number(score[2]), line: pv[1].split(/\s+/) } : undefined
        }
      } else if (line.startsWith('bestmove ')) {
        if (!exact || exact.line[0] !== line.split(' ')[1] || (exact.type === 'mate' && !exact.value)) {
          throw new Error('The offline engine did not finish the requested comparison.')
        }
        return exact
      }
    })
  }
}

function play(chess, uci) {
  if (typeof uci !== 'string' || !uciMove.test(uci)) throw new Error('Invalid review move.')
  const move = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] })
  if (move.lan !== uci) throw new Error('The recorded move is illegal in this position.')
  return move
}

function replayPosition({ fen, historyFen = fen, historyMoves = [] }, Chess) {
  const chess = new Chess(historyFen)
  let start = historyFen
  let offset = 0
  for (const [index, uci] of historyMoves.entries()) {
    if (chess.isGameOver()) throw new Error('This position was already finished.')
    play(chess, uci)
    // An earlier en-passant right can never recur. Stockfish discards a pinned
    // en-passant right in its repetition key while chess.js retains it. Starting
    // one ply later makes their historical counts agree for reachable positions.
    if (index === 0 && historyFen.split(' ')[3] !== '-') {
      start = chess.fen({ forceEnpassantSquare: true })
      offset = 1
    }
  }
  if (chess.fen({ forceEnpassantSquare: true }) !== fen) throw new Error('The review history does not match its position.')
  if (chess.isGameOver()) throw new Error('This position was already finished.')
  const moves = historyMoves.slice(offset)
  const command = 'position fen ' + start + (moves.length ? ' moves ' + moves.join(' ') : '')
  return { chess, command }
}

function checkedScore(chess, score, allowed) {
  if (!allowed.includes(score.line[0])) throw new Error('The engine returned a different root move.')
  const line = []
  try {
    for (const uci of score.line.slice(0, linePlies)) {
      if (chess.isGameOver()) break
      play(chess, uci)
      line.push(uci)
    }
  } finally {
    for (let i = 0; i < line.length; i++) chess.undo()
  }
  return { ...score, line }
}

// Mate outranks every centipawn score. A shorter win or a longer loss is better.
function compare(left, right) {
  if (left.type !== right.type) return left.type === 'mate' ? Math.sign(left.value) : -Math.sign(right.value)
  if (left.type === 'cp') return left.value - right.value
  return Math.sign(left.value) - Math.sign(right.value) || right.value - left.value
}

function chance(cp) { return 100 / (1 + Math.exp(-0.00368208 * cp)) }

export function grade(best, played, legal, depth) {
  // Restricting the search to the recorded move can expose a better score at
  // this depth. Prefer it whenever the searched evidence favors it or ties.
  const top = compare(best, played) > 0 ? best : played
  const bestMove = top.line[0]
  const result = { bestMove, bestSan: legal.get(bestMove).san, depth, lossCp: null, reason: 'score' }
  if (top.type === 'cp' && played.type === 'cp') result.lossCp = top.value - played.value
  if (top === played) return { ...result, kind: 'best' }
  if (result.lossCp !== null) {
    const drop = chance(top.value) - chance(played.value)
    if (drop < 10) return { ...result, kind: drop < 3 ? 'great' : 'ok' }
  } else if (top.type === 'mate' && played.type === 'mate' && Math.sign(top.value) === Math.sign(played.value)) {
    return { ...result, kind: 'great', reason: 'mate-distance' }
  } else {
    result.reason = top.type === 'mate' && top.value > 0 ? 'missed-mate' : 'allows-mate'
  }
  return { ...result, kind: 'miss', playedLine: played.line, bestLine: top.line }
}

export async function evaluateChoice(position, playedUci, Chess, search, depth = REVIEW_DEPTH) {
  const { chess, command } = replayPosition(position, Chess)
  const legal = new Map(chess.moves({ verbose: true }).map(move => [move.lan, move]))
  const recorded = legal.get(playedUci)
  if (!recorded) throw new Error('The recorded move is illegal in this position.')
  if (legal.size === 1) return {
    kind: 'forced', bestMove: playedUci, bestSan: recorded.san, lossCp: null, reason: 'forced', depth: 0,
  }

  // chess.js owns adjudication. For example a recorded third occurrence ends
  // this branch immediately, even if the engine's draw score has a small bias.
  const ongoing = []
  const terminal = new Map()
  let best
  for (const [uci, move] of legal) {
    chess.move(move)
    const mate = move.san.endsWith('#')
    if (mate || chess.isDraw()) {
      const score = { type: mate ? 'mate' : 'cp', value: mate ? 1 : 0, line: [uci] }
      terminal.set(uci, score)
      if (!best || compare(score, best) > 0) best = score
    } else ongoing.push(uci)
    chess.undo()
  }
  let searchedDepth = 1
  if (ongoing.length && best?.type !== 'mate') {
    const score = checkedScore(chess, await search(command, terminal.size ? ongoing : [], depth), ongoing)
    searchedDepth = depth
    if (!best || compare(score, best) > 0) best = score
  }
  let played = terminal.get(playedUci)
  if (!played && best.line[0] === playedUci) played = best
  if (!played) {
    played = checkedScore(chess, await search(command, [playedUci], depth), [playedUci])
    searchedDepth = depth
  }
  return grade(best, played, legal, searchedDepth)
}
