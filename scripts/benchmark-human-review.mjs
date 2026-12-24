// Run from the repository root with chess.js installed and Stockfish on PATH.
// node scripts/benchmark-human-review.mjs <twic1500g.zip> <output-directory> [reference-json]
// Source: https://theweekinchess.com/zips/twic1500g.zip
// The engine and source games are development-time inputs. Nothing here ships in the app.
import { createHash } from 'node:crypto'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { Chess } from 'chess.js'

const fixture = [
  [3035, 2939, 2984, 2686, 2739, 2836],
  [1679, 3023, 3680, 1635, 3101, 639],
  [842, 1739, 3827, 775, 2114, 1027],
  [22, 549, 600, 2312, 3424, 2074],
]
const archiveSha = '498d5c32251ab44dc6e8c53722859b6417bd7be3f2ef4f44bcad835c15b363df'
const nodes = 100_000
const digest = text => createHash('sha256').update(text).digest('hex')

function sample(zip) {
  if (digest(readFileSync(zip)) !== archiveSha) throw new Error('The TWIC 1500 archive has changed.')
  const unzipped = execFileSync('unzip', ['-p', zip, 'twic1500.pgn'], { maxBuffer: 15e6 })
  const pgn = unzipped.toString('latin1').replaceAll('\r', '')
  const pgnGames = pgn.split(/(?=^\[Event ")/m).filter(game => game.startsWith('[Event "'))
  // Each row of the frozen fixture contains six games whose two players both fit
  // the same rating band (1200–1599, 1600–1999, 2000–2399, 2400+). The first
  // three per band form the development set and the last three form the holdout.
  return fixture.flatMap(indices => indices.map((id, i) => {
    const archive = new Chess()
    archive.loadPgn(pgnGames[id].trim())
    const board = new Chess()
    const history = []
    const moves = []
    for (const san of archive.history()) {
      if (board.isGameOver()) break
      const prior = board.fen({ forceEnpassantSquare: true })
      const position = { fen: board.fen(), archiveFen: prior, history: [...history] }
      const choices = board.moves().length
      const move = board.move(san)
      moves.push({ position, choices, lan: move.lan })
      if (move.piece === 'p' || move.captured) history.length = 0
      else history.push(prior)
    }
    return { id, set: i < 3 ? 'development' : 'holdout', moves }
  }))
}

function scoreReview(games, ref) {
  const source = filename => ref === 'working'
    ? readFileSync('public/engine/' + filename, 'utf8')
    : execFileSync('git', ['show', ref + ':public/engine/' + filename], { encoding: 'utf8' })
  globalThis.self = globalThis
  globalThis.importScripts = () => vm.runInThisContext(source('garbochess.js'))
  const reviewer = source('quality.js')
  vm.runInThisContext(reviewer)
  const results = {}
  for (const game of games) {
    results[game.id] = game.moves.map(({ position, lan, choices }) => {
      if (choices === 1) return null
      const start = performance.now()
      const { kind, depth } = globalThis.evaluateChoice({
        fen: ref === 'working' ? position.archiveFen : position.fen,
        history: position.history,
      }, lan, Chess)
      return { kind, depth, ms: performance.now() - start }
    })
  }
  return { reviewerSha: digest(reviewer), results }
}

async function stockfish(games, file) {
  const engine = spawn(process.env.STOCKFISH_BIN ?? 'stockfish', [], { stdio: ['pipe', 'pipe', 'inherit'] })
  try {
    await once(engine, 'spawn')
  } catch (error) {
    throw new Error('Could not start Stockfish. Install it or set STOCKFISH_BIN to its executable.', { cause: error })
  }
  const lines = createInterface({ input: engine.stdout })[Symbol.asyncIterator]()
  const send = command => engine.stdin.write(command + '\n')
  async function receive(command, done) {
    send(command)
    const result = []
    while (true) {
      const line = await lines.next()
      if (line.done) throw new Error('Stockfish stopped during ' + command)
      result.push(line.value)
      if (done(line.value)) return result
    }
  }
  const ready = () => receive('isready', line => line === 'readyok')
  try {
    const info = await receive('uci', line => line === 'uciok')
    const name = info.find(line => line.startsWith('id name ')).slice(8)
    send('setoption name Threads value 1')
    send('setoption name Hash value 16')
    await ready()
    const positions = {}
    for (const game of games) {
      const prior = []
      positions[game.id] = []
      for (let ply = 0; ply <= game.moves.length; ply++) {
        send('ucinewgame')
        await ready()
        send('position startpos' + (prior.length ? ' moves ' + prior.join(' ') : ''))
        const result = await receive('go nodes ' + nodes, line => line.startsWith('bestmove '))
        let score
        for (const line of result) {
          const match = /^info .*?\bscore (cp|mate) (-?\d+)( lowerbound| upperbound)?/.exec(line)
          if (match && !match[3]) score = { [match[1]]: Number(match[2]) }
        }
        if (!score) throw new Error('No exact score for game ' + game.id + ', ply ' + ply)
        positions[game.id].push({ score, best: result.at(-1).split(' ')[1] })
        if (ply < game.moves.length) prior.push(game.moves[ply].lan)
      }
      process.stderr.write('Scored TWIC 1500 game ' + game.id + '\n')
    }
    const reference = { version: 1, archiveSha, name, nodes, threads: 1, hashMiB: 16, positions }
    writeFileSync(file, JSON.stringify(reference))
    return reference
  } finally {
    engine.stdin.end('quit\n')
  }
}

function compare(games, reference, reviewer) {
  const chance = cp => 100 / (1 + Math.exp(-0.00368208 * cp))
  const cp = score => 'mate' in score
    ? (score.mate > 0 ? 1000 : -1000)
    : Math.max(-1000, Math.min(1000, score.cp))
  const counts = { tp: 0, fp: 0, fn: 0, tn: 0 }
  for (const game of games) {
    for (const [ply, move] of game.moves.entries()) {
      if (move.choices === 1) continue
      const [before, after] = reference.positions[game.id].slice(ply, ply + 2)
      const costly = before.best !== move.lan && chance(cp(before.score)) - chance(-cp(after.score)) >= 10
      const miss = reviewer.results[game.id][ply].kind === 'miss'
      if (miss) counts[costly ? 'tp' : 'fp']++
      else counts[costly ? 'fn' : 'tn']++
    }
  }
  const flagged = counts.tp + counts.fp
  const costly = counts.tp + counts.fn
  return {
    games: games.length,
    decisions: flagged + counts.fn + counts.tn,
    ...counts,
    precision: flagged ? counts.tp / flagged : null,
    recall: costly ? counts.tp / costly : null,
  }
}

const [operation, ...args] = process.argv.slice(2)
if (operation === '--review') {
  const [sampleFile, gitRef, output] = args
  const games = JSON.parse(readFileSync(sampleFile, 'utf8'))
  writeFileSync(output, JSON.stringify(scoreReview(games, gitRef)))
} else {
  const [out, referenceFile] = args
  const baseline = 'v1.8.3'
  if (!out || !operation || args.length > 2) throw new Error('Pass the TWIC 1500 zip, output directory and an optional saved Stockfish reference.')
  if (!referenceFile) {
    const available = spawnSync(process.env.STOCKFISH_BIN ?? 'stockfish', [], { input: 'quit\n' })
    if (available.error || available.status !== 0) {
      throw new Error('Could not start Stockfish. Install it or set STOCKFISH_BIN to its executable.')
    }
  }
  mkdirSync(out, { recursive: true })
  const games = sample(resolve(operation))
  const sampleFile = join(out, 'decisions.json')
  writeFileSync(sampleFile, JSON.stringify(games))
  // Isolate the classic worker globals and use the host V8 runtime for both engines.
  const reviewers = {}
  for (const [name, gitRef] of [['baseline', baseline], ['candidate', 'working']]) {
    const output = join(out, name + '.json')
    execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--review', sampleFile, gitRef, output])
    reviewers[name] = JSON.parse(readFileSync(output, 'utf8'))
  }
  const ref = referenceFile
    ? JSON.parse(readFileSync(referenceFile, 'utf8'))
    : await stockfish(games, join(out, 'stockfish.json'))
  const validScore = position => typeof position?.best === 'string' &&
    (Number.isInteger(position.score?.cp) || Number.isInteger(position.score?.mate))
  const complete = games.every(game => {
    const positions = ref?.positions?.[game.id]
    return Array.isArray(positions) && positions.length === game.moves.length + 1 && positions.every(validScore)
  })
  if (ref?.version !== 1 || ref.archiveSha !== archiveSha || ref.nodes !== nodes || ref.threads !== 1 ||
      ref.hashMiB !== 16 || typeof ref.name !== 'string' || !complete) {
    throw new Error('The reference does not match this benchmark or contains an incomplete score.')
  }
  const report = { archiveSha, engine: ref.name, nodes, baseline, reviews: {} }
  for (const [name, data] of Object.entries(reviewers)) {
    report.reviews[name] = { reviewerSha: data.reviewerSha }
    for (const set of ['development', 'holdout']) {
      report.reviews[name][set] = compare(games.filter(g => g.set === set), ref, data)
    }
  }
  console.log(JSON.stringify(report, null, 2))
}
