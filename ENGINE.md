# Offline opponents

Offline Chess uses Gary Linscott’s GarboChess-JS to choose moves in a local Web Worker. chess.js 1.4.0 owns the game state, generates legal moves and adjudicates checkmate, stalemate, insufficient material, threefold repetition and the fifty-move rule. The game checks each suggested move, including the exact promotion piece, against that list.

| Opponent | Nominal rating | How it plays |
| --- | ---: | --- |
| Beginner | 450 | Looks one move ahead. Chooses among moves using material and piece activity. An appealing capture can lure it into a bad trade. |
| Casual | 850 | Examines capture sequences and check evasions. Samples alternatives with less randomness than Beginner. |
| Club | 1250 | Plays from a weighted opening book, then searches up to four plies with a 220 ms thinking budget. |
| Expert | 1700 | Plays from the same book, then searches up to twelve plies with an 850 ms thinking budget. |

The numbers are practice-rating inputs and approximate difficulty guides. Playing strength varies with the position and the device. The levels have no measured Elo calibration. GarboChess extends some checking lines and examines captures at the end of its search, so the displayed ply caps describe the main search.

Beginner and Casual sample moves in proportion to `exp((score − best score) / temperature)`. Their temperatures are 750 and 290 in the engine’s evaluation units. For scale, the material value of one pawn is 800. Club and Expert use iterative deepening and return the best move from the latest completed search depth. The worker replays the reversible part of the current game when its moves are available, allowing the engine to see repeated positions in its search.

Club and Expert first match the moves played from the standard starting position against 18 local opening lines. After `1. e4`, for example, they can answer with `e5`, `c5`, `e6` or `c6`. The weight of each reply is the sum of the weights of the matching lines that use it. A legal book move bypasses worker startup and respects the player's reply-delay setting. When the game leaves the book, regular search takes over. [Opening repertoire](src/opening-book.js)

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

The archive reviewer runs in its own local worker while Stats or Game review is open. It verifies the legal moves with chess.js, normally compares them three half-moves ahead, and extends captures and check evasions. It gives possible Misses, borderline OK moves and positions that needed a shorter first search a second look. All legal choices must finish at the same depth before a deeper result can replace the first one. Both search passes count capture extensions toward their node limits. If even the shallowest extended pass exhausts its budget, the reviewer checks every legal move one half-move ahead, including immediate mates and draws.

The first pass allows 5,000 nodes per candidate. A provisional Miss, an OK move that drops at least six points of estimated winning chance, or a shorter completed pass qualifies for one extra half-move, up to four. The deeper pass shares a 20,000-node budget across the legal choices and checks a 350 ms deadline during search. If either limit interrupts the comparison, the first complete rating and its continuations stand.

A pawn is worth 800 units on the engine's internal scale, or 100 centipawns. Each score is converted to a winning chance in percent with the formula Lichess publishes for its [accuracy figures](https://lichess.org/page/accuracy): `50 + 50 × (2 / (1 + e^(−0.00368208 × centipawns)) − 1)`. Equal top scores count as Best. Below the top score, a loss of less than 3 percentage points of estimated winning chance counts as Great. A loss of 3 to under 10 points counts as OK. The reviewer compares unrounded values. Keeping the same forced-mate outcome at a different mate distance counts as Great. A move that gives up 10 points or more, a missed mate or an avoidable mate counts as a Miss. From a level position 10 points is about 110 centipawns. In a game that is already won or lost the same material changes the winning chance less, so a larger material loss can still count as Great or OK. The constant in the formula was fitted to Stockfish evaluations, which makes it an approximation for GarboChess scores. A forced move has its own label and is excluded from the percentage denominator. These are short-search estimates for studying your games. [Reviewer source](public/engine/quality.js)

The earlier 1.8.3 reviewer was measured on 96 games between the app's bots, comprising 5,626 decisions. A search one half-move deeper gave the same label to 79% of the moves and kept 65% of the Misses. Desktop Stockfish 19 at 100,000 nodes per position agreed that 29% of the flagged Misses lost at least 10 points of winning chance. The reviewer caught 13% of the moves Stockfish judged that costly.

For 1.9.0, the two versions were compared on 24 over-the-board games from The Week in Chess issue 1500, with six games in each of four rating bands from 1200 through 2400+. Twelve games were used to choose a search budget and twelve were held out. The desktop reference used Stockfish 19 with one thread, 16 MiB of hash and 100,000 nodes per position. Forced moves were excluded. [Source games](https://theweekinchess.com/zips/twic1500g.zip)

The held-out games contained 919 decisions. Stockfish judged 46 of them to lose at least ten percentage points of estimated winning chance.

| Version | Flagged Misses that Stockfish confirmed | Stockfish losses the app caught | False alarms |
| --- | ---: | ---: | ---: |
| 1.8.3 | 9 of 49 (18.4%) | 9 of 46 (19.6%) | 40 |
| 1.9.0 | 10 of 45 (22.2%) | 10 of 46 (21.7%) | 35 |

The new reviewer caught two losses the previous version missed and stopped flagging one confirmed loss. The differences are small across twelve games. A Miss remains a prompt to inspect a position, and many costly moves in 1.9.0 still received Good or Best.

On 128 sampled moves in an Android 14 ARM64 emulator, the median time for a warmed review worker to return its result was 5.5 ms in 1.8.3 and 5.6 ms in 1.9.0. The 95th percentile rose from 15.6 to 36.1 ms. These measurements include worker messaging and exclude archive scheduling and rendering. The emulator used Android System WebView 113.0.5672.136 on an Apple M1 Pro host.

To repeat the accuracy comparison, download the source ZIP above and run this command from the repository root with Node, `unzip`, Stockfish 19 and the `v1.8.3` Git tag available. The optional third argument reuses a Stockfish reference produced by the same script.

```sh
node scripts/benchmark-human-review.mjs /path/to/twic1500g.zip .local/review-benchmark
```

Selecting a Miss compares the archived move with the saved suggestion from the same position. The reviewer can save up to six half-moves per branch. **Show why** replays a continuation after checking each move against the board and the game's repetition history. A short explanation names a concrete capture, check or mating tactic when one is available. The score sheet and exported PGN follow the original game.

Ratings are saved one player move at a time. Updating to 1.10.0 triggers one review of retained move lists under the split rating scale. Subsequent visits resume from the saved prefix. Games already stored as summaries keep their original Good counts. Their move lists are unavailable for assigning Great or OK individually.
