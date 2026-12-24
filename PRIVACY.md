# Privacy policy

Last updated 24 December 2026

Offline Chess collects no personal data. You choose whether to export or share your game history. The Android app from GitHub contacts GitHub when you check for or download an update. The Google Play build has no network access. In a browser, the app loads its files from the site hosting it.

## What stays on your device

On Android, the app keeps your games, moves, settings and cached move analysis in its own private storage. In a browser, it keeps them in that browser’s storage for the site. Exported PGNs name the human side "Player". By default the app keeps every saved move. You can choose a smaller limit in Settings under Saved games.

## Network use

Play and move review run on your device. On Android, the page runs in a WebView with network loads switched off.

The APK published on GitHub has one exception: Check for updates, under About in Settings. It goes online only when you tap it. For this alone the app requests two Android permissions: network access, and permission to install apps, which Android lists as Install unknown apps and leaves off until you allow it. When you tap Check for updates, the app asks GitHub's public API for the newest release of Offline Chess. If you then tap Download and install, it downloads that release's APK from GitHub and hands it to Android, which asks you to confirm. GitHub receives the usual details of these requests, such as your IP address and the app's version, and GitHub's own privacy statement applies to them. Apart from those details the app sends nothing about you or your games, and it never checks on its own.

A build for Google Play has no Check for updates and requests no permissions, so Android does not let it open a network connection.

The app contains no advertising, analytics, crash reporting or other third-party services.

## Backups and exports

Android's automatic cloud backup is turned off. Export under Device backup writes a timestamped JSON file to the location you pick on Android, or starts a browser download. Share hands a copy of that file to the app you select in your system share menu. If you choose Google Drive or another cloud service, that service manages your account, storage and upload. Offline Chess does not sign in to that service.

A history backup contains your saved moves, your side, opponent details, recorded times and results, older summaries, and any unfinished game. The app calculates your practice rating from the finished games. A PGN contains the moves and result of one game.

## Deleting your data

On Android, uninstall the app or clear its storage in Android settings. That removes everything in the app’s private storage. In a browser, clear the site’s data. Files you exported stay where you saved them.

## Browser edition

This project does not operate a hosted copy. If you use a copy hosted by someone else, their server may log requests for the app’s files, including your IP address. This policy does not cover those logs.

## Where you download it

The service you download the app from, such as GitHub or an app store, applies its own privacy policy to that download.

## Changes and contact

Changes to this policy are recorded in the repository history. For questions, open an issue at <https://github.com/adityaarunsinghal/offline-chess/issues>.
