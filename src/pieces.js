export const pieceNames = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };

export function capturedPieceFigure(move, pieceUrl) {
  if (!move.captured) return null;
  const color = move.color === 'w' ? 'b' : 'w';
  const image = document.createElement('img');
  image.className = 'capture-piece';
  image.src = pieceUrl(color, move.captured);
  image.alt = 'Captured ' + (color === 'w' ? 'white ' : 'black ') + pieceNames[move.captured];
  image.title = image.alt;
  image.draggable = false;
  return image;
}
