import { Chess } from 'chess.js';
import { gamePgn, getStats, openingMoves, replayGame } from './model.js';
import { animateMove, stopBoardMotion, trackBoardEffect } from './motion.js';
import { moveRatings, renderQualitySummary, renderSelectedMoveQuality } from './quality-view.js';
import { getMoveAnimationMs, moveAnimation, readPreference, savePreference, storageKey } from './play-settings.js';
import { capturedPieceFigure, pieceNames } from './pieces.js';
import { buildMissReview } from './miss-review.js';

const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
export const periodOptions = [['7', '7 days'], ['30', '30 days'], ['all', 'All time']];
const activityPeriod = { key: 'activity-period', options: periodOptions, defaultValue: '7' };
export const periodDays = value => value === 'all' ? null : Number(value);
const resultNames = { win: 'Win', draw: 'Draw', loss: 'Loss' };
const reasonNames = {
  checkmate: 'Checkmate', resignation: 'Resignation', stalemate: 'Stalemate',
  repetition: 'Threefold repetition', 'insufficient-material': 'Insufficient material',
  'fifty-move': 'Fifty-move rule',
};

function element(tag, className, label) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (label !== undefined) node.textContent = label;
  return node;
}

function button(className, label, onClick) {
  const node = element('button', className, label);
  node.type = 'button';
  node.addEventListener('click', onClick);
  return node;
}

function countLabel(count, singular, plural = singular + 's') {
  return count + ' ' + (count === 1 ? singular : plural);
}

// A focused control that becomes disabled drops keyboard focus to the page, and key presses
// stop reaching the view. Pass focus to the nearest control that stays enabled first.
export function setDisabledStates(controls, disabled, fallback) {
  controls.forEach((control, index) => { if (!disabled[index]) control.disabled = false; });
  controls.forEach((control, index) => {
    if (!disabled[index] || control.disabled) return;
    if (document.activeElement === control) {
      const staying = controls.map((_, position) => position).filter(position => !disabled[position]);
      staying.sort((a, b) => Math.abs(a - index) - Math.abs(b - index));
      (controls[staying[0]] ?? fallback)?.focus({ preventScroll: true });
    }
    control.disabled = true;
  });
}

const percent = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 });

function gamesInPeriod(games, days, now) {
  if (days === null) return games;
  // Build each bound from calendar parts. Shifting a midnight Date keeps its clock time,
  // which is 01:00 on a day whose midnight a daylight-saving change skips.
  const today = new Date(now);
  const year = today.getFullYear(), month = today.getMonth(), day = today.getDate();
  const start = new Date(year, month, day - days + 1).getTime();
  const end = new Date(year, month, day + 1).getTime();
  return games.filter(game => game.endedAt >= start && game.endedAt < end);
}

function repeatedOpenings(games) {
  const groups = new Map();
  for (const game of games) {
    // A summary keeps these opening moves, so older games count here like any other.
    const moves = openingMoves(game);
    if (!moves) continue;
    const key = moves.join(' ');
    let group = groups.get(key);
    if (!group) {
      group = { moves, color: game.playerColor, total: 0, points: 0 };
      groups.set(key, group);
    }
    group.total++;
    group.points += game.result === 'win' ? 1 : game.result === 'draw' ? 0.5 : 0;
  }
  return [...groups.values()]
    .filter(group => group.total >= 2)
    .sort((a, b) => b.total - a.total || a.moves.join(' ').localeCompare(b.moves.join(' ')))
    .slice(0, 3)
    .map(group => ({
      line: '1. ' + replayGame(group).history().join(' '),
      color: group.color, total: group.total, scoreRate: group.points / group.total,
    }));
}

export function summarizeActivity(games, days = 7, now = Date.now()) {
  const selected = gamesInPeriod(games, days, now);
  const { total, wins, draws, losses, scoreRate } = getStats({ games: selected });
  const activeDates = new Set();
  const weekdayCounts = weekdays.map(() => 0);
  for (const game of selected) {
    const finish = new Date(game.endedAt);
    activeDates.add(finish.toDateString());
    weekdayCounts[(finish.getDay() + 6) % 7]++;
  }
  return {
    total, wins, draws, losses, scoreRate, activeDays: activeDates.size,
    weekdayCounts, openings: repeatedOpenings(selected),
  };
}

function resultSection(stats) {
  const section = element('section', 'pc-activity-results');
  const metrics = element('dl', 'pc-activity-metrics');
  for (const [label, value] of [['Games', stats.total], ['Active days', stats.activeDays], ['Score', percent.format(stats.scoreRate)]]) {
    const metric = element('div');
    metric.append(element('dt', null, label), element('dd', null, value));
    metrics.append(metric);
  }
  const bar = element('div', 'pc-result-bar');
  bar.setAttribute('aria-hidden', 'true');
  const legend = element('p', 'pc-result-legend');
  for (const [kind, count] of [['win', stats.wins], ['draw', stats.draws], ['loss', stats.losses]]) {
    if (count) {
      const segment = element('span', 'pc-result-' + kind);
      segment.style.flexGrow = count;
      bar.append(segment);
    }
    legend.append(element('span', 'pc-result-' + kind, countLabel(count, kind, kind === 'loss' ? 'losses' : kind + 's')));
  }
  section.append(metrics, bar, legend, element('p', 'pc-insights-note', 'Score counts one point for a win and half for a draw, divided by games played.'));
  return section;
}

function weekdaySection(counts) {
  const section = element('section', 'pc-activity-section');
  const chart = element('ul', 'pc-weekdays');
  const max = Math.max(...counts);
  weekdays.forEach((day, index) => {
    const count = counts[index];
    const item = element('li');
    item.setAttribute('aria-label', day + ', ' + countLabel(count, 'game'));
    const well = element('div', 'pc-weekday-well');
    const bar = element('span', 'pc-weekday-bar');
    bar.style.height = (count / max * 100) + '%';
    well.append(bar);
    item.append(element('span', 'pc-weekday-count', count), well, element('span', null, day.slice(0, 3)));
    chart.append(item);
  });
  section.append(element('h3', 'pc-insights-heading', 'Games by weekday'), chart);
  return section;
}

function openingSection(openings) {
  const section = element('section', 'pc-activity-section');
  section.append(element('h3', 'pc-insights-heading', 'Frequent openings'),
    element('p', 'pc-insights-note', 'Your most-played first moves and replies, each seen in at least two games.'));
  const list = element('ul', 'pc-opening-list');
  for (const opening of openings) {
    const row = element('li');
    const line = element('div');
    line.append(element('strong', null, opening.line), element('small', null, 'As ' + (opening.color === 'w' ? 'White' : 'Black')));
    const games = element('div', 'pc-opening-score');
    games.append(element('strong', null, percent.format(opening.scoreRate) + ' score'), element('small', null, countLabel(opening.total, 'game')));
    row.append(line, games);
    list.append(row);
  }
  section.append(list);
  return section;
}

export function renderActivity(container, state) {
  const root = element('div', 'pc-insights pc-activity');
  const picker = element('div', 'pc-period-picker');
  picker.setAttribute('role', 'group');
  picker.setAttribute('aria-label', 'Activity period');
  const content = element('div', 'pc-activity-content');
  let period = readPreference(activityPeriod);
  function show() {
    const stats = summarizeActivity(state.games, periodDays(period));
    controls.forEach(([value, control]) => control.setAttribute('aria-pressed', String(value === period)));
    if (!stats.total) {
      const empty = element('div', 'pc-activity-empty');
      const anyGames = state.games.length > 0;
      empty.append(element('h3', 'pc-insights-heading', anyGames ? 'No games in this period' : 'No completed games yet'),
        element('p', 'pc-insights-note', anyGames ? 'Choose a longer period to see earlier games.' : 'Finish a game to see your results here.'));
      content.replaceChildren(empty);
      return;
    }
    content.replaceChildren(resultSection(stats), weekdaySection(stats.weekdayCounts));
    if (stats.openings.length) content.append(openingSection(stats.openings));
  }
  const controls = periodOptions.map(([value, label]) => {
    const control = button('pc-period-control', label, () => {
      period = value;
      savePreference(activityPeriod, period);
      show();
    });
    picker.append(control);
    return [value, control];
  });
  root.append(picker, element('p', 'pc-insights-note pc-period-scope', 'Completed practice games, grouped by local finish date.'), content);
  container.replaceChildren(root);
  show();
  return nextState => {
    state = nextState;
    show();
  };
}

function turnLabel(color) {
  return color === 'w' ? 'White' : 'Black';
}

function moveLabel(index, move) {
  return Math.floor(index / 2 + 1) + (move.color === 'w' ? '. ' : '… ') + move.san;
}

function paintBoard(board, position, move, playerColor, description, pieceUrl) {
  const rows = position.board();
  const squares = [];
  const pieceList = { w: [], b: [] };
  for (let row = 0; row < 8; row++) {
    for (let column = 0; column < 8; column++) {
      const r = playerColor === 'w' ? row : 7 - row;
      const c = playerColor === 'w' ? column : 7 - column;
      const square = String.fromCharCode(97 + c) + (8 - r);
      const cell = element('span', 'pc-replay-square ' + ((r + c) % 2 ? 'pc-dark-square' : 'pc-light-square'));
      cell.dataset.square = square;
      if (square === move?.from || square === move?.to) cell.classList.add('pc-last-move');
      const piece = rows[r][c];
      if (piece) {
        const img = element('img', 'pc-replay-piece');
        img.src = pieceUrl(piece.color, piece.type);
        img.alt = '';
        img.draggable = false;
        cell.append(img);
        pieceList[piece.color].push(pieceNames[piece.type] + ' ' + square);
      }
      if (column === 0) cell.append(element('span', 'pc-rank', square[1]));
      if (row === 7) cell.append(element('span', 'pc-file', square[0]));
      squares.push(cell);
    }
  }
  board.replaceChildren(...squares);
  board.setAttribute('aria-label', description + '. White pieces: ' + pieceList.w.join(', ') + '. Black pieces: ' + pieceList.b.join(', ') + '.');
}

function exportPgn(record, control, status) {
  const filename = 'offline-chess-' + record.id + '.pgn';
  const type = 'application/x-chess-pgn';
  let onNativeResult;
  try {
    const text = gamePgn(record) + '\n';
    if (window.PocketChessAndroid?.saveFile) {
      onNativeResult = event => {
        control.disabled = false;
        const result = event.detail?.status;
        status.textContent = result === 'saved' ? 'PGN saved.' : result === 'cancelled' ? 'Save cancelled.' : 'Could not save the PGN. Try again.';
      };
      window.addEventListener('pocketchess-export', onNativeResult, { once: true });
      control.disabled = true;
      status.textContent = 'Choose where to save your PGN.';
      window.PocketChessAndroid.saveFile(filename, type, text);
      return;
    }
    const url = URL.createObjectURL(new Blob([text], { type }));
    const link = element('a');
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    status.textContent = 'PGN download started.';
  } catch {
    if (onNativeResult) window.removeEventListener('pocketchess-export', onNativeResult);
    control.disabled = false;
    status.textContent = 'Could not export the PGN. Try again.';
  }
}

function classicPiece(color, type) {
  return import.meta.env.BASE_URL + 'pieces/classic/' + color + type + '.svg';
}

// The score sheet shows the short label. Assistive technology hears the longer description.
const ratingLabels = { best: 'Best', great: 'Great', ok: 'OK', miss: 'Miss', forced: 'Forced', pending: '···' };
const ratingDescriptions = { ...moveRatings, pending: 'Not analyzed yet' };
let replayCount = 0;

export function renderReplay(container, record, pieceUrl = classicPiece, quality) {
  const finalPosition = replayGame(record);
  const moves = finalPosition.history({ verbose: true });
  const startingFen = moves[0]?.before ?? finalPosition.fen();
  const root = element('div', 'pc-insights pc-replay');
  const outcome = resultNames[record.result] + ' · ' + reasonNames[record.reason];
  const intro = element('p', 'pc-insights-note pc-replay-intro', outcome + ' · ' + turnLabel(record.playerColor) + ' against ' + record.level.name);
  const board = element('div', 'pc-replay-board');
  board.setAttribute('role', 'img');
  board.setAttribute('aria-description', 'Use the left and right arrow keys to step through the game.');
  board.tabIndex = 0;
  const positionLabel = element('div', 'pc-replay-caption');
  positionLabel.setAttribute('aria-live', 'polite');
  const selectedQuality = quality ? element('p', 'pc-selected-quality') : null;
  if (selectedQuality) selectedQuality.setAttribute('aria-live', 'polite');
  const controls = element('div', 'pc-replay-controls');
  let current = 0;
  const start = button('pc-step-control', 'Start', () => seek(0));
  const prev = button('pc-step-control', 'Previous', () => seek(current - 1));
  const next = button('pc-step-control', 'Next', () => seek(current + 1));
  // Review opens on Next whether or not the analysis has found a miss yet. Without this the
  // first enabled control is Next miss once one is known, so the starting point depended on timing.
  next.autofocus = true;
  const end = button('pc-step-control', 'End', () => seek(moves.length));
  controls.append(start, prev, next, end);

  const notation = element('div', 'pc-notation');
  notation.setAttribute('role', 'group');
  notation.setAttribute('aria-label', 'Move list');
  const moveButtons = [];
  // Each of the player's moves carries a rating mark that fills in as analysis arrives.
  const ratedMoves = [];
  const replayId = 'pc-replay-' + (++replayCount);
  const ratingIds = replayId + '-rating-';
  let pair;
  moves.forEach((move, index) => {
    if (index % 2 === 0) {
      pair = element('div', 'pc-move-pair');
      pair.append(element('span', 'pc-move-number', String(index / 2 + 1) + '.'));
      notation.append(pair);
    }
    const rated = Boolean(quality) && move.color === record.playerColor;
    const step = button('pc-move-choice', undefined, () => seek(index + 1, true));
    step.setAttribute('aria-label', turnLabel(move.color) + ', move ' + Math.floor(index / 2 + 1) + ', ' + move.san);
    const san = element('span', 'pc-move-san', move.san);
    const capture = capturedPieceFigure(move, pieceUrl);
    if (capture) {
      capture.id = replayId + '-capture-' + index;
      san.append(capture);
      step.setAttribute('aria-describedby', capture.id);
    }
    step.append(san);
    if (rated) {
      const mark = element('span', 'pc-move-rating');
      step.append(mark);
      ratedMoves.push({ index, step, mark, capture });
    }
    moveButtons.push(step);
    pair.append(step);
  });
  let missPlies = [];
  const nextMiss = button('pc-miss-control', 'Next miss', () => {
    // After the last miss, start again from the first one.
    if (missPlies.length) seek(missPlies.find(ply => ply > current) ?? missPlies[0], true);
  });
  function updateMissLabel() {
    const wraps = missPlies.length > 0 && current >= missPlies[missPlies.length - 1];
    const label = wraps ? 'First miss' : 'Next miss';
    if (nextMiss.textContent !== label) nextMiss.textContent = label;
  }
  function updateRatings() {
    missPlies = [];
    for (const { index, step, mark, capture } of ratedMoves) {
      const category = quality.moveAt(record, index)?.category;
      const rating = Object.hasOwn(ratingDescriptions, category) ? category : 'pending';
      if (rating === 'miss') missPlies.push(index + 1);
      if (mark.dataset.rating === rating) continue;
      mark.dataset.rating = rating;
      mark.textContent = ratingLabels[rating];
      step.setAttribute('aria-describedby', (capture ? capture.id + ' ' : '') + ratingIds + rating);
    }
    updateMissLabel();
    setDisabledStates([nextMiss], [!missPlies.length], board);
  }

  const reviewBar = element('div', 'pc-review-bar');
  const comparisonControls = element('div', 'pc-miss-options');
  comparisonControls.hidden = true;
  comparisonControls.setAttribute('role', 'group');
  comparisonControls.setAttribute('aria-label', 'Compare moves');
  let comparison, comparedMove, comparedResult;
  let viewingEngine = false;
  let continuation = null, lineStep = 0;
  let visible = !document.hidden, paused = false;
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  function chosenMove() { return viewingEngine ? comparison.alternative : comparedMove; }
  function availableContinuation() {
    const branch = viewingEngine ? comparison?.better : comparison?.played;
    return branch?.line.length > 1 ? branch : null;
  }

  // Each slide reconstructs the prior position over the destination board.
  // A single-move replay keeps the board still between slides. Show why advances
  // only its own line index, leaving the recorded game and score-sheet cursor alone.
  function replayComparison(backwardsFrom) {
    if (!visible || paused || !comparison || playback.hidden) return;
    let timer, stopped = false;
    const stop = trackBoardEffect(board, () => { stopped = true; clearTimeout(timer); });
    function slide(move, backwards = false) {
      const done = !document.hidden && animateMove(board, move, pieceUrl, backwards);
      if (!done) { stop(); return; }
      done.then(finished => {
        if (!finished || stopped) { stop(); return; }
        timer = setTimeout(() => {
          if (document.hidden || !board.isConnected || !getMoveAnimationMs()) { stop(); return; }
          if (continuation?.line.length > 1) showLineStep((lineStep + 1) % continuation.line.length);
          slide(continuation?.line[lineStep] ?? chosenMove());
        }, 1000);
      });
    }
    slide(backwardsFrom ?? continuation?.line[lineStep] ?? chosenMove(), Boolean(backwardsFrom));
  }

  function comparisonButton(label, engine) {
    const control = button('pc-compare-move', undefined, () => {
      if (!comparison) return;
      stopBoardMotion(board);
      const changed = viewingEngine !== engine;
      viewingEngine = engine;
      if (changed && continuation) setContinuation(availableContinuation());
      if (continuation) showLineStep(0);
      else if (changed) showPosition(chosenMove());
      updatePressed();
      updateReason();
      updatePlaybackControl();
      replayComparison();
    });
    control.append(element('span', '', label), element('strong'));
    return control;
  }
  const playedButton = comparisonButton('Your move', false);
  const engineButton = comparisonButton('Suggested move', true);
  const playback = button('pc-replay-toggle', undefined, () => {
    paused = !paused;
    stopBoardMotion(board);
    updatePlaybackControl();
    replayComparison();
  });
  comparisonControls.append(playedButton, engineButton, playback);

  const reasonRow = element('div', 'pc-review-reason');
  const whyButton = button('pc-show-why', 'Show why', () => {
    if (!comparison) return;
    stopBoardMotion(board);
    setContinuation(continuation ? null : availableContinuation());
    showPosition(chosenMove());
    updateReason();
    replayComparison();
  });
  if (selectedQuality) {
    selectedQuality.id = replayId + '-reason';
    reasonRow.append(selectedQuality, whyButton);
  }
  const linePanel = element('div', 'pc-possible-line');
  linePanel.id = replayId + '-line';
  linePanel.setAttribute('role', 'group');
  linePanel.setAttribute('aria-label', 'Possible line');
  whyButton.setAttribute('aria-controls', replayId + '-reason ' + linePanel.id);
  const lineMoves = element('div', 'pc-line-moves');
  linePanel.append(element('span', 'pc-line-label', 'Possible line'), lineMoves);

  function setContinuation(branch) {
    continuation = branch;
    lineStep = 0;
    whyButton.textContent = branch ? 'Hide why' : 'Show why';
    whyButton.setAttribute('aria-expanded', String(Boolean(branch)));
    linePanel.hidden = !branch;
    lineMoves.replaceChildren();
    if (!linePanel.hidden) {
      branch.line.forEach((move, index) => {
        const control = button('pc-line-move', moveLabel(current - 1 + index, move), () => {
          stopBoardMotion(board);
          paused = true;
          updatePlaybackControl();
          showLineStep(index);
        });
        control.setAttribute('aria-pressed', String(index === 0));
        lineMoves.append(control);
      });
    }
    updatePlaybackControl();
  }

  function showLineStep(index) {
    lineStep = index;
    Array.from(lineMoves.children).forEach((control, i) => control.setAttribute('aria-pressed', String(index === i)));
    showPosition(continuation.line[index]);
  }

  function updatePlaybackControl() {
    const canAnimate = Boolean(comparison && getMoveAnimationMs() && typeof board.animate === 'function');
    if (!canAnimate && document.activeElement === playback) (viewingEngine ? engineButton : playedButton).focus();
    playback.hidden = !canAnimate;
    playback.dataset.paused = String(paused);
    playback.title = paused ? 'Resume replay' : 'Pause replay';
    playback.setAttribute('aria-label', playback.title);
    // Avoid repeated announcements during automatic playback. Manual selections
    // announce the resulting board caption and expose the same steps as buttons.
    positionLabel.setAttribute('aria-live', continuation && canAnimate && !paused ? 'off' : 'polite');
    if (comparison && visible) {
      reducedMotion.addEventListener('change', motionPreferenceChanged);
      window.addEventListener('storage', motionPreferenceChanged);
    } else {
      reducedMotion.removeEventListener('change', motionPreferenceChanged);
      window.removeEventListener('storage', motionPreferenceChanged);
    }
  }

  function motionPreferenceChanged(event) {
    if (event.type === 'storage' && event.key !== null && event.key !== storageKey(moveAnimation)) return;
    const wasHidden = playback.hidden;
    updatePlaybackControl();
    if (playback.hidden === wasHidden) return;
    stopBoardMotion(board);
    replayComparison();
  }

  function updatePressed() {
    playedButton.setAttribute('aria-pressed', String(!viewingEngine));
    engineButton.setAttribute('aria-pressed', String(viewingEngine));
    const hasLine = Boolean(availableContinuation());
    if (!hasLine && document.activeElement === whyButton) {
      const choice = viewingEngine ? engineButton : playedButton;
      (comparison ? choice : board).focus({ preventScroll: true });
    }
    whyButton.hidden = !hasLine;
  }

  function updateReason() {
    renderSelectedMoveQuality(selectedQuality, quality, record, comparedMove, comparedResult,
      continuation?.reason ?? comparison?.explanation);
  }

  function updateSelectedQuality() {
    if (!selectedQuality) return;
    const move = moves[current - 1];
    const result = move?.color === record.playerColor ? quality.moveAt(record, current - 1) : null;
    // Analysis notifications for other moves must not interrupt the preview in progress.
    let changed = false;
    if (move !== comparedMove || result !== comparedResult) {
      const previousAlternative = comparison?.alternative.lan;
      comparedMove = move;
      comparedResult = result;
      comparison = result?.category === 'miss' ? buildMissReview(move, result, moves, current - 1) : null;
      changed = comparison?.alternative.lan !== previousAlternative;
      if (!comparison && (comparisonControls.contains(document.activeElement)
          || whyButton === document.activeElement || linePanel.contains(document.activeElement))) board.focus({ preventScroll: true });
      if (changed) {
        viewingEngine = false;
        if (comparison && linePanel.contains(document.activeElement)) whyButton.focus({ preventScroll: true });
        setContinuation(null);
      } else if (continuation) {
        const branch = availableContinuation();
        if (!branch || branch.line.length !== continuation.line.length || branch.line.some((step, i) => step.lan !== continuation.line[i].lan)) {
          if (linePanel.contains(document.activeElement)) whyButton.focus({ preventScroll: true });
          setContinuation(branch);
          changed = true;
        } else continuation = branch;
      }
      comparisonControls.hidden = !comparison;
      reviewBar.classList.toggle('pc-comparing', Boolean(comparison));
      if (comparison) {
        playedButton.lastChild.textContent = move.san;
        engineButton.lastChild.textContent = comparison.alternative.san;
      }
      updatePlaybackControl();
    }
    updatePressed();
    updateReason();
    return changed;
  }

  function showPosition(move) {
    const position = new Chess(move?.after ?? startingFen);
    const notation = move ? moveLabel(current - 1 + lineStep, move) : 'Starting position';
    const title = lineStep ? 'Possible line · ' + notation : viewingEngine ? 'Suggested move · ' + notation : notation;
    paintBoard(board, position, move, record.playerColor, title, pieceUrl);
    const turn = continuation?.line.length > 1 ? 'Step ' + (lineStep + 1) + ' of ' + continuation.line.length
      : viewingEngine ? 'Preview' : current === moves.length ? 'Final position' : turnLabel(position.turn()) + ' to move';
    positionLabel.replaceChildren(element('strong', null, title), element('span', null, turn));
  }

  function seek(ply, replayMiss = false) {
    if (ply < 0 || ply > moves.length) return;
    const previous = current;
    const wasPreviewing = viewingEngine || continuation;
    viewingEngine = false;
    stopBoardMotion(board);
    if (continuation) {
      if (linePanel.contains(document.activeElement)) board.focus({ preventScroll: true });
      setContinuation(null);
    }
    moveButtons[current - 1]?.removeAttribute('aria-current');
    current = ply;
    updateMissLabel();
    const move = moves[ply - 1];
    updateSelectedQuality();
    showPosition(move);
    const backwardsFrom = !wasPreviewing && ply === previous - 1 ? moves[previous - 1] : null;
    if (comparison) replayComparison(replayMiss ? null : backwardsFrom);
    else if (visible && !wasPreviewing && ply === previous + 1) animateMove(board, move, pieceUrl);
    else if (visible && backwardsFrom) animateMove(board, backwardsFrom, pieceUrl, true);
    const atStart = ply === 0, atEnd = ply === moves.length;
    setDisabledStates([start, prev, next, end], [atStart, atStart, atEnd, atEnd], board);
    const step = moveButtons[ply - 1];
    if (step) {
      step.setAttribute('aria-current', 'step');
      // Scroll only the notation. The board and transport stay in view.
      const rowTop = step.parentElement.offsetTop;
      const rowBottom = rowTop + step.parentElement.offsetHeight;
      if (rowTop < notation.scrollTop) notation.scrollTop = rowTop;
      else if (rowBottom > notation.scrollTop + notation.clientHeight) notation.scrollTop = rowBottom - notation.clientHeight;
    } else {
      notation.scrollTop = 0;
    }
  }
  root.addEventListener('keydown', event => {
    if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const focusOnNotation = notation.contains(document.activeElement);
    const focusOnComparison = comparisonControls.contains(document.activeElement);
    seek(current + (event.key === 'ArrowRight' ? 1 : -1));
    if (focusOnNotation) (moveButtons[current - 1] ?? board).focus({ preventScroll: true });
    else if (focusOnComparison && comparisonControls.hidden) board.focus({ preventScroll: true });
  });
  const downloadStatus = element('span', 'pc-insights-note pc-export-status');
  downloadStatus.setAttribute('role', 'status');
  const download = button('pc-pgn-control', 'Export PGN', () => exportPgn(record, download, downloadStatus));
  const footer = element('div', 'pc-replay-footer');
  footer.append(download, downloadStatus);
  root.append(intro, board, positionLabel);
  if (ratedMoves.length) {
    reviewBar.append(comparisonControls, reasonRow, linePanel, nextMiss);
    setContinuation(null);
    root.append(reviewBar);
  } else if (selectedQuality) root.append(selectedQuality);
  root.append(controls);
  if (moves.length) root.append(notation);
  else root.append(element('p', 'pc-insights-note', 'This game ended before the first move.'));
  let updateSummary;
  if (quality) {
    root.classList.add('pc-replay-with-quality');
    const summary = element('section', 'pc-replay-quality');
    root.append(summary);
    updateSummary = renderQualitySummary(summary, quality, record);
  }
  root.append(footer);
  if (ratedMoves.length) {
    // One hidden description per rating, referenced by every move button that has it.
    const descriptions = element('div');
    descriptions.hidden = true;
    for (const [rating, text] of Object.entries(ratingDescriptions)) {
      const description = element('span', null, text);
      description.id = ratingIds + rating;
      descriptions.append(description);
    }
    root.append(descriptions);
    updateRatings();
  }
  container.replaceChildren(root);
  seek(0);
  // Results arrive one move at a time. Refresh the marks and tallies in place, so the
  // replay position, scroll offsets and focus stay where the player left them.
  if (!quality) return;
  function update() {
    updateSummary();
    const wasPreviewing = viewingEngine || continuation;
    if (updateSelectedQuality()) {
      stopBoardMotion(board);
      if (wasPreviewing) showPosition(comparison ? chosenMove() : comparedMove);
      replayComparison();
    }
    updateRatings();
  }
  update.setVisible = active => {
    if (visible === active) return;
    visible = active;
    stopBoardMotion(board);
    updatePlaybackControl();
    replayComparison();
  };
  return update;
}
