# Offline Chess for Android

The APK includes the chess engine, rules, board, artwork and fonts. Open it for the first time in airplane mode and start a game. Android supplies the System WebView and the Files picker. The game needs no network. The APK requests two permissions, `INTERNET` and `REQUEST_INSTALL_PACKAGES`, which only [Check for updates](#check-for-updates) uses.

## Install or update

Download **offline-chess.apk** from the project's [latest GitHub release](https://github.com/adityaarunsinghal/offline-chess/releases/latest), or copy the APK to the phone over USB. Open the file in Downloads, allow installation from that source if Android asks, and tap **Install**. Open **Offline Chess** from the launcher.

To update from 1.5.0 on, tap **Settings → About → Check for updates**, or open the next release's APK and choose **Update**. The package ID, app origin and signing identity stay consistent across official releases. Android retains the app's database for an in-place update. Keep your existing installation if Android rejects an update because its signature differs.

For a portable copy, export a JSON backup inside the app, choose a folder such as **Downloads** in the Android picker, then tap **Save**. To restore, use the app's import control and choose that file. Exports contain the active game and archive. Uninstalling the app or clearing its storage removes its private database. Individual games can also be exported as PGN for other chess software.

## Build

Use Node.js 22.12 or newer, a JDK 17 or newer, and the Android SDK with platform 36 and build-tools 36.0.0. The build script supports macOS and Linux. It recognizes the usual Android SDK directories and Homebrew's JDK. For other installations, set `JAVA_HOME` and `ANDROID_SDK_ROOT` to the corresponding directories. Recent JDKs print deprecation and native-access warnings from `javac` and `apksigner`; the build still completes. To add the SDK components to an existing installation, run `sdkmanager "platforms;android-36" "build-tools;36.0.0"`.

```sh
npm ci
npm run build
npm run android
```

The release APK appears in `.local/releases/offline-chess-<version>.apk`. To package without signing, for a store or a reproducibility check that applies its own signature, run `npm run android -- --unsigned`. That build needs no signing key and writes `offline-chess-<version>-unsigned.apk`. The script compiles the native Activity, bundles the current `dist/`, aligns and signs the APK, and checks its signature, package ID and requested permissions. Add `--without-updater` for an APK without Check for updates and without permissions (`offline-chess-<version>-without-updater.apk`). Run the web build again after changing the game.

A build on your own machine is for development and testing. The official APK comes from the reproducible build below.

The minimum Android API is 26 (Android 8). The web bundle targets Chromium 100 or later. A recent Android System WebView is required. The release targets API 36 (Android 16), the level Google Play requires of new apps and updates. The application ID is `com.adityasinghal.offlinechess`. Its assets use the persistent virtual origin `https://appassets.androidplatform.net/` inside WebView. Android serves those URLs directly from the APK while blocking network loads. The native edition opens the bundled version immediately on launch and skips service worker installation. Games stay in the app's local IndexedDB.

From Android 15 the system draws an app that targets API 35 or later edge to edge, and target 36 cannot opt out. The Activity therefore pads the WebView by the status bar, navigation bar and display cutout, and hides those insets from the page, so the page lays out the same way on every WebView version and `env(safe-area-inset-*)` stays 0. The status bar area takes the colour of the page's header band, with light icons, and the navigation bar area the colour of the page background, with icons that contrast. The page reports which theme it shows with `window.PocketChessAndroid.setTheme('light')` or `setTheme('dark')`; any other value is ignored, and the last theme is remembered for the first frame of the next launch. The four colours are constants in `MainActivity.java` and must match the page's style sheet. From Android 10, `prefers-color-scheme` in the page follows the device's dark setting, and WebView's own darkening of pages is switched off.

The fullscreen button on the board calls `window.PocketChessAndroid.setImmersive(true)` to hide the status and navigation bars. Swiping from a screen edge reveals the bars temporarily. Android Back closes an open dialog first, exits board-only mode next, and otherwise follows the usual app navigation. Android 13 and later use `OnBackInvokedCallback` for this, and earlier versions use `onBackPressed`.

The app was named Pocket Chess through release 1.2.0 and used the application ID `io.pocketchess.offline`. Android treats Offline Chess as a different app, so it installs beside Pocket Chess and starts with an empty record. A backup exported from Pocket Chess imports into Offline Chess. The signing key file and alias, the `POCKET_CHESS_SIGNING_DIR` variable, and the database, cache, preference and backup-format identifiers keep the earlier name. Renaming the backup format would stop those exported files from importing, and renaming the others would strand the saved games of a browser install.

## Check for updates

The APK published on GitHub updates itself once the person asks. **Settings → About → Check for updates** asks the GitHub API for the latest release of this repository. If its tag `v<version>` gives a higher version code than the installed one, the page offers **Download and install**, and **What's new**, which opens the release page in the browser.

`GitHubUpdater.java` does the work, and it is the only code in the app that opens a network connection.

1. It downloads `offline-chess.apk` from that release over HTTPS, at most 64 MB, and requires the size and the SHA-256 that GitHub's API reports for the asset.
2. It reads the downloaded package and requires the same application ID, a higher version code and the same signing certificate as the installed app.
3. It hands the file to Android through a `PackageInstaller` session that requires the person's confirmation. The first time, the page explains that Android must allow Offline Chess to install apps, opens that setting, and carries on when the person comes back.

Android checks the signature again when it installs and refuses an update signed by another key. The WebView and its service workers keep `setBlockNetworkLoads(true)`, so the page cannot reach the network although the APK holds the Internet permission. Nothing is checked in the background.

This works only while every release is tagged `v<major>.<minor>.<patch>`, is neither a draft nor a prerelease, and carries the APK as an asset named exactly `offline-chess.apk`. Installs of 1.4.0 and earlier have no button; they update by installing the APK.

Google Play does not allow an app to update itself: "An app distributed via Google Play may not modify, replace, or update itself using any method other than Google Play's update mechanism" ([Device and Network Abuse](https://support.google.com/googleplay/android-developer/answer/16559646)). `npm run android -- --bundle` therefore builds without `GitHubUpdater.java` and without the two `<uses-permission>` lines, and the page then shows no button and says the app has no network access. `--without-updater` does the same for an APK. To remove the feature from every build, delete `GitHubUpdater.java`, `src/updates.js` and `src/updates.css`, the two marked lines in `AndroidManifest.xml`, and the lines in `src/about.js` that use `updates.js`.

A QA build (`npm run android -- --debug`) started with the string extra `updateSource` asks that address instead of GitHub and allows plain HTTP, so an emulator can be served test releases. Release builds ignore the extra.

## Google Play

Google Play takes an Android App Bundle instead of an APK. The bundle leaves out [Check for updates](#check-for-updates) and requests no permissions. Build one from the same sources and the same signing directory.

```sh
npm ci
npm run build
npm run android -- --bundle
```

The bundle appears in `.local/releases/offline-chess-<version>.aab`; upload that file to a release in Play Console. GitHub releases keep the APK from `npm run android`. The bundle build needs `bundletool` on the `PATH` (`brew install bundletool`), or `BUNDLETOOL` set to its executable or to a downloaded `bundletool-all.jar`. The script packs one base module with the manifest, code, resources and `dist/` of the APK, signs it with `jarsigner`, runs `bundletool validate`, and checks the package ID, version code, target API and requested permissions in the bundle's manifest.

To run the bundle on an emulator before uploading, let `bundletool` build the single APK a device would receive.

```sh
bundletool build-apks --mode=universal --bundle=.local/releases/offline-chess-<version>.aab \
  --output=/tmp/offline-chess.apks --ks=<signing-dir>/pocket-chess.p12 --ks-key-alias=pocket-chess \
  --ks-pass=file:<signing-dir>/password
unzip -o /tmp/offline-chess.apks universal.apk -d /tmp
adb -s <emulator-serial> install -r /tmp/universal.apk
```

### One signing key for GitHub and Play

Android installs an update over an app only when the application ID and the signing certificate match and the version code is not lower ([App updates](https://developer.android.com/google/play/app-updates)). Play signs what it serves with the app signing key held by Play App Signing, and for a new app Google generates that key unless told otherwise. An install from Play would then carry a different certificate from the GitHub APK, and neither could update the other.

To keep one identity, give Play a copy of the existing release key. Google's [Play App Signing help](https://support.google.com/googleplay/android-developer/answer/9842756) describes this for a new app as the optional step **Change key** on the Play app signing page, where you "provide a copy of your app signing key by following the instructions"; the Console's instructions encrypt the private key from `pocket-chess.p12` (alias `pocket-chess`) with its PEPK tool for upload. This is possible only "before a release is rolled out in the open testing or production track". Play accepts custom RSA keys of 2048 bits or more; the release key is RSA 3072. The other documented route, a Google-generated key whose Play-signed universal APK is republished elsewhere, would change the certificate of the GitHub APK and strand existing installs.

Play checks each uploaded bundle against the app's upload key. The bundle from `npm run android -- --bundle` is signed with the key in the signing directory. Google recommends an upload key that differs from the app signing key; if one is registered in Play Console, keep it in its own directory under the same file names and alias, and build the bundle with `POCKET_CHESS_SIGNING_DIR` pointing there. Keep building the APK with the release key.

## Reproducible build

The official APK is built in a container, so that anyone can rebuild the same bytes from the same commit. `scripts/reproducible/Dockerfile` pins the toolchain: Debian trixie on amd64, which is what F-Droid's build server runs, by image digest and package snapshot; Debian's OpenJDK 21; Node.js 24.24.0; Android build-tools 36.0.0 and platform 36 revision 2. Each download is checked against its SHA-256. With Docker installed, run the following command.

```sh
sh scripts/reproducible-build.sh
```

It writes `.local/releases/offline-chess-<version>-unsigned.apk` and prints its SHA-256. The result does not depend on the checkout path, the time, the time zone, the locale or the host machine. It does depend on every file in the source tree, so build a release from a clean checkout of its tag. The first run downloads the toolchain and leaves an image of about 1 GB. Later runs take under a minute. On Apple Silicon, Docker runs the amd64 image under emulation.

`npm run android` on your own machine matches the container only when `javac` comes from JDK 21. JDK 25 and 27 compile the Activity to different bytecode, and the build prints a note when it sees a release other than 21. The web bundle is the same on macOS and Linux and on arm64 and amd64, so `classes.dex` is the only APK entry that depends on the JDK.

To change a pinned version, edit the Dockerfile and rebuild. A draft build recipe for F-Droid, which rebuilds the same APK on F-Droid's own server, is in `fdroid/`.

## Release identity

The first build creates a dedicated signing key and password under `.local/android-signing/` on the build machine. That directory and generated APKs are Git-ignored. Keep the signing directory in a private backup, including both `pocket-chess.p12` and `password`. A public certificate or old APK cannot replace the private signing key for an update.

On another build machine, restore both files before building. You can point `POCKET_CHESS_SIGNING_DIR` at the restored directory. Building a fresh clone without the original key creates an independent signing identity, which Android cannot install over the project's official release.

The first official release's public signing certificate has SHA-256 fingerprint `9de1e0aa713ea7eee5fb0fc6e28a1f2b817e413974142586537e076597a933ee`. Check a future official build with `apksigner verify --print-certs path/to/offline-chess.apk` from Android build-tools and compare the certificate digest before publishing.

Increment the numeric `major.minor.patch` version in the package and lockfile for each published update, and set `android.versionCode` in `package.json` to `major × 1,000,000 + minor × 1,000 + patch`. The build stops if the two disagree. Keep the package ID and virtual app origin stable so the existing install can reuse its data.

## Publish a release

The move reviewer includes Stockfish.js Lite and its evaluation network. Include a link to its complete corresponding source beside the APK in the release notes. Release 2.0.0 provides `stockfish-19.0.2-lite-source.tar.gz`, with the source, weights, licenses and build instructions for the bundled binary. When changing the binary, publish its matching source archive and update the bundled notice. [Stockfish source and checksums](public/licenses/stockfish-SOURCE.txt)

Tag the release commit as `v<version>`. From a clean checkout of that tag, build the unsigned APK in the container, sign that file on the host, verify the signed file against the source, and attach it to the GitHub release under the fixed name `offline-chess.apk`. The fixed name keeps the README's download link pointing at the newest version, and Check for updates in every installed copy looks for exactly that name and a `v<version>` tag.

```sh
npm ci && npm run build && npm test && npm run test:browser
git status --short                 # must print nothing
version=$(node -p "require('./package.json').version")
sh scripts/reproducible-build.sh   # builds the unsigned APK and prints its SHA-256
node scripts/android-sign.mjs      # signs it with the release key
sh scripts/verify-apk.sh ".local/releases/offline-chess-$version.apk"
cp ".local/releases/offline-chess-$version.apk" /tmp/offline-chess.apk
source_archive=".local/releases/v$version/stockfish-19.0.2-lite-source.tar.gz"
shasum -a 256 /tmp/offline-chess.apk "$source_archive"
gh release create "v$version" /tmp/offline-chess.apk "$source_archive" --verify-tag --title "Offline Chess $version" --notes-file ".local/releases/v$version/notes.md"
```

Publish only if `verify-apk.sh` prints `MATCH` and names the release certificate. `scripts/android-sign.mjs` reads the key from `POCKET_CHESS_SIGNING_DIR` or `.local/android-signing/`, never creates one, and writes `.local/releases/offline-chess-<version>.apk`. It signs with `apksigner sign --alignment-preserved true`. Without that option, apksigner from build-tools 35 or later rewrites the padding of every uncompressed entry, and the signature can no longer be copied onto a rebuild. `npm run android` still builds and signs in one step for testing, but its APK matches the source only when the host JDK is release 21.

Put the SHA-256 of the signed APK, the SHA-256 of the unsigned APK and the signing certificate fingerprint in the release notes. Add a matching `fastlane/metadata/android/en-US/changelogs/<versionCode>.txt` of 500 characters or fewer before tagging, because store tooling reads it from the tag.

## Verify a release yourself

From release 1.4.0, anyone with Docker and this repository can check that a published APK was built from its tagged source.

```sh
git clone https://github.com/adityaarunsinghal/offline-chess.git
cd offline-chess
git checkout v<version>
curl -Lo /tmp/offline-chess.apk https://github.com/adityaarunsinghal/offline-chess/releases/download/v<version>/offline-chess.apk
sh scripts/verify-apk.sh /tmp/offline-chess.apk
```

The script rebuilds the APK in the container, copies the signature from the downloaded APK onto the fresh build with `apksigcopier`, and checks the result with `apksigner`. F-Droid verifies a reproducible build the same way. A signature covers every byte of an APK, so it is valid for the rebuild only if the rebuild is identical to what was signed.

The script prints `MATCH` when the signature is valid for the rebuild, and says whether the signer is the release certificate above. Otherwise it prints `DIFF` and lists the entries that differ. It exits with status 0 for a match and 1 for a difference.

## Emulator checks

Use a disposable emulator with Android System WebView. Build a separate package with WebView debugging enabled using the following command.

```sh
npm run android -- --debug
```

The QA APK appears at `.local/releases/offline-chess-<version>-qa.apk`. It uses `com.adityasinghal.offlinechess.qa`, a separate key, and separate app data. The release package disables WebView debugging.

Check a release on an Android 16 (API 36) image as well as an older one such as API 34. On each, look at the app in portrait and landscape with gesture and with three-button navigation: nothing of the page may sit under the status bar, the navigation bar or the cutout. Open Game options and press Back: the dialog closes and the app stays open; Back again leaves the app. With the QA build, `matchMedia('(prefers-color-scheme: dark)').matches` in WebView DevTools follows `adb -s <emulator-serial> shell cmd uimode night yes` and `no`. The API 36 emulator image garbles part of the WebView in landscape under software rendering; start that emulator with `-gpu host`.

For a release smoke check, switch the emulator to airplane mode before installing, install the release APK, launch it, and make a move. Reopen it after a force-stop to verify saved play. Export a JSON backup to Downloads and select that file in the Android import picker. To check an update, install the higher-version release over the old package using `adb -s <emulator-serial> install -r <new.apk>` and reopen the existing game.
