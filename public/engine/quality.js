// Keep legal replay and the Stockfish UCI session off the game's UI thread.
// Terminating this worker also terminates its dedicated Stockfish worker.
let modules
let session

self.onmessage = async ({ data }) => {
  try {
    modules ??= Promise.all([import(data.rulesUrl), import('./stockfish-review.js')])
    const [{ Chess }, reviewer] = await modules
    const search = (command, moves, depth) => {
      session ??= reviewer.createStockfishSearch(new Worker('./stockfish/stockfish-19-lite-single.js'))
      return session(command, moves, depth)
    }
    const result = await reviewer.evaluateChoice(data.position, data.playedUci, Chess, search)
    self.postMessage({ result })
  } catch (error) {
    self.postMessage({ error: error.message || 'The engine could not review this move.' })
  }
}
