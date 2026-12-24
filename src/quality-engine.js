// Change when search, draw handling, tie handling, or the winning-chance threshold changes.
// Saved results carry this name, so results from an earlier method are reviewed again.
export const QUALITY_VERSION = 'garbo-review-4-adaptive4-lines-win3-10'

// Vite ships this self-contained rules module as an offline asset. Its URL also
// works in development. The classic review worker can import it alongside GarboChess.
const rulesUrl = new URL('../node_modules/chess.js/dist/esm/chess.js', import.meta.url).href

export function createQualityEngine() {
  let worker = null
  let active = null

  function stop(error) {
    worker?.terminate()
    worker = null
    active?.finish(error)
  }

  function close() {
    stop(new DOMException('Move review stopped.', 'AbortError'))
  }

  // One archive iterator owns the worker and awaits each choice in sequence.
  // History contains the prior chess.js FENs, excluding the current position. Each is written
  // with its en-passant square even when no capture is legal, which is how chess.js counts repeats.
  function evaluateChoice(position, playedUci, signal) {
    if (signal?.aborted) return Promise.reject(new DOMException('Move review stopped.', 'AbortError'))
    if (active) return Promise.reject(new Error('A move review is already running.'))

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => stop(new Error('Move review timed out.')), 30000)
      const finish = (error, result) => {
        clearTimeout(timeout)
        signal?.removeEventListener('abort', close)
        active = null
        if (error) reject(error)
        else resolve(result)
      }
      active = { finish }
      signal?.addEventListener('abort', close, { once: true })
      try {
        if (!worker) {
          const instance = new Worker(new URL('engine/quality.js', document.baseURI))
          worker = instance
          instance.onmessage = ({ data }) => {
            if (instance !== worker || !active) return
            if (data?.result) active.finish(null, data.result)
            else stop(new Error(data?.error || 'The engine could not review this move.'))
          }
          instance.onerror = event => {
            event.preventDefault()
            if (instance === worker) stop(new Error('The offline review engine could not start.'))
          }
          instance.onmessageerror = () => {
            if (instance === worker) stop(new Error('The offline review engine returned an unreadable result.'))
          }
        }
        worker.postMessage({ rulesUrl, position, playedUci })
      } catch (error) {
        stop(error)
      }
    })
  }

  return { evaluateChoice, close }
}
