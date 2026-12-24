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

Stockfish.js 19.0.2 Lite runs locally in a single-threaded WebAssembly worker. The APK and offline web cache include the engine and its evaluation network. Gameplay still uses the four GarboChess opponents described above. [Corresponding source and build instructions](public/licenses/stockfish-SOURCE.txt)

The reviewer uses chess.js to check legal moves, immediate mates, draws and the reversible history leading to the position. Stockfish searches for a recommendation at depth 12. If the played move differs, it searches that move separately at the same depth. Each search gets a fresh 16 MiB hash table state. A rating uses completed evaluations with a legal continuation. Closing or hiding review can interrupt a pending search. Committed moves remain saved for the next visit. [Review implementation](public/engine/stockfish-review.js)

**Best** includes ties. The reviewer converts centipawn scores to estimated winning chance using `100 / (1 + exp(−0.00368208 × cp))`. An unrounded loss below three percentage points is **Great**, from three to under ten is **OK**, and ten or more is a **Miss**. Missing a forced mate or allowing an avoidable mate also earns a Miss. Preserving the same forced outcome at a different mate distance earns Great. A sole legal move is **Forced** and is excluded from the percentages. [Winning-chance conversion](https://lichess.org/page/accuracy)

**Show why** can replay up to six checked half-moves for the played move and the suggestion. The score sheet and PGN follow the recorded game. After upgrading from 1.12.0, Stats reviews retained move lists once with Stockfish. Games saved as summaries keep their earlier counts.

### Human-game comparison

The benchmark uses 24 over-the-board games from The Week in Chess issue 1500, with six games in each of four rating bands from 1200 through 2400+. Twelve games informed the depth choice. The other twelve supplied 919 held-out decisions with at least two legal options. Desktop Stockfish 19 at 100,000 nodes per position, one thread and 16 MiB of hash judged 46 of these decisions to lose at least ten points of estimated winning chance. [Source games](https://theweekinchess.com/zips/twic1500g.zip)

| Reviewer | Confirmed flags | Costly moves caught | False alarms | All four labels agreed |
| --- | ---: | ---: | ---: | ---: |
| GarboChess, 1.12.0 | 10/45 (22.2%) | 10/46 (21.7%) | 35 | 393/919 (42.8%) |
| Stockfish 19 Lite, 2.0.0 | 24/31 (77.4%) | 24/46 (52.2%) | 7 | 647/919 (70.4%) |

The new reviewer caught 16 costly moves the previous version missed and lost two it had caught. Twenty-two of the 46 still went unflagged. The reference and the new reviewer use the same engine family, and both have finite search budgets. These figures measure agreement on this sample.

On 128 matched moves in an Android 14 ARM64 emulator, warmed review time went from 6.8 to 60.6 ms at the median and from 44.2 to 144.1 ms at the 95th percentile. Over eight fresh worker starts, median time to the first grade went from 80 to 417 ms. The emulator used two virtual cores, 2 GiB of RAM and System WebView 113 on an Apple M1 Pro. The timings include worker dispatch and exclude archive scheduling and rendering.

To reproduce the accuracy comparison, run this from the repository root with Node, `unzip`, desktop Stockfish 19 and Git tag `v1.12.0` available. An optional third argument supplies a matching saved desktop reference.

```sh
node scripts/benchmark-human-review.mjs /path/to/twic1500g.zip .local/review-benchmark
```
