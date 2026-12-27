import { Chess } from 'chess.js';
import { getBotMove, cancelBotMove } from './engine.js';
import { LEVELS, getLevel } from './levels.js';
import { openGameStore, getStats, isSummary, lastPlayerMoveIndex, replayGame, prepareBackup, MAX_BACKUP_BYTES, PLACEMENT_GAMES } from './model.js';
import { watchInstallation, promptInstall, prepareOffline } from './install.js';
import {
  appearance, boardOrientation, botMoveDelay, getMoveAnimationMs, moveAnimation, newGameChoices, nextGameOptions,
  opponent, pieceSet, playAs, readBoardFlipped, readPreference, resolvePlayerColor, savePreference,
} from './play-settings.js';
import { applyAppearance, watchAppearance } from './theme.js';
import { renderActivity, renderReplay } from './insights.js';
import { createQualityStore } from './quality-store.js';
import { renderQualitySummary } from './quality-view.js';
import { renderTrendPreview, renderTrends } from './trends.js';
import { animateMove, stopBoardMotion, trackBoardEffect } from './motion.js';
import { createGameEnd } from './game-end.js';
import { enableBoardFullscreen } from './board-fullscreen.js';
import { capturedPieceFigure, pieceNames } from './pieces.js';
import { choosePromotion } from './promotion.js';
import { aboutDocuments, renderAbout, renderAboutDocument } from './about.js';
import { createRetention } from './retention.js';
import './style.css';
import './insights.css';
import './quality.css';
import './trends.css';
import './game-end.css';
import './promotion.css';
import './about.css';
import './retention.css';

const el = id => document.getElementById(id);
const board = el('board');
const dialog = el('dialog');
const dialogBody = el('dialog-body');
const resultNames = { win: 'Win', loss: 'Loss', draw: 'Draw' };
const reasons = {
  checkmate: 'Checkmate', stalemate: 'Stalemate', resignation: 'Resignation',
  repetition: 'Threefold repetition', 'insufficient-material': 'Insufficient material',
  'fifty-move': 'Fifty-move rule',
};
const iconPaths = {
  plus: '<path d="M12 5v14M5 12h14"/>',
  undo: '<path d="m8 4-5 5 5 5m-5-5h11a6 6 0 0 1 0 12h-3"/>',
  gear: '<path d="m9.5 3-.6 2.3-2 .9-2-.8-2 3.4 1.8 1.6-.2 2.3-1.4 1.7 2 3.5 2.2-.7 1.9 1 .4 2.2h4.7l.5-2.2 2-1 2.1.7 2-3.5-1.6-1.7-.1-2.3 1.7-1.6-2-3.4-2.2.8-1.9-.9-.6-2.3z"/><circle cx="12" cy="11.7" r="3.3"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  expand: '<path d="M4 9V4h5m6 0h5v5m0 6v5h-5M9 20H4v-5"/>',
  collapse: '<path d="M9 4v5H4m16 0h-5V4m0 16v-5h5M4 15h5v5"/>',
  flip: '<path d="M4 8h15m-4-4 4 4-4 4M20 16H5m4 4-4-4 4-4"/>',
  flag: '<path d="M5 21V4c4-4 8 3 14-1v11c-6 4-10-3-14 1"/>',
  settings: '<path d="M4 8h5m5 0h6M4 16h9m5 0h2"/><circle cx="11.5" cy="8" r="2.5"/><circle cx="15.5" cy="16" r="2.5"/>',
  trend: '<path d="M3 17l6-6 4 4 8-10m-6 0h6v6"/>',
  export: '<path d="M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5"/>',
  share: '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m9 10.5 6.5-4M9 13.5l6.5 4"/>',
  import: '<path d="M12 3v13m-5-5 5 5 5-5M4 16v4h16v-4"/>',
};
function icon(name) {
  return `<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${iconPaths[name]}</svg>`;
}
function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
}
const colorName = color => color === 'w' ? 'White' : 'Black';
const otherColor = color => color === 'w' ? 'b' : 'w';
const pageStyle = document.documentElement.dataset;
pageStyle.pieceSet = readPreference(pieceSet);
function pieceUrl(color, type) {
  const base = import.meta.env.BASE_URL + 'pieces/';
  const pieceStyle = pageStyle.pieceSet;
  if (pieceStyle === 'wood') return base + color + type + '.webp';
  return base + pieceStyle + '/' + color + type + '.svg';
}
const wordCount = (value, noun) => value + ' ' + noun + (value === 1 ? '' : 's');
// One spelling for a rating change everywhere it is shown, with a real minus sign.
const signedChange = change => change > 0 ? '+' + change : change < 0 ? '−' + -change : '±0';
const dateLabel = timestamp => new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' }).format(timestamp);
const squares = new Map();
let store;
let game;
let position = new Chess();
let moveHistory = [];
let seenRevision = -1;
let pendingBoardMove = null;
let pendingUndo = null;
let flipped = false;
let selected;
let destinations = [];
let focusSquare = 'e2';
let botToken = null;
let botError = '';
let saving = false;
let installation = {};
let modalKind = '';
let updateActivity;
let activityRevision;
let updateTrends;
let statsTrend;
let previewAnalysisTimer;
const GAMES_PER_HISTORY_PAGE = 3;
let archivePage = 0;
let noticeTimer;
let importRequest = 0;
let exportingHistory = false;
let cachedStatsGames = null;
let statsPageRendered = -1;
const quality = createQualityStore();
let updateStatsQuality;
let updateReplayQuality;
let pageHidden = false;
// WebView visibility can lag behind Android pausing the Activity (screen lock, Home, Files).
let nativeForeground = window.PocketChessAndroid?.isForeground?.() ?? true;

function appIsVisible() {
  return nativeForeground && !pageHidden && !document.hidden;
}

function syncActivity() {
  const visible = appIsVisible();
  const statsView = route() === 'stats';
  store?.setPlayClockActive(visible && !statsView).catch(error => showNotice(error.message));
  updateReplayQuality?.setVisible(visible && statsView && dialog.open && modalKind === 'replay');
  if (statsView && store) quality.setGames(store.state.games);
  quality.setActive(visible && statsView && (!dialog.open || modalKind === 'replay' || modalKind === 'trends'));
}

function updateQualityViews() {
  if (route() !== 'stats') return;
  updateStatsQuality?.();
  // Refresh a visible quality preview in batches as the archive worker rates individual moves.
  if (!dialog.open && !previewAnalysisTimer) {
    previewAnalysisTimer = setTimeout(() => {
      previewAnalysisTimer = undefined;
      if (!dialog.open && route() === 'stats' && appIsVisible()) statsTrend?.refreshAnalysis();
    }, 750);
  }
  if (dialog.open && modalKind === 'replay') updateReplayQuality?.();
  if (dialog.open && modalKind === 'trends') updateTrends?.(store.state);
}
quality.subscribe(updateQualityViews);
// A player can choose a move limit. Imported history is retained until they decide how to apply it.
const retention = createRetention({
  dialog, dialogBody, quality, getStore: () => store, openDialog, openSettings, exportBackup, showNotice,
});

function showNotice(message) {
  clearTimeout(noticeTimer);
  const notice = el('notice');
  notice.textContent = message;
  notice.hidden = false;
  noticeTimer = setTimeout(() => { notice.hidden = true; }, 6500);
}

function openDialog(title, kind, html = '', wide = false) {
  updateReplayQuality?.setVisible(false);
  clearViewMotion();
  cancelSearch();
  modalKind = kind;
  if (kind !== 'trends') updateTrends = null;
  if (updateReplayQuality) {
    updateReplayQuality = null;
    if (kind !== 'replay') quality.prioritize(null);
  }
  el('dialog-title').textContent = title;
  dialog.classList.toggle('wide', wide);
  dialog.dataset.kind = kind;
  dialog.removeAttribute('aria-describedby');
  dialogBody.innerHTML = html;
  dialog.scrollTop = 0;
  if (!dialog.open) dialog.showModal();
  focusDialog();
  syncActivity();
}

// Start on the dialog's own content: the control marked autofocus, or its first choice.
// Enter then acts on that choice. The close control comes last, for a dialog with nothing else.
function focusDialog() {
  const start = dialogBody.querySelector('[autofocus]:not(:disabled)')
    ?? dialogBody.querySelector('button:not(:disabled), select:not(:disabled), input:not(:disabled), a[href]')
    ?? el('close-dialog');
  start.focus({ preventScroll: true });
}

function dialogError(message) {
  let error = dialogBody.querySelector('.dialog-error');
  if (!error) {
    error = document.createElement('p');
    error.className = 'dialog-error';
    error.setAttribute('role','alert');
    dialogBody.append(error);
  }
  error.textContent = message;
}

function cancelSearch() {
  if (botToken) {
    botToken.abort();
    botToken = null;
    cancelBotMove();
  }
}

function waitForBotDelay(ms, signal) {
  if (!ms || signal.aborted) return Promise.resolve();
  return new Promise(resolve => {
    const timer = setTimeout(finish, ms);
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    }
    signal.addEventListener('abort', finish, { once: true });
  });
}

function route() { return location.hash === '#stats' ? 'stats' : 'board'; }

// Board and Stats are two views of one place. Switching replaces the history entry, so a
// single Back leaves the app however many times the tabs were used.
function showRoute(name) {
  const navigate = () => {
    if (location.hash !== '#' + name) location.replace('#' + name);
    else window.scrollTo(0, 0);
  };
  if (name === 'stats') fullscreenBoard.navigate(navigate);
  else navigate();
}

// The stored side reaches image addresses and class names, so only 'w' or 'b' leaves here.
function playerSide() {
  return game?.playerColor === 'b' ? 'b' : 'w';
}

function orientation() {
  const color = playerSide();
  return flipped ? otherColor(color) : color;
}

function layoutBoard() {
  stopBoardMotion(board);
  const white = orientation() === 'w';
  const files = white ? 'abcdefgh' : 'hgfedcba';
  const ranks = white ? '87654321' : '12345678';
  const selectedFocus = board.contains(document.activeElement);
  const cells = document.createDocumentFragment();
  for (const rank of ranks) for (const file of files) {
    const square = file + rank;
    if (!squares.has(square)) {
      const cell = document.createElement('button');
      cell.type = 'button';
      cell.dataset.square = square;
      squares.set(square, cell);
    }
    cells.append(squares.get(square));
  }
  board.replaceChildren(cells);
  el('ranks').innerHTML = [...ranks].map(rank => '<span>' + rank + '</span>').join('');
  el('files').innerHTML = [...files].map(file => '<span>' + file + '</span>').join('');
  if (selectedFocus) squares.get(focusSquare)?.focus({ preventScroll: true });
}

function setSelection(square) {
  selected = square;
  destinations = square ? position.moves({ square, verbose: true }) : [];
}

// 'kingside' or 'queenside' for a castling move, '' for any other.
const castleSide = move => move.flags.includes('k') ? 'kingside' : move.flags.includes('q') ? 'queenside' : '';

function drawBoard(shown = position, lastMove = game?.moves.at(-1)) {
  const pieceStyle = pageStyle.pieceSet;
  const changedPieces = [];
  const reusable = new Map();
  const lastFrom = lastMove?.slice(0, 2);
  const lastTo = lastMove?.slice(2, 4);
  const inCheck = shown.isCheck();
  // While you may castle this turn, your king's square carries a small ring until you choose
  // the king. The squares it castles to then wear the ring themselves.
  const yourTurn = Boolean(game) && !game.result && shown.turn() === game.playerColor;
  const castleFrom = yourTurn ? shown.moves({ verbose: true }).find(castleSide)?.from : null;
  for (const [square, cell] of squares) {
    const piece = shown.get(square);
    const dark = (square.charCodeAt(0) - 97 + Number(square[1])) % 2 === 1;
    const target = destinations.find(move => move.to === square);
    const isTarget = Boolean(target);
    const castle = target ? castleSide(target) : '';
    const canCastle = square === castleFrom && square !== selected;
    const classes = ['square'];
    if (dark) classes.push('dark');
    if (square === lastFrom || square === lastTo) classes.push('last');
    if (square === selected) classes.push('selected');
    if (isTarget) classes.push('legal');
    if (isTarget && piece) classes.push('capture');
    if (castle) classes.push('castle');
    if (canCastle) classes.push('can-castle');
    const checked = inCheck && piece?.type === 'k' && piece.color === shown.turn();
    if (checked) classes.push('checked');
    cell.className = classes.join(' ');
    const role = piece ? colorName(piece.color) + ' ' + pieceNames[piece.type] : 'empty';
    cell.setAttribute('aria-label', [square, role, checked && 'in check', canCastle && 'can castle',
      isTarget && 'legal move', castle && 'castles ' + castle].filter(Boolean).join(', '));
    cell.setAttribute('aria-pressed', String(square === selected));
    cell.tabIndex = square === focusSquare ? 0 : -1;
    const symbol = piece ? piece.color + piece.type : '';
    const artChanged = symbol && cell.dataset.style !== pieceStyle;
    if (symbol !== (cell.dataset.piece || '') || artChanged) {
      const oldSymbol = cell.dataset.piece;
      if (oldSymbol && cell.dataset.style === pieceStyle) {
        const images = reusable.get(oldSymbol) ?? [];
        images.push(cell.querySelector('img'));
        reusable.set(oldSymbol, images);
      }
      cell.dataset.style = pieceStyle;
      cell.dataset.piece = symbol;
      changedPieces.push({ cell, piece, symbol });
    }
  }
  // Android serves bundled art with no-store. Moving the decoded image to its new
  // square keeps it visible when the board redraws during a takeback.
  for (const { cell, piece, symbol } of changedPieces) {
    if (!piece) { cell.replaceChildren(); continue; }
    let image = reusable.get(symbol)?.pop();
    if (!image) {
      image = new Image();
      image.alt = '';
      image.draggable = false;
      image.src = pieceUrl(piece.color, piece.type);
    }
    cell.replaceChildren(image);
  }
}

function renderSeat(id, color, rating) {
  const you = color === playerSide();
  const title = you ? 'You' : (game?.level.name ?? 'Opponent');
  // A stored record is data, not markup: the rating is shown only as a number.
  const sub = you ? 'Rating ' + Number(rating) : game ? 'Bot · ~' + Number(game.level.rating) : '';
  const seat = el(id);
  // The strip itself is white or ink, and names its side beside the player.
  seat.dataset.side = color;
  if (!seat.firstElementChild) {
    seat.innerHTML = '<span class="token"><img alt=""></span><span class="identity"><strong></strong>'
      + '<span class="seat-sub"></span></span><span class="seat-side"><span class="side-name"></span></span>';
  }
  const image = seat.querySelector('img');
  const url = pieceUrl(color, you ? 'k' : 'n');
  if (image.getAttribute('src') !== url) image.src = url;
  seat.querySelector('strong').textContent = title;
  seat.querySelector('.seat-sub').textContent = sub;
  seat.querySelector('.side-name').textContent = colorName(color);
  const side = seat.querySelector('.seat-side');
  const expand = el('board-fullscreen');
  if (you && expand.parentElement !== side) side.append(expand);
}

function renderSeats() {
  const rating = getStats(store.state).rating;
  renderSeat('top-seat', otherColor(orientation()), rating);
  renderSeat('bottom-seat', orientation(), rating);
}

// The move number and the side to move. A phone stacks the two parts beside the title.
function renderKicker(parts) {
  const kicker = el('move-number');
  if (kicker.textContent === parts.join(' · ')) return;
  kicker.replaceChildren(...parts.flatMap((part, index) => {
    const label = document.createElement('span');
    label.textContent = part;
    if (!index) return [label];
    const separator = document.createElement('span');
    separator.className = 'kicker-separator';
    separator.textContent = ' · ';
    return [separator, label];
  }));
}

function renderStatus({ selectionChanged = false } = {}) {
  if (!store) return;
  const turn = position.turn();
  let kicker = [];
  let title, guidance, spoken, selectionAnnouncement;
  if (!game) {
    title = 'Start a game';
    guidance = 'Choose an opponent and a side to play.';
  } else if (game.result) {
    kicker = ['Final position'];
    title = ({ win:'You won', loss:'You lost', draw:'Draw' })[game.result];
    const row = getStats(store.state).ratingHistory.at(-1);
    guidance = `${reasons[game.reason]}. Your rating is ${row.rating} (${signedChange(row.change)}).`;
  } else {
    kicker = ['Move ' + (Math.floor(game.moves.length / 2) + 1), colorName(turn)];
    if (turn !== game.playerColor) {
      title = botError ? 'Move interrupted' : 'Opponent to move';
      guidance = botError || game.level.name + (position.isCheck() ? ' is finding a reply to check.' : ' is choosing a move.');
      if (botError) spoken = title + '. ' + botError;
    } else {
      title = position.isCheck() ? 'You’re in check' : 'Your move';
      const reply = moveHistory.length ? game.level.name + ' played ' + moveHistory.at(-1).san + '.' : '';
      const castles = destinations.filter(castleSide).length;
      if (selected) {
        const piece = position.get(selected);
        if (destinations.length) {
          guidance = 'Choose a highlighted square for your ' + pieceNames[piece.type] + '.'
            + (castles > 1 ? ' The ringed squares castle.' : castles ? ' The ringed square castles.' : '');
        } else {
          guidance = 'This piece has no legal moves. Choose another.';
          selectionAnnouncement = `${colorName(piece.color)} ${pieceNames[piece.type]} on ${selected} has no legal moves. Choose another piece.`;
        }
      } else if (position.isCheck()) guidance = 'Move the king, block the check, or capture the attacker.';
      else guidance = reply || 'Tap a piece, then tap a highlighted square.';
      // Say the reply and whose turn it is together, once, whatever the guidance line shows.
      if (reply) spoken = reply + ' ' + title + '.';
    }
  }
  renderKicker(kicker);
  if (el('match-title').textContent !== title) el('match-title').textContent = title;
  el('match-guidance').textContent = guidance;
  el('retry-bot').hidden = !botError;
  const announcer = el('match-announcer');
  const turnAnnouncement = spoken ?? title;
  // Clearing a blocked selection clears its message without repeating the last reply.
  const announcement = selectionAnnouncement ?? (selectionChanged && announcer.textContent !== turnAnnouncement ? '' : turnAnnouncement);
  if (announcer.textContent !== announcement) announcer.textContent = announcement;
}

function renderMoves() {
  const count = moveHistory.length;
  el('move-count').textContent = count ? wordCount(Math.ceil(count / 2), 'move') : '';
  const head = '<div class="move-head"><span>#</span><span>White</span><span>Black</span></div>';
  if (!count) {
    el('moves').innerHTML = head + '<p class="empty-moves">Moves appear here as you play.</p>';
    return;
  }
  const scrollBefore = el('moves').querySelector('.move-scroll');
  const onLatest = !scrollBefore || scrollBefore.scrollTop + scrollBefore.clientHeight >= scrollBefore.scrollHeight - 4;
  const previousTop = scrollBefore?.scrollTop || 0;
  el('moves').innerHTML = head + '<div class="move-scroll" tabindex="0" aria-label="Recorded moves"></div>';
  const scroller = el('moves').querySelector('.move-scroll');
  for (let i = 0; i < count; i += 2) {
    const row = document.createElement('div');
    row.className = 'move-row';
    const number = document.createElement('span');
    number.className = 'number';
    number.textContent = (i / 2 + 1) + '.';
    row.append(number);
    for (const ply of [i, i + 1]) {
      const move = moveHistory[ply];
      const cell = document.createElement('span');
      cell.className = ply === count - 1 ? 'score-move latest' : 'score-move';
      cell.textContent = move?.san ?? '…';
      if (move?.captured) cell.append(capturedPieceFigure(move, pieceUrl));
      row.append(cell);
    }
    scroller.append(row);
  }
  scroller.scrollTop = onLatest ? scroller.scrollHeight : previousTop;
}

function refreshBoard() {
  if (!store || seenRevision === store.state.revision) return;
  cancelSearch();
  botError = '';
  const previousId = game?.id;
  const previousColor = game?.playerColor;
  game = store.state.active || store.state.games.at(-1);
  // A game kept without its moves has no final position to show.
  if (game && isSummary(game)) game = undefined;
  // Use the last position actually shown, including a reply that appeared while Undo was saving.
  if (pendingUndo && previousId === pendingUndo.id && game?.id === previousId && game.moves.length === pendingUndo.ply) {
    pendingUndo.moves = moveHistory.slice(pendingUndo.ply);
  }
  // Keep a preceding, independent piece in flight while the other side's move commits.
  if (!pendingBoardMove || pendingBoardMove.id !== game?.id || pendingBoardMove.revision !== store.state.revision - 1
      || pendingBoardMove.nextPly !== game.moves.length || pendingBoardMove.uci !== game.moves.at(-1)) {
    stopBoardMotion(board);
  }
  position = game ? replayGame(game) : new Chess();
  moveHistory = position.history({ verbose: true });
  seenRevision = store.state.revision;
  setSelection(null);
  if (previousId !== game?.id || previousColor !== game?.playerColor || !squares.size) {
    flipped = readBoardFlipped(game?.id);
    focusSquare = game?.playerColor === 'b' ? 'e7' : 'e2';
    layoutBoard();
  }
  renderSeats();
  drawBoard();
  renderMoves();
  renderStatus();
}

function clearViewMotion() {
  pendingBoardMove = null;
  pendingUndo = null;
  stopBoardMotion(board);
  stopBoardMotion(dialogBody.querySelector('.pc-replay-board'));
}

async function playBoardMove(id, ply, move, revision) {
  const request = { id, revision, nextPly: ply + 1, uci: move.from + move.to + (move.promotion ?? '') };
  pendingBoardMove = request;
  const before = position.fen();
  try {
    await store.playMove(id, ply, move, revision);
    if (pendingBoardMove !== request || game?.id !== id || seenRevision !== revision + 1
        || route() !== 'board' || !appIsVisible() || (dialog.open && modalKind !== 'promote')) return;
    animateMove(board, new Chess(before).move(move), pieceUrl);
  } catch (error) {
    if (pendingBoardMove === request) stopBoardMotion(board);
    throw error;
  } finally {
    if (pendingBoardMove === request) pendingBoardMove = null;
  }
}

async function considerBot() {
  if (!store || saving || botToken || botError || dialog.open || !appIsVisible() || route() !== 'board') return;
  const { active, revision } = store.state;
  if (!active || active.playerColor === position.turn()) return;
  const token = new AbortController();
  botToken = token;
  try {
    const delay = waitForBotDelay(Number(readPreference(botMoveDelay)), token.signal);
    const [move] = await Promise.all([getBotMove(position, active.level.id), delay]);
    if (!move || token.signal.aborted || store.state.revision !== revision ||
        dialog.open || !appIsVisible() || route() !== 'board') return;
    botToken = null;
    await playBoardMove(active.id, active.moves.length, move, revision);
    gameEnd.show(active.id);
  } catch (error) {
    if (token.signal.aborted || error.name === 'AbortError' || store.state.revision !== revision) return;
    // Short enough to sit beside the retry button on a narrow phone.
    botError = error.name === 'EngineUnavailableError' ? 'Your opponent didn’t respond.' : 'Your position is saved.';
    renderStatus();
    fullscreenBoard.leave(el('retry-bot'));
  } finally {
    token.abort();
    if (botToken === token) botToken = null;
  }
}

function updateUndoControl() {
  const button = el('undo-turn');
  button.hidden = !store?.state.active;
  button.disabled = saving || lastPlayerMoveIndex(store?.state.active) < 0;
}

async function animateUndo(request) {
  const [playerMove, reply] = request.moves;
  if (reply && getMoveAnimationMs()) {
    // Only the board shows this intermediate position. The whole turn is already taken back.
    drawBoard(new Chess(reply.before), playerMove.lan);
    const restore = trackBoardEffect(board, () => {
      pendingUndo = null;
      drawBoard();
    });
    const arrived = await animateMove(board, reply, pieceUrl, true);
    if (pendingUndo !== request) return;
    restore();
    if (!arrived) return;
  }
  pendingUndo = null;
  animateMove(board, playerMove, pieceUrl, true);
}

async function undoTurn() {
  const before = store?.state;
  const playerMove = lastPlayerMoveIndex(before?.active);
  if (saving || dialog.open || playerMove < 0) return;
  saving = true;
  updateUndoControl();
  cancelSearch();
  clearViewMotion();
  const request = { id: before.active.id, ply: playerMove };
  pendingUndo = request;
  try {
    const after = await store.undoTurn();
    // Undo also accepts a reply that committed between the tap and the transaction.
    const tookBackReply = before.active.moves.length > playerMove + 1 || after.revision === before.revision + 2;
    showNotice(tookBackReply ? 'Your move and the reply were taken back.' : 'Your move was taken back.');
  } catch (error) {
    if (pendingUndo === request) pendingUndo = null;
    showNotice(error.message);
  } finally {
    saving = false;
    updateUndoControl();
    void considerBot();
  }
  if (pendingUndo !== request) return;
  if (request.moves?.length && game?.id === request.id && game.moves.length === request.ply
      && route() === 'board' && appIsVisible() && !dialog.open) {
    await animateUndo(request);
  } else pendingUndo = null;
}

async function movePiece(move, expectedRevision) {
  if (saving || !game) return;
  saving = true;
  updateUndoControl();
  const id = game.id;
  try {
    await playBoardMove(id, game.moves.length, move, expectedRevision);
    if (dialog.open) dialog.close();
    gameEnd.show(id);
  } catch (error) {
    // The promotion chooser gives way to the board and the reason.
    if (dialog.open && modalKind === 'promote') dialog.close();
    if (dialog.open) dialogError(error.message);
    else showNotice(error.message);
  } finally {
    saving = false;
    updateUndoControl();
    void considerBot();
  }
}

function chooseSquare(square) {
  if (saving || dialog.open || !store?.state.active || game.playerColor !== position.turn()) return;
  if (pendingUndo) stopBoardMotion(board);
  focusSquare = square;
  const target = destinations.find(move => move.to === square);
  if (target) {
    const revision = store.state.revision;
    if (target.promotion) {
      const from = selected;
      choosePromotion({ board, dialog, dialogBody, openDialog, square, color: playerSide(), pieceUrl }, promotion => {
        void movePiece({ from, to: square, promotion }, revision);
      });
    } else void movePiece({ from: selected, to: square }, revision);
    return;
  }
  const ownPiece = position.get(square)?.color === game.playerColor;
  setSelection(ownPiece && square !== selected ? square : null);
  drawBoard();
  renderStatus({ selectionChanged: true });
}

board.onclick = event => {
  const cell = event.target.closest('[data-square]');
  if (cell) chooseSquare(cell.dataset.square);
};
board.onkeydown = event => {
  const deltas = { ArrowLeft:-1, ArrowRight:1, ArrowUp:-8, ArrowDown:8 };
  if (pendingUndo && !saving) stopBoardMotion(board);
  if (event.key === 'Escape') { setSelection(null); drawBoard(); renderStatus({ selectionChanged: true }); return; }
  if (!(event.key in deltas)) return;
  event.preventDefault();
  const cells = [...board.children];
  const current = cells.indexOf(document.activeElement);
  if (current === -1) return;
  const next = current + deltas[event.key];
  if (next < 0 || next >= 64 || (event.key === 'ArrowLeft' && current % 8 === 0) || (event.key === 'ArrowRight' && current % 8 === 7)) return;
  focusSquare = cells[next].dataset.square;
  cells[current].tabIndex = -1;
  cells[next].tabIndex = 0;
  cells[next].focus({ preventScroll: true });
};

function confirmation(title, copy, actionLabel, action, danger = false) {
  openDialog(title, 'confirm', `<p class="dialog-copy">${escapeHtml(copy)}</p>
    <div class="dialog-actions"><button id="keep-current" class="button">Cancel</button><button id="accept-action" class="button ${danger ? 'danger' : 'primary'}">${escapeHtml(actionLabel)}</button></div>`);
  el('keep-current').onclick = () => dialog.close();
  el('accept-action').onclick = async () => {
    const button = el('accept-action');
    button.disabled = true;
    try { await action(); if (dialog.open && modalKind === 'confirm') dialog.close(); }
    catch (error) { dialogError(error.message); }
    finally { button.disabled = false; }
  };
}

// A question about a game that has since ended or been replaced has nothing left to act on.
function closeStaleDialog(message) {
  dialog.close();
  showNotice(message);
}

function rememberChoice(setting, value, report = dialogError) {
  if (!savePreference(setting, value)) report('This preference will last until you close the app. Device storage is unavailable.');
}

function newGameDialog() {
  if (!store) return;
  const { level: chosen, side: color } = newGameChoices(store.state.active ?? store.state.games.at(-1));
  const options = opponent.options.map(([value, label]) => `<option value="${value}" ${value === chosen.id ? 'selected' : ''}>${label}</option>`).join('');
  const colors = playAs.options.map(([value, label]) => {
    const stone = value === 'random' ? '' : '<span aria-hidden="true" class="stone ' + (value === 'b' ? 'black' : '') + '"></span>';
    return `<label><input type="radio" name="side" value="${value}" ${value === color ? 'checked' : ''}><span>${stone}${label}</span></label>`;
  }).join('');
  openDialog('New game', 'new-game', `<form id="new-game-form">
    <label class="field-label" for="level">Opponent · estimated rating</label><select id="level">${options}</select>
    <p id="level-note" class="field-note">${chosen.description}</p>
    <fieldset><legend>Play as</legend><div class="side-picker">${colors}</div></fieldset>
    <div class="dialog-actions"><button class="button primary" type="submit">Start game</button></div></form>`);
  el('level').onchange = event => {
    rememberChoice(opponent, event.target.value);
    el('level-note').textContent = getLevel(event.target.value).description;
  };
  for (const radio of el('new-game-form').elements.side) {
    radio.onchange = () => rememberChoice(playAs, radio.value);
  }
  el('new-game-form').onsubmit = async event => {
    event.preventDefault();
    const level = getLevel(el('level').value);
    const side = new FormData(event.currentTarget).get('side');
    // Read the board when a button is pressed, not when the dialog opened: a reply that was
    // still being saved, or a move in another tab, has changed the position since then.
    const replaced = store.state.active;
    async function start() {
      const { active, revision } = store.state;
      // Only the game this dialog asked about may be discarded.
      if (active && active.id !== replaced?.id) {
        closeStaleDialog('The game on the board changed. Check it before starting a new one.');
        return;
      }
      await store.startGame({ playerColor: resolvePlayerColor(side), level }, revision, { replaceExisting: Boolean(active) });
      rememberChoice(opponent, level.id, showNotice);
      rememberChoice(playAs, side, showNotice);
      if (route() !== 'board') showRoute('board');
    }
    if (replaced?.moves.length) {
      confirmation('Replace this game?', 'Starting a new game discards the position against ' + replaced.level.name + '. This unfinished game will have no result or rating change.', 'Replace game', start);
    } else {
      const submit = event.currentTarget.querySelector('[type=submit]');
      submit.disabled = true;
      try { await start(); dialog.close(); } catch (error) { dialogError(error.message); }
      finally { submit.disabled = false; }
    }
  };
}

function gameOptions() {
  if (!store) return;
  const active = store.state.active;
  const styles = pieceSet.options.map(([value, label]) => `<option value="${value}">${label}</option>`).join('');
  openDialog('Game options', 'game-options', `<label class="field-label" for="piece-style">Piece set</label>
    <select id="piece-style">${styles}</select><div class="option-list">
    <button id="flip-board" class="button">${icon('flip')} Flip board</button>
    ${active ? '<button id="resign" class="button danger-link">' + icon('flag') + ' Resign game</button>' : ''}
    </div>`);
  el('piece-style').value = pageStyle.pieceSet;
  el('piece-style').onchange = event => {
    pageStyle.pieceSet = event.target.value;
    rememberChoice(pieceSet, pageStyle.pieceSet);
    drawBoard();
    renderSeats();
    renderMoves();
  };
  el('flip-board').onclick = () => {
    flipped = !flipped;
    rememberChoice(boardOrientation, flipped ? 'opponent' : 'player', showNotice);
    layoutBoard(); drawBoard();
    renderSeats();
    dialog.close();
  };
  if (active) {
    el('resign').onclick = () => confirmation('Resign this game?', 'Your game against ' + active.level.name + ' will count as a loss and update your practice rating.', 'Resign game', async () => {
      // Resign the game as it stands now. A reply saved after this dialog opened is part of it.
      const current = store.state.active;
      if (current?.id !== active.id) {
        closeStaleDialog('That game is no longer in progress.');
        return;
      }
      await store.resign(current.id, current.moves.length);
      dialog.close();
      gameEnd.show(current.id);
    }, true);
  }
}

// `returnTo` names the About text the player has just come back from.
function openSettings(returnTo) {
  const settings = [botMoveDelay, moveAnimation, appearance];
  const fields = settings.map(setting => {
    const options = setting.options.map(([value, label]) => `<option value="${value}">${label}</option>`).join('');
    return `<div class="timing-field"><label class="field-label" for="${setting.key}">${setting.label}</label>
      <select id="${setting.key}">${options}</select></div>`;
  }).join('');
  openDialog('Settings', 'app', `<div class="timing-settings">${fields}</div>`);
  for (const setting of settings) {
    const control = el(setting.key);
    control.value = readPreference(setting);
    control.onchange = () => {
      rememberChoice(setting, control.value);
      if (setting === appearance) applyAppearance();
    };
  }
  dialogBody.append(retention.settingsBlock());
  if (!installation.native) {
    const slot = document.createElement('div');
    slot.id = 'install-controls';
    dialogBody.append(slot);
    installControls();
  }
  dialogBody.append(renderAbout(openAboutDocument));
  if (returnTo) dialogBody.querySelector('[data-about="' + returnTo + '"]')?.focus();
}

// The license and privacy policy open in place, so they can be read without a browser.
function openAboutDocument(key) {
  openDialog(aboutDocuments[key].title, 'about-text', '', true);
  void renderAboutDocument(dialogBody, key, () => openSettings(key));
  focusDialog();
}

function installControls() {
  const { offlineReady, canInstall, standalone, error } = installation;
  const slot = el('install-controls');
  if (!slot) return;
  const status = offlineReady ? 'Ready offline' : error ? 'Offline setup interrupted' : 'Preparing offline…';
  const guidance = error || (!standalone && !canInstall ? 'To install Offline Chess, look in your browser’s menu for Install app or Add to Home screen. Not every browser offers it.' : standalone ? 'Offline Chess is installed on this device.' : 'Install Offline Chess for quick access from your home screen.');
  const setupNote = !offlineReady && !error ? '<p class="field-note">Stay connected until this says Ready offline.</p>' : '';
  slot.innerHTML = `<h3>${status}</h3>${setupNote}<p class="field-note">${escapeHtml(guidance)}</p><div class="backup-actions">
    ${error ? '<button id="retry-offline" class="button">Retry offline setup</button>' : ''}
    ${!standalone && canInstall ? '<button id="install-app" class="button primary">Install app</button>' : ''}</div>`;
  if (el('retry-offline')) el('retry-offline').onclick = prepareOffline;
  if (el('install-app')) el('install-app').onclick = () => { void promptInstall().catch(() => dialogError('Could not open the install prompt. Try the browser menu.')); };
}

function renderStats() {
  const state = store.state;
  if (cachedStatsGames === state.games && statsPageRendered === archivePage) return;
  const stats = getStats(state);
  const pageCount = Math.max(1, Math.ceil(stats.total / GAMES_PER_HISTORY_PAGE));
  archivePage = Math.min(archivePage, pageCount - 1);
  cachedStatsGames = state.games;
  statsPageRendered = archivePage;
  const countCards = [['Games',stats.total],['Wins',stats.wins],['Draws',stats.draws],['Losses',stats.losses]]
    .map(([label,n]) => `<div><strong class="stat-number">${n}</strong><span class="stat-label">${label}</span></div>`).join('');
  const opponents = new Map(LEVELS.map(level => [level.id,level]));
  for (const level of Object.values(stats.byLevel)) opponents.set(level.id,level);
  const rows = [...opponents.values()].map(level => {
    const line = stats.byLevel[level.id];
    return `<tr><td>${escapeHtml(level.name)}</td><td class="num">${line?.wins ?? 0}</td><td class="num">${line?.draws ?? 0}</td><td class="num">${line?.losses ?? 0}</td></tr>`;
  }).join('');
  const colorRows = ['w','b'].map(color => {
    const line = stats.byColor[color];
    return `<tr><td>${colorName(color)}</td><td class="num">${line.wins}</td><td class="num">${line.draws}</td><td class="num">${line.losses}</td></tr>`;
  }).join('');
  const historyRows = [];
  const newest = stats.total - 1 - archivePage * GAMES_PER_HISTORY_PAGE;
  for (let i = newest; i >= 0 && i > newest - GAMES_PER_HISTORY_PAGE; i--) {
    const record = state.games[i];
    const delta = signedChange(stats.ratingHistory[i].change);
    // A summary has no moves to replay or export, so it has no Review action.
    const action = isSummary(record) ? '<span class="saved-summary">Moves not kept</span>'
      : `<button class="button small" data-review="${i}">Review</button>`;
    historyRows.push(`<div class="game-row"><div><strong>${resultNames[record.result]} vs ${escapeHtml(record.level.name)}</strong><small>${escapeHtml(dateLabel(record.endedAt))} · ${colorName(record.playerColor)} · ${reasons[record.reason]}<br>Rating ${stats.ratingHistory[i].rating} (${delta})</small></div>${action}</div>`);
  }
  const pager = pageCount > 1 ? `<div class="archive-pager"><button class="button small" id="prev-history" ${archivePage ? '' : 'disabled'}>Newer</button><span>${archivePage + 1} / ${pageCount}</span><button class="button small" id="next-history" ${archivePage + 1 < pageCount ? '' : 'disabled'}>Older</button></div>` : '';
  const canShare = canShareHistory();
  const driveHelp = canShare ? 'For Google Drive, tap Share, then choose Drive.'
    : 'For Google Drive, upload the exported file.';
  const methodOpen = el('stats-quality')?.querySelector('.pc-quality-method')?.open;
  el('stats').innerHTML = `<div class="stats-header"><h1>Your record</h1><button class="button small" id="activity">${icon('trend')} Activity</button></div>
    <div class="stats-top"><div class="rating-card"><div class="kicker">Practice rating</div><div class="rating-value">${stats.rating}</div><p>${stats.provisional ? 'Provisional · ' + wordCount(stats.placementGamesRemaining, 'placement game') + ' left' : 'Established after ' + wordCount(PLACEMENT_GAMES, 'game')}</p>
    ${stats.total ? '<p>Peak ' + stats.peakRating + ' · Started at ' + stats.ratingHistory[0].ratingBefore + '</p>' : ''}</div>
    <div class="summary-card"><div class="stats-numbers">${countCards}</div></div></div>
    <div class="stats-columns"><div><section class="stats-card"><div class="section-head"><h2 id="stats-trend-title">Rating history</h2><button class="button small" id="open-trends">${icon('trend')} Trends</button></div><div id="stats-trend-preview" class="pc-trend-preview"></div></section>
    <section class="stats-card" id="stats-quality"></section>
    <section class="stats-card"><h2>By opponent</h2><table class="stat-rows"><thead><tr><th>Opponent</th><th class="num">Wins</th><th class="num">Draws</th><th class="num">Losses</th></tr></thead><tbody>${rows}</tbody></table></section>
    <section class="stats-card"><h2>By color</h2><table class="stat-rows"><thead><tr><th>Your color</th><th class="num">Wins</th><th class="num">Draws</th><th class="num">Losses</th></tr></thead><tbody>${colorRows}</tbody></table></section></div>
    <div><section class="stats-card"><div class="section-head"><h2>Game history</h2>${stats.total ? '<span>' + wordCount(stats.total,'game') + '</span>' : ''}</div>${historyRows.join('') || '<p class="stat-note">Finish a game to review its moves and result.</p>'}${pager}</section>
    <section class="stats-card"><h2>Device backup</h2><p class="field-note">Export your current game and all saved games, with all available moves, in a dated file. ${driveHelp}</p>
    <div class="backup-actions device-backup-actions"><button class="button small" id="export-backup" aria-label="Export backup">${icon('export')} Export</button>
    ${canShare ? '<button class="button small" id="share-history" aria-label="Share history">' + icon('share') + ' Share</button>' : ''}
    <button class="button small" id="import-backup" aria-label="Import backup">${icon('import')} Import</button></div></section></div></div>`;
  el('activity').onclick = () => {
    openDialog('Activity', 'activity', '', true);
    activityRevision = store.state.archiveRevision;
    updateActivity = renderActivity(dialogBody, store.state);
    focusDialog();
  };
  statsTrend = renderTrendPreview(el('stats-trend-preview'), el('stats-trend-title'), state.games, quality);
  el('open-trends').onclick = () => {
    openDialog('Trends', 'trends', '', true);
    updateTrends = renderTrends(dialogBody, store.state, quality);
    focusDialog();
  };
  updateStatsQuality = renderQualitySummary(el('stats-quality'), quality);
  if (methodOpen) el('stats-quality').querySelector('.pc-quality-method').open = true;
  for (const button of el('stats').querySelectorAll('[data-review]')) {
    button.onclick = () => reviewGame(state.games[Number(button.dataset.review)]);
  }
  if (el('prev-history')) el('prev-history').onclick = () => turnHistoryPage(-1);
  if (el('next-history')) el('next-history').onclick = () => turnHistoryPage(1);
  el('export-backup').onclick = () => exportBackup();
  if (canShare) el('share-history').onclick = () => exportBackup(showNotice, 'share');
  updateHistoryControls();
  el('import-backup').onclick = () => el('backup-file').click();
}

function turnHistoryPage(step) {
  archivePage += step;
  renderStats();
  // The pager was rebuilt. Keep the keyboard on the control just used, or on the other
  // one when that direction has run out.
  const used = el(step > 0 ? 'next-history' : 'prev-history');
  const other = el(step > 0 ? 'prev-history' : 'next-history');
  (used && !used.disabled ? used : other)?.focus();
}

function reviewGame(record) {
  quality.prioritize(record);
  openDialog('Game review', 'replay', '', true);
  updateReplayQuality = renderReplay(dialogBody, record, pieceUrl, quality);
  syncActivity();
  focusDialog();
}

// Game review and its move analysis live on Stats. Open the finished game there.
function reviewFromBoard({ id }) {
  const open = () => {
    const record = store.state.games.find(saved => saved.id === id);
    if (record && route() === 'stats') reviewGame(record);
  };
  if (route() === 'stats') open();
  else {
    window.addEventListener('hashchange', open, { once: true });
    showRoute('stats');
  }
}

async function playAgain(record, button) {
  const { active, games, revision } = store.state;
  if (active || games.at(-1)?.id !== record.id) {
    closeStaleDialog('The game on the board changed. Check it before starting a new one.');
    return;
  }
  button.disabled = true;
  try {
    // startGame checks this revision again at the point of writing. An active game is never replaced here.
    await store.startGame(nextGameOptions(record), revision);
    if (dialog.open && dialogBody.contains(button)) {
      dialog.close();
      squares.get(focusSquare)?.focus({ preventScroll: true });
    }
  } catch (error) {
    if (dialog.open && dialogBody.contains(button)) dialogError(error.message);
    else showNotice(error.message);
  } finally {
    button.disabled = false;
  }
}

const gameEnd = createGameEnd({
  board, dialog, dialogBody, announcer: el('match-announcer'), openDialog,
  getState: () => store.state,
  canShow: () => route() === 'board' && !dialog.open,
  onPlayAgain: playAgain,
  onNewGame: newGameDialog,
  onReview: reviewFromBoard,
});

const historyFileType = 'application/json';

function canShareHistory() {
  if (window.PocketChessAndroid?.shareHistory) return true;
  if (!navigator.share || !navigator.canShare) return false;
  try {
    return navigator.canShare({ files: [new File(['{}'], 'history.json', { type: historyFileType })] });
  } catch { return false; }
}

function updateHistoryControls() {
  for (const control of document.querySelectorAll('#export-backup, #share-history')) control.disabled = exportingHistory;
}

// Listen before opening the picker or chooser, so an immediate bridge error is reported too.
function androidFileResult(eventName, open) {
  return new Promise((resolve, reject) => {
    const onResult = event => resolve(event.detail?.status);
    window.addEventListener(eventName, onResult, { once: true });
    try { open(); }
    catch (error) {
      window.removeEventListener(eventName, onResult);
      reject(error);
    }
  });
}

async function shareHistory(filename, data, report) {
  const native = window.PocketChessAndroid;
  if (native?.shareHistory) {
    report('Opening the share menu…');
    const status = await androidFileResult('pocketchess-share', () => native.shareHistory(filename, data));
    if (status !== 'opened') throw new Error('Share menu unavailable');
    report('Share menu opened. Finish saving in the app you choose.');
    return;
  }
  const files = [new File([data], filename, { type: historyFileType })];
  if (!navigator.canShare({ files })) throw new Error('File sharing unavailable');
  report('Opening the share menu…');
  await navigator.share({ files });
  report('History shared. Check the receiving app for your file.');
}

async function saveHistory(filename, data, report) {
  const native = window.PocketChessAndroid;
  if (native?.saveFile) {
    report('Choose where to save your backup.');
    const status = await androidFileResult('pocketchess-export', () => native.saveFile(filename, historyFileType, data));
    report(status === 'saved' ? 'Backup saved.' : status === 'cancelled' ? 'Export canceled.' : 'Could not save the backup. Try again.');
    return;
  }
  const url = URL.createObjectURL(new Blob([data], { type: historyFileType }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  report('Backup download started.');
}

// The retention question supplies its own status line and uses the same save path as Stats.
async function exportBackup(report = showNotice, action = 'save') {
  if (exportingHistory) {
    report('A history export is already in progress.');
    return;
  }
  exportingHistory = true;
  updateHistoryControls();
  try {
    // Include checkpoints and games committed in other tabs before taking the snapshot.
    try { await store.flushPlayClock(); }
    catch { /* Storage may be full. Export the available record and its local time samples. */ }
    const filename = 'offline-chess-history-until-' + new Date().toISOString().replaceAll(':', '-') + '.json';
    const data = store.exportBackup();
    if (action === 'share') await shareHistory(filename, data, report);
    else await saveHistory(filename, data, report);
  } catch (error) {
    if (action === 'share') {
      report(error.name === 'AbortError' ? 'Sharing canceled.' : 'Could not share your history. Use Export backup to save the file.');
    } else report('Could not export the backup. Try again.');
  } finally {
    exportingHistory = false;
    updateHistoryControls();
  }
}

el('backup-file').onchange = async event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  const ticket = ++importRequest;
  const revision = store.state.revision;
  openDialog('Check backup', 'validate', '<p class="dialog-copy" role="status" id="import-progress">Checking the file…</p>');
  try {
    // A file this large is refused before any of it is read into memory.
    if (file.size > MAX_BACKUP_BYTES) {
      throw new Error('Could not import this backup. The file is larger than ' + MAX_BACKUP_BYTES / 2 ** 20 + ' MB.');
    }
    const backup = await prepareBackup(await file.text(), (checked,total) => {
      if (ticket === importRequest && el('import-progress')) el('import-progress').textContent = 'Checked ' + checked + ' of ' + wordCount(total,'game') + '.';
    });
    if (ticket !== importRequest || !dialog.open) return;
    const active = backup.active ? ' and one unfinished game' : '';
    const withoutMoves = backup.games.filter(isSummary).length;
    const summaries = withoutMoves ? ' (' + withoutMoves + ' saved without moves)' : '';
    let copy = 'This file contains ' + wordCount(backup.games.length,'finished game') + summaries + active + '.';
    const { games, active: currentGame } = store.state;
    if (games.length || currentGame) {
      if (games.length) {
        const current = wordCount(games.length,'finished game') + (currentGame ? ' and your current game' : '');
        copy += ' Importing it replaces ' + current + ' on this device.';
      } else {
        copy += ' Importing it replaces your current game.';
      }
      copy += ' Your practice rating will be recalculated from the imported games. To keep your current games, cancel and export a backup first.';
    }
    confirmation('Replace device record?', copy, 'Import backup', async () => {
      await store.replaceBackup(backup, revision);
      archivePage = 0; renderStats();
      showNotice('Backup imported.');
      // A file with more games with moves than this device keeps is never trimmed unasked.
      retention.check('import');
    });
  } catch (error) {
    if (ticket === importRequest && dialog.open) showImportProblem(error.message);
  }
};

function showImportProblem(message) {
  dialogBody.innerHTML = `<p id="import-problem" class="dialog-copy" role="alert"></p>
    <div class="dialog-actions"><button id="close-import" class="button" type="button">Close</button><button id="choose-another" class="button primary" type="button" autofocus>Choose another file</button></div>`;
  // The reason is the model's own sentence, shown as text.
  el('import-problem').textContent = message;
  el('close-import').onclick = () => dialog.close();
  el('choose-another').onclick = () => el('backup-file').click();
  focusDialog();
}

function render() {
  if (!store) return;
  const statsView = route() === 'stats';
  if (statsView) cancelSearch();
  syncActivity();
  refreshBoard();
  updateUndoControl();
  el('loading').hidden = true;
  el('play').hidden = statsView;
  el('stats').hidden = !statsView;
  const warning = el('storage-warning');
  warning.hidden = !store.warning; warning.textContent = store.warning;
  for (const [tab, current] of [['board', !statsView],['stats', statsView]]) {
    if (current) el(tab+'-tab').setAttribute('aria-current','page');
    else el(tab+'-tab').removeAttribute('aria-current');
  }
  if (statsView) renderStats();
  if (modalKind === 'trends' && dialog.open) updateTrends?.(store.state);
  if (modalKind === 'activity' && updateActivity && activityRevision !== store.state.archiveRevision) {
    activityRevision = store.state.archiveRevision;
    updateActivity(store.state);
  }
  void considerBot();
}

for (const link of document.querySelectorAll('a[href^="#"]')) {
  link.addEventListener('click', event => {
    if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    showRoute(link.hash.slice(1));
  });
}
el('app-menu').innerHTML = icon('gear');
el('board-fullscreen').innerHTML = icon('expand');
el('exit-fullscreen').innerHTML = icon('collapse');
const fullscreenBoard = enableBoardFullscreen(board, el('play'), dialog, el('board-fullscreen'), el('exit-fullscreen'));
el('close-dialog').innerHTML = icon('close');
el('new-game').innerHTML = icon('plus') + ' New game';
el('undo-turn').innerHTML = icon('undo') + ' Undo';
el('undo-turn').onclick = undoTurn;
el('game-options').innerHTML = icon('settings') + ' Game options';
el('new-game').onclick = newGameDialog;
el('game-options').onclick = gameOptions;
el('app-menu').onclick = () => openSettings();
el('close-dialog').onclick = () => dialog.close();
dialog.addEventListener('close', () => {
  // Browsers dispatch close on the next frame. A second picker may already be open.
  if (dialog.open) return;
  updateReplayQuality?.setVisible(false);
  stopBoardMotion(dialogBody.querySelector('.pc-replay-board'));
  if (route() === 'stats') statsTrend?.refreshSettings();
  modalKind = '';
  updateActivity = null;
  updateTrends = null;
  updateReplayQuality = null;
  quality.prioritize(null);
  syncActivity();
  importRequest++;
  void considerBot();
});
el('retry-bot').onclick = () => { botError = ''; renderStatus(); void considerBot(); };
window.addEventListener('hashchange', () => {
  clearViewMotion();
  if (dialog.open) dialog.close();
  const previousPreview = statsTrend;
  render();
  if (route() === 'stats' && previousPreview === statsTrend) statsTrend?.refreshSettings();
  window.scrollTo(0, 0);
});
window.addEventListener('storage', event => {
  if (event.key?.startsWith('pocket-chess-trend-') && route() === 'stats' && !dialog.open) statsTrend?.refreshSettings();
});
function foregroundChanged() {
  syncActivity();
  if (!appIsVisible()) { clearViewMotion(); cancelSearch(); }
  else if (store) store.refresh().then(render).catch(error => showNotice(error.message));
}
document.addEventListener('visibilitychange', foregroundChanged);
window.addEventListener('pocketchess-foreground', event => {
  nativeForeground = event.detail;
  foregroundChanged();
});
window.addEventListener('pagehide', () => {
  pageHidden = true;
  foregroundChanged();
});
window.addEventListener('pageshow', () => {
  pageHidden = false;
  foregroundChanged();
});
watchInstallation(status => { installation = status; if (modalKind === 'app') installControls(); });
watchAppearance();

async function boot() {
  store = await openGameStore();
  if (store.state.revision === 0 && !store.state.active && !store.state.games.length) {
    try { await store.startGame(nextGameOptions()); }
    catch (error) {
      await store.refresh();
      if (!store.state.active && !store.state.games.length) showNotice(error.message);
    }
  }
  store.subscribe(render);
  render();
  retention.start();
}
boot().catch(error => { el('loading').textContent = 'Could not open your board. ' + error.message + ' Reload to try again.'; });
