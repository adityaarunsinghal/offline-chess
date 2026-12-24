import { playerMoveCount } from './model.js';

const categories = [['best', 'Best'], ['great', 'Great'], ['ok', 'OK'], ['miss', 'Misses'], ['good', 'Good (older)']];
export const moveRatings = { best: 'Best move', great: 'Great move', ok: 'OK move', miss: 'Miss', forced: 'Forced move' };
const percent = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 });

function element(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function updateText(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

function hasPlayerMove(record) {
  return playerMoveCount(record) > 0;
}

function coverageText(summary, record) {
  const { analyzed, total, pending, forced, status, unavailable } = summary;
  if (!total) {
    if (record && hasPlayerMove(record)) return 'This game is no longer in your archive.';
    return record ? 'You made no moves in this game.' : 'Finish a game with a move of your own to see your results.';
  }
  const coverage = analyzed + ' / ' + total + ' of your moves analyzed';
  const notes = [];
  if (pending) {
    if (status === 'loading') notes.push('Loading saved analysis');
    else if (status === 'running') notes.push('Analyzing while Stats is open');
    else if (status === 'paused') notes.push('Analysis paused');
    notes.push(pending + ' pending');
  }
  // A game saved without its moves keeps the counts it had. The rest of its moves stay unrated.
  if (unavailable) notes.push(unavailable + ' cannot be analyzed in games saved without moves');
  if (forced) notes.push(forced + (forced === 1 ? ' forced move excluded' : ' forced moves excluded'));
  return [coverage, ...notes].join(' · ');
}

// Keep the disclosure, retry control and tally in place while worker results arrive.
export function renderQualitySummary(container, quality, record) {
  const perGame = Boolean(record);
  const title = element(perGame ? 'h3' : 'h2', 'pc-quality-heading', 'Move quality');
  const metrics = element('dl', 'pc-quality-metrics');
  const cells = categories.map(([category, label]) => {
    const cell = element('div', 'pc-quality-metric pc-quality-' + category);
    const value = element('dd', 'pc-quality-value');
    const count = element('strong', 'pc-quality-count');
    const share = element('span', 'pc-quality-share');
    value.append(count, share);
    cell.append(element('dt', 'pc-quality-label', label), value);
    if (category !== 'good') metrics.append(cell);
    return { category, cell, count, share };
  });
  const coverage = element('p', 'pc-quality-coverage');
  const warning = element('p', 'pc-quality-warning');
  warning.setAttribute('role', 'status');
  const retry = element('button', 'button small pc-quality-retry', 'Retry analysis');
  retry.type = 'button';
  retry.addEventListener('click', () => quality.retry());

  const method = element('details', 'pc-quality-method');
  const methodTitle = element('summary', 'pc-quality-method-title', 'How moves are rated');
  const methodCopy = element('p', 'pc-quality-method-copy',
    'Your legal moves are compared at the same depth. Close calls and possible misses get a deeper look when time allows. Best is the highest-rated move, including ties.');
  const thresholds = element('p', 'pc-quality-method-copy',
    'Great gives up less than 3 percentage points of estimated winning chance. OK gives up 3 to under 10 points. A Miss gives up 10 or more points, misses a forced mate, or allows an avoidable mate. If only the number of moves until mate changes, the move is Great.');
  const exclusions = element('p', 'pc-quality-method-copy', perGame
    ? 'Only your moves with at least two legal options count.'
    : 'Percentages count analyzed moves where you had a choice.');
  const earlier = element('p', 'pc-quality-method-copy');
  const legacy = element('p', 'pc-quality-method-copy', 'Good is a rating from before Great and OK were introduced.'
    + (perGame ? '' : ' Those moves count toward the total used for every percentage here.'));
  method.append(methodTitle, methodCopy, thresholds, exclusions, legacy, earlier);
  container.append(title, metrics, coverage, warning, retry, method);

  function update() {
    const summary = quality.summary(record);
    for (const { category, cell, count, share } of cells) {
      if (category === 'good') {
        if (!summary.good) { cell.remove(); continue; }
        if (!cell.parentNode) metrics.append(cell);
      }
      updateText(count, summary.analyzed ? String(summary[category]) : '—');
      updateText(share, !perGame && summary.decisions ? ' ' + percent.format(summary[category] / summary.decisions) : '');
    }
    updateText(coverage, coverageText(summary, record));
    legacy.hidden = !summary.good;
    updateText(earlier, summary.earlier ? summary.earlier + (summary.earlier === 1 ? ' of these moves was' : ' of these moves were')
      + ' rated by an earlier version of this method, in games saved without moves, and cannot be rated again.' : '');
    earlier.hidden = !summary.earlier;
    updateText(warning, summary.warning || (summary.status === 'error' ? 'Analysis was interrupted.' : ''));
    retry.hidden = warning.hidden = !warning.textContent;
  }
  update();
  return update;
}

export function renderSelectedMoveQuality(container, quality, record, move, result, explanation) {
  let text = 'Select one of your moves.';
  let category = '';
  if (move && move.color !== record.playerColor) text = 'Opponent’s move';
  else if (!hasPlayerMove(record)) text = '';
  else if (move) {
    if (result) {
      category = result.category;
      text = moveRatings[category];
      if (category === 'miss' && explanation) text += ' · ' + explanation;
      else if ((category === 'great' || category === 'ok') && result.bestSan) text += ' · Consider ' + result.bestSan;
      else if (category === 'forced') text += ' · Only legal move';
    } else {
      const summary = quality.summary(record);
      if (summary.status === 'error') text = 'Your move · Analysis interrupted';
      else if (!summary.total) text = 'Your move · Game removed from archive';
      else text = 'Your move · Analysis pending';
    }
  }
  container.hidden = !text;
  container.dataset.rating = category;
  updateText(container, text);
}
