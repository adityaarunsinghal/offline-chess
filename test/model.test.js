import assert from 'node:assert/strict';
import test from 'node:test';
import { Chess } from 'chess.js';
import { LEVELS } from '../src/levels.js';
import { gamePgn, getStats, openGameStore, prepareBackup, replayGame, validateBackup } from '../src/model.js';

const club = LEVELS.find(level => level.id === 'club');
const casual = LEVELS.find(level => level.id === 'casual');
const mate = ['f2f3', 'e7e5', 'g2g4', 'd8h4'];
const repetition = ['g1f3', 'g8f6', 'f3g1', 'f6g8', 'g1f3', 'g8f6', 'f3g1', 'f6g8'];

async function session(t) {
  let time = 1_800_000_000_000;
  const store = await openGameStore({ indexedDB: null, now: () => time++ });
  t.after(() => store.close());
  return store;
}

async function play(store, color, level, moves) {
  await store.startGame({ playerColor: color, level });
  for (const move of moves) {
    const { id, moves: previous } = store.state.active;
    await store.playMove(id, previous.length, move);
  }
}

test('archives the mating move once, scores the right color, and exports replayable PGN', async t => {
  const store = await session(t);
  await play(store, 'b', club, mate);
  assert.equal(store.state.active, null);
  const [game] = store.state.games;
  assert.deepEqual(game.moves, mate);
  assert.equal(game.reason, 'checkmate');
  assert.equal(game.result, 'win');
  await assert.rejects(store.playMove(game.id, 3, 'd8h4'), /turn has already changed/);
  assert.equal(store.state.games.length, 1);
  const chess = new Chess();
  chess.loadPgn(gamePgn(game));
  assert.equal(chess.getHeaders().Result, '0-1');
  assert.equal(chess.getHeaders().Black, 'Player');
  assert.equal(chess.fen(), replayGame(game).fen());
  const stats = getStats(store.state);
  assert.equal(stats.rating, 1237);
  assert.equal(stats.peakRating, stats.rating);
  assert.equal(stats.bestWinStreak, 1);
  assert.equal(stats.currentWinStreak, 1);
  assert.equal(stats.playerMoves, 2);
  assert.equal(stats.ratingHistory[0].change, 37);
  assert.equal(stats.byColor.b.wins, 1);
});

test('repetition survives backup/restore and draw contributes one half to score rate', async t => {
  const store = await session(t);
  await play(store, 'w', casual, repetition.slice(0, -1));
  const restored = await session(t);
  await restored.replaceBackup(store.exportBackup());
  assert.equal(replayGame(restored.state.active).turn(), 'b');
  await restored.playMove(restored.state.active.id, 7, repetition.at(-1));
  const [game] = restored.state.games;
  assert.equal(game.reason, 'repetition');
  assert.equal(game.result, 'draw');
  assert.equal(getStats(restored.state).winRate, 0);
  assert.equal(getStats(restored.state).scoreRate, 0.5);
  assert.match(gamePgn(game), /1\/2-1\/2$/);
  assert.deepEqual(validateBackup(restored.exportBackup()).games, [game]);
});

test('Elo decreases after resignation, placement K changes at game eleven, and each result counts once', async t => {
  const store = await session(t);
  await play(store, 'b', club, mate);
  await play(store, 'b', club, mate);
  for (let index = 0; index < 9; index++) {
    await play(store, 'w', casual, ['e2e4']);
    const { id, moves } = store.state.active;
    const revision = store.state.revision;
    await store.resign(id, moves.length, revision);
    await store.resign(id, moves.length, revision);
    assert.equal(store.state.revision, revision + 1);
    if (index === 6) assert.equal(getStats(store.state).placementGamesRemaining, 1);
  }
  const stats = getStats(store.state);
  assert.deepEqual([stats.total, stats.wins, stats.draws, stats.losses], [11, 2, 0, 9]);
  assert.deepEqual([stats.currentWinStreak, stats.bestWinStreak, stats.playerMoves], [0, 2, 13]);
  assert.equal(stats.winRate, 2 / 11);
  assert.deepEqual(stats.byColor.w, { total: 9, wins: 0, draws: 0, losses: 9 });
  assert.equal(stats.byLevel.club.wins, 2);
  assert.equal(stats.byLevel.casual.losses, 9);
  assert.equal(stats.provisional, false);
  assert.equal(stats.placementGamesRemaining, 0);
  for (const [index, entry] of stats.ratingHistory.entries()) {
    const game = store.state.games[index];
    assert.equal(entry.gameId, game.id);
    assert.equal(entry.ratingBefore, index ? stats.ratingHistory[index - 1].rating : 1200);
    const expected = 1 / (1 + 10 ** ((game.level.rating - entry.ratingBefore) / 400));
    const k = index < 10 ? 64 : 32;
    assert.equal(entry.rating, Math.round(entry.ratingBefore + k * ((game.result === 'win' ? 1 : 0) - expected)));
  }
});

test('enforces move legality and exact promotion, revision checks and explicit replacement', async t => {
  const store = await session(t);
  assert.match(store.warning, /Export a backup/);
  const initial = getStats(store.state);
  assert.equal(initial.scoreRate, null);
  assert.equal(initial.peakRating, null);
  await play(store, 'w', casual, []);
  const { active, revision } = store.state;
  await assert.rejects(store.playMove(active.id, 0, 'e2e5'), /Invalid move/);
  await assert.rejects(store.playMove(active.id, 0, 'e2e4q'), /invalid promotion/);
  assert.equal(store.state.revision, revision);
  await store.playMove(active.id, 0, { from: 'e2', to: 'e4' });
  await assert.rejects(store.playMove(active.id, 0, 'd2d4', revision), /position changed/);
  await assert.rejects(store.startGame({ level: club, playerColor: 'b' }), /Finish or discard/);
  await store.startGame({ level: club, playerColor: 'b' }, store.state.revision, { replaceExisting: true });
  assert.equal(store.state.games.length, 0);
  assert.notEqual(store.state.active.id, active.id);
  assert.equal(store.state.active.moves.length, 0);
  await store.discardGame(store.state.active.id, 0);
  assert.equal(store.state.active, null);
  assert.equal(getStats(store.state).total, 0);
});

test('round-trips archive and active game; rejects corrupt backups without touching either', async t => {
  const store = await session(t);
  await play(store, 'b', club, mate);
  await play(store, 'w', casual, ['e2e4']);
  const text = store.exportBackup();
  const restored = await session(t);
  await restored.replaceBackup(text);
  assert.deepEqual(JSON.parse(restored.exportBackup()), JSON.parse(text));
  assert.deepEqual(getStats(restored.state), getStats(store.state));
  const revision = store.state.revision;
  const corruptions = [
    data => { data.version = 2; },
    data => { delete data.games; },
    data => { data.games[0].result = 'loss'; },
    data => { data.games[0].endedAt = data.games[0].startedAt - 1; },
    data => { data.active.level.id = 'unknown'; },
    data => { data.active.extra = true; },
    data => { data.active.id = data.games[0].id; },
    data => { data.games.push(data.games[0]); },
    data => { data.active.moves = mate; },
    data => { data.active.moves = [...repetition, 'd2d4']; },
    data => { data.active.moves = ['e2e4q']; },
    data => { data.active.moves = ['e2e5']; },
  ];
  for (const mutate of corruptions) {
    const data = JSON.parse(text);
    mutate(data);
    await assert.rejects(store.replaceBackup(JSON.stringify(data)), /Could not import/);
    assert.equal(store.state.revision, revision);
    assert.equal(store.exportBackup(), text);
  }
  await assert.rejects(store.replaceBackup('broken'), /not valid JSON/);
  await store.playMove(store.state.active.id, 1, 'e7e5');
  await assert.rejects(store.replaceBackup(text, revision), /position changed/);
  assert.deepEqual(store.state.active.moves, ['e2e4', 'e7e5']);
});

test('resumes a known level at its recorded rating and keeps a prepared import immutable', async t => {
  const store = await session(t);
  await play(store, 'w', club, ['e2e4']);
  const legacy = JSON.parse(store.exportBackup());
  legacy.active.level.name = 'Previous club';
  legacy.active.level.rating = 1600;
  const verified = await prepareBackup(JSON.stringify(legacy));
  assert.throws(() => verified.active.moves.pop(), TypeError);
  assert.throws(() => { verified.active.level.rating = 3000; }, TypeError);
  await store.replaceBackup(verified);
  await store.playMove(store.state.active.id, 1, 'e7e5');
  await store.resign(store.state.active.id, 2);
  assert.equal(store.state.games[0].level.rating, 1600);
  assert.equal(getStats(store.state).rating, 1194);
  assert.match(gamePgn(store.state.games[0]), /Offline Chess Previous club/);
});

test('preserves an underpromotion and records an actual stalemate as a draw', async t => {
  const store = await session(t);
  await play(store, 'w', club, ['a2a4', 'h7h5', 'a4a5', 'h5h4', 'a5a6', 'h4h3', 'a6b7', 'h3g2', 'b7a8n']);
  assert.equal(replayGame(store.state.active).get('a8').type, 'n');
  assert.match(gamePgn(store.state.active), /bxa8=N/);
  await store.discardGame(store.state.active.id, 9);
  const chess = new Chess();
  const stalemate = 'e3 a5 Qh5 Ra6 Qxa5 h5 Qxc7 Rah6 h4 f6 Qxd7+ Kf7 Qxb7 Qd3 Qxb8 Qh7 Qxc8 Kg6 Qe6'.split(' ');
  await play(store, 'b', club, stalemate.map(san => chess.move(san).lan));
  assert.equal(store.state.games[0].reason, 'stalemate');
  assert.equal(store.state.games[0].result, 'draw');
  assert.equal(validateBackup(store.exportBackup()).games[0].moves.length, 19);
});

test('Undo returns White or Black to their previous decision and keeps the opening bot move', async t => {
  const store = await session(t);
  await play(store, 'b', casual, ['e2e4']);
  await assert.rejects(store.undoTurn(), /Play a move/);
  const original = store.state.active;
  await store.playMove(original.id, 1, 'c7c5');
  await store.undoTurn();
  assert.deepEqual(store.state.active, original);
  await store.playMove(original.id, 1, 'e7e5');
  await store.playMove(original.id, 2, 'g1f3');
  await store.undoTurn();
  assert.deepEqual(store.state.active, original);
  assert.equal(replayGame(store.state.active).turn(), 'b');

  await store.startGame({ playerColor: 'w', level: club }, store.state.revision, { replaceExisting: true });
  const white = store.state.active;
  await store.playMove(white.id, 0, 'e2e4');
  await store.playMove(white.id, 1, 'e7e5');
  await store.playMove(white.id, 2, 'g1f3');
  await store.playMove(white.id, 3, 'b8c6');
  await store.undoTurn();
  assert.deepEqual(store.state.active.moves, ['e2e4', 'e7e5']);
  await store.undoTurn();
  assert.deepEqual(store.state.active, white);
  await assert.rejects(store.undoTurn(), /Play a move/);
});

test('Undo restores special moves from saved history and leaves finished results and ratings intact', async t => {
  const store = await session(t);
  await play(store, 'w', club, mate);
  const archive = store.state.games;
  const rating = getStats(store.state).rating;
  await assert.rejects(store.undoTurn(), /Play a move/);
  const lines = [
    ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'g8f6', 'e1g1', 'f8c5'],
    ['e2e4', 'a7a6', 'e4e5', 'd7d5', 'e5d6', 'c7d6'],
    ['a2a4', 'h7h5', 'a4a5', 'h5h4', 'a5a6', 'h4h3', 'a6b7', 'h3g2', 'b7a8n', 'e7e6'],
  ];
  for (const line of lines) {
    await play(store, 'w', club, line);
    // An in-progress game restored from an older version has the same move list.
    await store.replaceBackup(store.exportBackup());
    const game = store.state.active;
    const prior = { ...game, moves: line.slice(0, -2) };
    await store.undoTurn();
    assert.deepEqual(store.state.active, prior);
    assert.equal(replayGame(store.state.active).fen(), replayGame(prior).fen());
    assert.deepEqual(store.state.games, archive);
    assert.equal(getStats(store.state).rating, rating);
    await store.discardGame(game.id, prior.moves.length);
  }
});

test('an oversized or overfull backup is refused before any game is checked', async () => {
  const overfull = JSON.stringify({ format: 'pocket-chess', version: 1, active: null, games: new Array(100001).fill(null) });
  await assert.rejects(prepareBackup(overfull), /more than 100,000 games/);
  assert.throws(() => validateBackup(overfull), /more than 100,000 games/);
  const oversized = ' '.repeat(50 * 1024 * 1024 + 1);
  await assert.rejects(prepareBackup(oversized), /larger than 50 MB/);
});

test('PGN tags escape quote marks and backslashes from a stored opponent name', () => {
  const game = { id: 'quoted', playerColor: 'w', level: { id: 'club', name: 'Club "\\" x', rating: 1250 },
    moves: ['e2e4'], startedAt: 1_800_000_000_000 };
  const pgn = gamePgn(game);
  // The PGN standard escapes a quote mark as \" and a backslash as \\ inside a tag value.
  assert.match(pgn, /\[Black "Offline Chess Club \\"\\\\\\" x"\]/);
  assert.match(pgn, /\n\n1\. e4 \*$/);
});
