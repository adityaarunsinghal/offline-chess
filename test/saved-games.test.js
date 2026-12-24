import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { LEVELS } from '../src/levels.js';
import { QUALITY_VERSION } from '../src/quality-engine.js';
import {
  getStats, halfMoveCount, isSummary, openGameStore, openingMoves, playerMoveCount, prepareBackup,
  reviewedMoveCount, REVIEW_KINDS, savedCounts, summarizeGame, validateBackup,
} from '../src/model.js';
import { approximateSize, gamesOverLimit, limitValue, readLimit, recordBytes, savedGamesLimit, savedGamesLine } from '../src/retention.js';
import { trendMetrics } from '../src/trends.js';
import { backupText, LEGACY_METHOD, makeArchive, makeReviews } from './archive-fixture.js';
import { derivedOutput, differences, filterChoices, PERIODS } from './derived-output.js';

const club = LEVELS.find(level => level.id === 'club');

async function memoryStore(t, games = [], active = null) {
  let time = 1_900_000_000_000;
  const store = await openGameStore({ indexedDB: null, now: () => time++ });
  t.after(() => store.close());
  if (games.length || active) await store.replaceBackup(backupText(games, active));
  return store;
}

// What the review store reports for a game: saved results for a game with moves, and the
// counts in the record for a summary. The browser tests make the same comparison with the real store.
function reviewStandIn(games, reviews) {
  function one(game) {
    const review = isSummary(game) ? game.review : reviews.get(game.id);
    const total = playerMoveCount(game);
    const analyzed = reviewedMoveCount(review);
    const decisions = analyzed - review.forced;
    return { best: review.best, great: review.great ?? 0, ok: review.ok ?? 0, good: review.good ?? 0,
      miss: review.miss, forced: review.forced, total, decisions, analyzed, warning: '' };
  }
  return {
    summary(game) {
      if (game) return one(game);
      const sum = { best: 0, great: 0, ok: 0, good: 0, miss: 0, forced: 0, total: 0, decisions: 0, analyzed: 0, warning: '' };
      for (const each of games) for (const [key, value] of Object.entries(one(each))) if (key !== 'warning') sum[key] += value;
      return sum;
    },
  };
}

test('a summary holds exactly the stated fields and is a fraction of the size of the game it replaces', () => {
  const games = makeArchive(300);
  const reviews = makeReviews(games);
  const game = games.find(each => each.playerColor === 'b' && each.moves.length > 40);
  const summary = summarizeGame(game, reviews.get(game.id));
  assert.deepEqual(Object.keys(summary), ['id', 'playerColor', 'level', 'startedAt', 'plies', 'opening', 'result', 'reason', 'endedAt', 'review']);
  assert.deepEqual(summary, {
    id: game.id, playerColor: 'b', level: game.level, startedAt: game.startedAt,
    plies: game.moves.length, opening: game.moves.slice(0, 2), result: game.result, reason: game.reason, endedAt: game.endedAt,
    review: { method: QUALITY_VERSION, ...Object.fromEntries(REVIEW_KINDS.map(kind => [kind, reviews.get(game.id)[kind]])) },
  });
  assert.equal(REVIEW_KINDS.reduce((sum, kind) => sum + summary.review[kind], 0), playerMoveCount(game));
  // As White, the opening is the player's first move alone. A game with no move has none.
  const white = games.find(each => each.playerColor === 'w' && each.moves.length > 2);
  assert.deepEqual(summarizeGame(white, reviews.get(white.id)).opening, white.moves.slice(0, 1));
  const unplayed = games.find(each => each.playerColor === 'b' && each.moves.length === 1);
  const unplayedSummary = summarizeGame(unplayed, reviews.get(unplayed.id));
  assert.deepEqual([unplayedSummary.plies, unplayedSummary.opening, openingMoves(unplayedSummary)], [1, unplayed.moves, null]);
  for (const each of games) {
    const slim = summarizeGame(each, reviews.get(each.id));
    assert.equal(isSummary(slim), true);
    assert.equal(halfMoveCount(slim), each.moves.length);
    assert.equal(playerMoveCount(slim), playerMoveCount(each));
    assert.deepEqual(openingMoves(slim), openingMoves(each));
  }
  // A review that counts more moves than the player made is refused, as is a second summary.
  assert.throws(() => summarizeGame(game, { ...reviews.get(game.id), best: 500 }), /cannot be saved without its moves/);
  assert.throws(() => summarizeGame(game, { ...reviews.get(game.id), good: 0 }), /cannot be saved without its moves/);
  assert.throws(() => summarizeGame(summary, summary.review), /cannot be saved without its moves/);
});

test('a summary is well under the size of a game of ordinary length, in the record and in a backup', t => {
  // Games of up to 120 half-moves, close to the length of a real game against a bot.
  const games = makeArchive(300, { maxPlies: 120 }).map(game => ({ ...game, id: crypto.randomUUID() }));
  const reviews = makeReviews(games);
  const bytes = records => records.reduce((sum, record) => sum + JSON.stringify(record).length, 0);
  const summaries = games.map(game => summarizeGame(game, reviews.get(game.id)));
  const full = bytes(games) / games.length;
  const slim = bytes(summaries) / games.length;
  const plies = games.reduce((sum, game) => sum + game.moves.length, 0) / games.length;
  const pretty = records => JSON.stringify(records, null, 2).length / records.length;
  t.diagnostic(`300 games averaging ${plies.toFixed(1)} half-moves: ${Math.round(full)} bytes each with moves, `
    + `${Math.round(slim)} bytes as a summary (${Math.round(100 * slim / full)}%). `
    + `In an exported backup: ${Math.round(pretty(games))} and ${Math.round(pretty(summaries))} bytes.`);
  assert.ok(slim < 350, 'a summary stays under 350 bytes: ' + slim);
  assert.ok(slim < 0.7 * full, 'a summary is well under the size of the game: ' + slim + ' against ' + full);
  assert.ok(pretty(summaries) < 0.6 * pretty(games));
});

test('removing moves changes one record at a time, in order, and leaves the position, its revision and Undo alone', async t => {
  const games = makeArchive(12);
  const reviews = makeReviews(games);
  const active = { id: 'live', playerColor: 'w', level: { id: club.id, name: club.name, rating: club.rating }, moves: ['e2e4', 'e7e5', 'g1f3'], startedAt: 5 };
  const store = await memoryStore(t, games, active);
  const before = store.state;
  const statsBefore = getStats(before);
  let notified = 0;
  store.subscribe(() => notified++);

  // Nothing is over the limit, and a single step refuses to act when more than one game is.
  assert.deepEqual(await store.slimGames({ keep: 12, reviews }), []);
  assert.deepEqual(await store.slimGames({ keep: 10, single: true, reviews }), []);
  assert.equal(store.state, before);
  assert.equal(notified, 0);

  // Exactly one over: the oldest game becomes a summary.
  const [first] = await store.slimGames({ keep: 11, single: true, reviews });
  assert.equal(first, before.games[0]);
  assert.equal(notified, 1);
  assert.deepEqual(savedCounts(store.state.games), { full: 11, summaries: 1 });
  assert.deepEqual(store.state.games[0], summarizeGame(games[0], reviews.get(games[0].id)));
  assert.ok(Object.isFrozen(store.state.games[0]) && Object.isFrozen(store.state.games[0].review) && Object.isFrozen(store.state.games[0].opening));
  assert.deepEqual(store.state.games.slice(1), before.games.slice(1));
  assert.equal(store.state.revision, before.revision);
  assert.equal(store.state.archiveRevision, before.archiveRevision + 1);
  assert.equal(store.state.active, before.active);

  // A confirmed step changes no more games than were confirmed, however many are over the limit.
  const next = await store.slimGames({ keep: 4, atMost: 3, reviews });
  assert.deepEqual(next.map(game => game.id), games.slice(1, 4).map(game => game.id));
  assert.deepEqual(store.state.games.map(isSummary), [true, true, true, true, false, false, false, false, false, false, false, false]);
  assert.deepEqual(store.state.games.map(game => game.id), games.map(game => game.id));

  // A game whose review was not read, or was read for other moves, stops the step there.
  const partial = new Map([...reviews].filter(([id]) => id !== games[5].id));
  assert.deepEqual((await store.slimGames({ keep: 4, atMost: 4, reviews: partial })).map(game => game.id), [games[4].id]);
  const other = new Map(reviews).set(games[5].id, { ...reviews.get(games[5].id), game: { ...games[5], moves: ['a2a3'] } });
  assert.deepEqual(await store.slimGames({ keep: 4, atMost: 4, reviews: other }), []);
  await assert.rejects(store.slimGames({ keep: 0, reviews }), /at least one game/);
  assert.deepEqual(savedCounts(store.state.games), { full: 7, summaries: 5 });

  // The rating, record and streaks are what they were, and the game in progress still plays and takes back.
  assert.deepEqual(getStats(store.state), statsBefore);
  assert.equal(store.state.revision, before.revision);
  await store.undoTurn();
  assert.deepEqual(store.state.active.moves, ['e2e4', 'e7e5']);
  await store.playMove('live', 2, 'f1c4');
  await store.resign('live', 3);
  assert.deepEqual(savedCounts(store.state.games), { full: 8, summaries: 5 });
  assert.equal(isSummary(store.state.games.at(-1)), false);
});

test('one game at a time and all at once give the same record', async t => {
  const games = makeArchive(40);
  const reviews = makeReviews(games);
  const stepwise = await memoryStore(t, games);
  for (let kept = 39; kept >= 25; kept--) {
    assert.equal((await stepwise.slimGames({ keep: kept, single: true, reviews })).length, 1);
  }
  const together = await memoryStore(t, games);
  assert.equal((await together.slimGames({ keep: 25, atMost: 15, reviews })).length, 15);
  assert.deepEqual(stepwise.state.games, together.state.games);
  assert.equal(stepwise.exportBackup(), together.exportBackup());
});

test('a compaction queued before an import cannot remove moves from the replacement archive', async t => {
  const games = makeArchive(26);
  const store = await memoryStore(t, games);
  const archiveRevision = store.state.archiveRevision;
  const reviews = makeReviews(store.state.games);
  // The imported backup even has the same IDs, sides and lines as before.
  await store.replaceBackup(backupText(games));
  assert.deepEqual(await store.slimGames({ keep: 25, single: true, archiveRevision, reviews }), []);
  assert.deepEqual(store.state.games, games);
});

test('rating, record, streaks, Activity, every Trends statistic with every filter, and Move quality are identical after slimming', async t => {
  const games = Object.freeze(makeArchive(400));
  const reviews = makeReviews(games);
  const now = Math.max(...games.map(game => game.endedAt)) + 86_400_000;
  const before = derivedOutput(games, reviewStandIn(games, reviews), now);

  const choices = filterChoices(games);
  assert.equal(trendMetrics.length, 27);
  assert.equal(before.size, 2 + PERIODS.length + trendMetrics.length * PERIODS.length * choices.length + 2);
  // The record exercises what it claims to: every way of ending, both colours and every opponent.
  assert.deepEqual([...new Set(games.map(game => game.reason))].sort(),
    ['checkmate', 'repetition', 'resignation', 'stalemate']);
  assert.deepEqual([...new Set(games.map(game => game.result))].sort(), ['draw', 'loss', 'win']);
  assert.equal(new Set(games.map(game => game.level.id)).size, LEVELS.length);
  assert.ok(games.some(game => playerMoveCount(game) === 0));

  for (const keep of [50, 1]) {
    const store = await memoryStore(t, games);
    const slimmed = await store.slimGames({ keep, atMost: games.length, reviews });
    assert.equal(slimmed.length, games.length - keep);
    assert.deepEqual(savedCounts(store.state.games), { full: keep, summaries: games.length - keep });
    const after = derivedOutput(store.state.games, reviewStandIn(store.state.games, reviews), now);
    assert.deepEqual(differences(before, after), []);
    assert.equal(after.size, before.size);
    t.diagnostic(`${games.length} games, ${games.length - keep} of them summaries: ${after.size} derived items identical `
      + `(${trendMetrics.length} statistics × ${PERIODS.length} periods × ${choices.length} filter choices, plus Stats, Game history, Activity and Move quality).`);
  }
  // The comparison notices a difference when there is one: a summary with one review count moved.
  const store = await memoryStore(t, games);
  const altered = new Map(reviews);
  const victim = games.find(game => reviews.get(game.id).best > 0);
  altered.set(victim.id, { ...reviews.get(victim.id), best: reviews.get(victim.id).best - 1, miss: reviews.get(victim.id).miss + 1 });
  await store.slimGames({ keep: 1, atMost: games.length, reviews: altered });
  const changed = differences(before, derivedOutput(store.state.games, reviewStandIn(store.state.games, reviews), now));
  assert.ok(changed.includes('move quality totals') && changed.some(name => name.startsWith('trend miss ')));
  assert.ok(!changed.includes('stats') && !changed.some(name => name.startsWith('trend rating ')));
});

test('a record without summaries exports as version 1, one with legacy summaries as version 2, and both import whole', async t => {
  const games = makeArchive(30);
  const reviews = makeReviews(games, { method: LEGACY_METHOD });
  const store = await memoryStore(t, games);
  const versionOne = store.exportBackup();
  assert.equal(JSON.parse(versionOne).version, 1);
  assert.deepEqual(JSON.parse(versionOne).games, games);

  await store.slimGames({ keep: 25, atMost: 5, reviews });
  const versionTwo = store.exportBackup();
  const data = JSON.parse(versionTwo);
  assert.equal(data.version, 2);
  assert.deepEqual(data.games.map(game => 'moves' in game), [...Array(5).fill(false), ...Array(25).fill(true)]);
  assert.deepEqual(data.games.slice(5), games.slice(5));

  const restored = await memoryStore(t);
  await restored.replaceBackup(versionTwo);
  assert.deepEqual(restored.state.games, store.state.games);
  assert.equal(restored.exportBackup(), versionTwo);
  assert.deepEqual(getStats(restored.state), getStats({ games }));
  assert.deepEqual(validateBackup(versionTwo).games, (await prepareBackup(versionTwo)).games);
  assert.throws(() => restored.state.games[0].review.best++, TypeError);

  // The earlier format still imports, and a version 2 file need not hold a summary.
  await restored.replaceBackup(versionOne);
  assert.deepEqual(restored.state.games, games);
  await restored.replaceBackup(JSON.stringify({ ...JSON.parse(versionOne), version: 2 }));
  assert.equal(JSON.parse(restored.exportBackup()).version, 1);
  const fixture = await readFile(new URL('./fixtures/pocket-chess-1.2.0-backup.json', import.meta.url), 'utf8');
  await restored.replaceBackup(fixture);
  assert.deepEqual(JSON.parse(restored.exportBackup()), JSON.parse(fixture));
});

test('split summaries select version 4 and round-trip beside legacy counts, timed games and an unfinished position', async t => {
  const games = makeArchive(8);
  const [first, second] = games;
  const legacy = summarizeGame(first, makeReviews([first], { method: LEGACY_METHOD }).get(first.id));
  const split = summarizeGame({ ...second, activeMs: 3210, partialPlayTime: true },
    { method: QUALITY_VERSION, best: 1, great: 2, ok: 1, miss: 1, forced: 1 });
  assert.ok(legacy.review.good > 0);
  const active = { id: 'live', playerColor: 'w', level: first.level, moves: ['e2e4'], startedAt: 20, activeMs: 400 };
  const record = [legacy, split, ...games.slice(2)];
  const store = await memoryStore(t, record, active);
  const text = store.exportBackup();
  const data = JSON.parse(text);
  assert.deepEqual(data, { format: 'pocket-chess', version: 4, games: record, active });
  assert.deepEqual(validateBackup(text).games, record);
  await store.replaceBackup(await prepareBackup(text));
  assert.equal(store.exportBackup(), text);
  assert.deepEqual(store.state.games[0].review, legacy.review);
  assert.deepEqual(store.state.games[1].review, split.review);
  assert.deepEqual(store.state.active, active);
  // A timed backup containing only the legacy count shape still reads in version 3.
  await store.replaceBackup(JSON.stringify({ ...data, version: 3, games: [legacy] }));
  assert.deepEqual(JSON.parse(store.exportBackup()), { ...data, version: 3, games: [legacy] });
});

test('every problem with a summary in a backup is a plain sentence, and nothing is imported', async t => {
  const games = makeArchive(30);
  const reviews = makeReviews(games);
  const store = await memoryStore(t, games);
  await store.slimGames({ keep: 20, atMost: 10, reviews });
  const text = store.exportBackup();
  const edited = mutate => {
    const data = JSON.parse(text);
    mutate(data, data.games[0]);
    return JSON.stringify(data);
  };
  // games[2] is a mate given by Black (the player won), games[4] is the fixture's first fixed game.
  const index = kind => JSON.parse(text).games.findIndex(game => !game.moves && kind(game));
  const mate = index(game => game.reason === 'checkmate');
  const resigned = index(game => game.reason === 'resignation' && game.plies > 3);
  assert.ok(mate >= 0 && resigned >= 0);
  const subject = 'A game saved without moves in this backup';
  const unedited = ' Choose a backup file that has not been edited.';
  const cases = [
    [edited(data => { data.version = 1; }), 'A game in this backup has missing or unexpected details.' + unedited],
    [edited(data => { data.version = 5; }),
      'This backup uses a newer format than this version of Offline Chess can read. Update the app, then import it again.'],
    ...[2, 3].map(version => [edited(data => { data.version = version; }), subject + ' has an invalid move review.' + unedited]),
    [edited((_data, game) => { game.moves = undefined; delete game.plies; }), 'A game in this backup has missing or unexpected details.' + unedited],
    [edited((_data, game) => { game.note = 'kept'; }), 'A game in this backup has missing or unexpected details.' + unedited],
    [edited((_data, game) => { game.id = 'no spaces allowed'; }), subject + ' has an invalid ID.' + unedited],
    [edited((_data, game) => { game.playerColor = 'white'; }), subject + ' does not say whether you played White or Black.' + unedited],
    [edited((_data, game) => { game.startedAt = -1; }), subject + ' has an invalid start date.' + unedited],
    [edited((_data, game) => { game.level.rating = 9000; }), subject + ' has an invalid opponent.' + unedited],
    [edited((_data, game) => { game.endedAt = game.startedAt - 1; }), subject + ' has an invalid finish date.' + unedited],
    [edited((_data, game) => { game.plies = -1; }), subject + ' has an invalid number of moves.' + unedited],
    [edited((_data, game) => { game.plies = 1.5; }), subject + ' has an invalid number of moves.' + unedited],
    [edited((_data, game) => { game.plies = 12701; }), subject + ' has an invalid number of moves.' + unedited],
    [edited((_data, game) => { game.opening = []; }), subject + ' has an invalid first move.' + unedited],
    [edited((_data, game) => { game.opening = [...game.opening, 'a7a6', 'a2a3']; }), subject + ' has an invalid first move.' + unedited],
    [edited((_data, game) => { game.opening = game.opening.map(() => 'e9e4'); }), subject + ' has an invalid first move.' + unedited],
    [edited((_data, game) => { game.opening = game.opening.map(() => 'e2e5'); }), subject + ' has an illegal first move.' + unedited],
    [edited((_data, game) => { game.result = 'won'; }), subject + ' has a result that does not match how it ended.' + unedited],
    [edited((_data, game) => { game.reason = 'timeout'; }), subject + ' has a result that does not match how it ended.' + unedited],
    [edited(data => { data.games[resigned].result = 'win'; }), subject + ' has a result that does not match how it ended.' + unedited],
    // The side that made the last move gave mate, so the winner follows from the number of half-moves.
    [edited(data => { data.games[mate].result = data.games[mate].result === 'win' ? 'loss' : 'win'; }),
      subject + ' has a result that does not match how it ended.' + unedited],
    [edited(data => { data.games[mate].plies = 3; data.games[mate].review = { ...data.games[mate].review, best: 0, great: 0, ok: 0, miss: 0, forced: 0 }; }),
      subject + ' has a result that does not match how it ended.' + unedited],
    [edited(data => { Object.assign(data.games[resigned], { reason: 'repetition', result: 'draw', plies: 6 }); }),
      subject + ' has a result that does not match how it ended.' + unedited],
    [edited(data => { Object.assign(data.games[resigned], { reason: 'fifty-move', result: 'draw', plies: 98 }); }),
      subject + ' has a result that does not match how it ended.' + unedited],
    [edited((_data, game) => { delete game.review.method; }), subject + ' has an invalid move review.' + unedited],
    [edited((_data, game) => { game.review.method = 'two words'; }), subject + ' has an invalid move review.' + unedited],
    [edited((_data, game) => { game.review.best = -1; }), subject + ' has an invalid move review.' + unedited],
    [edited((_data, game) => { game.review.great = '4'; }), subject + ' has an invalid move review.' + unedited],
    [edited((_data, game) => { game.review.good = 0; }), subject + ' has an invalid move review.' + unedited],
    [edited((_data, game) => { delete game.review.ok; }), subject + ' has an invalid move review.' + unedited],
    [edited((_data, game) => { game.review.ok = 0.5; }), subject + ' has an invalid move review.' + unedited],
    [edited((_data, game) => { game.review.miss += 1; }), subject + ' has more reviewed moves than you played.' + unedited],
    [edited(data => { data.games.push(data.games.shift()); }), subject + ' comes after a game that has its moves.' + unedited],
    [edited(data => { data.games[1] = { ...data.games[0] }; }), 'This backup contains the same game twice.' + unedited],
    [edited(data => { data.active = data.games[0]; data.games.shift(); }),
      'The unfinished game in this backup has missing or unexpected details.' + unedited],
  ];
  for (const [file, problem] of cases) {
    const message = 'Could not import this backup. ' + problem;
    assert.throws(() => validateBackup(file), { message });
    await assert.rejects(prepareBackup(file), { message });
    await assert.rejects(store.replaceBackup(file), { message });
    assert.doesNotMatch(message, /Invalid move|JSON|Unexpected|undefined|[{}\[\]]/);
  }
  assert.equal(store.exportBackup(), text);
  // Fewer reviewed moves than moves played is a truthful record of an unfinished review.
  const unreviewed = edited((_data, game) => { Object.assign(game.review, { best: 0, great: 0, ok: 0, miss: 0, forced: 0 }); });
  assert.equal(validateBackup(unreviewed).games[0].review.best, 0);
});

test('the size and count caps still apply to a version 2 backup, and 100,000 summaries are checked quickly', async t => {
  const summary = index => ({
    id: 'summary-' + index, playerColor: index % 2 ? 'b' : 'w', level: { id: 'club', name: 'Club', rating: 1250 },
    startedAt: 1000 + index, plies: 40, opening: index % 2 ? ['e2e4', 'c7c5'] : ['d2d4'], result: 'loss', reason: 'resignation',
    endedAt: 2000 + index, review: { method: LEGACY_METHOD, best: 8, good: 7, miss: 4, forced: 1 },
  });
  const overfull = JSON.stringify({ format: 'pocket-chess', version: 2, active: null, games: Array.from({ length: 100001 }, (_, index) => summary(index)) });
  await assert.rejects(prepareBackup(overfull), /more than 100,000 games/);
  const full = JSON.stringify({ format: 'pocket-chess', version: 2, active: null, games: Array.from({ length: 100000 }, (_, index) => summary(index)) });
  const started = performance.now();
  const backup = await prepareBackup(full);
  const elapsed = performance.now() - started;
  assert.equal(backup.games.length, 100000);
  assert.deepEqual(savedCounts(backup.games), { full: 0, summaries: 100000 });
  assert.equal(getStats(backup).total, 100000);
  t.diagnostic(`100,000 summaries (${(full.length / 2 ** 20).toFixed(1)} MB) validated in ${Math.round(elapsed)} ms.`);
  await assert.rejects(prepareBackup(' '.repeat(50 * 1024 * 1024 + 1)), /larger than 50 MB/);
});

test('the limit defaults to all games, and the Settings readout counts games, summaries and their size', async t => {
  assert.equal(savedGamesLimit.defaultValue, 'all');
  assert.deepEqual(savedGamesLimit.options.map(([value]) => limitValue(value)), [25, 50, 100, 250, 500, 1000, Infinity]);
  // Node has no stored preference, as on a new install.
  assert.equal(readLimit(), Infinity);

  const games = makeArchive(60);
  const reviews = makeReviews(games);
  assert.equal(savedGamesLine([]), 'No finished games saved yet.');
  assert.equal(savedGamesLine(games.slice(0, 1)), '1 game with moves');
  assert.equal(savedGamesLine(games), '60 games with moves');
  assert.deepEqual([25, 50, 59, 60, 100, Infinity].map(limit => gamesOverLimit(games, limit)), [35, 10, 1, 0, 0, 0]);

  const store = await memoryStore(t, games);
  await store.slimGames({ keep: 49, atMost: 11, reviews });
  const record = store.state.games;
  assert.equal(gamesOverLimit(record, 25), 24);
  const bytes = record.reduce((sum, game) => sum + JSON.stringify(game).length, 0);
  assert.equal(recordBytes(record), bytes);
  // While the saved analysis is being measured the line gives the counts alone. Then it gives
  // the games and the analysis together, or the games alone if the analysis could not be read.
  assert.equal(savedGamesLine(record), '49 games with moves, 11 summaries');
  assert.equal(savedGamesLine(record, null), '49 games with moves, 11 summaries · ' + approximateSize(bytes));
  assert.equal(savedGamesLine(record, 0), '49 games with moves, 11 summaries · ' + approximateSize(bytes));
  assert.equal(savedGamesLine(record, 150000), '49 games with moves, 11 summaries · ' + approximateSize(bytes + 150000) + ' with move analysis');
  await store.slimGames({ keep: 48, single: true, reviews });
  assert.match(savedGamesLine(store.state.games.slice(0, 13), null), /^1 game with moves, 12 summaries · about 4 KB$/);

  assert.equal(approximateSize(0), 'under 1 KB');
  assert.equal(approximateSize(1023), 'under 1 KB');
  assert.equal(approximateSize(1024), 'about 1 KB');
  assert.equal(approximateSize(59 * 1024 + 600), 'about 60 KB');
  assert.equal(approximateSize(1024 * 1024 - 1), 'about 1,024 KB');
  assert.equal(approximateSize(1024 * 1024), 'about 1.0 MB');
  assert.equal(approximateSize(3.26 * 1024 * 1024), 'about 3.3 MB');
});
