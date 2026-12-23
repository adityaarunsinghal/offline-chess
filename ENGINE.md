# Offline opponents

Offline Chess uses Gary Linscott’s GarboChess-JS to choose moves in a local Web Worker. chess.js 1.4.0 owns the game state, generates legal moves and adjudicates checkmate, stalemate, insufficient material, threefold repetition and the fifty-move rule. The game checks each suggested move, including the exact promotion piece, against that list.

| Opponent | Nominal rating | How it plays |
| --- | ---: | --- |
| Beginner | 450 | Looks one move ahead. Chooses among moves using material and piece activity. An appealing capture can lure it into a bad trade. |
| Casual | 850 | Examines capture sequences and check evasions. Samples alternatives with less randomness than Beginner. |
| Club | 1250 | Searches up to four plies, with a 220 ms thinking budget. |
| Expert | 1700 | Searches up to twelve plies, with an 850 ms thinking budget. |

The numbers are practice-rating inputs and approximate difficulty guides. Playing strength varies with the position and the device. The levels have no measured Elo calibration. GarboChess extends some checking lines and examines captures at the end of its search, so the displayed ply caps describe the main search.

Beginner and Casual sample moves in proportion to `exp((score − best score) / temperature)`. Their temperatures are 750 and 290 in the engine’s evaluation units. For scale, the material value of one pawn is 800. Club and Expert use iterative deepening and return the best move from the latest completed search depth. The worker replays the reversible part of the current game when its moves are available, allowing the engine to see repeated positions in its search.

The worker allocates 131,072 transposition-table slots per turn. The caller releases it after a move, cancellation or failure. An independent timer allows one additional second for loading and scheduling. If it expires, the caller uses the most recent legal candidate. A worker that finishes its search without a legal candidate triggers a local fallback that favors immediate mate, captures, promotions and development. A worker that cannot load, crashes or reaches the deadline before supplying any legal candidate leaves the position unchanged, and the board offers Retry opponent move. Replacing a game cancels its pending search.

## Source and license

The engine is pinned to GarboChess-JS commit `4ff0f9e49a0041545b645e25d3d2da7af3b36a90`. Its upstream source is 81,772 bytes. The shipped file adds an attribution header and normalizes indentation and trailing whitespace. Search settings, history replay and varied move selection live in the adjacent project-owned worker. [Upstream engine source](https://github.com/glinscott/Garbochess-JS/blob/4ff0f9e49a0041545b645e25d3d2da7af3b36a90/js/garbochess.js) · [Worker adapter](public/engine/search.js)

GarboChess-JS ships under the upstream three-clause BSD-style license. The distribution includes its complete copyright notice, conditions and disclaimer as well as the BSD-2-Clause notice for chess.js. [GarboChess license](public/engine/garbochess-LICENSE.txt) · [chess.js license](public/licenses/chess.js-BSD-2-Clause.txt)

## Verification

Run the engine and rules interoperability tests from the project directory.

```sh
node --test test/engine.test.js
```

The fixtures cover legal replies from all four opponents, a poisoned rook, back-rank mate, rook underpromotion to avoid stalemate, castling, en passant, repetition, draw adjudication, cancellation, stale results and the worker deadline. The test host runs the same vendored script and adapter that the browser loads.

To verify the built offline distribution, install Playwright’s Chromium once and run the browser test. It opens the app, waits for the service worker, shuts down the server, reloads offline and asks the bundled engine to solve the underpromotion position.

```sh
npm run build
npx playwright install chromium
node --test test/engine.browser.mjs
```

## Offline move review

The archive reviewer runs in a separate worker while Stats is open. It checks the candidate moves against chess.js and compares every legal alternative using GarboChess's move generator, evaluation and quiescence search. It normally looks three half-moves ahead and then follows captures, and every reply to a check, until the position is quiet, so that no score is taken in the middle of an exchange. The played move and the best move receive exact scores. Every other move is searched only far enough to show that it does not beat the best one. If a move exceeds its node budget, the reviewer restarts the complete set at a shallower depth. It publishes a classification only after comparing the complete legal set at a common depth. A deeper analysis can choose a different move.

A pawn is worth 800 units on the engine's internal scale, or 100 centipawns. Each score is converted to a winning chance in percent with the formula Lichess publishes for its [accuracy figures](https://lichess.org/page/accuracy): `50 + 50 × (2 / (1 + e^(−0.00368208 × centipawns)) − 1)`. Equal top scores count as Best. A move that gives up less than 10 points of winning chance counts as Good, as does a different mate distance with the same forced outcome. A move that gives up 10 points or more, a missed mate or an avoidable mate counts as a Miss. From a level position 10 points is about 110 centipawns. In a game that is already won or lost the same material changes the winning chance less, so a larger loss can still count as Good. The constant in the formula was fitted to Stockfish evaluations, which makes it an approximation for GarboChess scores. A forced move has its own label and is excluded from the percentage denominator. These are short-search estimates for studying your games. [Reviewer source](public/engine/quality.js)

How far the labels can be trusted was measured on 96 games between this app's own bots, 5,626 decisions in all. A search one half-move deeper gave the same label to 79% of the moves and kept 65% of the Misses. Stockfish 19 at 100,000 nodes per position, run on a desktop computer for comparison only, confirmed 29% of the Misses as a loss of 10 points or more, and the reviewer flagged 13% of the moves that Stockfish judged that costly. A Miss is a reason to look at the move again, and many real mistakes pass as Good.

Selecting a Miss compares the archived move with the engine’s saved recommendation from the same position. The review checks legal moves and replies to explain immediate consequences such as checkmate, a draw or a piece that can be captured. For a quiet position, it reports the difference in the engine’s evaluation in pawn units. This comparison runs locally and reuses existing move ratings. The score sheet and PGN always follow the game that was played.
