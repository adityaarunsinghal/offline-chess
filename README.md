# Pocket Chess

Play chess against four bots on your Android phone and follow your progress over time. The Android installer includes the board, rules, engine, pieces and fonts. You can start your first game in airplane mode.

## Install on Android

1. Open the [private releases page](https://github.com/adityaarunsinghal/pocket-chess/releases/latest) while signed in to the GitHub account that owns this project.
2. Download the attached Pocket Chess **.apk**, open the download and choose **Install**. If Android asks to allow installation from this source, enable it for the browser or Files app you used.
3. Open **Pocket Chess** from your home screen. Tap a piece, then a highlighted square. You can also copy the APK to your phone over USB and install it in Files while offline.

Install future releases over your existing copy to keep your games. Android removes app data when you uninstall it or clear its storage. Export a backup from the app before either operation or before moving to another phone. Android and browser installations each have their own local history.

## Play and track progress

Choose White or Black and a bot level. Tap a piece to see legal destinations. Castling, en passant, promotion and drawn positions are supported. Pocket Chess saves each half-move so you can close the app during the bot's turn and return to the board.

Tap the gear in the top right to open **Settings**. **Bot move delay** sets the minimum reply time, with options from no added delay to five seconds. The engine thinks during the wait. **Move animation speed** controls how pieces slide on the board and in replay. Choose Off, Fast, Normal, Slow or System default. System default follows your device’s reduced-motion preference. Both choices are saved on the device. [Board preview](docs/board-1.1.png) · [Design references](docs/DESIGN.md)

The practice rating starts at 1200. It updates after a completed game based on the result and the bot's nominal strength. The first ten games are placement games. Wins score 1, draws ½ and losses 0. The rating provides a trend for this set of opponents. It has no calibration to a FIDE, Chess.com or Lichess rating.

You can review finished games a move at a time, see your win/draw/loss record by opponent and color, and follow rating and activity across weeks. A JSON backup includes both your archive and your live game. Each archived game can also be represented in standard PGN notation.

## Build from source

Use Node.js 22.12 or later. All dependencies are pinned in the lockfile.

```sh
npm ci
npm run build
npm test
```

For local PWA use, run `npm run preview` and open the printed localhost URL. Wait for the app's offline-ready indicator before disconnecting. The Android package bundles the same release and works immediately without a web server. See [Android packaging and signing](ANDROID.md).

To rebuild the circular knight artwork used by the header and launcher, run `uv run scripts/icons.py`. The runtime does not require Python.

## Source and privacy

The app uses [chess.js](https://github.com/jhlywa/chess.js) for the rules and [GarboChess-JS](https://github.com/glinscott/Garbochess-JS) for local play. The bundled engine license, chess.js notice, and artwork and font licenses ship with the app. See [engine notes](ENGINE.md).

Games and ratings live in IndexedDB on your device. The Android package requests zero internet permissions and disables OS cloud backup. Your exported files go to the location you choose in Android's document picker.

Browser acceptance runs against the built release with `npx playwright install chromium` and `npm run test:browser`.
