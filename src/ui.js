import { Chess } from 'chess.js';
import { getBotMove, cancelBotMove } from './engine.js';
import { LEVELS, getLevel } from './levels.js';
import { openGameStore, getStats, lastPlayerMoveIndex, replayGame, prepareBackup } from './model.js';
import { watchInstallation, promptInstall, prepareOffline } from './install.js';
import { botMoveDelay, moveAnimation, readPreference, savePreference } from './play-settings.js';
import { renderActivity, renderReplay } from './insights.js';
import { createQualityStore } from './quality-store.js';
import { renderQualitySummary } from './quality-view.js';
import { renderTrends } from './trends.js';
import { animateMove, stopBoardMotion } from './motion.js';
import { createGameEnd } from './game-end.js';
import './style.css';
import './insights.css';
import './quality.css';
import './trends.css';
import './game-end.css';

const el = id => document.getElementById(id);
const board = el('board');
const dialog = el('dialog');
const dialogBody = el('dialog-body');
const pieceNames = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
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
  flip: '<path d="M4 8h15m-4-4 4 4-4 4M20 16H5m4 4-4-4 4-4"/>',
  flag: '<path d="M5 21V4c4-4 8 3 14-1v11c-6 4-10-3-14 1"/>',
  settings: '<path d="M4 8h5m5 0h6M4 16h9m5 0h2"/><circle cx="11.5" cy="8" r="2.5"/><circle cx="15.5" cy="16" r="2.5"/>',
  trend: '<path d="M3 17l6-6 4 4 8-10m-6 0h6v6"/>',
  export: '<path d="M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5"/>',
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
let pieceStyle = 'classic';
try { if (localStorage.getItem('pocket-chess-piece-style') === 'wood') pieceStyle = 'wood'; } catch { /* Use the default artwork. */ }
const woodUrl = (color, type) => import.meta.env.BASE_URL + 'pieces/' + color + type + '.webp';
const pieceUrl = (color, type) => pieceStyle === 'wood' ? woodUrl(color, type) : import.meta.env.BASE_URL + 'pieces/classic/' + color + type + '.svg';
const wordCount = (value, noun) => value + ' ' + noun + (value === 1 ? '' : 's');
const dateLabel = timestamp => new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' }).format(timestamp);
const squares = new Map();
let store;
let game;
let position = new Chess();
let seenRevision = -1;
let pendingBoardMove = null;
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
let archivePage = 0;
let noticeTimer;
let importRequest = 0;
let cachedStatsGames = null;
let statsPageRendered = -1;
const quality = createQualityStore();
let updateStatsQuality;
let updateReplayQuality;

function syncQualityRoute() {
  const statsView = route() === 'stats';
  if (statsView && store) quality.setGames(store.state.games);
  quality.setActive(statsView && (!dialog.open || modalKind === 'replay' || modalKind === 'trends'));
}

function updateQualityViews() {
  if (route() !== 'stats') return;
  updateStatsQuality?.();
  if (dialog.open && modalKind === 'replay') updateReplayQuality?.();
  if (dialog.open && modalKind === 'trends') updateTrends?.(store.state);
}
quality.subscribe(updateQualityViews);

function showNotice(message) {
  clearTimeout(noticeTimer);
  const notice = el('notice');
  notice.textContent = message;
  notice.hidden = false;
  noticeTimer = setTimeout(() => { notice.hidden = true; }, 6500);
}

function openDialog(title, kind, html = '', wide = false) {
  clearViewMotion();
  cancelSearch();
  modalKind = kind;
  if (kind !== 'trends') updateTrends = null;
  if (kind !== 'replay' && updateReplayQuality) {
    updateReplayQuality = null;
    quality.prioritize(null);
  }
  el('dialog-title').textContent = title;
  dialog.classList.toggle('wide', wide);
  dialog.dataset.kind = kind;
  dialog.removeAttribute('aria-describedby');
  dialogBody.innerHTML = html;
  dialog.scrollTop = 0;
  if (!dialog.open) dialog.showModal();
  else el('close-dialog').focus({ preventScroll: true });
  syncQualityRoute();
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

function orientation() {
  const color = game?.playerColor ?? 'w';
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

function drawBoard() {
  const lastMove = game?.moves.at(-1);
  const lastFrom = lastMove?.slice(0, 2);
  const lastTo = lastMove?.slice(2, 4);
  const inCheck = position.isCheck();
  for (const [square, cell] of squares) {
    const piece = position.get(square);
    const dark = (square.charCodeAt(0) - 97 + Number(square[1])) % 2 === 1;
    const isTarget = destinations.some(move => move.to === square);
    const classes = ['square'];
    if (dark) classes.push('dark');
    if (square === lastFrom || square === lastTo) classes.push('last');
    if (square === selected) classes.push('selected');
    if (isTarget) classes.push('legal');
    if (isTarget && piece) classes.push('capture');
    const checked = inCheck && piece?.type === 'k' && piece.color === position.turn();
    if (checked) classes.push('checked');
    cell.className = classes.join(' ');
    const role = piece ? colorName(piece.color) + ' ' + pieceNames[piece.type] : 'empty';
    cell.setAttribute('aria-label', [square, role, checked && 'in check', isTarget && 'legal move'].filter(Boolean).join(', '));
    cell.setAttribute('aria-pressed', String(square === selected));
    cell.tabIndex = square === focusSquare ? 0 : -1;
    const symbol = piece ? piece.color + piece.type : '';
    const artChanged = symbol && cell.dataset.style !== pieceStyle;
    if (symbol !== (cell.dataset.piece || '') || artChanged) {
      cell.dataset.style = pieceStyle;
      cell.dataset.piece = symbol;
      if (piece) {
        const img = new Image();
        img.alt = '';
        img.draggable = false;
        img.src = pieceUrl(piece.color, piece.type);
        cell.replaceChildren(img);
      } else cell.replaceChildren();
    }
  }
}

function renderSeat(id, color, rating) {
  const you = color === (game?.playerColor ?? 'w');
  const title = you ? 'You' : (game?.level.name ?? 'Opponent');
  const sub = you ? 'Rating ' + rating : game ? 'Bot · ~' + game.level.rating : '';
  el(id).innerHTML = `<span class="token"><img alt="" src="${pieceUrl(color, you ? 'k' : 'n')}"></span>
    <span class="identity"><strong>${escapeHtml(title)}</strong><span class="seat-sub">${sub}</span></span>
    <span class="side-name"><span aria-hidden="true" class="stone ${color === 'b' ? 'black' : ''}"></span>${colorName(color)}</span>`;
}

function renderSeats() {
  const rating = getStats(store.state).rating;
  renderSeat('top-seat', otherColor(orientation()), rating);
  renderSeat('bottom-seat', orientation(), rating);
}

function renderStatus() {
  if (!store) return;
  const active = store.state.active;
  const turn = position.turn();
  const moveNo = Math.floor((game?.moves.length ?? 0) / 2) + 1;
  el('move-number').textContent = active ? 'Move ' + moveNo + ' · ' + colorName(turn) : 'Final position';
  let title, guidance;
  if (!game) {
    title = 'Start a game';
    guidance = 'Choose an opponent and a side to play.';
    el('move-number').textContent = '';
  } else if (game.result) {
    title = ({ win:'You won', loss:'You lost', draw:'Draw' })[game.result];
    const row = getStats(store.state).ratingHistory.at(-1);
    const delta = row.change >= 0 ? '+' + row.change : '−' + Math.abs(row.change);
    guidance = `${reasons[game.reason]}. Your rating is ${row.rating} (${delta}).`;
  } else if (turn !== game.playerColor) {
    title = botError ? 'Move interrupted' : 'Opponent to move';
    guidance = botError || game.level.name + (position.isCheck() ? ' is finding a reply to check.' : ' is choosing a move.');
  } else {
    title = position.isCheck() ? 'You’re in check' : 'Your move';
    if (selected) guidance = destinations.length
      ? 'Choose a highlighted square for your ' + pieceNames[position.get(selected).type] + '.'
      : 'This piece has no legal moves. Choose another.';
    else if (position.isCheck()) guidance = 'Move the king, block the check, or capture the attacker.';
    else if (game.moves.length === 0) guidance = 'Tap a piece, then tap a highlighted square.';
    else {
      const san = position.history().at(-1);
      guidance = game.level.name + ' played ' + san + '.';
    }
  }
  if (el('match-title').textContent !== title) el('match-title').textContent = title;
  el('match-guidance').textContent = guidance;
  el('retry-bot').hidden = !botError;
}

function renderMoves() {
  const history = position.history();
  el('ply-count').textContent = history.length ? wordCount(history.length, 'ply').replace(/plys$/, 'plies') : '';
  const head = '<div class="move-head"><span>#</span><span>White</span><span>Black</span></div>';
  if (!history.length) {
    el('moves').innerHTML = head + '<p class="empty-moves">Moves appear here as you play.</p>';
    return;
  }
  const scrollBefore = el('moves').querySelector('.move-scroll');
  const onLatest = !scrollBefore || scrollBefore.scrollTop + scrollBefore.clientHeight >= scrollBefore.scrollHeight - 4;
  const previousTop = scrollBefore?.scrollTop || 0;
  const rows = [];
  for (let i = 0; i < history.length; i += 2) {
    rows.push(`<div class="move-row"><span class="number">${i / 2 + 1}.</span><span class="${i === history.length - 1 ? 'latest' : ''}">${history[i]}</span><span class="${i + 1 === history.length - 1 ? 'latest' : ''}">${history[i + 1] ?? '…'}</span></div>`);
  }
  el('moves').innerHTML = head + '<div class="move-scroll" tabindex="0" aria-label="Recorded moves">' + rows.join('') + '</div>';
  const scroller = el('moves').querySelector('.move-scroll');
  scroller.scrollTop = onLatest ? scroller.scrollHeight : previousTop;
}

function refreshBoard() {
  if (!store || seenRevision === store.state.revision) return;
  cancelSearch();
  botError = '';
  const previousId = game?.id;
  const previousColor = game?.playerColor;
  game = store.state.active || store.state.games.at(-1);
  // Keep a preceding, independent piece in flight while the other side's move commits.
  if (!pendingBoardMove || pendingBoardMove.id !== game?.id || pendingBoardMove.revision !== store.state.revision - 1
      || pendingBoardMove.nextPly !== game.moves.length || pendingBoardMove.uci !== game.moves.at(-1)) {
    stopBoardMotion(board);
  }
  position = game ? replayGame(game) : new Chess();
  seenRevision = store.state.revision;
  setSelection(null);
  if (previousId !== game?.id || previousColor !== game?.playerColor || !squares.size) {
    try { flipped = game?.id === sessionStorage.getItem('flipped-game'); } catch { flipped = false; }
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
        || route() !== 'board' || document.hidden || (dialog.open && modalKind !== 'promote')) return;
    animateMove(board, new Chess(before).move(move), pieceUrl);
  } catch (error) {
    if (pendingBoardMove === request) stopBoardMotion(board);
    throw error;
  } finally {
    if (pendingBoardMove === request) pendingBoardMove = null;
  }
}

async function considerBot() {
  if (!store || saving || botToken || botError || dialog.open || document.hidden || route() !== 'board') return;
  const { active, revision } = store.state;
  if (!active || active.playerColor === position.turn()) return;
  const token = new AbortController();
  botToken = token;
  try {
    const delay = waitForBotDelay(Number(readPreference(botMoveDelay)), token.signal);
    const [move] = await Promise.all([getBotMove(position, active.level.id), delay]);
    if (!move || token.signal.aborted || store.state.revision !== revision ||
        dialog.open || document.hidden || route() !== 'board') return;
    botToken = null;
    await playBoardMove(active.id, active.moves.length, move, revision);
    gameEnd.show(active.id);
  } catch (error) {
    if (token.signal.aborted || error.name === 'AbortError' || store.state.revision !== revision) return;
    botError = 'Your position is saved. Try the opponent’s move again.';
    renderStatus();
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

async function undoTurn() {
  if (saving || dialog.open || lastPlayerMoveIndex(store?.state.active) < 0) return;
  saving = true;
  updateUndoControl();
  cancelSearch();
  clearViewMotion();
  try {
    await store.undoTurn();
    showNotice('Move taken back.');
  } catch (error) {
    showNotice(error.message);
  } finally {
    saving = false;
    updateUndoControl();
    void considerBot();
  }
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
  focusSquare = square;
  const target = destinations.find(move => move.to === square);
  if (target) {
    const revision = store.state.revision;
    if (target.promotion) {
      const from = selected;
      openDialog('Promote your pawn', 'promote',
        '<p class="dialog-copy">Choose a piece for ' + square + '.</p><div class="promotions">' +
        ['q','r','b','n'].map(type => `<button data-promote="${type}"><img alt="" src="${pieceUrl(game.playerColor,type)}">${pieceNames[type][0].toUpperCase() + pieceNames[type].slice(1)}</button>`).join('') + '</div>');
      for (const button of dialogBody.querySelectorAll('[data-promote]')) button.onclick = () => {
        void movePiece({ from, to: square, promotion: button.dataset.promote }, revision);
      };
    } else void movePiece({ from: selected, to: square }, revision);
    return;
  }
  const ownPiece = position.get(square)?.color === game.playerColor;
  setSelection(ownPiece && square !== selected ? square : null);
  drawBoard();
  renderStatus();
}

board.onclick = event => {
  const cell = event.target.closest('[data-square]');
  if (cell) chooseSquare(cell.dataset.square);
};
board.onkeydown = event => {
  const deltas = { ArrowLeft:-1, ArrowRight:1, ArrowUp:-8, ArrowDown:8 };
  if (event.key === 'Escape') { setSelection(null); drawBoard(); renderStatus(); return; }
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

function newGameDialog() {
  if (!store) return;
  const revision = store.state.revision;
  const active = store.state.active;
  const chosen = getLevel(game?.level.id ?? LEVELS[0].id);
  const options = LEVELS.map(level => `<option value="${level.id}" ${level.id === chosen.id ? 'selected' : ''}>${level.name} · ~${level.rating}</option>`).join('');
  const color = game?.playerColor || 'w';
  const colors = [['w','White'],['b','Black'],['random','Random']].map(([value, label]) => `<label><input type="radio" name="side" value="${value}" ${value === color ? 'checked' : ''}>${value === 'random' ? '' : '<span aria-hidden="true" class="stone ' + (value === 'b' ? 'black' : '') + '"></span>'}${label}</label>`).join('');
  openDialog('New game', 'new-game', `<form id="new-game-form">
    <label class="field-label" for="level">Opponent · estimated rating</label><select id="level">${options}</select>
    <p id="level-note" class="field-note">${chosen.description}</p>
    <fieldset><legend>Play as</legend><div class="side-picker">${colors}</div></fieldset>
    <div class="dialog-actions"><button class="button primary" type="submit">Start game</button></div></form>`);
  el('level').onchange = event => { el('level-note').textContent = getLevel(event.target.value).description; };
  el('new-game-form').onsubmit = async event => {
    event.preventDefault();
    const level = getLevel(el('level').value);
    const side = new FormData(event.currentTarget).get('side');
    const playerColor = side === 'random' ? (Math.random() < 0.5 ? 'w' : 'b') : side;
    async function start() {
      await store.startGame({ playerColor, level }, revision, { replaceExisting: Boolean(active) });
      if (route() !== 'board') location.hash = 'board';
    }
    if (active && active.moves.length) {
      confirmation('Replace this game?', 'Starting a new game discards the position against ' + active.level.name + '. This unfinished game will have no result or rating change.', 'Replace game', start);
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
  openDialog('Game options', 'game-options', `<label class="field-label" for="piece-style">Piece set</label>
    <select id="piece-style"><option value="classic">Classic silhouettes</option><option value="wood">Carved wood</option></select><div class="option-list">
    <button id="flip-board" class="button">${icon('flip')} Flip board</button>
    ${active ? '<button id="resign" class="button danger-link">' + icon('flag') + ' Resign game</button>' : ''}
    </div>`);
  el('piece-style').value = pieceStyle;
  el('piece-style').onchange = event => {
    pieceStyle = event.target.value;
    try { localStorage.setItem('pocket-chess-piece-style', pieceStyle); } catch { /* The choice lasts for this session. */ }
    drawBoard();
    renderSeats();
  };
  el('flip-board').onclick = () => {
    flipped = !flipped;
    try { if (flipped) sessionStorage.setItem('flipped-game', game?.id || ''); else sessionStorage.removeItem('flipped-game'); } catch { /* Orientation still works in this tab. */ }
    layoutBoard(); drawBoard();
    renderSeats();
    dialog.close();
  };
  if (active) {
    const revision = store.state.revision;
    el('resign').onclick = () => confirmation('Resign this game?', 'Your game against ' + active.level.name + ' will count as a loss and update your practice rating.', 'Resign game', async () => {
      await store.resign(active.id, active.moves.length, revision);
      dialog.close();
      gameEnd.show(active.id);
    }, true);
  }
}

function openSettings() {
  const settings = [botMoveDelay, moveAnimation];
  const fields = settings.map(setting => {
    const options = setting.options.map(([value, label]) => `<option value="${value}">${label}</option>`).join('');
    return `<div class="timing-field"><label class="field-label" for="${setting.key}">${setting.label}</label>
      <select id="${setting.key}">${options}</select></div>`;
  }).join('');
  openDialog('Settings', 'app', `<div class="timing-settings">${fields}</div><div id="install-controls"></div>`);
  for (const setting of settings) {
    const control = el(setting.key);
    control.value = readPreference(setting);
    control.onchange = () => {
      if (!savePreference(setting, control.value)) dialogError('This preference will last until you close the app. Device storage is unavailable.');
    };
  }
  installControls();
}

function installControls() {
  const { offlineReady, canInstall, standalone, error } = installation;
  const slot = el('install-controls');
  if (!slot) return;
  const status = offlineReady ? 'Ready offline' : error ? 'Offline setup interrupted' : 'Preparing offline…';
  const guidance = error || (!standalone && !canInstall ? 'In Android Chrome, open the browser menu and choose Install app or Add to Home screen.' : standalone ? 'Offline Chess is installed on this device.' : 'Install Offline Chess for quick access from your home screen.');
  slot.innerHTML = `<h3>${status}</h3><p class="field-note">${escapeHtml(guidance)}</p><div class="backup-actions">
    ${error ? '<button id="retry-offline" class="button">Retry offline setup</button>' : ''}
    ${!standalone && canInstall ? '<button id="install-app" class="button primary">Install app</button>' : ''}</div>`;
  if (el('retry-offline')) el('retry-offline').onclick = prepareOffline;
  if (el('install-app')) el('install-app').onclick = () => { void promptInstall().catch(() => dialogError('Could not open the install prompt. Try the browser menu.')); };
}

function ratingChart(stats) {
  if (!stats.total) return '<p class="stat-note">Your first result starts your rating history.</p>';
  const values = [stats.ratingHistory[0].ratingBefore, ...stats.ratingHistory.map(entry => entry.rating)];
  let min = Infinity, max = -Infinity;
  for (const value of values) { min = Math.min(min,value); max = Math.max(max,value); }
  const span = Math.max(1,max-min);
  const points = values.map((v,i) => (4 + (i * 292 / Math.max(1,values.length-1))).toFixed(2) + ',' + (max === min ? 34 : 62 - (v-min)*55/span).toFixed(2)).join(' ');
  return `<svg class="rating-chart" role="img" aria-label="Practice rating from ${values[0]} to ${stats.rating}" viewBox="0 0 300 68" preserveAspectRatio="none"><path d="M0 63h300" fill="none" stroke="var(--line)"/><polyline points="${points}" stroke="currentColor" stroke-width="2.8" vector-effect="non-scaling-stroke" fill="none"/></svg><p class="stat-note">Peak ${stats.peakRating} · Started at ${values[0]}</p>`;
}

function renderStats() {
  const state = store.state;
  if (cachedStatsGames === state.games && statsPageRendered === archivePage) return;
  const stats = getStats(state);
  const pageCount = Math.max(1,Math.ceil(stats.total / 10));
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
  const newest = stats.total - 1 - archivePage * 10;
  for (let i = newest; i >= 0 && i > newest - 10; i--) {
    const record = state.games[i];
    const change = stats.ratingHistory[i].change;
    const delta = change > 0 ? '+' + change : String(change);
    historyRows.push(`<div class="game-row"><div><strong>${resultNames[record.result]} vs ${escapeHtml(record.level.name)}</strong><small>${escapeHtml(dateLabel(record.endedAt))} · ${colorName(record.playerColor)} · ${reasons[record.reason]}<br>Rating ${stats.ratingHistory[i].rating} (${delta})</small></div><button class="button small" data-review="${i}">Review</button></div>`);
  }
  const pager = pageCount > 1 ? `<div class="archive-pager"><button class="button small" id="prev-history" ${archivePage ? '' : 'disabled'}>Newer</button><span>${archivePage + 1} / ${pageCount}</span><button class="button small" id="next-history" ${archivePage + 1 < pageCount ? '' : 'disabled'}>Older</button></div>` : '';
  el('stats').innerHTML = `<div class="stats-header"><h1>Your record</h1><button class="button small" id="activity">${icon('trend')} Activity</button></div>
    <div class="stats-top"><div class="rating-card"><div class="kicker">Practice rating</div><div class="rating-value">${stats.rating}</div><p>${stats.provisional ? 'Provisional · ' + wordCount(stats.placementGamesRemaining,'game') + ' to establish' : 'Established on this device'}</p></div>
    <div class="summary-card"><div class="stats-numbers">${countCards}</div></div></div>
    <div class="stats-columns"><div><section class="stats-card"><div class="section-head"><h2>Rating history</h2><button class="button small" id="open-trends">${icon('trend')} Trends</button></div>${ratingChart(stats)}</section>
    <section class="stats-card" id="stats-quality"></section>
    <section class="stats-card"><h2>By opponent</h2><table class="stat-rows"><thead><tr><th>Opponent</th><th class="num">Wins</th><th class="num">Draws</th><th class="num">Losses</th></tr></thead><tbody>${rows}</tbody></table></section>
    <section class="stats-card"><h2>By color</h2><table class="stat-rows"><thead><tr><th>Your color</th><th class="num">Wins</th><th class="num">Draws</th><th class="num">Losses</th></tr></thead><tbody>${colorRows}</tbody></table></section></div>
    <div><section class="stats-card"><div class="section-head"><h2>Game history</h2><span>${wordCount(stats.total,'game')}</span></div>${historyRows.join('') || '<p class="stat-note">Finish a game to review its moves and result.</p>'}${pager}</section>
    <section class="stats-card"><h2>Device backup</h2><p class="field-note">Save your current position and game history in a JSON file.</p><div class="backup-actions"><button class="button small" id="export-backup">${icon('export')} Export backup</button><button class="button small" id="import-backup">${icon('import')} Import backup</button></div></section></div></div>`;
  el('activity').onclick = () => { openDialog('Activity', 'activity', '', true); activityRevision = store.state.archiveRevision; updateActivity = renderActivity(dialogBody, store.state); };
  el('open-trends').onclick = () => {
    openDialog('Trends', 'trends', '', true);
    updateTrends = renderTrends(dialogBody, store.state, quality);
  };
  updateStatsQuality = renderQualitySummary(el('stats-quality'), quality);
  for (const button of el('stats').querySelectorAll('[data-review]')) {
    button.onclick = () => reviewGame(state.games[Number(button.dataset.review)]);
  }
  if (el('prev-history')) el('prev-history').onclick = () => { archivePage--; renderStats(); };
  if (el('next-history')) el('next-history').onclick = () => { archivePage++; renderStats(); };
  el('export-backup').onclick = exportBackup;
  el('import-backup').onclick = () => el('backup-file').click();
}

function reviewGame(record) {
  quality.prioritize(record);
  openDialog('Game review', 'replay', '', true);
  updateReplayQuality = renderReplay(dialogBody, record, pieceUrl, quality);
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
    location.hash = 'stats';
  }
}

const gameEnd = createGameEnd({
  board, dialog, dialogBody, heading: el('match-title'), openDialog,
  getState: () => store.state,
  canShow: () => route() === 'board' && !dialog.open,
  onNewGame: newGameDialog,
  onReview: reviewFromBoard,
});

function exportBackup() {
  const filename = 'offline-chess-' + new Date().toISOString().slice(0,10) + '.json';
  const data = store.exportBackup();
  if (window.PocketChessAndroid?.saveFile) {
    const onExport = event => {
      const status = event.detail?.status;
      showNotice(status === 'saved' ? 'Backup saved.' : status === 'cancelled' ? 'Export canceled.' : 'Could not save the backup. Try again.');
    };
    window.addEventListener('pocketchess-export', onExport, { once:true });
    try { window.PocketChessAndroid.saveFile(filename, 'application/json', data); }
    catch { window.removeEventListener('pocketchess-export', onExport); showNotice('Could not open the file picker. Try again.'); }
    return;
  }
  const url = URL.createObjectURL(new Blob([data], {type:'application/json'}));
  const link = document.createElement('a');
  link.href = url; link.download = filename;
  document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  showNotice('Backup download started.');
}

el('backup-file').onchange = async event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  const ticket = ++importRequest;
  const revision = store.state.revision;
  openDialog('Check backup', 'validate', '<p class="dialog-copy" role="status" id="import-progress">Checking the file…</p>');
  try {
    const backup = await prepareBackup(await file.text(), (checked,total) => {
      if (ticket === importRequest && el('import-progress')) el('import-progress').textContent = 'Checked ' + checked + ' of ' + wordCount(total,'game') + '.';
    });
    if (ticket !== importRequest || !dialog.open) return;
    const active = backup.active ? ' and one unfinished game' : '';
    const current = wordCount(store.state.games.length,'finished game') + (store.state.active ? ' and your current game' : '');
    confirmation('Replace device record?', 'This file contains ' + wordCount(backup.games.length,'finished game') + active + '. Importing it replaces ' + current + ' on this device.', 'Import backup', async () => {
      await store.replaceBackup(backup, revision);
      archivePage = 0; renderStats();
      showNotice('Backup imported.');
    });
  } catch (error) {
    if (ticket === importRequest && dialog.open) { el('import-progress').textContent = ''; dialogError(error.message); }
  }
};

function render() {
  if (!store) return;
  const statsView = route() === 'stats';
  if (statsView) cancelSearch();
  syncQualityRoute();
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

el('app-menu').innerHTML = icon('gear');
el('close-dialog').innerHTML = icon('close');
el('new-game').innerHTML = icon('plus') + ' New game';
el('undo-turn').innerHTML = icon('undo') + ' Undo';
el('undo-turn').onclick = undoTurn;
el('game-options').innerHTML = icon('settings') + ' Game options';
el('new-game').onclick = newGameDialog;
el('game-options').onclick = gameOptions;
el('app-menu').onclick = openSettings;
el('close-dialog').onclick = () => dialog.close();
dialog.addEventListener('close', () => {
  // Browsers dispatch close on the next frame. A second picker may already be open.
  if (dialog.open) return;
  stopBoardMotion(dialogBody.querySelector('.pc-replay-board'));
  modalKind = '';
  updateActivity = null;
  updateTrends = null;
  updateReplayQuality = null;
  quality.prioritize(null);
  syncQualityRoute();
  importRequest++;
  void considerBot();
});
window.addEventListener('pagehide', clearViewMotion);
el('retry-bot').onclick = () => { botError = ''; renderStatus(); void considerBot(); };
window.addEventListener('hashchange', () => {
  clearViewMotion();
  if (dialog.open) dialog.close();
  render();
  window.scrollTo(0, 0);
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { clearViewMotion(); cancelSearch(); }
  else if (store) store.refresh().then(render).catch(error => showNotice(error.message));
});
watchInstallation(status => { installation = status; if (modalKind === 'app') installControls(); });

async function boot() {
  store = await openGameStore();
  if (store.state.revision === 0 && !store.state.active && !store.state.games.length) {
    try { await store.startGame({ playerColor: 'w', level: LEVELS[0] }); }
    catch (error) {
      await store.refresh();
      if (!store.state.active && !store.state.games.length) showNotice(error.message);
    }
  }
  store.subscribe(render);
  render();
}
boot().catch(error => { el('loading').textContent = 'Could not open your board. ' + error.message + ' Reload to try again.'; });
