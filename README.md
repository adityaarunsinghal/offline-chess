# Offline Chess

Play four built-in chess bots on Android, even in airplane mode. Games save after every move. You can undo, review your moves, and follow a practice rating over time. There are no ads, accounts or tracking. The only network feature is the update check you start yourself. [Privacy policy](PRIVACY.md)

**[Download Offline Chess for Android](https://github.com/adityaarunsinghal/offline-chess/releases/latest/download/offline-chess.apk)** · Android 8 or later

<p>
  <img src="fastlane/metadata/android/en-US/images/phoneScreenshots/1.png" width="150" alt="A game in progress with legal moves highlighted">
  <img src="fastlane/metadata/android/en-US/images/phoneScreenshots/2.png" width="150" alt="A win and the player's practice rating change">
  <img src="fastlane/metadata/android/en-US/images/phoneScreenshots/4.png" width="150" alt="A move-by-move game review">
</p>

## Install or update

Open the downloaded APK and tap **Install**. If Android asks, allow installation from the browser or Files app you used. To update an existing copy, open the newer APK and tap **Update**. From 1.5.0 onward, you can also use **Settings → About → Check for updates**. Updating in place keeps your games and settings. [Releases and checksums](https://github.com/adityaarunsinghal/offline-chess/releases)

## Play and review

- Tap the fullscreen icon beside your color to play with just the board, then tap the empty margin, tap the board with two fingers, press Escape, or use Android Back to return.
- Tap a piece, then a highlighted square to move. **New game** remembers your opponent and side. Choose **Random** once to draw a fresh color each game.
- Club and Expert can play several openings from either side. Try `1. e4` to face the Open Game, Sicilian, French or Caro-Kann.
- When a move captures a piece, the score sheet shows that piece beside the move. Game review shows it too.
- Choose **Classic silhouettes**, **Carved wood**, or **Art Deco** under **Game options → Piece set**. Carved wood pairs the pieces with maple and taupe squares and highlights the last move in sage green. Your choice carries over to game review and future games.
- When a game ends, **Play time** shows how long the unfinished board was open in the foreground. Locking the screen, leaving the app, or switching to Stats pauses the clock. Tap **Play again** for another game with the same choices, **Game setup** to change them, or **Review game** to step through the moves.
- **Stats** shows your last selected Trends chart and three games per history page. In **Game review**, tap **Next miss** and compare **Your move** with **Suggested move**. The button is disabled when there are no known misses ahead. When a continuation is available, **Show why** lets you watch it or step through it.
- Move review rates your choices **Best**, **Great**, **OK**, or **Miss**. Below the best score, losing less than 3 percentage points of estimated winning chance is **Great**. Losing 3 to under 10 is **OK**. A move with only one legal option is **Forced**.
- Stockfish 19 Lite reviews your moves on the device. When you first open Stats after updating to 2.0.0, it rerates saved move lists once and resumes where it left off. Older games saved only as summaries keep their original **Good** counts.
- In **Trends**, choose **Date** or **Game number**. With **All opponents**, the legend shows who you played. Select a point to see the opponents in that date or game group. Turn off **Show opponent colors** for a plain chart. Trends remembers your choice, statistic, axis, ranges and filters.

## Keep your games

**All games** is the default under **Settings → Saved games**. An explicit limit still applies to future finished games. Updating the app or importing an archive preserves existing move lists until you choose to shorten the archive.

Use **Stats → Device backup → Export** to save an offline JSON file such as `offline-chess-history-until-2026-12-24T05-30-00.000Z.json`. The filename uses the export time in UTC. For Google Drive on Android, tap **Share** under **Device backup**, choose **Drive**, then choose a folder and save. Drive handles syncing. You can also upload a locally saved file later.

Restore the file with **Stats → Device backup → Import**. It includes the unfinished game, your side, the opponent level, and recorded times and results. For offline analysis, replay each full game's `moves` array from the standard starting position. Moves use UCI coordinates such as `e2e4` and `a7a8n` for a knight promotion. Games already reduced to summaries carry their saved opening and totals. Preferences stay on each device. The same import also reads backups from **Pocket Chess** 1.0–1.2.

Backups with Great and OK counts in game summaries require Offline Chess 1.10.0 or later to restore. Backups that include foreground play time require at least 1.8.1. Older finished games keep their recorded elapsed times. For a game already in progress when you upgrade, **since update** marks the portion measured by the new clock. If the app is force-stopped during play, the last few seconds since its checkpoint may be missing.

## Build from source

Use Node.js 22.12 or later. From the repository root, run the following commands to build, test and open a local preview.

```sh
npm ci
npm run build
npm test
npm run preview
```

For browser tests, install Chromium with `npx playwright install chromium` and run `npm run test:browser`. On Linux, use `npx playwright install --with-deps chromium`.

[Android build and release verification](ANDROID.md) · [Chess engine and move review](ENGINE.md) · [Contributing](CONTRIBUTING.md) · [Report a security issue](SECURITY.md)

Copyright © 2026 Aditya Singhal. Licensed under the [GNU GPL, version 3 or later](LICENSE). Bundled libraries, artwork and fonts carry their own notices, available under **Settings → About → Third-party notices**.
