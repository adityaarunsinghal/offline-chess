// Run from the repository root with chess.js installed and Stockfish on PATH.
// node scripts/benchmark-human-review.mjs <twic1500g.zip> <output-directory> [reference-json]
// Optional: --set development|holdout|all. --depth N is allowed only on development.
// The default benchmarks the baked-in production search budget.
// Source: https://theweekinchess.com/zips/twic1500g.zip
// The downloaded games and desktop reference are development-time inputs.
import { createHash } from 'node:crypto'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { createInterface } from 'node:readline'
import vm from 'node:vm'
import { Chess } from 'chess.js'

const fixture = [
  [3035, 2939, 2984, 2686, 2739, 2836],
  [1679, 3023, 3680, 1635, 3101, 639],
  [842, 1739, 3827, 775, 2114, 1027],
  [22, 549, 600, 2312, 3424, 2074],
]
const archiveSha = '498d5c32251ab44dc6e8c53722859b6417bd7be3f2ef4f44bcad835c15b363df'
const baselineTag = 'v1.12.0'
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
    const historyMoves = []
    let historyFen = board.fen({ forceEnpassantSquare: true })
    for (const san of archive.history()) {
      if (board.isGameOver()) break
      const prior = board.fen({ forceEnpassantSquare: true })
      const position = { fen: prior, history: [...history], historyFen, historyMoves: [...historyMoves] }
      const choices = board.moves().length
      const move = board.move(san)
      moves.push({ position, choices, lan: move.lan })
      if (move.piece === 'p' || move.captured) {
        history.length = 0
        historyMoves.length = 0
        historyFen = board.fen({ forceEnpassantSquare: true })
      } else {
        history.push(prior)
        historyMoves.push(move.lan)
      }
    }
    return { id, set: i < 3 ? 'development' : 'holdout', moves }
  }))
}

function validateReview({ position, lan, choices }, result) {
  const { kind, bestMove, bestSan, bestLine, playedLine } = result
  const board = new Chess(position.fen)
  const best = board.moves({ verbose: true }).find(move => move.lan === bestMove)
  if (!best || best.san !== bestSan || !['forced', 'best', 'great', 'ok', 'miss'].includes(kind) ||
      (kind === 'forced') !== (choices === 1)) throw new Error('Invalid review ' + JSON.stringify(result))
  if (kind === 'miss') {
    for (const [line, first] of [[bestLine, bestMove], [playedLine, lan]]) {
      if (!Array.isArray(line) || !line.length || line[0] !== first) throw new Error('Missing or mismatched PV')
      const replay = new Chess(position.historyFen)
      for (const uci of [...position.historyMoves, ...line]) {
        if (replay.isGameOver()) throw new Error('PV continues beyond game end')
        const replayed = replay.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] })
        if (replayed.lan !== uci) throw new Error('Invalid promotion in PV')
      }
    }
  }
}

async function scoreGames(games, evaluate, name) {
  const results = {}
  for (const game of games) {
    const rows = []
    for (const move of game.moves) {
      const start = performance.now()
      const result = await evaluate(move.position, move.lan)
      const ms = performance.now() - start
      validateReview(move, result)
      rows.push({ ...result, ms })
    }
    results[game.id] = rows
    process.stderr.write(name + ' reviewed TWIC 1500 game ' + game.id + '\n')
  }
  return results
}

async function baselineReview(games) {
  const source = filename => execFileSync('git', ['show', baselineTag + ':public/engine/' + filename], { encoding: 'utf8' })
  globalThis.self = globalThis
  const garbo = source('garbochess.js')
  globalThis.importScripts = () => vm.runInThisContext(garbo)
  const reviewer = source('quality.js')
  vm.runInThisContext(reviewer)
  const results = await scoreGames(games, (position, move) => globalThis.evaluateChoice(position, move, Chess), baselineTag)
  return { tag: baselineTag, reviewerSha: digest(reviewer), engineSha: digest(garbo), results }
}

async function candidateReview(games, out, depth) {
  const reviewerSha = digest(readFileSync('public/engine/stockfish-review.js'))
  const { createStockfishSearch, evaluateChoice, REVIEW_DEPTH } = await import('../public/engine/stockfish-review.js')
  const vendor = 'stockfish-19-lite-single'
  const engineDir = 'public/engine/stockfish/'
  // This vendor script chooses its Node CLI or classic Web Worker entrypoint at runtime.
  // Give its unchanged CLI a CommonJS scope even though the app is an ES module package.
  const cliDir = join(resolve(out), 'vendor-cli')
  mkdirSync(cliDir, { recursive: true })
  writeFileSync(join(cliDir, 'package.json'), '{"type":"commonjs"}')
  for (const ext of ['js', 'wasm']) copyFileSync(engineDir + vendor + '.' + ext, join(cliDir, vendor + '.' + ext))
  const cli = spawn(process.execPath, [join(cliDir, vendor + '.js')], { stdio: ['pipe', 'pipe', 'inherit'] })
  const worker = { postMessage: command => cli.stdin.write(command + '\n') }
  const output = createInterface({ input: cli.stdout })
  output.on('line', data => worker.onmessage?.({ data }))
  cli.on('error', error => worker.onerror?.({ message: error.message }))
  cli.on('exit', code => worker.onerror?.({ message: 'Stockfish CLI exited with ' + code }))
  cli.stdin.on('error', error => worker.onerror?.({ message: error.message }))
  try {
    const search = createStockfishSearch(worker)
    async function evaluate(position, move) {
      // Match createQualityEngine's per-decision watchdog if the UCI engine stops replying.
      const timer = setTimeout(() => cli.kill(), 30_000)
      try { return await evaluateChoice(position, move, Chess, search, depth) }
      finally { clearTimeout(timer) }
    }
    const results = await scoreGames(games, evaluate, 'Stockfish.js' + (depth ? ' depth ' + depth : ' production'))
    return {
      reviewerSha, depth: depth ?? REVIEW_DEPTH,
      engineSha: digest(readFileSync(join(cliDir, vendor + '.js'))),
      wasmSha: digest(readFileSync(join(cliDir, vendor + '.wasm'))),
      results,
    }
  } finally {
    cli.kill()
    output.close()
  }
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

const labels = ['best', 'great', 'ok', 'miss']
const cp = score => 'mate' in score
  ? (score.mate > 0 ? 1000 : -1000)
  : Math.max(-1000, Math.min(1000, score.cp))
const chance = score => 100 / (1 + Math.exp(-0.00368208 * score))

// The frozen desktop reference stores its preferred root and the next position's score.
// It cannot identify all equal-scoring alternatives. Other moves losing <3 points
// therefore fall in Great, even when the independently searched child scores higher.
function expectedLabel(before, after, played) {
  if (before.best === played) return 'best'
  const drop = chance(cp(before.score)) - chance(-cp(after.score))
  if (drop >= 10) return 'miss'
  return drop >= 3 ? 'ok' : 'great'
}

function compare(games, reference, reviewers) {
  const names = Object.keys(reviewers)
  const reports = Object.fromEntries(names.map(name => [name, {
    matrix: Object.fromEntries(labels.map(ref => [ref, Object.fromEntries(labels.map(label => [label, 0]))])),
    tp: 0, fp: 0, fn: 0, tn: 0,
  }]))
  const paired = Object.fromEntries(['costly', 'other'].map(stratum =>
    [stratum, { both: 0, baselineOnly: 0, candidateOnly: 0, neither: 0 }]))
  const gameCounts = []
  let forced = 0
  for (const game of games) {
    const counts = Object.fromEntries(names.map(name => [name, { tp: 0, fp: 0, fn: 0, tn: 0 }]))
    for (const [ply, { choices, lan }] of game.moves.entries()) {
      if (choices === 1) { forced++; continue }
      const [before, after] = reference.positions[game.id].slice(ply, ply + 2)
      const expected = expectedLabel(before, after, lan)
      const costly = expected === 'miss'
      const flagged = {}
      for (const name of names) {
        const kind = reviewers[name].results[game.id][ply].kind
        reports[name].matrix[expected][kind]++
        flagged[name] = kind === 'miss'
        const cell = flagged[name] ? (costly ? 'tp' : 'fp') : (costly ? 'fn' : 'tn')
        reports[name][cell]++
        counts[name][cell]++
      }
      const pair = flagged.baseline ? (flagged.candidate ? 'both' : 'baselineOnly')
        : (flagged.candidate ? 'candidateOnly' : 'neither')
      paired[costly ? 'costly' : 'other'][pair]++
    }
    gameCounts.push({ id: game.id, ...counts })
  }
  for (const report of Object.values(reports)) {
    report.precision = ratio(report.tp, report.tp + report.fp)
    report.recall = ratio(report.tp, report.tp + report.fn)
    report.f1 = ratio(2 * report.tp, 2 * report.tp + report.fp + report.fn)
    report.exactLabelMatches = labels.reduce((n, label) => n + report.matrix[label][label], 0)
  }
  const decisions = games.reduce((n, g) => n + g.moves.length, 0) - forced
  return { games: games.length, decisions, forced, ...reports, paired,
    gameBootstrap95: bootstrap(gameCounts) }
}

const ratio = (n, d) => d ? n / d : null

function bootstrap(games) {
  // Draw whole games with replacement, using the same games for both versions in each draw.
  // Preserve the fixture's equal representation of the four rating bands.
  let state = 240013
  const bands = fixture.map(indices => games.map((_, i) => i).filter(i => indices.includes(games[i].id)))
  const draws = {}
  for (let trial = 0; trial < 10000; trial++) {
    const sample = []
    for (const band of bands) for (let i = 0; i < band.length; i++) {
      state = (Math.imul(1664525, state) + 1013904223) >>> 0
      sample.push(games[band[Math.floor(state / 2 ** 32 * band.length)]])
    }
    for (const [metric, other] of [['precision', 'fp'], ['recall', 'fn']]) {
      const values = {}
      for (const name of ['baseline', 'candidate']) {
        const tp = sample.reduce((n, g) => n + g[name].tp, 0)
        values[name] = ratio(tp, tp + sample.reduce((n, g) => n + g[name][other], 0))
      }
      values.pairedGain = values.candidate !== null && values.baseline !== null ? values.candidate - values.baseline : null
      for (const [name, value] of Object.entries(values)) {
        if (value !== null) (draws[name + '_' + metric] ??= []).push(value)
      }
    }
  }
  return Object.fromEntries(Object.entries(draws).map(([metric, values]) => {
    values.sort((a, b) => a - b)
    return [metric, [0.025, 0.975].map(p => values[Math.floor(values.length * p)])]
  }))
}

const [archive, out, ...args] = process.argv.slice(2)
let set = 'all', depth, referenceFile
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--set') set = args[++i]
  else if (args[i] === '--depth') depth = Number(args[++i])
  else if (!referenceFile && !args[i].startsWith('-')) referenceFile = args[i]
  else throw new Error('Unexpected argument ' + args[i])
}
if (!out || !archive || !['all', 'development', 'holdout'].includes(set) ||
    (depth !== undefined && (set !== 'development' || !Number.isInteger(depth) || depth < 1))) {
  throw new Error('Usage: node scripts/benchmark-human-review.mjs ZIP OUT [REFERENCE] [--set development|holdout|all] [--depth N (development only)]')
}
if (!referenceFile) {
  const available = spawnSync(process.env.STOCKFISH_BIN ?? 'stockfish', [], { input: 'quit\n' })
  if (available.error || available.status !== 0) throw new Error('Install Stockfish 19 or set STOCKFISH_BIN.')
}
mkdirSync(out, { recursive: true })
const allGames = sample(resolve(archive))
const games = allGames.filter(g => set === 'all' || g.set === set)
writeFileSync(join(out, 'decisions.json'), JSON.stringify(games))
const ref = referenceFile ? JSON.parse(readFileSync(referenceFile, 'utf8'))
  : await stockfish(allGames, join(out, 'stockfish.json'))
const validScore = position => typeof position?.best === 'string' &&
  (Number.isInteger(position.score?.cp) || Number.isInteger(position.score?.mate))
if (ref?.version !== 1 || ref.archiveSha !== archiveSha || ref.nodes !== nodes || ref.threads !== 1 ||
    ref.hashMiB !== 16 || ref.name !== 'Stockfish 19' || !allGames.every(game => {
      const positions = ref.positions?.[game.id]
      return positions?.length === game.moves.length + 1 && positions.every(validScore)
    })) throw new Error('The reference does not match this benchmark or contains an incomplete score.')
const reviewers = { baseline: await baselineReview(games) }
writeFileSync(join(out, 'baseline.json'), JSON.stringify(reviewers.baseline))
reviewers.candidate = await candidateReview(games, out, depth)
writeFileSync(join(out, 'candidate.json'), JSON.stringify(reviewers.candidate))
const versions = Object.fromEntries(Object.entries(reviewers).map(([name, { results, ...ids }]) => [name, ids]))
const report = {
  archiveSha, reference: ref.name, referenceSha: digest(JSON.stringify(ref)), nodes, baselineTag,
  versions, depth: depth ?? 'production', sets: {},
}
for (const split of new Set(games.map(g => g.set))) {
  report.sets[split] = compare(games.filter(g => g.set === split), ref, reviewers)
}
writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n')
console.log(JSON.stringify(report, null, 2))
