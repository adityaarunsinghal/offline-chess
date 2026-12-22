# Offline Chess

Free, open-source chess for Android that needs no internet connection. Play four built-in bots, follow a practice rating and review your own moves. The app has no ads, no accounts and no tracking. The game never goes online; the only network use is an optional Check for updates button.

<p>
  <img src="fastlane/metadata/android/en-US/images/phoneScreenshots/1.png" width="130" alt="The board during a game, with the legal moves for one piece marked">
  <img src="fastlane/metadata/android/en-US/images/phoneScreenshots/2.png" width="130" alt="The result card after a win, showing the rating change, move count, time and win streak">
  <img src="fastlane/metadata/android/en-US/images/phoneScreenshots/4.png" width="130" alt="Game review, with each move rated and the engine’s preferred move shown for a miss">
  <img src="fastlane/metadata/android/en-US/images/phoneScreenshots/3.png" width="130" alt="Stats, with the practice rating, rating history and move quality">
  <img src="fastlane/metadata/android/en-US/images/phoneScreenshots/5.png" width="130" alt="Trends, charting the practice rating over 30 days">
  <img src="fastlane/metadata/android/en-US/images/phoneScreenshots/6.png" width="130" alt="The board in the dark theme, with the legal moves for one piece marked">
</p>

## Install on Android

**[Download offline-chess.apk](https://github.com/adityaarunsinghal/offline-chess/releases/latest/download/offline-chess.apk)** · about 0.5 MB · Android 8 or later

1. Open the link above on your phone. Every version is also listed on the [releases page](https://github.com/adityaarunsinghal/offline-chess/releases).
2. Open the downloaded file and choose **Install**. If Android asks to allow installation from this source, enable it for the browser or Files app you used.
3. Open **Offline Chess** from your home screen. Tap a piece, then a highlighted square.

The installer includes the board, rules, engine, pieces and fonts, so your first game works in airplane mode. You can also copy the APK to a phone over USB and install it from Files.

To update from 1.5.0 on, open **Settings** and tap **Check for updates** under About. If GitHub has a newer release, tap **Download and install**: the app checks the download and Android asks you to confirm. The first time, Android also asks you to let Offline Chess install apps. Your games are kept. You can also install a newer APK from the releases page over your existing copy. Android removes app data when you uninstall the app or clear its storage. Export a backup from the app before either operation or before moving to another phone. Android and browser installations each have their own local history.

### Check your download

Each release page lists the SHA-256 of its APK. Every official release is signed with the same certificate, whose SHA-256 fingerprint is `9de1e0aa713ea7eee5fb0fc6e28a1f2b817e413974142586537e076597a933ee`. To print the certificate of a file you downloaded, run `apksigner verify --print-certs offline-chess.apk` from the Android build-tools.

From release 1.4.0 the APK is built reproducibly. With Docker you can rebuild it from the tagged source and confirm that the published file is that build plus our signature; see [Verify a release yourself](ANDROID.md#verify-a-release-yourself).

An APK you build yourself carries your own signature. Android treats it as a different publisher, so it cannot update an official install.

### Moving from Pocket Chess

Releases 1.0 to 1.2 were named Pocket Chess and used a different application ID, so Offline Chess installs beside it as a separate app. To bring your games across, open **Stats → Export backup** in Pocket Chess, then open **Stats → Import backup** in Offline Chess and choose that file. Uninstall Pocket Chess once your games appear.

## Play and track progress

Choose White or Black and a bot level. Tap a piece to see legal destinations. Castling, en passant, promotion and drawn positions are supported. To castle, tap your king and then a ringed square two files away; while castling is available, the king's square carries a small ring. When a pawn reaches the last rank, choose its new piece from the strip that opens on that square. Offline Chess saves each half-move so you can close the app during the bot's turn and return to the board.

Tap **Undo** below the board to return to the position before your last move. It also takes back the bot’s reply if one has arrived. You can undo repeatedly during an unfinished game, including after reopening it. When you play Black, the bot’s opening move stays on the board.

Tap the gear in the top right to open **Settings**. **Bot move delay** sets the minimum reply time, with options from no added delay to five seconds. The engine thinks during the wait. **Move animation speed** controls how pieces slide on the board and in replay. Choose Off, Fast, Normal, Slow or System default. System default follows your device’s reduced-motion preference. Unless you choose otherwise, the bot replies after one second and moves animate at Normal speed. **Appearance** switches between Light, Dark and System default, which follows your device and is the default. All three choices are saved on the device. **About**, at the bottom of Settings, shows the version, has **Check for updates** in the APK from GitHub, and opens the privacy policy, the license and the third-party notices, all stored inside the app. [Design references](docs/DESIGN.md)

**Saved games**, also in Settings, sets how many finished games keep their moves on this device: the newest 25, 50, 100, 250, 500 or 1,000, or all games. The default is 50. An older game is kept as a summary with its result, opponent, dates, rating change and move-quality totals, so your rating, record, streaks and Trends stay the same, but it can no longer be replayed or exported as PGN. A line under the setting shows how many games and summaries are saved and about how much storage they use. As you finish games, the oldest game with moves becomes a summary, one at a time. If an update, an imported backup or a lower setting would remove the moves of more than one game, Offline Chess asks first and offers to export a backup, keep all games or go ahead.

When a game ends, a short sequence plays on the final position and a result card opens with your rating change, the number of moves, the time the game took and your record against that opponent. Tap the board to skip the sequence. It follows the animation speed setting, so Off opens the card at once. From the card you can start a new game or review the one you just played.

The practice rating starts at 1200. It updates after a completed game based on the result and the bot's nominal strength. The first ten games are placement games. Wins score 1, draws ½ and losses 0. The rating provides a trend for this set of opponents. It has no calibration to a FIDE, Chess.com or Lichess rating.

You can review finished games a move at a time, see your win/draw/loss record by opponent and color, and follow rating and activity across weeks. A JSON backup includes your finished games, the summaries of older ones and your live game. Each game that still has its moves can also be exported in standard PGN notation. A backup that contains summaries needs version 1.4.0 or later; earlier versions refuse it.

### Move quality and trends

**Stats → Move quality** analyzes your moves from finished games, including games from earlier releases. The local engine compares all legal alternatives at the same search depth for that decision and follows exchanges until the position is quiet. **Best** includes tied top moves. **Good** gives up less than 10 points of estimated winning chance, or keeps the same forced-mate outcome. A **Miss** gives up 10 points or more, misses a forced mate, or allows an avoidable mate. From a level position 10 points is a little more than a pawn; in a game already won or lost, the same material counts for less. Moves with only one legal reply appear as **Forced** and are excluded from category percentages.

The labels come from a short search on your phone. Treat a Miss as a reason to look at the move again: a stronger engine often disagrees, and real mistakes can pass as Good. [How the reviewer was measured](ENGINE.md#offline-move-review)

Open **Game history → Review**, then tap a move in the score sheet or step through the board. The score sheet marks each of your moves Best, Good, Miss or Forced, and **Next miss** jumps to your next miss. For a good move or a miss, the review gives the engine’s preferred move in standard chess notation. The coverage line shows how many of your moves have been analyzed. Analysis pauses when you return to the live board and resumes from saved results when you open Stats. Game backups carry the moves so another installation can rebuild the analysis offline.

A game saved without its moves is marked **Moves not kept** in Game history and has no Review. It keeps the Best, Good, Miss and Forced totals counted while it had its moves; moves not analyzed by then appear in the coverage line as unable to be analyzed, so let Stats finish before lowering the Saved games limit. For these games a backup carries the totals instead of the moves.

Open **Stats → Trends** beside Rating history to chart any of 23 metrics over 7 days, 30 days or all time. Choose a statistic and tap the chart to inspect a date. For game and move metrics, expand **Game filters** to narrow results by color, opponent, opening or weekday. Your rating and streak histories follow the whole record. Move-quality percentages use analyzed decisions, and missing analysis appears as a gap.

## Privacy

Games, ratings and settings live in on-device storage (IndexedDB). The game never goes online: the WebView that shows it has network loads switched off. The APK from GitHub requests two permissions, network access and installing apps, and uses them only when you tap **Check for updates**, to ask GitHub for the newest release and download it. A build for Google Play leaves out that button and both permissions. The app disables Android's cloud backup for its data. A backup or PGN file is written only when you export one, to the location you choose in Android's document picker. Your games and settings are never collected, sent or shared. See the [privacy policy](PRIVACY.md).

## Build from source

Use Node.js 22.12 or later. All dependencies are pinned in the lockfile.

```sh
npm ci
npm run build
npm test
```

To run the browser acceptance tests, build first (they load `dist/`), then install Playwright's Chromium once (about 600 MB) and run the suite.

```sh
npx playwright install chromium
npm run test:browser
```

On Linux, use `npx playwright install --with-deps chromium` to install the browser's system libraries as well.

For local PWA use, run `npm run preview` and open the printed localhost URL. Wait for the app's offline-ready indicator before disconnecting. The Android package bundles the same release and works immediately without a web server. See [Android packaging and signing](ANDROID.md).

To regenerate the screenshots above and the store feature graphic from the current build, run `npm run build` and then `npm run store-assets`. `npm run social-card` then redraws `docs/social-preview.png`, the image shown when the repository link is shared.

To rebuild the circular knight artwork used by the header and launcher, install [uv](https://docs.astral.sh/uv/) and run `uv run scripts/icons.py`. The runtime does not require Python.

See the [engine notes](ENGINE.md) for how the bots and the move review work.

## Contributing

Bug reports and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first. To report a security problem privately, follow [SECURITY.md](SECURITY.md).

## License

Copyright © 2026 Aditya Singhal.

Offline Chess is free software. You can redistribute it and modify it under the terms of the GNU General Public License as published by the Free Software Foundation, either version 3 of the License or (at your option) any later version. It is distributed without any warranty. See [LICENSE](LICENSE) for the full text.

Bundled third-party work keeps its own license. Each notice ships inside the app.

| Component | Used for | License |
| --- | --- | --- |
| [chess.js](https://github.com/jhlywa/chess.js) 1.4.0 | Rules and legal moves | [BSD-2-Clause](public/licenses/chess.js-BSD-2-Clause.txt) |
| [GarboChess-JS](https://github.com/glinscott/Garbochess-JS) by Gary Linscott | Bot play and move review | [BSD-3-Clause style](public/engine/garbochess-LICENSE.txt) |
| [Staunton Pieces](https://github.com/clarkerubber/Staunton-Pieces) by James Clarke | Wood piece set | [MIT](public/pieces/LICENSE.txt) |
| Chess pieces by Colin M.L. Burnett | Classic piece set | [BSD-3-Clause](public/pieces/LICENSE.txt) |
| Barlow Condensed, DM Sans | Typefaces | SIL Open Font License 1.1 ([Barlow](public/fonts/Barlow-Condensed-LICENSE.txt), [DM Sans](public/fonts/DM-Sans-LICENSE.txt)) |
