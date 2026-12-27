import './board-fullscreen.css';

export function enableBoardFullscreen(board, play, dialog, expand, collapse) {
  const root = document.documentElement;
  let active = false;
  let backingOut = false;
  let focusAfterBack;
  let afterBack;
  let scrollX, scrollY;
  let twoFingerTap;
  let interaction = 0, interactionAtExit;
  for (const type of ['pointerdown', 'keydown', 'wheel', 'touchmove']) {
    window.addEventListener(type, () => { interaction++; }, { capture: true, passive: true });
  }

  function leave(focusTarget = expand, removeEntry = true) {
    if (!active) return false;
    interactionAtExit = interaction;
    active = false;
    twoFingerTap = null;
    root.classList.remove('board-only');
    collapse.hidden = true;
    if (window.PocketChessAndroid?.setImmersive) window.PocketChessAndroid.setImmersive(false);
    else if (document.fullscreenElement === root) document.exitFullscreen().catch(() => {});
    if (focusTarget) {
      window.scrollTo(scrollX, scrollY);
      if (!dialog.open) focusTarget.focus({ preventScroll: true });
    }
    if (removeEntry && history.state?.chessBoardOnly) {
      backingOut = true;
      focusAfterBack = focusTarget;
      history.back();
    }
    return true;
  }

  function showBoardOnly() {
    active = true;
    scrollX = window.scrollX;
    scrollY = window.scrollY;
    document.getElementById('notice').hidden = true;
    root.classList.add('board-only');
    collapse.hidden = false;
    board.querySelector('[tabindex="0"]')?.focus({ preventScroll: true });
  }
  function rememberFallback() {
    if (active && !history.state?.chessBoardOnly) history.pushState({ ...history.state, chessBoardOnly: true }, '');
  }
  expand.addEventListener('click', () => {
    if (active || backingOut) return;
    showBoardOnly();
    if (window.PocketChessAndroid?.setImmersive) {
      window.PocketChessAndroid.setImmersive(true);
    } else if (root.requestFullscreen) {
      // Keep dialogs in the fullscreen subtree. Browsers that decline still show the board-only layout.
      root.requestFullscreen({ navigationUI: 'hide' }).then(() => {
        if (!active && document.fullscreenElement === root) document.exitFullscreen().catch(() => {});
      }).catch(rememberFallback);
    } else rememberFallback();
  });
  collapse.addEventListener('click', () => leave());
  play.addEventListener('click', event => { if (active && event.target === play) leave(); });
  document.addEventListener('keydown', event => {
    if (!active || event.key !== 'Escape' || dialog.open) return;
    event.preventDefault();
    event.stopPropagation();
    leave();
  }, true);
  document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) leave(); });
  window.addEventListener('pocketchess-exit-immersive', () => { if (!dialog.open) leave(); });
  window.addEventListener('hashchange', () => { if (location.hash === '#stats') leave(null, false); });
  // A same-URL entry lets browser Back dismiss the fallback without abandoning the game.
  // Reload and Forward reuse that entry. Navigating to Stats replaces it with the ordinary Stats view.
  function restoreHistoryEntry() {
    const stats = location.hash === '#stats';
    const target = backingOut ? focusAfterBack : active && !stats ? expand : null;
    if (history.state?.chessBoardOnly && !stats) {
      if (!active) showBoardOnly();
    } else leave(target, false);
    backingOut = false;
    focusAfterBack = null;
    const navigate = afterBack;
    afterBack = null;
    const exitInteraction = interactionAtExit;
    if (navigate) navigate();
    else if (target) requestAnimationFrame(() => {
      // Chromium can restore another entry's scroll position and clear focus after popstate.
      // Restore our exit only if the player has neither interacted nor focused another control since then.
      const focused = document.activeElement;
      if (active || dialog.open || target.hidden || interaction !== exitInteraction || (focused !== document.body && focused !== target)) return;
      window.scrollTo(scrollX, scrollY);
      if (focused === document.body) target.focus({ preventScroll: true });
    });
  }
  window.addEventListener('popstate', restoreHistoryEntry);
  window.addEventListener('pageshow', () => { if (history.state?.chessBoardOnly) restoreHistoryEntry(); });
  window.addEventListener('pagehide', () => leave(null, false));

  // A square touch screen has no margin. Accept a brief two-finger tap while leaving pinch-zoom available.
  board.addEventListener('touchstart', event => {
    twoFingerTap = active && event.touches.length === 2 ? {
      time: event.timeStamp,
      fingers: new Map([...event.touches].map(touch => [touch.identifier, touch])),
    } : null;
  }, { passive: true });
  board.addEventListener('touchend', event => {
    if (!twoFingerTap) return;
    const still = [...event.changedTouches].every(touch => {
      const start = twoFingerTap.fingers.get(touch.identifier);
      return start && Math.hypot(touch.clientX - start.clientX, touch.clientY - start.clientY) < 12;
    });
    if (!still || event.timeStamp - twoFingerTap.time > 500) { twoFingerTap = null; return; }
    event.preventDefault();
    if (!event.touches.length) leave();
  }, { passive: false });
  board.addEventListener('touchcancel', () => { twoFingerTap = null; });
  return {
    leave,
    navigate(go) {
      if (backingOut) {
        afterBack = go;
      } else {
        if (active && history.state?.chessBoardOnly) {
          const { chessBoardOnly, ...state } = history.state;
          history.replaceState(state, '');
        }
        leave(null, false);
        go();
      }
    },
  };
}
