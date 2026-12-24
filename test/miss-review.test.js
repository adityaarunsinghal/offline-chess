import assert from 'node:assert/strict';
import test from 'node:test';
import { Chess } from 'chess.js';
import { buildMissReview } from '../src/miss-review.js';

function position(line) {
  const chess = new Chess();
  for (const san of line.split(' ')) chess.move(san);
  return chess;
}

function reviewDetail(chess, playedSan, bestSan, reason = 'score', lossCp = 165, lines = {}) {
  const moves = chess.moves({ verbose: true });
  const played = moves.find(move => move.san === playedSan);
  const best = moves.find(move => move.san === bestSan);
  assert.ok(played && best);
  const result = { category: 'miss', bestMove: best.lan, bestSan, reason, lossCp, ...lines };
  const before = chess.fen();
  const history = [...chess.history({ verbose: true }), played];
  const detail = buildMissReview(played, Object.freeze(result), history, history.length - 1);
  assert.equal(chess.fen(), before);
  assert.deepEqual(detail.alternative, best);
  for (const branch of [detail.played, detail.better]) {
    const replay = new Chess(before);
    for (const move of branch.line) {
      assert.ok(!replay.isGameOver());
      assert.deepEqual(replay.move(move), move);
    }
  }
  return detail;
}

function review(...args) { return reviewDetail(...args).explanation; }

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
  assert.match(text, /Analysis found a mating line for you after f8=R/);
  const played = chess.move('f8=Q');
  assert.equal(buildMissReview(played, { category: 'miss', bestMove: 'f7f8', bestSan: 'f8=R' }), null);
  assert.equal(buildMissReview(played, { category: 'miss', bestMove: 'f7f8b', bestSan: 'f8=R' }), null);
});

test('shows the queen sacrifice and how removing the knight changes the same check', () => {
  const chess = position('e4 e5 Bc4 d6 Nf3 Bg4 Nc3 g6 Nxe5');
  for (const playedLine of [undefined, ['g4d1', 'c4f7', 'e8e7'], ['g4d1', 'c4f7', 'e8e7', 'c3d5']]) {
    const detail = reviewDetail(chess, 'Bxd1', 'dxe5', 'allows-mate', null, { playedLine });
    assert.equal(detail.explanation, 'Taking the queen allows mate in two.');
    assert.equal(detail.played.reason, detail.explanation);
    assert.deepEqual(detail.played.line.map(move => move.san), ['Bxd1', 'Bxf7+', 'Ke7', 'Nd5#']);
    assert.deepEqual(detail.better.line.map(move => move.san), ['dxe5', 'Bxf7+', 'Kxf7']);
    assert.match(detail.better.reason, /Taking the knight.*king.*checking bishop on f7/);
  }
});

test('a possible mating variation with other legal defenses does not prove mate in two', () => {
  const chess = new Chess('6k1/8/5K2/8/8/8/R7/4R3 w - - 0 1');
  const detail = reviewDetail(chess, 'Ra3', 'Rg2+', 'missed-mate', null, { bestLine: ['a2g2', 'g8h8', 'e1h1'] });
  assert.deepEqual(detail.better.line.map(move => move.san), ['Rg2+', 'Kh8', 'Rh1#']);
  assert.match(detail.better.reason, /rook gives checkmate on h1 in this line/);
  assert.doesNotMatch(detail.explanation + detail.better.reason, /forced|mate in two/);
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
  const choices = reviewDetail(queen, 'Qxd5+', 'Ra8+');
  assert.equal(choices.explanation, 'You could have protected your queen.');
  assert.deepEqual(choices.played.line.map(move => move.san), ['Qxd5+', 'Qxd5']);
  assert.equal(choices.played.reason, 'You trade your queen for a rook.');
  assert.match(choices.better.reason, /queen out of reach on d2/);
  const defended = new Chess('6k1/8/3q4/3r4/2B5/8/3Q4/R5K1 w - - 0 1');
  const recapture = reviewDetail(defended, 'Qxd5+', 'Ra8+');
  assert.doesNotMatch(recapture.played.reason, /trade your queen/);
});

test('replays each cached branch from its own root, limits length and replaces malformed lines', () => {
  const chess = new Chess();
  const args = [chess, 'e4', 'd4', 'score', 165];
  const stored = { playedLine: ['e2e4', 'e7e6', 'd2d4', 'd7d5', 'e4e5', 'c7c5', 'c2c3'], bestLine: ['d2d4', 'g8f6', 'c2c4'] };
  const { played, better } = reviewDetail(...args, stored);
  assert.deepEqual(played.line.map(move => move.san), ['e4', 'e6', 'd4', 'd5', 'e5', 'c5']);
  assert.deepEqual(better.line.map(move => move.san), ['d4', 'Nf6', 'c4']);
  const older = reviewDetail(...args);
  assert.deepEqual(older.played.line.map(move => move.san), ['e4']);
  assert.deepEqual(older.better.line.map(move => move.san), ['d4']);
  for (const bad of ['e2e4', ['d2d4', 'g8f6'], ['e2e4', 'e7e5', 'e4e8'], ['e2e4', 'e7e5q'], ['e2e4', null]]) {
    const detail = reviewDetail(...args, { ...stored, playedLine: bad });
    assert.deepEqual(detail.played, older.played);
    assert.deepEqual(detail.better, better);
  }
});

test('stops a cached line at a repetition reached inside the preview', () => {
  const chess = new Chess('7k/8/8/8/8/8/8/R5K1 b - - 0 1');
  for (const san of 'Kh7 Kf1 Kh8 Kg1 Kh7 Kf1'.split(' ')) chess.move(san);
  const detail = reviewDetail(chess, 'Kh8', 'Kg6', 'score', 165, { playedLine: ['h7h8', 'f1g1', 'h8h7'] });
  assert.deepEqual(detail.played.line.map(move => move.san), ['Kh8', 'Kg1']);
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
  const discovered = new Chess('4k3/4Bppp/8/8/8/8/8/4R1K1 w - - 0 1');
  assert.equal(reviewDetail(discovered, 'Kf2', 'Bd6+').better.reason, 'Bd6+ uncovers a check.');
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
