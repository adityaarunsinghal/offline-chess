// Shared by the browser tests. Not a test file itself.

/** How many half-moves (one side's turn each) the score sheet on the board shows. */
export function recordedHalfMoves(page) {
  return page.locator('#moves .move-row span:not(.number)').evaluateAll(cells =>
    cells.filter(cell => cell.textContent !== '…').length);
}

/** Wait until the score sheet shows exactly `count` half-moves. */
export function waitForHalfMoves(page, count, options) {
  return page.waitForFunction(expected => [...document.querySelectorAll('#moves .move-row span:not(.number)')]
    .filter(cell => cell.textContent !== '…').length === expected, count, options);
}

/**
 * A first run waits a second before each bot reply. A journey about something else stores
 * "No added delay" before the app starts, as a player could in Settings, so it does not
 * spend that second on every reply. Takes a page or a browser context. A choice already
 * stored is kept, so a journey can still change the setting and reload.
 */
export function withoutBotDelay(target) {
  return target.addInitScript(() => {
    try {
      if (localStorage.getItem('pocket-chess-bot-move-delay') === null) localStorage.setItem('pocket-chess-bot-move-delay', '0');
    } catch { /* A page with no storage keeps the default. */ }
  });
}
