import { getStats, halfMoveCount, PLACEMENT_GAMES } from './model.js';
import { trackBoardEffect } from './motion.js';
import { getMoveAnimationMs } from './play-settings.js';

const titles = { win: 'You won', loss: 'You lost', draw: 'Draw' };
const reasons = {
  checkmate: 'Checkmate', stalemate: 'Stalemate', resignation: 'Resignation',
  repetition: 'Threefold repetition', 'insufficient-material': 'Insufficient material',
  'fifty-move': 'Fifty-move rule',
};
const colorNames = { w: 'White', b: 'Black' };
// The board's own colors, by their names in style.css, so the sequence follows the theme:
// last move, check, selection and its ring. The loss fades toward the board's ink.
const LAST_MOVE = { light: 'var(--last-light)', dark: 'var(--last-dark)' };
const VERMILION = 'var(--check)';
const SELECTED = 'var(--selected)';
const RING = 'var(--board-ring)';
const INK = [21, 36, 56];

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function count(value, noun, plural = noun + 's') {
  return value + ' ' + (value === 1 ? noun : plural);
}

/** A duration as a clock reading and as words. */
export function formatElapsed(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const days = Math.floor(total / 86400);
  const hours = Math.floor(total % 86400 / 3600);
  const minutes = Math.floor(total % 3600 / 60);
  const seconds = total % 60;
  const two = value => String(value).padStart(2, '0');
  if (days) return { text: days + ' d ' + hours + ' h', spoken: count(days, 'day') + ' ' + count(hours, 'hour') };
  if (hours) {
    return { text: hours + ':' + two(minutes) + ':' + two(seconds), spoken: count(hours, 'hour') + ' ' + count(minutes, 'minute') };
  }
  return {
    text: minutes + ':' + two(seconds),
    spoken: (minutes ? count(minutes, 'minute') + ' ' : '') + count(seconds, 'second'),
  };
}

/**
 * Everything the result modal shows, read from the stored record. Returns null unless
 * `record` is the newest finished game, because the rating and streak describe that moment.
 */
export function summarizeGameEnd(state, record) {
  const stats = getStats(state);
  const rated = stats.ratingHistory.at(-1);
  if (!record?.result || rated?.gameId !== record.id) return null;
  const { wins, draws, losses } = stats.byLevel[record.level.id];
  return {
    result: record.result,
    title: titles[record.result],
    reason: reasons[record.reason],
    playerColor: colorNames[record.playerColor],
    opponent: record.level.name,
    ratingBefore: rated.ratingBefore,
    rating: rated.rating,
    change: rated.change,
    placement: stats.total <= PLACEMENT_GAMES ? { game: stats.total, of: PLACEMENT_GAMES } : null,
    moves: Math.ceil(halfMoveCount(record) / 2),
    elapsedMs: record.activeMs ?? record.endedAt - record.startedAt,
    elapsedLabel: record.activeMs === undefined ? 'Elapsed' : 'Play time',
    partialPlayTime: record.partialPlayTime === true,
    record: { wins, draws, losses },
    winStreak: stats.currentWinStreak,
    bestWinStreak: stats.bestWinStreak,
  };
}

export function gameEndHtml(summary) {
  const { change, placement, record, winStreak, bestWinStreak } = summary;
  const trend = change > 0 ? 'up' : change < 0 ? 'down' : 'level';
  const delta = change > 0 ? '+' + change : change < 0 ? '−' + -change : '±0';
  const spokenDelta = change ? trend + ' ' + Math.abs(change) : 'no change';
  const caption = 'Practice rating' + (placement ? ' · placement game ' + placement.game + ' of ' + placement.of : '');
  const elapsed = formatElapsed(summary.elapsedMs);
  const spokenRecord = [count(record.wins, 'win'), count(record.draws, 'draw'), count(record.losses, 'loss', 'losses')].join(', ');
  let streakNote = '';
  if (bestWinStreak > winStreak) streakNote = 'best ' + bestWinStreak;
  else if (winStreak > 1) streakNote = 'your best';
  // Barlow Condensed has no arrow glyph, so the old and new rating are joined by a drawn one.
  const arrow = '<svg class="pc-end-arrow" aria-hidden="true" focusable="false" viewBox="0 0 24 16" fill="none" stroke="currentColor" stroke-width="2.6"><path d="M1 8h20M14 2l7 6-7 6"/></svg>';
  const spoken = text => `<span class="pc-end-sr">${text}</span>`;
  return `<div class="pc-end" data-result="${summary.result}">
    <p id="pc-end-reason" class="pc-end-reason">${summary.reason} · ${summary.playerColor} against ${escapeHtml(summary.opponent)}</p>
    <div id="pc-end-rating" class="pc-end-rating">
      <p class="pc-end-figures"><span class="pc-end-before" data-end="before">${summary.ratingBefore}</span>${arrow}${spoken(' to ')}<strong data-end="after">${summary.rating}</strong><span class="pc-end-delta" data-trend="${trend}"><span aria-hidden="true" data-end="delta">${delta}</span>${spoken(spokenDelta + '.')}</span></p>
      <p class="pc-end-caption" data-end="caption">${caption}</p>
    </div>
    <dl class="pc-end-stats">
      <div><dt>Moves</dt><dd data-end="moves">${summary.moves}</dd></div>
      <div><dt>${escapeHtml(summary.elapsedLabel)}</dt><dd><span aria-hidden="true"><span data-end="elapsed">${elapsed.text}</span>${summary.partialPlayTime ? ' <small>since update</small>' : ''}</span>${spoken(elapsed.spoken + (summary.partialPlayTime ? ' since update' : ''))}</dd></div>
      <div><dt>Vs ${escapeHtml(summary.opponent)}</dt><dd><span aria-hidden="true" data-end="record">${record.wins}W ${record.draws}D ${record.losses}L</span>${spoken(spokenRecord)}</dd></div>
      <div><dt>Win streak</dt><dd><span data-end="streak">${winStreak}</span>${streakNote ? ' <small>' + streakNote + '</small>' : ''}</dd></div>
    </dl>
    <div class="dialog-actions">
      <button class="button" type="button" data-end-action="review">Review game</button>
      <button class="button" type="button" data-end-action="setup">Game setup</button>
      <button class="button primary" type="button" data-end-action="play" autofocus>Play again</button>
    </div>
  </div>`;
}

// Chebyshev distance between two cells of the board as it is drawn, so rings stay square
// and the effect follows a flipped board.
function rings(a, b) {
  return Math.max(Math.abs((a >> 3) - (b >> 3)), Math.abs((a & 7) - (b & 7)));
}

// The ink the theme gives the board, as numbers to blend with. Falls back to the light theme's.
function boardInk(board) {
  const hex = /^#([0-9a-f]{6})$/i.exec(getComputedStyle(board).getPropertyValue('--board-ink').trim())?.[1];
  return hex ? [0, 2, 4].map(at => parseInt(hex.slice(at, at + 2), 16)) : INK;
}

function blend(color, target, amount) {
  const from = color.match(/[\d.]+/g).slice(0, 3).map(Number);
  return 'rgb(' + from.map((value, i) => Math.round(value + (target[i] - value) * amount)).join(', ') + ')';
}

/**
 * Animate the finished position, adding each effect to `animations`. Every beat is a multiple
 * of the chosen move speed, and `lead` waits for the last move's slide. Returns false when
 * the board is not drawn the way the effects expect.
 */
function animateResult(board, record, unit, lead, animations) {
  const cells = [...board.querySelectorAll('[data-square]')];
  const kingAt = color => cells.findIndex(cell => cell.dataset.piece === color + 'k');
  const playerKing = kingAt(record.playerColor);
  const botKing = kingAt(record.playerColor === 'w' ? 'b' : 'w');
  if (cells.length !== 64 || playerKing < 0 || botKing < 0) return false;

  // Filling forwards only leaves a piece that is still sliding alone until its beat starts.
  const play = (node, frames, at, beats, easing = 'ease-out') => {
    animations.push(node.animate(frames, { delay: lead + at * unit, duration: beats * unit, easing, fill: 'forwards' }));
  };
  const resting = cells.map(cell => getComputedStyle(cell).backgroundColor);
  const topple = (index, at, beats) => {
    // Fall toward the middle of the board. Turning in place keeps the king on its square.
    const turn = (index & 7) < 4 ? 1 : -1;
    play(cells[index].querySelector('img'), [
      { transform: 'rotate(0deg)', easing: 'cubic-bezier(.6, 0, .9, .5)' },
      { transform: `rotate(${turn * 98}deg)`, offset: .6, easing: 'ease-out' },
      { transform: `rotate(${turn * 85}deg)`, offset: .82, easing: 'ease-in-out' },
      { transform: `rotate(${turn * 90}deg)` },
    ], at, beats, 'linear');
  };
  let beats;

  if (record.result === 'win') {
    // The last-move highlight spreads from the mated king as your pieces rise.
    const step = .26;
    let reach = 0;
    cells.forEach((cell, i) => {
      const ring = rings(i, botKing);
      reach = Math.max(reach, ring);
      if (!ring) return;
      const highlight = cell.classList.contains('dark') ? LAST_MOVE.dark : LAST_MOVE.light;
      play(cell, { backgroundColor: [resting[i], highlight, resting[i]], offset: [0, .3, 1] }, ring * step, 1.3);
      if (cell.dataset.piece?.[0] === record.playerColor) {
        play(cell.querySelector('img'), [
          { transform: 'translateY(0)', easing: 'ease-out' },
          { transform: 'translateY(-17%)', offset: .38, easing: 'ease-in' },
          { transform: 'translateY(0)' },
        ], ring * step, 1.1, 'linear');
      }
    });
    topple(botKing, .1, 1.5);
    beats = reach * step + 1.45;
  } else if (record.result === 'loss') {
    // The board drains toward your king, which falls last and stays down.
    const step = .2;
    const reach = Math.max(...cells.map((_, i) => rings(i, playerKing)));
    const ink = boardInk(board);
    cells.forEach((cell, i) => {
      const ring = rings(i, playerKing);
      if (ring) play(cell, { backgroundColor: [resting[i], blend(resting[i], ink, .34)] }, (reach - ring) * step, 1.4);
      else play(cell, { backgroundColor: [resting[i], VERMILION] }, reach * step, 1.2);
    });
    topple(playerKing, reach * step * .5, 1.9);
    beats = reach * step + 1.9;
  } else {
    // A draw marks both kings alike, once, in the cobalt of a selected square.
    const ring = 'inset 0 0 0 3px ' + RING, noRing = 'inset 0 0 0 3px transparent';
    for (const index of [playerKing, botKing]) {
      play(cells[index], {
        backgroundColor: [resting[index], SELECTED, SELECTED, resting[index]],
        boxShadow: [noRing, ring, ring, noRing],
        offset: [0, .3, .65, 1],
      }, 0, 1.9, 'ease-in-out');
    }
    beats = 2;
  }
  // An empty animation times the whole sequence, including the hold after the last beat.
  animations.push(board.animate(null, { duration: lead + beats * unit, fill: 'forwards' }));
  return true;
}

/**
 * Board animation followed by the result modal for a game that just ended in this tab.
 * Nothing is stored: a reload, a returning visit or an imported archive never calls show().
 */
export function createGameEnd({ board, dialog, dialogBody, announcer, openDialog, getState, canShow, onPlayAgain, onNewGame, onReview }) {
  let presentedRevision;
  const finished = id => {
    const { active, games } = getState();
    return !active && games.at(-1)?.id === id ? games.at(-1) : null;
  };

  function reveal(record, unit) {
    const summary = summarizeGameEnd(getState(), record);
    if (!summary) return;
    openDialog(summary.title, 'game-end', gameEndHtml(summary));
    dialog.setAttribute('aria-describedby', 'pc-end-reason pc-end-rating');
    const action = name => dialogBody.querySelector('[data-end-action="' + name + '"]');
    action('play').onclick = event => onPlayAgain(record, event.currentTarget);
    action('setup').onclick = onNewGame;
    action('review').onclick = () => onReview(record);
    action('play').focus({ preventScroll: true });
    // The modal can appear under a finger that was aiming at the board. Ignore that tap.
    const settled = () => dialog.classList.remove('pc-end-settling');
    dialog.classList.add('pc-end-settling');
    dialog.addEventListener('close', settled, { once: true });
    setTimeout(settled, 320);
    if (unit && typeof dialog.animate === 'function') {
      dialog.animate([{ opacity: 0, transform: 'translateY(18px)' }, { opacity: 1, transform: 'translateY(0)' }],
        { duration: unit, easing: 'cubic-bezier(.2, .7, .3, 1)' });
    }
  }

  function show(gameId) {
    const record = finished(gameId);
    if (!record || !canShow() || getState().revision === presentedRevision) return;
    presentedRevision = getState().revision;
    // The modal's title and description announce the result. Keep the board's own
    // announcement, which changed in this same task, from saying it as well.
    const live = announcer.getAttribute('aria-live');
    announcer.setAttribute('aria-live', 'off');
    const restoreAnnouncer = () => {
      if (live === null) announcer.removeAttribute('aria-live');
      else announcer.setAttribute('aria-live', live);
    };
    const open = unit => {
      if (finished(gameId) !== record || !canShow()) {
        restoreAnnouncer();
        return;
      }
      try {
        reveal(record, unit);
      } finally {
        setTimeout(restoreAnnouncer, 400);
      }
    };

    const speed = getMoveAnimationMs();
    const unit = speed && board.isConnected && typeof board.animate === 'function' && board.clientWidth && !document.hidden ? speed : 0;
    const animations = [];
    let playing = false;
    if (unit) {
      // The result matters more than the flourish. If the board cannot play it, show the modal.
      try {
        playing = animateResult(board, record, unit, record.reason === 'resignation' ? 0 : unit, animations);
      } catch (error) {
        console.error(error);
      }
    }
    if (!playing) {
      for (const animation of animations) animation.cancel();
      open(0);
      return;
    }

    let ended = false;
    function end(now) {
      if (ended) return;
      ended = true;
      window.removeEventListener('click', skip, true);
      window.removeEventListener('keydown', skipKey, true);
      delete board.dataset.gameEnd;
      release();
      // A stop from the board arrives while something else is changing the view. Let that
      // finish, then open only if this result is still what the board shows.
      if (now) open(unit);
      else setTimeout(() => open(0), 0);
    }
    function skip(event) {
      event.preventDefault();
      event.stopPropagation();
      end(true);
    }
    function skipKey(event) {
      if (event.key !== 'Escape') return;
      // Left alone, this same key press would go on to close the modal it just opened.
      event.preventDefault();
      end(true);
    }
    const release = trackBoardEffect(board, () => {
      for (const animation of animations) animation.cancel();
      end(false);
    });
    board.dataset.gameEnd = record.result;
    // A tap anywhere skips to the result and is not passed on to the control under it.
    window.addEventListener('click', skip, true);
    window.addEventListener('keydown', skipKey, true);
    // A cancelled effect was stopped by the board, which has already ended the sequence.
    Promise.all(animations.map(animation => animation.finished)).then(() => end(true), () => end(false));
  }

  return {
    show(gameId) {
      // The move or resignation is already saved. A fault here must not read as a failed move.
      try {
        show(gameId);
      } catch (error) {
        console.error(error);
      }
    },
  };
}
