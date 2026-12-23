import assert from 'node:assert/strict';
import test from 'node:test';
import { Chess } from 'chess.js';
import { buildMissReview } from '../src/miss-review.js';

function position(line) {
  const chess = new Chess();
  for (const san of line.split(' ')) chess.move(san);
  return chess;
}

function review(chess, playedSan, bestSan, reason = 'score', lossCp = 165) {
  const moves = chess.moves({ verbose: true });
  const played = moves.find(move => move.san === playedSan);
  const best = moves.find(move => move.san === bestSan);
  assert.ok(played && best);
  const result = { category: 'miss', bestMove: best.lan, bestSan, reason, lossCp };
  const before = chess.fen();
  const history = [...chess.history({ verbose: true }), played];
  const detail = buildMissReview(played, Object.freeze(result), history, history.length - 1);
  assert.equal(chess.fen(), before);
  assert.deepEqual(detail.alternative, best);
  return detail.explanation;
}

test('identifies mate on the better move and a draw on the played move', () => {
  const chess = new Chess('6k1/5ppp/8/8/8/8/8/4R1K1 w - - 99 51');
  const text = review(chess, 'Re7', 'Re8#', 'missed-mate', null);
  assert.match(text, /You had mate in one with Re8#/);
  assert.match(text, /Re7.*fifty-move rule/);
});

test('compares all immediate mating replies, from both player colors', () => {
  const white = review(position('f3 e5'), 'g4', 'e4', 'allows-mate', null);
  assert.match(white, /You allowed mate in one with Qh4#/);
  assert.match(white, /After e4, g3 answers Qh4\+/);

  const chess = position('e4 e5 Bc4 Nc6 Qh5');
  const black = review(chess, 'Nf6', 'g6', 'allows-mate', null);
  assert.match(black, /You allowed mate in one with Qxf7#/);
  assert.match(black, /g6 prevents it/);
  const played = chess.move('Nf6');
  assert.equal(buildMissReview(played, {
    category: 'miss', bestMove: 'a7a6', bestSan: 'a6', reason: 'allows-mate', lossCp: null,
  }), null, 'a6 still allows Qxf7#');
});

test('explains stalemate and rook underpromotion from the cached missed-mate evaluation', () => {
  const chess = new Chess('8/5P1k/5K2/8/8/8/8/8 w - - 0 1');
  const text = review(chess, 'f8=Q', 'f8=R', 'missed-mate', null);
  assert.match(text, /f8=Q draws by stalemate/);
  assert.match(text, /Analysis found a forced mate for you after f8=R/);
  const played = chess.move('f8=Q');
  assert.equal(buildMissReview(played, { category: 'miss', bestMove: 'f7f8', bestSan: 'f8=R' }), null);
  assert.equal(buildMissReview(played, { category: 'miss', bestMove: 'f7f8b', bestSan: 'f8=R' }), null);
});

test('attributes a longer mating line to the cached analysis', () => {
  const chess = position('e4 e5 Bc4 d6 Nf3 Bg4 Nc3 g6 Nxe5');
  const text = review(chess, 'Bxd1', 'dxe5', 'allows-mate', null);
  assert.equal(text, 'Analysis found a forced mate against you after Bxd1.');
  assert.doesNotMatch(text, /next move|#/);
});

test('detects a repetition draw on the played move and evaluates the alternative separately', () => {
  const chess = new Chess('7k/8/8/8/8/8/8/R5K1 b - - 0 1');
  for (const san of 'Kh7 Kf1 Kh8 Kg1 Kh7 Kf1 Kh8'.split(' ')) chess.move(san);
  const text = review(chess, 'Kg1', 'Ra7', 'score', 683.75);
  assert.match(text, /Kg1 draws by threefold repetition/);
  assert.match(text, /Ra7 about 6.8 pawns better/);
});

test('names a better move that secures a repetition draw even when the opponent could otherwise mate', () => {
  const chess = new Chess('n5k1/5ppp/8/8/8/8/1R6/4R1K1 w - - 0 1');
  for (const san of 'Kf1 Nc7 Kg1 Na8 Kf1 Nc7 Kg1'.split(' ')) chess.move(san);
  const text = review(chess, 'Nb5', 'Na8', 'allows-mate', null);
  assert.match(text, /You allowed mate in one with Re8#/);
  assert.match(text, /Na8 draws by threefold repetition/);
});

test('restores a pinned en-passant square before counting repeats in either branch', () => {
  const chess = position('h4 d5 Rh3 d4 Rg3 Kd7 Rg4 Kc6 Nh3 Kb5 Ng1 Ka4 e4');
  assert.equal(chess.fen({ forceEnpassantSquare: true }).split(' ')[3], 'e3');
  assert.equal(chess.fen().split(' ')[3], '-');
  for (const san of 'Ka5 Nh3 Ka4 Ng1 Ka5 Nh3 Ka4'.split(' ')) chess.move(san);
  // The earlier occurrence with the pinned pawn has different en-passant rights.
  assert.doesNotMatch(review(chess, 'Ng1', 'Ng5'), /threefold/);
  assert.doesNotMatch(review(chess, 'Ng5', 'Ng1'), /threefold/);
  chess.move('Ng1');
  assert.equal(chess.isThreefoldRepetition(), false);
  assert.match(review(chess, 'Ka5', 'Kb4'), /Ka5 draws by threefold repetition/);
  assert.match(review(chess, 'Kb4', 'Ka5'), /Ka5 draws by threefold repetition/);
});

test('says which piece could be saved when taken, or protected when still on the board', () => {
  const black = new Chess('2r4k/8/3b4/5N2/8/8/8/7K b - - 0 1');
  const played = black.move('Rc5');
  const result = { category: 'miss', bestMove: 'd6b4', bestSan: 'Bb4', reason: 'score', lossCp: 165 };
  black.move('Nxd6');
  assert.equal(buildMissReview(played, result, black.history({ verbose: true }), 0).explanation, 'You could have saved your bishop.');
  black.undo();
  black.move('Kg2');
  assert.equal(buildMissReview(played, result, black.history({ verbose: true }), 0).explanation, 'You could have protected your bishop.');
  // Both the bishop and rook are exposed. Name the one White actually took.
  const twoTargets = new Chess('2r4k/8/3b4/5N2/1P6/8/8/4K3 b - - 0 1');
  const exposedRook = twoTargets.move('Rc5');
  twoTargets.move('bxc5');
  assert.equal(buildMissReview(exposedRook, { ...result, bestSan: 'Bxb4+' }, twoTargets.history({ verbose: true }), 0).explanation,
    'You could have saved your rook.');
  const bishop = new Chess('8/5pk1/6p1/8/3n4/1B6/5PPK/8 w - - 0 1');
  assert.equal(review(bishop, 'Kg1', 'Bd1'), 'You could have protected your bishop.');
  const queen = new Chess('6k1/8/3q4/3r4/8/8/3Q4/R5K1 w - - 0 1');
  assert.equal(review(queen, 'Qxd5+', 'Ra8+'), 'You could have protected your queen.');
});

test('names the captured piece and its original square, including en passant', () => {
  const chess = new Chess('r3kr2/8/8/3pP3/8/8/8/R3K2R w KQq d6 0 1');
  assert.match(review(chess, 'e6', 'exd6'), /You could have taken the pawn on d5/);
  assert.match(review(chess, 'Rb1', 'Rxa8+'), /You could have taken the rook on a8 with check/);
  assert.ok(buildMissReview(chess.move('e6'), { category: 'miss', bestSan: 'O-O-O' }).alternative.isQueensideCastle());
});

test('describes quiet and checking alternatives with the estimated score difference', () => {
  const opening = review(position('e4'), 'a6', 'e5', 'score', 243.875);
  assert.equal(opening, 'Analysis rates e5 about 2.4 pawns better.');
  const check = review(position('e4 e5 Nf3 d6'), 'a3', 'Bb5+');
  assert.match(check, /You could have given check/);
  assert.match(check, /Analysis rates Bb5\+ about 1.7 pawns better/);
});

test('resolves SAN-only alternatives and rejects wrong positions, conflicting moves and invalid scores', () => {
  const played = new Chess().move('e4');
  const result = { category: 'miss', bestMove: 'd2d4', bestSan: 'd4', reason: 'score', lossCp: 190 };
  const sanOnly = buildMissReview(played, { category: 'miss', bestSan: 'd4' });
  assert.equal(sanOnly.alternative.lan, 'd2d4');
  assert.match(sanOnly.explanation, /Analysis favors d4/);
  for (const patch of [
    { category: 'good' }, { bestMove: 'd2d5' }, { bestMove: null }, { bestSan: 'd2d4' },
    { bestMove: 'e2e4', bestSan: 'e4' }, { lossCp: -1 }, { lossCp: NaN }, { lossCp: 0 },
    { lossCp: null }, { reason: 'forced' }, { reason: 'missed-mate' },
  ]) {
    assert.equal(buildMissReview(played, { ...result, ...patch }), null, JSON.stringify(patch));
  }
  for (const patch of [
    { before: 'bad FEN' }, { after: played.before }, { san: 'd4' }, { lan: 'e2e5' },
    { color: 'b' }, { from: 'a2' }, { promotion: 'q' },
  ]) {
    assert.equal(buildMissReview({ ...played, ...patch }, result), null, JSON.stringify(patch));
  }
  assert.equal(buildMissReview(null, result), null);
  assert.equal(buildMissReview(played, null), null);
  assert.equal(buildMissReview(played, { category: 'miss', bestSan: 'Nf3+' }), null);
});
