# Pocket Chess for Android

The APK includes the chess engine, rules, board, artwork and fonts. Open it for the first time in airplane mode and start a game. Android supplies the System WebView and the Files picker. The package requests no Android permissions.

## Install or update

Download the versioned **Pocket Chess APK** from the project's private GitHub release, or copy the APK to the phone over USB. Open the file in Downloads, allow installation from that source if Android asks, and tap **Install**. Open **Pocket Chess** from the launcher.

To update, open the next release's APK and choose **Update**. The package ID, app origin and signing identity stay consistent across official releases. Android retains the app's database for an in-place update. Keep your existing installation if Android rejects an update because its signature differs.

For a portable copy, export a JSON backup inside the app, choose a folder such as **Downloads** in the Android picker, then tap **Save**. To restore, use the app's import control and choose that file. Exports contain the active game and archive. Uninstalling the app or clearing its storage removes its private database. Individual games can also be exported as PGN for other chess software.

## Build

Use Node.js 22.12 or newer, a JDK 17 or newer, and the Android SDK with platform 34 and build-tools 34.0.0. The build script supports macOS and Linux. It recognizes the usual Android SDK directories and Homebrew's JDK. For other installations, set `JAVA_HOME` and `ANDROID_SDK_ROOT` to the corresponding directories. To add the SDK components to an existing installation, run `sdkmanager "platforms;android-34" "build-tools;34.0.0"`.

```sh
npm ci
npm run build
npm run android
```

The release APK appears in `.local/releases/pocket-chess-<version>.apk`. The script compiles the native Activity, bundles the current `dist/`, aligns and signs the APK, and checks its signature, package ID and requested permissions. Run the web build again after changing the game.

The minimum Android API is 26 (Android 8). The web bundle targets Chromium 100 or later. A recent Android System WebView is required. The release targets API 34. The application ID is `io.pocketchess.offline`. Its assets use the persistent virtual origin `https://appassets.androidplatform.net/` inside WebView. Android serves those URLs directly from the APK while blocking network loads. The native edition opens the bundled version immediately on launch and skips service worker installation. Games stay in the app's local IndexedDB.

## Release identity

The first build creates a dedicated signing key and password under `.local/android-signing/` on the build machine. That directory and generated APKs are Git-ignored. Keep the signing directory in a private backup, including both `pocket-chess.p12` and `password`. A public certificate or old APK cannot replace the private signing key for an update.

On another build machine, restore both files before building. You can point `POCKET_CHESS_SIGNING_DIR` at the restored directory. Building a fresh clone without the original key creates an independent signing identity, which Android cannot install over the project's official release.

The first official release's public signing certificate has SHA-256 fingerprint `9de1e0aa713ea7eee5fb0fc6e28a1f2b817e413974142586537e076597a933ee`. Check a future official build with `apksigner verify --print-certs path/to/pocket-chess.apk` from Android build-tools and compare the certificate digest before publishing.

Increment the numeric `major.minor.patch` version in the package and lockfile for each published update. The build computes Android's version code as `major × 1,000,000 + minor × 1,000 + patch`. Keep the package ID and virtual app origin stable so the existing install can reuse its data.

## Emulator checks

Use a disposable emulator with Android System WebView. Build a separate package with WebView debugging enabled using the following command.

```sh
npm run android -- --debug
```

The QA APK appears at `.local/releases/pocket-chess-<version>-qa.apk`. It uses `io.pocketchess.offline.qa`, a separate key, and separate app data. The release package disables WebView debugging.

For a release smoke check, switch the emulator to airplane mode before installing, install the release APK, launch it, and make a move. Reopen it after a force-stop to verify saved play. Export a JSON backup to Downloads and select that file in the Android import picker. To check an update, install the higher-version release over the old package using `adb -s <emulator-serial> install -r <new.apk>` and reopen the existing game.
