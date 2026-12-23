import { getMoveAnimationMs } from './play-settings.js';

// Independent moves can finish together when the bot replies immediately.
const activeMoves = new WeakMap();

export function stopBoardMotion(board) {
  for (const effect of activeMoves.get(board) ?? []) effect.stop();
}

/**
 * Let stopBoardMotion() end a board effect that another module animates. `stop` runs once,
 * whether the board stops it or the owner calls the returned function.
 */
export function trackBoardEffect(board, stop) {
  const effects = activeMoves.get(board) ?? new Set();
  activeMoves.set(board, effects);
  const effect = { touched: new Set(), stop: () => { if (effects.delete(effect)) stop(); } };
  effects.add(effect);
  return effect.stop;
}

/** Animate over the already-rendered destination. Resolve true on arrival, false on cancellation. */
export function animateMove(board, move, pieceUrl, backwards = false) {
  const duration = getMoveAnimationMs();
  if (!duration || !board.isConnected || typeof board.animate !== 'function' || !board.clientWidth) return;

  const slides = [{ from: move.from, to: move.to }];
  if (move.isKingsideCastle() || move.isQueensideCastle()) {
    const rank = move.from[1];
    slides.push(move.isKingsideCastle()
      ? { from: 'h' + rank, to: 'f' + rank }
      : { from: 'a' + rank, to: 'd' + rank });
  }
  const captureSquare = move.captured && (move.isEnPassant() ? move.to[0] + move.from[1] : move.to);
  const touched = new Set(slides.flatMap(slide => [slide.from, slide.to]));
  if (captureSquare) touched.add(captureSquare);
  const effects = activeMoves.get(board) ?? new Set();
  for (const effect of effects) {
    if ([...touched].some(square => effect.touched.has(square))) effect.stop();
  }
  activeMoves.set(board, effects);

  const squareAt = square => board.querySelector('[data-square="' + square + '"]');
  const animations = [];
  const travelers = [];
  const ghosts = [];
  function animate(node, frames, easing = 'linear') {
    animations.push(node.animate(frames, { duration, easing, fill: 'both' }));
  }
  function ghost(cell, color, type) {
    const node = document.createElement('span');
    node.className = 'pc-motion-ghost';
    node.setAttribute('aria-hidden', 'true');
    node.style.backgroundImage = 'url("' + pieceUrl(color, type) + '")';
    cell.append(node);
    ghosts.push(node);
    return node;
  }
  function slidePiece(node, origin, destination) {
    const a = origin.getBoundingClientRect();
    const b = destination.getBoundingClientRect();
    const size = node.getBoundingClientRect();
    // Percentages keep the path attached to the grid if the board resizes mid-move.
    const dx = 100 * (a.left + a.width / 2 - b.left - b.width / 2) / size.width;
    const dy = 100 * (a.top + a.height / 2 - b.top - b.height / 2) / size.height;
    node.classList.add('pc-motion-traveler');
    travelers.push(node);
    animate(node, [
      { transform: `translate(${dx}%, ${dy}%)` },
      { transform: 'translate(0%, 0%)' },
    ], 'cubic-bezier(.33, .12, .23, 1)');
  }

  for (const slide of slides) {
    const origin = squareAt(backwards ? slide.to : slide.from);
    const destination = squareAt(backwards ? slide.from : slide.to);
    const image = destination.querySelector('img');
    slidePiece(image, origin, destination);
    if (move.promotion && slide.from === move.from) {
      const outgoing = ghost(destination, move.color, backwards ? move.promotion : move.piece);
      slidePiece(outgoing, origin, destination);
      // The pawn changes shape at the promotion square in either direction of replay.
      const fadeIn = backwards
        ? [{ opacity: 0 }, { opacity: 1, offset: .34 }, { opacity: 1 }]
        : [{ opacity: 0 }, { opacity: 0, offset: .66 }, { opacity: 1 }];
      animate(image, fadeIn);
      animate(outgoing, fadeIn.map(frame => ({ ...frame, opacity: 1 - frame.opacity })));
    }
  }
  if (captureSquare) {
    const cell = squareAt(captureSquare);
    if (backwards) {
      animate(cell.querySelector('img'), [{ opacity: 0 }, { opacity: 1, offset: .55 }, { opacity: 1 }]);
    } else {
      const victim = ghost(cell, move.color === 'w' ? 'b' : 'w', move.captured);
      animate(victim, [{ opacity: 1 }, { opacity: 1, offset: .35 }, { opacity: 0, offset: .8 }, { opacity: 0 }]);
    }
  }

  function stop() {
    if (!effects.delete(effect)) return;
    for (const animation of animations) animation.cancel();
    for (const traveler of travelers) traveler.classList.remove('pc-motion-traveler');
    for (const node of ghosts) node.remove();
  }
  const effect = { touched, stop };
  effects.add(effect);
  return Promise.all(animations.map(animation => animation.finished)).then(
    () => { stop(); return true; },
    () => { stop(); return false; },
  );
}
