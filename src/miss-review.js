import { Chess } from 'chess.js';
import { pieceNames } from './pieces.js';

const lineLimit = 6;
const pieceValue = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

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

function drawDescription(position) {
  if (position.isStalemate()) return 'draws by stalemate';
  if (position.isThreefoldRepetition()) return 'draws by threefold repetition';
  if (position.isDrawByFiftyMoves()) return 'draws under the fifty-move rule';
  if (position.isInsufficientMaterial()) return 'draws by insufficient material';
  return null;
}

function restoreHistory(position, played, alternative, moves, plyIndex) {
  if (!moves.length) return position;
  if (moves[plyIndex]?.lan !== played.lan || moves[plyIndex]?.before !== played.before) return null;
  const reversiblePlies = Number(played.before.split(' ')[4]);
  // Three occurrences need at least eight plies, including moves in the preview.
  if (Math.min(plyIndex, reversiblePlies) + lineLimit < 8 || [played, alternative].every(move => move.piece === 'p' || move.captured)) return position;
  let start = Math.max(0, plyIndex - reversiblePlies);
  // Ordinary FEN hides an en-passant square when the capturing pawn is pinned, but chess.js
  // includes it in repetition counts. Replay its double pawn push to recover the exact state.
  if (start && moves[start - 1].flags === 'b') start--;
  const replay = new Chess(moves[start].before);
  for (let index = start; index < plyIndex; index++) replay.move(moves[index]);
  return replay.fen() === played.before && !replay.isGameOver() ? replay : null;
}

// Read UCI from the cache, but create every frame from the rules board. A cached
// line for a different branch or with an illegal move falls back to a local example.
function checkedTail(position, move, storedLine) {
  if (!Array.isArray(storedLine) || storedLine[0] !== move.lan) return [];
  const tail = [];
  try {
    for (const uci of storedLine.slice(1, lineLimit)) {
      if (position.isGameOver()) break;
      if (typeof uci !== 'string' || !/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)) return [];
      const next = position.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
      tail.push(next);
      if (next.lan !== uci) return [];
    }
    // A short search can stop one move before the checkmate it evaluated.
    if (tail.length && tail.length < lineLimit - 1 && !position.isGameOver()) {
      const mate = position.moves().find(san => san.endsWith('#'));
      if (mate) tail.push(position.move(mate));
    }
    return tail;
  } catch {
    return [];
  } finally {
    for (let index = 0; index < tail.length; index++) position.undo();
  }
}

function soleAnswerThenMate(position) {
  const answers = position.isGameOver() ? [] : position.moves();
  if (answers.length !== 1) return null;
  const answer = position.move(answers[0]);
  const mateSan = !position.isGameOver() && position.moves().find(san => san.endsWith('#'));
  const mate = mateSan && position.move(mateSan);
  if (mate) position.undo();
  position.undo();
  return mate ? [answer, mate] : null;
}

function branch(position, move, storedLine, mateFor) {
  position.move(move);
  const draw = move.san.endsWith('#') ? null : drawDescription(position);
  const replies = draw || move.san.endsWith('#') ? [] : position.moves({ verbose: true });
  let tail = replies.length ? checkedTail(position, move, storedLine) : [];
  const matingReply = replies.find(reply => reply.san.endsWith('#'));
  if (matingReply) tail = [matingReply];
  if (mateFor && !tail.at(-1)?.san.endsWith('#')) {
    if (mateFor === move.color && move.san.endsWith('+')) {
      tail = soleAnswerThenMate(position) ?? tail;
    } else if (mateFor === position.turn()) {
      // For older reviews, look for a check with a single legal answer followed by mate.
      for (const check of replies.filter(reply => reply.san.endsWith('+')).slice(0, 8)) {
        position.move(check);
        const ending = soleAnswerThenMate(position);
        position.undo();
        if (ending) { tail = [check, ...ending]; break; }
      }
    }
  }
  if (!tail.length && replies.length) {
    const capture = replies.filter(reply => reply.captured).sort((a, b) => pieceValue[b.captured] - pieceValue[a.captured])[0];
    const reply = capture ?? replies.find(reply => reply.san.endsWith('+'));
    if (reply) tail = [reply];
  }
  position.undo();
  return { draw, replies, line: [move, ...tail] };
}

function answerToCheck(position, alternative, check) {
  position.move(alternative);
  position.move(check);
  const answers = position.isGameOver() ? [] : position.moves({ verbose: true });
  const answer = answers.find(move => move.captured && move.to === check.to) ?? answers[0];
  position.undo();
  position.undo();
  return answer;
}

function choiceName(move) {
  return move.captured ? `Taking the ${pieceNames[move.captured]}` : move.san;
}

function losingExchange(line) {
  if (line.length !== 2) return null;
  const [choice, reply] = line;
  if (!choice.captured || reply.captured !== choice.piece || captureSquare(reply) !== choice.to
      || pieceValue[choice.piece] <= pieceValue[choice.captured]) return null;
  const board = new Chess(reply.after);
  if (board.moves({ verbose: true }).some(move => move.captured && captureSquare(move) === reply.to)) return null;
  return `You trade your ${pieceNames[choice.piece]} for a ${pieceNames[choice.captured]}.`;
}

function checkingPiece(move) {
  const board = new Chess(move.after);
  const [king] = board.findPiece({ type: 'k', color: board.turn() });
  // The piece that moved can uncover a check by a different piece.
  return board.attackers(king, move.color).includes(move.to) ? pieceNames[board.get(move.to).type] : null;
}

function matingReason(line) {
  const choice = line[0];
  const mate = line.at(-1);
  if (!mate.san.endsWith('#')) return null;
  if (line.length === 1) return `${choice.san} is checkmate.`;
  if (line.length === 2) return `${choiceName(choice)} allows mate in one.`;
  // A single mating variation alone does not establish a mate distance.
  const check = line.at(-3);
  if (line.length <= 4 && check.san.endsWith('+') && new Chess(check.after).moves().length === 1) {
    return mate.color === choice.color
      ? `${choiceName(choice)} gives you mate in two.`
      : `${choiceName(choice)} allows mate in two.`;
  }
  const whose = mate.color === choice.color ? 'Your' : 'Your opponent’s';
  const piece = checkingPiece(mate);
  return piece ? `${whose} ${piece} gives checkmate on ${mate.to} in this line.` : `${mate.san} gives checkmate in this line.`;
}

function branchReason(branch, preferredColor, fallback) {
  const choice = branch.line[0];
  if (branch.draw) return `${choice.san} ${branch.draw}.`;

  // Identify the concrete capture, without promising a material gain over a
  // whole exchange. The opponent may be able to recapture in a later position.
  const capture = branch.line.filter(move => move.color === preferredColor && move.captured)
    .sort((a, b) => pieceValue[b.captured] - pieceValue[a.captured])[0];
  if (capture) {
    const later = branch.line.indexOf(capture) > 1;
    const who = capture.color === choice.color ? 'you' : 'your opponent';
    const subject = later ? `In this line, ${who}` : who[0].toUpperCase() + who.slice(1);
    return `${subject} can take the ${pieceNames[capture.captured]} on ${captureSquare(capture)}${capture.san.endsWith('+') ? ' with check' : ''}.`;
  }
  const check = branch.line.find(move => move.color === preferredColor && move.san.endsWith('+'));
  if (check) {
    const piece = checkingPiece(check);
    return piece ? `The ${piece} gives check from ${check.to}.` : `${check.san} uncovers a check.`;
  }
  if (choice.promotion) return `${choice.san} promotes your pawn to a ${pieceNames[choice.promotion]}.`;
  if (choice.isKingsideCastle() || choice.isQueensideCastle()) {
    return `Castling moves your king to ${choice.to} and brings your rook into play.`;
  }
  return fallback;
}

// Look only at legal replies on the two boards. A possible capture is evidence that a piece
// can be taken on the next move, even when the resulting exchange has no known outcome.
function exposedPiece(played, alternative, playedReplies, alternativeReplies, recordedReply) {
  let threatened;
  for (const move of [alternative, played]) {
    if (!['n', 'b', 'r', 'q'].includes(move.piece)) continue;
    // Castling also relocates the rook. Only compare a tracked piece if its square is known.
    if (move.piece === 'r' && [played, alternative].some(choice => choice.isKingsideCastle() || choice.isQueensideCastle())) continue;
    const playedSquare = move.from === played.from ? played.to : move.from;
    const alternativeSquare = move.from === alternative.from ? alternative.to : move.from;
    const reply = playedReplies.find(candidate => candidate.captured === move.piece && candidate.to === playedSquare);
    if (reply && !alternativeReplies.some(candidate => candidate.captured === move.piece && candidate.to === alternativeSquare)) {
      const taken = recordedReply?.before === played.after && recordedReply.captured === move.piece && recordedReply.to === playedSquare;
      const target = { piece: pieceNames[move.piece], playedSquare, alternativeSquare, taken, reply };
      if (taken) return target;
      threatened ??= target;
    }
  }
  return threatened;
}

function scoreExplanation(played, alternative, playedDraw, alternativeDraw, result) {
  let detail = '';
  if (playedDraw && !alternativeDraw) {
    detail = `${played.san} ${playedDraw}. `;
  } else if (alternativeDraw && !playedDraw) {
    detail = `${alternative.san} ${alternativeDraw}. `;
  } else if (alternative.captured && (alternative.captured !== played.captured || captureSquare(alternative) !== captureSquare(played))) {
    return `You could have taken the ${pieceNames[alternative.captured]} on ${captureSquare(alternative)}${alternative.san.endsWith('+') ? ' with check' : ''}.`;
  } else if (alternative.san.endsWith('+') && !played.san.endsWith('+') && !alternativeDraw) {
    detail = 'You could have given check. ';
  }
  if (Number.isFinite(result.lossCp)) {
    const pawns = Math.round(result.lossCp / 10) / 10;
    return detail + `Analysis rates ${alternative.san} about ${pawns} ${pawns === 1 ? 'pawn' : 'pawns'} better.`;
  }
  return detail.trim() || `Analysis favors ${alternative.san}.`;
}

function explain(position, playedBranch, betterBranch, result, recordedReply) {
  const played = playedBranch.line[0], alternative = betterBranch.line[0];
  const opponent = played.color === 'w' ? 'b' : 'w';
  const mateAgainst = playedBranch.line.at(-1).color === opponent && matingReason(playedBranch.line);
  const mateFor = betterBranch.line.at(-1).color === played.color && matingReason(betterBranch.line);
  const immediateThreat = playedBranch.line[1]?.san.endsWith('#');
  const alternativeAllowsMateInOne = betterBranch.line[1]?.san.endsWith('#');
  if (result.reason === 'missed-mate' && betterBranch.draw || result.reason === 'allows-mate' && playedBranch.draw) return null;
  if (alternativeAllowsMateInOne && (result.reason === 'missed-mate' || result.reason === 'allows-mate')) return null;

  let explanation, playedReason, betterReason;
  if (alternative.san.endsWith('#') || result.reason === 'missed-mate') {
    if (result.reason === 'allows-mate') return null;
    betterReason = mateFor || `Analysis found a mating line for you after ${alternative.san}.`;
    playedReason = `${played.san} misses the mating attack.`;
    explanation = alternative.san.endsWith('#') ? `You had mate in one with ${alternative.san}.` : betterReason;
    if (playedBranch.draw) {
      playedReason = `${played.san} ${playedBranch.draw}.`;
      explanation = alternative.san.endsWith('#') ? `${explanation} ${playedReason}` : `${playedReason} ${explanation}`;
    }
  } else if (result.reason === 'allows-mate' || mateAgainst && !alternativeAllowsMateInOne) {
    const threat = playedBranch.line[1];
    playedReason = mateAgainst || `Analysis found a mating line against you after ${played.san}.`;
    explanation = immediateThreat ? `You allowed mate in one with ${threat.san}.` : playedReason;
    if (betterBranch.draw) {
      betterReason = `${alternative.san} ${betterBranch.draw}.`;
      explanation += ' ' + betterReason;
    } else if (threat && mateAgainst && /[+#]$/.test(threat.san) && !mateFor) {
      const check = betterBranch.replies.find(reply => reply.lan === threat.lan && reply.san.endsWith('+'));
      const answer = check && answerToCheck(position, alternative, check);
      if (answer) {
        betterBranch.line = [alternative, check, answer];
        const checker = answer.to === check.to && checkingPiece(check);
        betterReason = checker
          ? `${choiceName(alternative)} lets your ${pieceNames[answer.piece]} take the checking ${checker} on ${check.to}.`
          : `After ${alternative.san}, you can answer ${check.san} with ${answer.san}.`;
        if (immediateThreat) explanation += ` After ${alternative.san}, ${answer.san} answers ${check.san}.`;
      } else if (!check) {
        betterReason = `${alternative.san} prevents the check from ${threat.san}.`;
        if (immediateThreat) explanation += ` ${alternative.san} prevents it.`;
      }
    }
    betterReason ??= mateFor || branchReason(betterBranch, played.color, `Analysis favors ${alternative.san} against the mating attack.`);
  } else {
    const exposed = !betterBranch.draw && exposedPiece(played, alternative, playedBranch.replies, betterBranch.replies, recordedReply);
    if (exposed && !mateFor) {
      const reply = playedBranch.line[1];
      if (reply?.captured !== exposed.reply.captured || reply.to !== exposed.playedSquare) playedBranch.line = [played, exposed.reply];
      playedReason = losingExchange(playedBranch.line)
        ?? `Your opponent can take your ${exposed.piece} on ${exposed.playedSquare}${played.san.endsWith('+') ? ' to answer the check' : ''}.`;
      betterReason = `${alternative.san} keeps your ${exposed.piece} out of reach on ${exposed.alternativeSquare}.`;
      explanation = `You could have ${exposed.taken ? 'saved' : 'protected'} your ${exposed.piece}.`;
    } else {
      explanation = mateFor || scoreExplanation(played, alternative, playedBranch.draw, betterBranch.draw, result);
    }
  }
  return {
    alternative, explanation,
    played: { reason: playedReason ?? branchReason(playedBranch, opponent, explanation), line: playedBranch.line },
    better: { reason: betterReason ?? (mateFor || branchReason(betterBranch, played.color, explanation)), line: betterBranch.line },
  };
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
  const opponent = played.color === 'w' ? 'b' : 'w';
  const playedBranch = branch(position, played, result.playedLine, result.reason === 'allows-mate' ? opponent : null);
  const betterBranch = branch(position, alternative, result.bestLine, result.reason === 'missed-mate' ? played.color : null);
  return explain(position, playedBranch, betterBranch, result, moves[plyIndex + 1]);
}
