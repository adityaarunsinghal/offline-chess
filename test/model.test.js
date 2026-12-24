import assert from 'node:assert/strict';
import test from 'node:test';
import { Chess } from 'chess.js';
import { LEVELS } from '../src/levels.js';
import { gamePgn, getStats, openGameStore, prepareBackup, replayGame, summarizeGame, validateBackup } from '../src/model.js';
import { inTimeZone, moduleUrl } from './time-zone.js';

const club = LEVELS.find(level => level.id === 'club');
const casual = LEVELS.find(level => level.id === 'casual');
const beginner = LEVELS.find(level => level.id === 'beginner');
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

test('foreground time survives moves, undo, interruption and mate independently of the calendar', async t => {
  let tick = 1_000;
  let date = 2_000_000;
  const store = await openGameStore({ indexedDB: null, clockNow: () => tick, now: () => date });
  t.after(() => store.close());
  await store.startGame({ level: club, playerColor: 'b' });
  const { id } = store.state.active;
  const revision = store.state.revision;
  let notifications = 0;
  store.subscribe(() => notifications++);
  await store.setPlayClockActive(true);
  tick += 2_500;
  await store.flushPlayClock();
  assert.equal(store.state.active.activeMs, 2_500);
  assert.equal(store.state.revision, revision);
  assert.equal(notifications, 0);
  await store.playMove(id, 0, 'f2f3', revision);
  tick += 1_000;
  await store.playMove(id, 1, 'e7e5');
  tick += 700;
  await store.undoTurn();
  assert.deepEqual(store.state.active.moves, ['f2f3']);
  assert.equal(store.state.active.activeMs, 4_200);
  tick += 800;
  await store.setPlayClockActive(false);
  const paused = store.exportBackup();
  assert.equal(validateBackup(paused).active.activeMs, 5_000);
  tick += 86_400_000;
  date += 86_400_000;
  await store.flushPlayClock();
  assert.equal(store.exportBackup(), paused);
  await store.setPlayClockActive(true);
  tick += 400;
  await store.playMove(id, 1, 'e7e5');
  // A suspended renderer missed even the notification that should have stopped it.
  tick += 9_000;
  await store.flushPlayClock();
  assert.equal(store.state.active.activeMs, 5_400);
  tick += 600;
  await store.playMove(id, 2, 'g2g4');
  tick += 900;
  await store.playMove(id, 3, 'd8h4');
  const [finished] = store.state.games;
  assert.deepEqual([finished.activeMs, finished.startedAt, finished.endedAt], [6_900, 2_000_000, date]);
  assert.deepEqual(validateBackup(store.exportBackup()).games, [finished]);
});

test('a legacy unfinished game records partial time when resumed and retains it through summaries and backups', async t => {
  const { readFile } = await import('node:fs/promises');
  const legacy = await readFile(new URL('./fixtures/pocket-chess-1.2.0-backup.json', import.meta.url), 'utf8');
  const original = JSON.parse(legacy);
  let tick = 0;
  const store = await openGameStore({ indexedDB: null, clockNow: () => tick });
  t.after(() => store.close());
  await store.replaceBackup(legacy);
  assert.deepEqual(JSON.parse(store.exportBackup()), original);
  await store.setPlayClockActive(true);
  tick = 1_850;
  await store.resign(original.active.id, original.active.moves.length);
  const saved = JSON.parse(store.exportBackup());
  assert.equal(saved.version, 3);
  assert.deepEqual(saved.games.slice(0, -1), original.games);
  const game = saved.games.at(-1);
  assert.deepEqual([game.activeMs, game.partialPlayTime, game.startedAt], [1_850, true, original.active.startedAt]);
  const review = { method: 'v1', best: 0, good: 0, miss: 0, forced: 0 };
  saved.games = saved.games.map(game => summarizeGame(game, review));
  assert.equal(saved.games.at(-1).activeMs, 1_850);
  assert.equal(saved.games.at(-1).partialPlayTime, true);
  await store.replaceBackup(JSON.stringify(saved));
  assert.deepEqual(JSON.parse(store.exportBackup()), saved);
  const invalid = (game, version = 3) => JSON.stringify({ ...saved, version, games: [game] });
  for (const activeMs of [-1, '300', 0.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => validateBackup(invalid({ ...game, activeMs })), /invalid play time/);
  }
  assert.throws(() => validateBackup(invalid({ ...game, partialPlayTime: false })), /invalid play time/);
  assert.throws(() => validateBackup(invalid(game, 2)), /unexpected details/);
  const untimed = { ...game };
  delete untimed.activeMs;
  assert.throws(() => validateBackup(invalid(untimed)), /unexpected details/);
});

test('automatic checkpoints run only on the visible board and restart at import, even for the same game ID', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let tick = 0;
  const store = await openGameStore({ indexedDB: null, clockNow: () => tick });
  t.after(() => store.close());
  await store.setPlayClockActive(true);
  await store.startGame({ level: club, playerColor: 'w' });
  const initial = store.exportBackup();
  tick += 4_000;
  t.mock.timers.tick(4_000);
  assert.equal(store.state.active.activeMs, 4_000);
  tick += 2_000;
  await store.setPlayClockActive(false);
  tick += 90_000;
  t.mock.timers.tick(90_000);
  assert.equal(store.state.active.activeMs, 6_000);
  await store.setPlayClockActive(true);
  tick += 2_500;
  await store.replaceBackup(initial);
  assert.equal(store.state.active.activeMs, 0);
  tick += 600;
  await store.setPlayClockActive(false);
  assert.equal(store.state.active.activeMs, 600);
});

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
  assert.equal(initial.peakRating, 1200);
  await play(store, 'w', casual, []);
  const { active, revision } = store.state;
  await assert.rejects(store.playMove(active.id, 0, 'e2e5'), { message: 'That move is not legal in this position.' });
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
    data => { data.version = 5; },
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
  await assert.rejects(store.replaceBackup('broken'), /This is not an Offline Chess backup\./);
  await store.playMove(store.state.active.id, 1, 'e7e5');
  await assert.rejects(store.replaceBackup(text, revision), {
    message: 'Your games changed after you chose this file. Nothing was imported. Cancel, then choose the file again.',
  });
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
  const promoted = store.state.active;
  assert.equal(replayGame(store.state.active).get('a8').type, 'n');
  assert.match(gamePgn(store.state.active), /bxa8=N/);
  const copy = await session(t);
  await copy.replaceBackup(store.exportBackup());
  assert.deepEqual(copy.state.active, promoted);
  await store.resign(promoted.id, 9);
  const chess = new Chess();
  const stalemate = 'e3 a5 Qh5 Ra6 Qxa5 h5 Qxc7 Rah6 h4 f6 Qxd7+ Kf7 Qxb7 Qd3 Qxb8 Qh7 Qxc8 Kg6 Qe6'.split(' ');
  await play(store, 'b', club, stalemate.map(san => chess.move(san).lan));
  assert.equal(store.state.games[1].reason, 'stalemate');
  assert.equal(store.state.games[1].result, 'draw');
  assert.equal(store.state.games[1].moves.length, 19);
  await play(store, 'b', beginner, ['e2e4', 'c7c5']);
  await copy.replaceBackup(store.exportBackup());
  assert.deepEqual(copy.state.games, store.state.games);
  assert.deepEqual(copy.state.games[0].moves, promoted.moves);
  assert.deepEqual(copy.state.active, store.state.active);
  assert.equal(copy.exportBackup(), store.exportBackup());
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

test('the peak rating counts the 1200 a player starts with, so it never sits below the start', () => {
  const game = (id, level, result) => ({ id, level, result, playerColor: 'w', moves: ['e2e4'], endedAt: 1 });
  const games = [game('a', beginner, 'loss'), game('b', club, 'win'), game('c', club, 'loss')];
  // Before this definition, the three prefixes reported a peak of 1137, 1179 and 1179.
  const peaks = games.map((_, index) => getStats({ games: games.slice(0, index + 1) }));
  assert.deepEqual(peaks.map(stats => stats.rating), [1137, 1179, 1153]);
  assert.deepEqual(peaks.map(stats => stats.peakRating), [1200, 1200, 1200]);
  const climbed = getStats({ games: [...games, game('d', club, 'win'), game('e', club, 'win')] });
  assert.deepEqual(climbed.ratingHistory.slice(-2).map(entry => entry.rating), [1194, 1231]);
  assert.equal(climbed.peakRating, 1231);
  assert.equal(getStats({ games: [] }).peakRating, 1200);
});

test('every import failure is a plain sentence that names the problem and what to choose instead', async t => {
  const store = await session(t);
  await play(store, 'b', club, mate);
  await play(store, 'w', casual, ['e2e4']);
  const text = store.exportBackup();
  const edited = mutate => {
    const data = JSON.parse(text);
    mutate(data);
    return JSON.stringify(data);
  };
  const notABackup = 'This is not an Offline Chess backup. Choose the .json file saved by Device backup → Export.';
  const unedited = ' Choose a backup file that has not been edited.';
  const cases = [
    ['[Event "Offline Chess practice"]\n[Site "Local"]\n\n1. e4 e5 *\n', notABackup],
    [text.slice(0, 120), notABackup],
    ['', notABackup],
    ['{"hello":"world"}', notABackup],
    ['[]', notABackup],
    ['null', notABackup],
    [edited(data => { data.format = 'other-chess'; }), notABackup],
    [edited(data => { data.version = 5; }),
      'This backup uses a newer format than this version of Offline Chess can read. Update the app, then import it again.'],
    [edited(data => { data.version = '1'; }), 'This backup has missing or unexpected details.' + unedited],
    [edited(data => { delete data.games; }), 'This backup has missing or unexpected details.' + unedited],
    [edited(data => { data.games[0] = null; }), 'A game in this backup has missing or unexpected details.' + unedited],
    [edited(data => { data.games[0].id = 'no spaces allowed'; }), 'A game in this backup has an invalid ID.' + unedited],
    [edited(data => { data.games[0].playerColor = 'white'; }),
      'A game in this backup does not say whether you played White or Black.' + unedited],
    [edited(data => { data.games[0].startedAt = 'yesterday'; }), 'A game in this backup has an invalid start date.' + unedited],
    [edited(data => { data.games[0].level.rating = -5; }), 'A game in this backup has an invalid opponent.' + unedited],
    [edited(data => { data.games[0].moves = 'e2e4'; }), 'A game in this backup is missing its moves.' + unedited],
    [edited(data => { data.games[0].moves = ['e9e4']; }), 'A game in this backup contains a move the app cannot read.' + unedited],
    [edited(data => { data.games[0].moves = ['e2e5']; }), 'A game in this backup contains an illegal move.' + unedited],
    [edited(data => { data.games[0].moves = [...repetition, 'd2d4']; }), 'A game in this backup continues after it was drawn.' + unedited],
    [edited(data => { data.games[0].endedAt = data.games[0].startedAt - 1; }),
      'A game in this backup has an invalid finish date.' + unedited],
    [edited(data => { data.games[0].result = 'loss'; }),
      'A game in this backup has a result that does not match its final position.' + unedited],
    [edited(data => { data.games[0].reason = 'resignation'; }),
      'A game in this backup has a result that does not match its final position.' + unedited],
    [edited(data => { data.games.push(data.games[0]); }), 'This backup contains the same game twice.' + unedited],
    [edited(data => { data.active.extra = true; }), 'The unfinished game in this backup has missing or unexpected details.' + unedited],
    [edited(data => { data.active.moves = ['e2e4q']; }), 'The unfinished game in this backup contains an illegal move.' + unedited],
    [edited(data => { data.active.moves = mate; }), 'The unfinished game in this backup has already ended.' + unedited],
    [edited(data => { data.active.level.id = 'unknown'; }),
      'The unfinished game in this backup is against an opponent this version does not have. '
      + 'Finish or discard that game where it was saved, then export a new backup.'],
  ];
  for (const [file, problem] of cases) {
    const message = 'Could not import this backup. ' + problem;
    assert.throws(() => validateBackup(file), { message });
    await assert.rejects(prepareBackup(file), { message });
    await assert.rejects(store.replaceBackup(file), { message });
    // Nothing a parser or the rules library says may reach the page.
    assert.doesNotMatch(message, /Invalid move|JSON|Unexpected|undefined|[{}\[\]]/);
  }
  assert.equal(store.exportBackup(), text);
});

test('the PGN Date tag is the local calendar date the game started on, in any time zone', () => {
  const dateTag = (zone, startedAt) => inTimeZone(zone, `
    const { gamePgn } = await import(${moduleUrl('model.js')});
    const level = { id: 'club', name: 'Club', rating: 1250 };
    const game = { id: 'night', playerColor: 'w', level, moves: ['e2e4'], startedAt: ${startedAt} };
    return gamePgn(game).match(/\\[Date "([^"]*)"\\]/)[1];`);
  // 01:07 on 21 December in India is still the evening of the 20th in UTC and California.
  const indianNight = Date.UTC(2026, 11, 20, 19, 37);
  assert.equal(dateTag('Asia/Kolkata', indianNight), '2026.12.21');
  assert.equal(dateTag('UTC', indianNight), '2026.12.20');
  assert.equal(dateTag('America/Los_Angeles', indianNight), '2026.12.20');
  // 23:30 on 20 December in California is already the 21st in UTC and India.
  const californianEvening = Date.UTC(2026, 11, 21, 7, 30);
  assert.equal(dateTag('America/Los_Angeles', californianEvening), '2026.12.20');
  assert.equal(dateTag('Asia/Kolkata', californianEvening), '2026.12.21');
  // Single-digit months and days keep their leading zero.
  assert.equal(dateTag('Pacific/Kiritimati', Date.UTC(2027, 2, 4, 10, 30)), '2027.03.05');
});

test('a game resigned before any move still separates its PGN tags from the result with an empty line', async t => {
  const store = await session(t);
  await play(store, 'w', club, []);
  await store.resign(store.state.active.id, 0);
  const pgn = gamePgn(store.state.games[0]);
  assert.match(pgn, /\[Termination "resignation"\]\n\n0-1$/);
  const reparsed = new Chess();
  reparsed.loadPgn(pgn);
  assert.equal(reparsed.getHeaders().Result, '0-1');
  assert.equal(reparsed.getHeaders().White, 'Player');
  assert.deepEqual(reparsed.history(), []);
  await play(store, 'b', club, []);
  assert.match(gamePgn(store.state.active), /\[Result "\*"\]\n\n\*$/);
  // A game with moves keeps the single empty line chess.js already writes.
  await store.playMove(store.state.active.id, 0, 'e2e4');
  assert.match(gamePgn(store.state.active), /\[Result "\*"\]\n\n1\. e4 \*$/);
});

test('a backup exported by the Pocket Chess 1.2.0 Android app imports with its record intact', async () => {
  // Saved through Android's document picker by the signed 1.2.0 release on an emulator:
  // a mate against Beginner, a resignation against Casual and a Club game left in progress.
  const { readFile } = await import('node:fs/promises');
  const text = await readFile(new URL('./fixtures/pocket-chess-1.2.0-backup.json', import.meta.url), 'utf8');
  const backup = validateBackup(text);
  assert.deepEqual(backup.games.map(game => [game.level.id, game.playerColor, game.result, game.reason]), [
    ['beginner', 'w', 'win', 'checkmate'],
    ['casual', 'b', 'loss', 'resignation'],
  ]);
  assert.deepEqual(backup.active.moves, ['d2d4', 'e7e6', 'g1f3', 'b8c6']);
  assert.equal(backup.active.level.id, 'club');

  // The figures Pocket Chess itself showed before the export.
  const stats = getStats(backup);
  assert.deepEqual([stats.total, stats.wins, stats.draws, stats.losses], [2, 1, 0, 1]);
  assert.deepEqual(stats.ratingHistory.map(entry => entry.rating), [1201, 1144]);
  assert.equal(stats.rating, 1144);
  assert.equal(stats.peakRating, 1201);
});
