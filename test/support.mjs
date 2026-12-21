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
