// Short, authored lines from the normal starting position. Each weight is relative
// to the other lines that share the moves already played.
export const openingLines = [
  // Open games: Italian, Ruy Lopez, Scotch and Petrov.
  [8, 'e4 e5 Nf3 Nc6 Bc4 Bc5 c3 Nf6 d3 d6'],
  [7, 'e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7'],
  [3, 'e4 e5 Nf3 Nc6 d4 exd4 Nxd4 Nf6 Nc3 Bb4'],
  [3, 'e4 e5 Nf3 Nf6 Nxe5 d6 Nf3 Nxe4 d4 d5'],
  // Sicilian, French and Caro-Kann.
  [8, 'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6'],
  [6, 'e4 c5 Nf3 Nc6 d4 cxd4 Nxd4 g6 Nc3 Bg7'],
  [7, 'e4 e6 d4 d5 Nc3 Nf6 Bg5 Be7 e5 Nfd7'],
  [6, 'e4 c6 d4 d5 e5 Bf5 Nf3 e6 Be2 c5'],
  // Queen's Gambit, Slav and London.
  [7, 'd4 d5 c4 e6 Nc3 Nf6 Bg5 Be7 e3 O-O'],
  [5, 'd4 d5 c4 c6 Nf3 Nf6 Nc3 dxc4 a4 Bf5'],
  [4, 'd4 d5 Nf3 Nf6 Bf4 e6 e3 c5 c3 Nc6'],
  // King's Indian, Nimzo-Indian and Dutch.
  [7, 'd4 Nf6 c4 g6 Nc3 Bg7 e4 d6 Nf3 O-O'],
  [6, 'd4 Nf6 c4 e6 Nc3 Bb4 e3 O-O Bd3 d5'],
  [4, 'd4 f5 g3 Nf6 Bg2 g6 Nf3 Bg7 O-O O-O'],
  // English and Réti.
  [5, 'c4 e5 Nc3 Nf6 Nf3 Nc6 g3 d5 cxd5 Nxd5'],
  [4, 'c4 Nf6 Nc3 e6 Nf3 d5 d4 Be7'],
  [5, 'Nf3 d5 g3 Nf6 Bg2 g6 O-O Bg7 d3 O-O'],
  [4, 'Nf3 Nf6 c4 g6 Nc3 Bg7 e4 d6 d4 O-O'],
]

const continuations = new Map()
let longestLine = 0
for (const [weight, line] of openingLines) {
  const moves = line.split(' ')
  longestLine = Math.max(longestLine, moves.length)
  let prefix = ''
  for (const san of moves) {
    if (!continuations.has(prefix)) continuations.set(prefix, new Map())
    const choices = continuations.get(prefix)
    choices.set(san, (choices.get(san) ?? 0) + weight)
    prefix = prefix ? prefix + ' ' + san : san
  }
}

export function chooseOpeningMove(chess, legalMoves) {
  // Skip long histories and games set up on a custom board. An exact move-order
  // match also leaves repeated positions to the worker's repetition-aware search.
  const ply = 2 * (chess.moveNumber() - 1) + (chess.turn() === 'b' ? 1 : 0)
  if (ply >= longestLine || chess.getHeaders().SetUp === '1') return null
  const choices = continuations.get(chess.history().join(' '))
  if (!choices) return null

  let total = 0
  for (const weight of choices.values()) total += weight
  let roll = Math.random() * total
  for (const [san, weight] of choices) {
    roll -= weight
    if (roll < 0) return legalMoves.find(move => move.san === san) ?? null
  }
  return null
}
