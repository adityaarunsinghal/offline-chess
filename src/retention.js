// Saved games: how many finished games keep their moves on this device. An older game
// becomes a summary, which holds its result and review totals without its move list.
// The limit is a device preference, kept apart from the game record and its backups.
import { isSummary, playerMoveCount, REVIEW_KINDS, savedCounts } from './model.js';
import { readPreference, savePreference } from './play-settings.js';

export const savedGamesLimit = {
  key: 'saved-games-limit',
  label: 'Keep moves for',
  defaultValue: '50',
  options: [
    ['25', 'Newest 25 games'], ['50', 'Newest 50 games'], ['100', 'Newest 100 games'], ['250', 'Newest 250 games'],
    ['500', 'Newest 500 games'], ['1000', 'Newest 1,000 games'], ['all', 'All games'],
  ],
};
// The same legacy prefix play-settings.js writes under.
const STORAGE_KEY = 'pocket-chess-' + savedGamesLimit.key;
const wholeNumber = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });

/** How many games a choice keeps moves for. "All games" is no limit. */
export function limitValue(choice) {
  return choice === 'all' ? Infinity : Number(choice);
}

export function readLimit() {
  return limitValue(readPreference(savedGamesLimit));
}

/** How many games would lose their moves if only the newest `limit` kept them. */
export function gamesOverLimit(games, limit) {
  return Math.max(0, savedCounts(games).full - limit);
}

function count(value, singular, plural = singular + 's') {
  return wholeNumber.format(value) + ' ' + (value === 1 ? singular : plural);
}

const recordSizes = new WeakMap();

/** About how many bytes the finished games take, measured as the text of each stored record. */
export function recordBytes(games) {
  let bytes = 0;
  for (const game of games) {
    let size = recordSizes.get(game);
    if (size === undefined) {
      size = JSON.stringify(game).length;
      recordSizes.set(game, size);
    }
    bytes += size;
  }
  return bytes;
}

/** A size in words. The figure is an estimate from the stored text, so it says "about". */
export function approximateSize(bytes) {
  if (bytes < 1024) return 'under 1 KB';
  if (bytes < 1024 * 1024) return 'about ' + wholeNumber.format(Math.round(bytes / 1024)) + ' KB';
  return 'about ' + new Intl.NumberFormat(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(bytes / 1024 / 1024) + ' MB';
}

/**
 * The one-line readout in Settings. `reviewBytes` is the size of the saved move analysis:
 * a number once measured, null when it could not be measured, in which case the figure
 * covers the games alone, and undefined while it is being measured, when no size is shown.
 */
export function savedGamesLine(games, reviewBytes) {
  const { full, summaries } = savedCounts(games);
  if (!full && !summaries) return 'No finished games saved yet.';
  const parts = [count(full, 'game') + ' with moves'];
  if (summaries) parts.push(count(summaries, 'summary', 'summaries'));
  const counted = parts.join(', ');
  if (reviewBytes === undefined) return counted;
  return counted + ' · ' + approximateSize(recordBytes(games) + (reviewBytes ?? 0)) + (reviewBytes ? ' with move analysis' : '');
}

// "Newest 50 games" reads as "the newest 50 games" inside a sentence.
function limitPhrase(choice) {
  const label = savedGamesLimit.options.find(([value]) => value === choice)[1];
  return 'the ' + label[0].toLowerCase() + label.slice(1);
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(className, label, onClick) {
  const node = element('button', className, label);
  node.type = 'button';
  node.addEventListener('click', onClick);
  return node;
}

/**
 * Applies the limit and owns the Settings block and the question asked before more than
 * one game loses its moves. One game over the limit is handled without asking: the normal
 * case, where a game finishes and the oldest game with moves becomes a summary. Anything
 * larger waits for the player's answer, however it arose.
 *
 * `openDialog`, `openSettings`, `exportBackup(report)` and `showNotice` are the page's own.
 * `quality` is the move review store, whose saved counts go into each summary.
 */
export function createRetention({ dialog, dialogBody, getStore, quality, openDialog, openSettings, exportBackup, showNotice }) {
  let queue = Promise.resolve();
  let question = null;
  let block = null;
  // Undefined until the saved analysis has been measured, null if it could not be.
  let reviewBytes;
  let measured = -1;
  let seenArchive = -1;
  let sessionOnly = false;

  const games = () => getStore().state.games;
  const asking = () => Boolean(question) && dialog.open && dialog.dataset.kind === 'retention';

  // One step at a time in this tab. Across tabs, each step is a single transaction that
  // looks at the record again before it changes anything.
  function inTurn(task) {
    const run = queue.then(task);
    queue = run.catch(() => {});
    return run;
  }

  function limitWasChosen() {
    try { return localStorage.getItem(STORAGE_KEY) !== null; } catch { return false; }
  }

  // The oldest games with moves that are over the limit, oldest first.
  function gamesToSlim(keep, atMost) {
    const full = games().filter(game => !isSummary(game));
    return full.slice(0, Math.max(0, Math.min(full.length - keep, atMost)));
  }

  async function slim({ keep, atMost, single = false }) {
    const candidates = gamesToSlim(keep, atMost);
    if (!candidates.length) return [];
    // Read from the device, not from this tab's view, so a review made in another tab counts.
    const counts = await quality.reviewCounts(candidates);
    const reviews = new Map(candidates.map((game, index) => [game.id, { game, ...counts[index] }]));
    const slimmed = await getStore().slimGames({ keep, atMost, single, reviews });
    // Each summary now carries its counts, so the per-move results can go. If this is
    // interrupted, the review store removes them the next time it opens.
    if (slimmed.length) quality.forget(slimmed).catch(() => {});
    return slimmed;
  }

  function slimOne() {
    return inTurn(async () => {
      const keep = readLimit();
      if (gamesOverLimit(games(), keep) !== 1) return;
      // A failure leaves the game as it is. The next finished game or launch tries again.
      await slim({ keep, atMost: 1, single: true }).catch(() => {});
    });
  }

  /**
   * Looks at the record against the limit. `situation` says why the player would be asked:
   * 'launch', 'import', 'setting' or 'pending'. Without one, only the single automatic step runs.
   */
  function check(situation) {
    if (!getStore()) return;
    refreshBlock();
    if (asking()) return void refreshQuestion();
    const over = gamesOverLimit(games(), readLimit());
    if (over === 1) void slimOne();
    else if (over > 1 && situation && (situation !== 'launch' || !dialog.open)) ask(situation);
  }

  const totalReviewed = review => REVIEW_KINDS.reduce((sum, kind) => sum + review[kind], 0);

  function describe(situation, choice, full) {
    const phrase = limitPhrase(choice);
    const withMoves = count(full, 'game') + ' with moves.';
    if (situation === 'setting') return 'You chose to keep moves for ' + phrase + '. This device has ' + withMoves;
    if (situation === 'import') return 'Settings keeps moves for ' + phrase + '. The imported backup has ' + withMoves;
    // After an update, the limit is new to a player who has never opened this setting.
    const keeper = situation === 'launch' && !limitWasChosen() ? 'Offline Chess now keeps' : 'Settings keeps';
    return keeper + ' moves for ' + phrase + '. This device has ' + withMoves;
  }

  // `fromSettings` returns the player to Settings once they have answered.
  function ask(situation, choice = readPreference(savedGamesLimit), fromSettings = false) {
    const lead = element('p', 'retention-lead');
    lead.id = 'retention-lead';
    const context = element('p', 'dialog-copy');
    const effect = element('p', 'dialog-copy', 'Your rating, record and Trends stay the same. '
      + 'These games can no longer be replayed or exported as PGN, and this cannot be undone on this device.');
    const unreviewed = element('p', 'dialog-copy');
    unreviewed.hidden = true;
    const status = element('p', 'retention-status');
    status.setAttribute('role', 'status');
    const controls = [
      button('button', 'Export a backup first', () => exportBackup(text => { status.textContent = text; })),
      button('button', 'Set limit to All games', keepAll),
      button('button primary', '', apply),
    ];
    const actions = element('div', 'retention-actions');
    actions.append(...controls);
    const later = element('p', 'field-note', situation === 'setting'
      ? 'Close this to keep your earlier setting.'
      : 'Close this to decide later. Nothing changes until you choose.');
    const root = element('div', 'retention-question');
    root.append(lead, context, effect, unreviewed, actions, status, later);
    question = { situation, choice, fromSettings, lead, context, unreviewed, status, controls, count: 0, busy: false };
    openDialog('Saved games limit', 'retention');
    dialogBody.replaceChildren(root);
    dialog.setAttribute('aria-describedby', lead.id);
    refreshQuestion();
    // The safe choice comes first, so Enter on a freshly opened question never removes moves.
    controls[0].focus({ preventScroll: true });
  }

  // The record or the setting can change while the question is open, in this tab or another.
  function refreshQuestion() {
    if (!asking() || question.busy) return;
    const { situation, choice, lead, context, unreviewed, controls } = question;
    if (situation !== 'setting' && readPreference(savedGamesLimit) !== choice) question.choice = readPreference(savedGamesLimit);
    const keep = limitValue(question.choice);
    const over = gamesOverLimit(games(), keep);
    if (over <= 1) {
      // Nothing is left to ask, so a chosen setting can take effect as it would have without
      // a question. One remaining game is handled like any other finished game.
      if (situation === 'setting') save(question.choice);
      finish('');
      check();
      return;
    }
    question.count = over;
    lead.textContent = count(over, 'older game') + ' will lose their moves.';
    context.textContent = describe(situation, question.choice, savedCounts(games()).full);
    controls[2].textContent = 'Remove moves from ' + count(over, 'game');
    const candidates = gamesToSlim(keep, over);
    quality.reviewCounts(candidates).then(counts => {
      if (!asking() || question.count !== over) return;
      const partial = counts.filter((review, index) => totalReviewed(review) < playerMoveCount(candidates[index])).length;
      unreviewed.hidden = !partial;
      unreviewed.textContent = partial ? count(partial, 'of them is', 'of them are')
        + ' not fully analyzed yet. To keep their review totals, close this and let Stats finish its analysis first.' : '';
    }).catch(() => { unreviewed.hidden = true; });
  }

  function setBusy(busy) {
    question.busy = busy;
    for (const control of question.controls) control.disabled = busy;
  }

  // Leave the question, and go back to Settings when that is where it was asked.
  function finish(notice) {
    const stillOpen = asking();
    const { fromSettings } = question;
    question = null;
    if (stillOpen && fromSettings) {
      openSettings();
      document.getElementById(savedGamesLimit.key)?.focus({ preventScroll: true });
      if (notice) block?.note(notice);
    } else {
      // The player may have closed the question while the moves were being removed.
      if (stillOpen) dialog.close();
      if (notice) showNotice(notice);
    }
  }

  function save(choice) {
    sessionOnly = !savePreference(savedGamesLimit, choice);
  }

  function keepAll() {
    save('all');
    finish('Limit set to All games. No moves were removed.');
  }

  async function apply() {
    const { choice, count: confirmed, status } = question;
    const keep = limitValue(choice);
    setBusy(true);
    status.textContent = 'Removing moves from ' + count(confirmed, 'game') + '…';
    let slimmed = [];
    let failure = false;
    try {
      // Never more games than the number this question showed.
      slimmed = await inTurn(() => slim({ keep, atMost: confirmed }));
    } catch {
      failure = true;
    }
    if (!question) return;
    const removed = slimmed.length ? count(slimmed.length, 'game is', 'games are') + ' now saved without moves.' : '';
    if (gamesOverLimit(games(), keep) > 1 && asking()) {
      // Games were finished or imported in another tab meanwhile, or nothing could be removed.
      // Ask again with the number as it is now.
      setBusy(false);
      status.textContent = failure ? 'Could not remove the moves, so nothing was changed. Try again.'
        : (removed + ' The saved games changed meanwhile. Check the number above, then choose again.').trim();
      refreshQuestion();
      return;
    }
    // The setting is saved only after the record has changed, so stopping halfway never
    // leaves a lower limit behind with nothing applied.
    if (!failure && choice !== readPreference(savedGamesLimit)) save(choice);
    finish(removed);
    check();
  }

  function measureReviews() {
    const archive = getStore().state.archiveRevision;
    if (measured === archive) return;
    measured = archive;
    quality.storageUse().then(use => use.bytes, () => null).then(bytes => {
      if (measured !== archive) return;
      reviewBytes = bytes;
      refreshBlock(false);
    });
  }

  function refreshBlock(measure = true) {
    if (!block?.root.isConnected) return;
    const choice = readPreference(savedGamesLimit);
    if (block.select.value !== choice) block.select.value = choice;
    block.size.textContent = savedGamesLine(games(), reviewBytes);
    const over = gamesOverLimit(games(), limitValue(choice));
    block.pending.hidden = over <= 1;
    block.pendingText.textContent = over > 1 ? count(over, 'game') + ' beyond this limit still have their moves.' : '';
    block.storage.hidden = !sessionOnly;
    if (measure) measureReviews();
  }

  /** The Saved games block for Settings. */
  function settingsBlock() {
    const root = element('section', 'saved-games');
    root.setAttribute('aria-labelledby', 'saved-games-title');
    const heading = element('h3', null, 'Saved games');
    heading.id = 'saved-games-title';
    const label = element('label', 'field-label', savedGamesLimit.label);
    label.htmlFor = savedGamesLimit.key;
    const select = element('select');
    select.id = savedGamesLimit.key;
    for (const [value, name] of savedGamesLimit.options) {
      const option = element('option', null, name);
      option.value = value;
      select.append(option);
    }
    const size = element('p', 'field-note saved-games-size');
    size.id = 'saved-games-size';
    const explanation = element('p', 'field-note',
      'Once you reach the limit, finishing another game removes the oldest saved move list. Its result, rating and review totals stay. '
      + 'To keep the moves for replay or PGN export, back them up first.');
    explanation.id = 'saved-games-explanation';
    select.setAttribute('aria-describedby', size.id + ' ' + explanation.id);
    const pending = element('div', 'saved-games-pending');
    const pendingText = element('p', 'field-note');
    pending.append(pendingText, button('button small', 'Choose what to do', () => ask('pending', undefined, true)));
    const storage = element('p', 'dialog-error', 'This preference will last until you close the app. Device storage is unavailable.');
    storage.setAttribute('role', 'alert');
    const result = element('p', 'field-note saved-games-result');
    result.setAttribute('role', 'status');
    select.addEventListener('change', () => {
      result.textContent = '';
      const choice = select.value;
      // More than one game would lose its moves: nothing is saved until the player says so.
      if (gamesOverLimit(games(), limitValue(choice)) > 1) return void ask('setting', choice, true);
      save(choice);
      check();
    });
    root.append(heading, label, select, size, explanation, pending, storage, result);
    block = { root, select, size, pending, pendingText, storage, note: text => { result.textContent = text; } };
    select.value = readPreference(savedGamesLimit);
    // The counts show at once. The size follows when the saved analysis has been measured.
    reviewBytes = undefined;
    measured = -1;
    queueMicrotask(() => refreshBlock());
    return root;
  }

  /** Begin watching the record. Call once, when the store is open. */
  function start() {
    const store = getStore();
    seenArchive = store.state.archiveRevision;
    store.subscribe(state => {
      if (state.archiveRevision === seenArchive) return;
      seenArchive = state.archiveRevision;
      check();
    });
    // Another tab changed the setting.
    window.addEventListener('storage', event => {
      if (event.key === null || event.key === STORAGE_KEY) check();
    });
    dialog.addEventListener('close', () => {
      // Closed without an answer. A close event can arrive after another dialog has opened.
      if (dialog.open || !question || question.busy) return;
      const { situation } = question;
      question = null;
      showNotice(situation === 'setting' ? 'Saved games limit unchanged.' : 'No moves were removed. You can choose again in Settings.');
    });
    check('launch');
  }

  return { start, check, settingsBlock };
}
