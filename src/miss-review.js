import { Chess } from 'chess.js';
import { pieceNames } from './pieces.js';

function validMiss(result) {
  if (result?.category !== 'miss') return false;
  if (result.reason === 'score') return Number.isFinite(result.lossCp) && result.lossCp > 0;
  if (result.reason === 'missed-mate' || result.reason === 'allows-mate') return result.lossCp == null;
  // A caller with just the rating and preferred SAN can still compare the two legal boards.
  return result.reason === undefined && (result.lossCp === undefined || Number.isFinite(result.lossCp) && result.lossCp > 0);
}

function captureSquare(move) {
  return move.isEnPassant() ? move.to[0] + move.from[1] : move.to;
}

function drawDescription(position, opponent) {
  if (position.isStalemate()) return 'stalemates ' + opponent + ' and draws the game';
  if (position.isThreefoldRepetition()) return 'draws the game by threefold repetition';
  if (position.isDrawByFiftyMoves()) return 'draws the game under the fifty-move rule';
  if (position.isInsufficientMaterial()) return 'leaves neither side with enough material to checkmate';
  return null;
}

function restoreHistory(position, played, alternative, moves, plyIndex) {
  if (!moves.length) return position;
  if (moves[plyIndex]?.lan !== played.lan || moves[plyIndex]?.before !== played.before) return null;
  const reversiblePlies = Number(played.before.split(' ')[4]);
  // Three occurrences need at least eight plies. We inspect the choice and, for a mating
  // threat, one possible checking reply. A pawn move or capture starts a new sequence.
  if (Math.min(plyIndex, reversiblePlies) < 6 || [played, alternative].every(move => move.piece === 'p' || move.captured)) return position;
  let start = Math.max(0, plyIndex - reversiblePlies);
  // Ordinary FEN hides an en-passant square when the capturing pawn is pinned, but chess.js
  // includes it in repetition counts. Replay its double pawn push to recover the exact state.
  if (start && moves[start - 1].flags === 'b') start--;
  const replay = new Chess(moves[start].before);
  for (let index = start; index < plyIndex; index++) replay.move(moves[index]);
  return replay.fen() === played.before && !replay.isGameOver() ? replay : null;
}

function branch(position, move, opponent) {
  position.move(move);
  const draw = drawDescription(position, opponent);
  const replies = draw || move.san.endsWith('#') ? [] : position.moves({ verbose: true });
  position.undo();
  return { draw, replies };
}

function answerToCheck(position, alternative, check) {
  position.move(alternative);
  position.move(check);
  const answer = position.isGameOver() ? null : position.moves()[0];
  position.undo();
  position.undo();
  return answer;
}

// Look only at legal replies on the two boards. A possible capture is evidence that a piece
// can be taken on the next move, even when the resulting exchange has no known outcome.
function exposedPiece(played, alternative, playedReplies, alternativeReplies, opponent) {
  for (const move of [alternative, played]) {
    if (!['n', 'b', 'r', 'q'].includes(move.piece)) continue;
    // Castling also relocates the rook. Only compare a tracked piece if its square is known.
    if (move.piece === 'r' && [played, alternative].some(choice => choice.isKingsideCastle() || choice.isQueensideCastle())) continue;
    const playedSquare = move.from === played.from ? played.to : move.from;
    const alternativeSquare = move.from === alternative.from ? alternative.to : move.from;
    const capture = playedReplies.find(reply => reply.captured === move.piece && reply.to === playedSquare);
    if (capture && !alternativeReplies.some(reply => reply.captured === move.piece && reply.to === alternativeSquare)) {
      const piece = pieceNames[move.piece];
      return `After ${played.san}, ${opponent} can take your ${piece} on ${playedSquare} with ${capture.san}. After ${alternative.san}, ${opponent} has no immediate capture of that ${piece}.`;
    }
  }
  return null;
}

function explain(position, played, alternative, result) {
  const mover = played.color === 'w' ? 'White' : 'Black';
  const opponent = played.color === 'w' ? 'Black' : 'White';
  const { draw: playedDraw, replies: playedReplies } = branch(position, played, opponent);
  if (alternative.san.endsWith('#')) {
    if (result.reason === 'allows-mate') return null;
    const mate = `${alternative.san} checkmates ${opponent} immediately.`;
    return playedDraw ? `${mate} ${played.san} ${playedDraw}.` : mate;
  }

  const { draw: alternativeDraw, replies: alternativeReplies } = branch(position, alternative, opponent);
  if (result.reason === 'missed-mate' && alternativeDraw || result.reason === 'allows-mate' && playedDraw) return null;
  const matingReply = playedReplies.find(reply => reply.san.endsWith('#'));
  const alternativeAllowsMateInOne = alternativeReplies.some(reply => reply.san.endsWith('#'));
  if (alternativeAllowsMateInOne && (result.reason === 'missed-mate' || result.reason === 'allows-mate')) return null;
  if (matingReply && !alternativeAllowsMateInOne) {
    const mate = `After ${played.san}, ${opponent} can checkmate with ${matingReply.san}.`;
    if (alternativeDraw) return `${mate} ${alternative.san} ${alternativeDraw}.`;
    const check = alternativeReplies.find(reply => reply.lan === matingReply.lan && reply.san.endsWith('+'));
    const answer = check && answerToCheck(position, alternative, check);
    if (answer) return `${mate} After ${alternative.san}, ${mover} can answer ${check.san} with ${answer}.`;
    return `${mate} ${alternative.san} prevents mate on the next move.`;
  }

  if (result.reason === 'missed-mate') {
    const mate = `The engine found a forced checkmate for ${mover} after ${alternative.san}.`;
    return playedDraw ? `${played.san} ${playedDraw}. ${mate}` : `${mate} It found no such win after ${played.san}.`;
  }
  if (result.reason === 'allows-mate') {
    const mate = `The engine found a forced checkmate for ${opponent} after ${played.san}.`;
    return alternativeDraw ? `${mate} ${alternative.san} ${alternativeDraw}.` : `${mate} It found no such mate after ${alternative.san}.`;
  }

  const exposed = !alternativeDraw && exposedPiece(played, alternative, playedReplies, alternativeReplies, opponent);
  if (exposed) return exposed;
  let detail = '';
  if (playedDraw && !alternativeDraw) {
    detail = `${played.san} ${playedDraw}. `;
  } else if (alternativeDraw && !playedDraw) {
    detail = `${alternative.san} ${alternativeDraw}. `;
  } else if (alternative.captured && (alternative.captured !== played.captured || captureSquare(alternative) !== captureSquare(played))) {
    detail = `${alternative.san} captures the ${pieceNames[alternative.captured]} on ${captureSquare(alternative)}${alternative.san.endsWith('+') ? ' with check' : ''}. `;
  } else if (alternative.san.endsWith('+') && !played.san.endsWith('+') && !alternativeDraw) {
    detail = `${alternative.san} checks the king, so ${opponent} must answer the check immediately. `;
  }
  if (Number.isFinite(result.lossCp)) {
    const pawns = Math.round(result.lossCp / 10) / 10;
    return detail + `The engine rated ${mover}’s position after ${alternative.san} about ${pawns} ${pawns === 1 ? 'pawn' : 'pawns'} better than after ${played.san}.`;
  }
  return detail || `The engine preferred the position after ${alternative.san} to the one after ${played.san}.`;
}

export function buildMissReview(playedMove, result, moves = [], plyIndex = 0) {
  if (!validMiss(result) || typeof playedMove?.before !== 'string') return null;
  let position;
  try {
    position = new Chess(playedMove.before);
  } catch {
    return null;
  }
  if (position.isGameOver()) return null;
  const legal = position.moves({ verbose: true });
  const played = legal.find(move => move.lan === playedMove.lan);
  if (!played || played.san !== playedMove.san || played.after !== playedMove.after || played.san.endsWith('#')) return null;
  if (['from', 'to', 'piece', 'color', 'promotion', 'captured'].some(key => key in playedMove && playedMove[key] !== played[key])) return null;
  const alternative = result.bestMove === undefined
    ? legal.find(move => move.san === result.bestSan)
    : legal.find(move => move.lan === result.bestMove);
  if (!alternative || alternative === played || result.bestSan !== undefined && result.bestSan !== alternative.san) return null;
  try {
    position = restoreHistory(position, played, alternative, moves, plyIndex);
  } catch {
    return null;
  }
  if (!position) return null;
  const explanation = explain(position, played, alternative, result);
  return explanation ? { alternative, explanation: explanation.trim() } : null;
}
