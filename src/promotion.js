import { getMoveAnimationMs } from './play-settings.js';
import { trackBoardEffect } from './motion.js';

const choices = [['q', 'Queen'], ['r', 'Rook'], ['b', 'Bishop'], ['n', 'Knight']];
const placement = ['--promote-left', '--promote-top', '--promote-width', '--promote-height', '--promote-square', '--promote-x'];
// The chooser on screen, if any: its own tidy-up.
let endCurrent = null;

/**
 * Ask which piece a pawn becomes, on the board itself. The four pieces stand on the file the
 * pawn arrives on, the queen on its square, and the rest of the board is quietened.
 *
 * This is the app's one dialog laid over the board, so its name, Escape, Android Back and the
 * return of focus work as they do for every other dialog. The pawn stays where it is until a
 * piece is chosen, so cancelling has nothing to put back.
 */
export function choosePromotion({ board, dialog, dialogBody, openDialog, square, color, pieceUrl }, choose) {
  endCurrent?.();
  let strip = null;
  // The dialog takes the board's box, in page coordinates so that it scrolls with the board.
  function place() {
    const frame = board.getBoundingClientRect();
    const cell = board.querySelector('[data-square="' + square + '"]')?.getBoundingClientRect();
    if (!cell || !frame.width) return;
    const values = [frame.left + window.scrollX, frame.top + window.scrollY, frame.width, frame.height,
      cell.width, cell.left + cell.width / 2 - frame.left];
    placement.forEach((name, index) => dialog.style.setProperty(name, values[index] + 'px'));
    // A player who has turned the board promotes on its bottom edge. The strip runs up from there.
    if (strip) strip.dataset.edge = cell.top + cell.height / 2 < frame.top + frame.height / 2 ? 'top' : 'bottom';
  }
  // Measured before it opens, so the dialog appears in place and the page has nothing to follow.
  place();
  openDialog('Promote your pawn', 'promote', '<p id="promote-note" class="sr-only">Choose a piece for ' + square + '.</p><div class="promotions">'
    + choices.map(([type, name]) => `<button type="button" data-promote="${type}"><img alt="" src="${pieceUrl(color, type)}">${name}</button>`).join('')
    + '</div>');
  dialog.setAttribute('aria-describedby', 'promote-note');
  strip = dialogBody.querySelector('.promotions');
  const buttons = [...strip.children];
  place();
  // The entrance is a board effect, so whatever stops the board's motion stops it too.
  const animations = [];
  const stopEntrance = trackBoardEffect(board, () => { for (const animation of animations) animation.cancel(); });

  for (const button of buttons) button.onclick = () => {
    stopEntrance();
    choose(button.dataset.promote);
  };
  // Up and Down walk the strip as it is drawn.
  strip.onkeydown = event => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    buttons[buttons.indexOf(document.activeElement) + (strip.dataset.edge === 'bottom' ? -step : step)]?.focus();
  };
  // A tap anywhere else, on the quietened board or beside it, cancels as Escape does.
  function dismiss(event) {
    if (dialog.dataset.kind !== 'promote' || event.target.closest('.promotions, button')) return;
    if (dialog.dispatchEvent(new Event('cancel', { cancelable: true }))) dialog.close();
  }
  function closed() {
    // Browsers dispatch close a frame late. A chooser opened since then is still in use.
    if (!dialog.open || dialog.dataset.kind !== 'promote') end();
  }
  function end() {
    if (endCurrent !== end) return;
    endCurrent = null;
    stopEntrance();
    watcher?.disconnect();
    window.removeEventListener('resize', place);
    dialog.removeEventListener('click', dismiss);
    dialog.removeEventListener('close', closed);
    for (const name of placement) dialog.style.removeProperty(name);
  }
  const watcher = typeof ResizeObserver === 'function' ? new ResizeObserver(place) : null;
  watcher?.observe(board);
  window.addEventListener('resize', place);
  dialog.addEventListener('click', dismiss);
  dialog.addEventListener('close', closed);
  endCurrent = end;

  // The board dims, the queen is there at once and the other three unroll from her, at the
  // pace of a move. With move animation Off nothing moves.
  const speed = getMoveAnimationMs();
  if (speed && typeof strip.animate === 'function') {
    const duration = Math.min(160, speed * .6);
    const folded = strip.dataset.edge === 'bottom' ? 'inset(75% -40px -40px)' : 'inset(-40px -40px 75%)';
    animations.push(dialogBody.animate([{ backgroundColor: 'transparent' }, {}], { duration, easing: 'ease-out' }),
      strip.animate([{ clipPath: folded }, { clipPath: 'inset(-40px)' }], { duration, easing: 'cubic-bezier(.33, .12, .23, 1)' }));
    Promise.all(animations.map(animation => animation.finished)).then(stopEntrance, stopEntrance);
  } else stopEntrance();
}
